import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { USER_AGENT } from "./meta.js";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** A file downloaded from a publisher and stored in the local cache. */
export interface CachedFile {
  url: string;
  path: string;
  bytes: number;
  /** When we last confirmed this copy with the server (ISO time). */
  checkedAt: string;
  /** Server Last-Modified header, if any. */
  lastModified?: string;
  etag?: string;
  /** True when the server could not be reached and an older cached copy was used. */
  stale?: boolean;
}

export interface FileOptions {
  /** Reuse the cached copy without asking the server if it is younger than this. Default one day. */
  maxAgeMs?: number;
  /** Refuse files larger than this many bytes. */
  maxBytes?: number;
  /** Called with downloaded and total bytes while a download is running. */
  onProgress?: (done: number, total: number | undefined) => void;
}

/**
 * Everything the tools need from the network. The real implementation is
 * {@link PoliteHttp}; tests pass a fake that serves fixture files.
 */
export interface DataSource {
  file(url: string, opts?: FileOptions): Promise<CachedFile>;
  postJson(url: string, body: unknown, opts?: { maxAgeMs?: number }): Promise<unknown>;
}

export class TooLargeError extends Error {
  constructor(
    public readonly url: string,
    public readonly bytes: number,
    public readonly limit: number,
  ) {
    super(`File is ${bytes} bytes, more than the ${limit} byte limit for previews.`);
  }
}

export class HttpError extends Error {
  constructor(
    public readonly url: string,
    public readonly status: number,
  ) {
    super(`HTTP ${status} for ${url}`);
  }
}

export function defaultCacheDir(): string {
  if (process.env.CYPRUS_OPEN_DATA_CACHE) return process.env.CYPRUS_OPEN_DATA_CACHE;
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "cyprus-open-data-mcp");
}

/** Hosts this server is allowed to contact. */
export const ALLOWED_HOSTS = new Set(["data.gov.cy", "www.data.gov.cy", "cystatdb.cystat.gov.cy", "cystatdb23px.cystat.gov.cy", "dom.org.cy"]);

export function assertAllowedUrl(url: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`Not a valid URL: ${url}`);
  }
  if (u.protocol !== "https:" || !ALLOWED_HOSTS.has(u.hostname)) {
    throw new Error(`Only https URLs on ${[...ALLOWED_HOSTS].join(", ")} are allowed, got ${url}`);
  }
  return u;
}

interface Meta {
  url: string;
  bytes: number;
  checkedAt: string;
  lastModified?: string;
  etag?: string;
}

/**
 * HTTP client that is polite to the publishers:
 * - at most one request per second across the whole process (redirect hops included),
 * - a descriptive User-Agent without personal data,
 * - a disk cache that asks the server at most once a day and uses ETag / Last-Modified
 *   so unchanged files are not downloaded again.
 */
export class PoliteHttp implements DataSource {
  private nextSlot = 0;
  private inflight = new Map<string, Promise<CachedFile>>();

  constructor(
    readonly cacheDir: string = defaultCacheDir(),
    private readonly minIntervalMs = 1000,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async slot(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextSlot);
    this.nextSlot = at + this.minIntervalMs;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  }

  private keyFor(url: string): string {
    return createHash("sha256").update(url).digest("hex").slice(0, 32);
  }

  /** Fetch with manual redirects so every hop goes through the rate limiter. */
  private async request(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    let current = url;
    for (let hop = 0; hop < 5; hop++) {
      assertAllowedUrl(current);
      await this.slot();
      const res = await this.fetchImpl(current, {
        ...init,
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT, ...(init.headers as Record<string, string> | undefined) },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        const loc = res.headers.get("location");
        await res.body?.cancel();
        if (!loc) throw new HttpError(current, res.status);
        current = new URL(loc, current).toString();
        continue;
      }
      return res;
    }
    throw new Error(`Too many redirects for ${url}`);
  }

