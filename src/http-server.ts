import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { FRONT_PAGE_CSP, assetFor, connectorPage, frontPage, isRootAsset, publicMcpUrl } from "./front-page.js";
import { VERSION } from "./meta.js";
import { createServer, type ServerDeps } from "./server.js";

export interface HttpOptions {
  port: number;
  /** Interface to bind. Default 127.0.0.1 (this machine only). */
  host?: string;
  /** Requests per client IP per minute (all paths except /health). Default 60. */
  rateLimitPerMinute?: number;
  /** Largest accepted request body in bytes. Default 256 KB. */
  maxBodyBytes?: number;
}

export const DEFAULT_RATE_LIMIT = 60;
export const DEFAULT_MAX_BODY = 256 * 1024;

/** True for loopback and private network peers, such as a local tunnel or reverse proxy. */
function isPrivatePeer(addr: string | undefined): boolean {
  const a = (addr ?? "").replace(/^::ffff:/, "");
  if (a === "::1" || a.startsWith("127.")) return true;
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a)) return true;
  return /^f[cd][0-9a-f]{2}:/i.test(a);
}

/**
 * The client's IP. Behind Cloudflare the tunnel or proxy connects from a local or
 * private address and passes the visitor in CF-Connecting-IP; that header is only
 * trusted then, so a client that reaches the server directly cannot fake it.
 */
export function clientIp(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? "unknown";
  const cf = req.headers["cf-connecting-ip"];
  const value = Array.isArray(cf) ? cf[0] : cf;
  if (value && isIP(value.trim()) && isPrivatePeer(peer)) return value.trim();
  return peer.replace(/^::ffff:/, "");
}

/** Sliding one-minute window per key, kept in memory. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private lastSweep = Date.now();

  constructor(
    readonly perMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns 0 if allowed, otherwise the seconds until the next request is allowed. */
  take(key: string): number {
    const t = this.now();
    const windowStart = t - 60_000;
    const list = (this.hits.get(key) ?? []).filter((x) => x > windowStart);
    if (list.length >= this.perMinute) {
      this.hits.set(key, list);
      return Math.max(1, Math.ceil((list[0] + 60_000 - t) / 1000));
    }
    list.push(t);
    this.hits.set(key, list);
    if (t - this.lastSweep > 60_000) {
      for (const [k, v] of this.hits) if (!v.some((x) => x > windowStart)) this.hits.delete(k);
      this.lastSweep = t;
    }
    return 0;
  }
}

/** Browsers and link previews; not an MCP client, which asks for application/json or text/event-stream. */
export function wantsHtmlPage(accept: string | undefined): boolean {
  const a = (accept ?? "").toLowerCase();
  return !a.includes("text/event-stream") && !a.includes("application/json");
}

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > limit) {
      reject(new BodyTooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new BodyTooLarge());
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const BASE_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, { ...BASE_HEADERS, "content-type": "application/json", ...extra }).end(JSON.stringify(body));
}

function rpcError(code: number, message: string) {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}

/**
 * Optional Streamable HTTP transport, for hosting.
 * Stateless: every POST /mcp gets a fresh MCP server object, while the data
 * caches (catalogue, company register, HTTP cache) are shared.
 * GET / serves a small page explaining how to add the server; /health reports status.
 * No cookies, no sessions, nothing about the request is stored.
 */
export function startHttpServer(deps: Required<Pick<ServerDeps, "source">> & ServerDeps, opts: HttpOptions): Promise<Server> {
  const host = opts.host ?? "127.0.0.1";
  const localOnly = host === "127.0.0.1" || host === "localhost" || host === "::1";
  const limiter = new RateLimiter(opts.rateLimitPerMinute ?? DEFAULT_RATE_LIMIT);
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY;

  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    // when bound to this machine only, refuse other Host headers (DNS rebinding protection)
    if (localOnly) {
      const h = (req.headers.host ?? "").replace(/:\d+$/, "");
      if (!["127.0.0.1", "localhost", "[::1]"].includes(h)) {
        sendJson(res, 403, { error: "forbidden host" });
        return;
      }
    }
    if (url.pathname === "/health") {
      sendJson(res, 200, { ok: true, name: "cyprus-open-data-mcp", version: VERSION });
      return;
    }

    // fonts and the preview image for the front page: a fixed list of files, cacheable, not rate limited
    if (url.pathname.startsWith("/assets/") || isRootAsset(url.pathname)) {
      const asset = req.method === "GET" || req.method === "HEAD" ? assetFor(url.pathname) : undefined;
      if (!asset) {
        sendJson(res, 404, { error: "Not found." });
        return;
      }
      res.writeHead(200, { ...BASE_HEADERS, "content-type": asset.type, "content-length": asset.body.length, "cache-control": "public, max-age=86400", "cross-origin-resource-policy": "same-origin" });
      res.end(req.method === "HEAD" ? undefined : asset.body);
      return;
    }

    const wait = limiter.take(clientIp(req));
    if (wait > 0) {
      const message = `Too many requests: this server allows ${limiter.perMinute} requests a minute per client. Try again in ${wait} seconds.`;
      sendJson(res, 429, url.pathname === "/mcp" ? rpcError(-32000, message) : { error: message }, { "retry-after": String(wait) });
      return;
    }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "Method not allowed." }, { allow: "GET, HEAD" });
        return;
      }
      res.writeHead(200, {
        ...BASE_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": FRONT_PAGE_CSP,
        "x-frame-options": "DENY",
        "cache-control": "public, max-age=300",
      });
      res.end(req.method === "HEAD" ? undefined : frontPage(publicMcpUrl(req.headers)));
      return;
    }
    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: "Not found. The MCP endpoint is /mcp; see / for how to add it." });
      return;
    }
    // a person opening the connector address in a browser or a chat link preview gets a short
    // explanation; MCP clients (POST, or GET asking for JSON or an event stream) are unaffected
    if ((req.method === "GET" || req.method === "HEAD") && wantsHtmlPage(req.headers.accept)) {
      res.writeHead(200, {
        ...BASE_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": FRONT_PAGE_CSP,
        "x-frame-options": "DENY",
        "cache-control": "public, max-age=300",
        vary: "Accept",
      });
      res.end(req.method === "HEAD" ? undefined : connectorPage(publicMcpUrl(req.headers)));
      return;
    }
    if (req.method !== "POST") {
      // stateless server: no standalone SSE stream and no sessions to delete
      sendJson(res, 405, rpcError(-32000, "Method not allowed."), { allow: "POST" });
      return;
    }

    let parsed: unknown;
    try {
      const text = await readBody(req, maxBody);
      parsed = JSON.parse(text);
    } catch (err) {
      if (err instanceof BodyTooLarge) sendJson(res, 413, rpcError(-32000, `Request body too large: the limit is ${Math.round(maxBody / 1024)} KB.`), { connection: "close" });
      else sendJson(res, 400, rpcError(-32700, "Parse error: the body must be JSON."));
      return;
    }

    const mcp = createServer(deps);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, parsed);
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, rpcError(-32603, (err as Error).message));
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, host, () => resolve(server));
  });
}