  async file(url: string, opts: FileOptions = {}): Promise<CachedFile> {
    const key = `${url}|${opts.maxBytes ?? ""}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.fileUncached(url, opts).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async fileUncached(url: string, opts: FileOptions): Promise<CachedFile> {
    assertAllowedUrl(url);
    const maxAge = opts.maxAgeMs ?? DAY_MS;
    await mkdir(this.cacheDir, { recursive: true });
    const key = this.keyFor(url);
    const bodyPath = join(this.cacheDir, `${key}.data`);
    const metaPath = join(this.cacheDir, `${key}.json`);

    let meta: Meta | undefined;
    try {
      meta = JSON.parse(await readFile(metaPath, "utf8")) as Meta;
      await stat(bodyPath);
    } catch {
      meta = undefined;
    }

    if (meta && Date.now() - Date.parse(meta.checkedAt) < maxAge) {
      return { ...meta, path: bodyPath };
    }

    const headers: Record<string, string> = {};
    if (meta?.etag) headers["If-None-Match"] = meta.etag;
    if (meta?.lastModified) headers["If-Modified-Since"] = meta.lastModified;

    let res: Response;
    try {
      res = await this.request(url, { headers }, 15 * 60 * 1000);
    } catch (err) {
      if (meta) return { ...meta, path: bodyPath, stale: true };
      throw err;
    }

    if (res.status === 304 && meta) {
      meta.checkedAt = new Date().toISOString();
      await writeFile(metaPath, JSON.stringify(meta));
      return { ...meta, path: bodyPath };
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      if (meta) return { ...meta, path: bodyPath, stale: true };
      throw new HttpError(url, res.status);
    }

    const lengthHeader = res.headers.get("content-length");
    const total = lengthHeader ? Number(lengthHeader) : undefined;
    if (opts.maxBytes && total && total > opts.maxBytes) {
      await res.body.cancel();
      throw new TooLargeError(url, total, opts.maxBytes);
    }

    const tmp = `${bodyPath}.${process.pid}.part`;
    let done = 0;
    const limit = opts.maxBytes;
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        done += chunk.byteLength;
        if (limit && done > limit) {
          controller.error(new TooLargeError(url, done, limit));
          return;
        }
        opts.onProgress?.(done, total);
        controller.enqueue(chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(res.body.pipeThrough(counter) as never), createWriteStream(tmp));
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    await rename(tmp, bodyPath);
    const fresh: Meta = {
      url,
      bytes: done,
      checkedAt: new Date().toISOString(),
      lastModified: res.headers.get("last-modified") ?? undefined,
      etag: res.headers.get("etag") ?? undefined,
    };
    await writeFile(metaPath, JSON.stringify(fresh));
    return { ...fresh, path: bodyPath };
  }

  async postJson(url: string, body: unknown, opts: { maxAgeMs?: number } = {}): Promise<unknown> {
    assertAllowedUrl(url);
    const maxAge = opts.maxAgeMs ?? DAY_MS;
    await mkdir(this.cacheDir, { recursive: true });
    const payload = JSON.stringify(body);
    const key = this.keyFor(`POST ${url} ${payload}`);
    const path = join(this.cacheDir, `${key}.post.json`);
    try {
      const st = await stat(path);
      if (Date.now() - st.mtimeMs < maxAge) return JSON.parse(await readFile(path, "utf8"));
    } catch {
      // not cached yet
    }
    try {
      const res = await this.request(url, { method: "POST", body: payload, headers: { "Content-Type": "application/json" } }, 60_000);
      if (!res.ok) {
        await res.body?.cancel();
        throw new HttpError(url, res.status);
      }
      const text = await res.text();
      const parsed = JSON.parse(text.replace(/^﻿/, ""));
      await writeFile(path, JSON.stringify(parsed));
      return parsed;
    } catch (err) {
      try {
        return JSON.parse(await readFile(path, "utf8"));
      } catch {
        throw err;
      }
    }
  }
}

/** Read a cached file as text, dropping a UTF-8 byte order mark. Falls back to Windows-1253 (Greek) when the bytes are not valid UTF-8. */
export function decodeText(buf: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1253").decode(buf);
  }
}
