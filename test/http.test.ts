import assert from "node:assert/strict";
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Catalog } from "../src/catalog.js";
import { frontPage, publicMcpUrl, safeHost } from "../src/front-page.js";
import { RateLimiter, clientIp, startHttpServer } from "../src/http-server.js";
import { FakeSource } from "./helpers.js";

type Res = { status: number; headers: IncomingHttpHeaders; body: string };

function call(port: number, path: string, opts: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...opts.headers } },
      (r) => {
        const chunks: Buffer[] = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => resolve({ status: r.statusCode ?? 0, headers: r.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", (e: NodeJS.ErrnoException) => (e.code === "ECONNRESET" || e.code === "EPIPE" ? resolve({ status: -1, headers: {}, body: "" }) : reject(e)));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

const INIT = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });

describe("rate limiter", () => {
  it("allows N per sliding minute per key and says when to retry", () => {
    let now = 1_000_000;
    const rl = new RateLimiter(3, () => now);
    assert.equal(rl.take("a"), 0);
    assert.equal(rl.take("a"), 0);
    now += 10_000;
    assert.equal(rl.take("a"), 0);
    assert.equal(rl.take("a"), 50); // first hit leaves the window in 50 s
    assert.equal(rl.take("b"), 0); // other clients are not affected
    now += 50_001;
    assert.equal(rl.take("a"), 0);
  });

  it("reads CF-Connecting-IP only from a local or private peer", () => {
    const fake = (peer: string, cf?: string) => ({ socket: { remoteAddress: peer }, headers: cf ? { "cf-connecting-ip": cf } : {} }) as any;
    assert.equal(clientIp(fake("127.0.0.1", "203.0.113.7")), "203.0.113.7");
    assert.equal(clientIp(fake("::ffff:10.0.0.5", "2001:db8::1")), "2001:db8::1");
    assert.equal(clientIp(fake("198.51.100.20", "203.0.113.7")), "198.51.100.20", "a direct client cannot pick its own IP");
    assert.equal(clientIp(fake("127.0.0.1", "not-an-ip")), "127.0.0.1");
  });
});

describe("HTTP server guards and front page", () => {
  let server: Server;
  let port: number;
  before(async () => {
    const source = new FakeSource();
    server = await startHttpServer({ source, catalog: new Catalog(source) }, { port: 0, rateLimitPerMinute: 5, maxBodyBytes: 2048 });
    port = (server.address() as AddressInfo).port;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
  });

  it("serves a self-contained front page with no cookies or external loads", async () => {
    const r = await call(port, "/", { headers: { "cf-connecting-ip": "192.0.2.1" } });
    assert.equal(r.status, 200);
    assert.match(String(r.headers["content-type"]), /text\/html/);
    assert.equal(r.headers["set-cookie"], undefined);
    assert.match(String(r.headers["content-security-policy"]), /default-src 'none'/);
    assert.match(r.body, /http:\/\/127\.0\.0\.1:\d+\/mcp/);
    assert.match(r.body, /Add custom connector/);
    assert.match(r.body, /Add custom MCP server/);
    assert.match(r.body, /risk warning/);
    assert.match(r.body, /No login/);
    assert.match(r.body, /CC BY 4\.0/);
    assert.match(r.body, /github\.com\/Nyaopx\/cyprus-open-data-mcp/);
    assert.match(r.body, /lang="el"/);
    assert.match(r.body, /Made by <a href="https:\/\/maxiftw\.com"/);
    assert.match(r.body, /role="tablist"/);
    // the hero map names real towns, not topics
    const labels = [...r.body.matchAll(/<text [^>]*>([^<]+)<\/text>/g)].map((m) => m[1]);
    assert.deepEqual(labels, ["Nicosia", "Limassol", "Larnaca", "Paphos", "Ayia Napa"]);
    // only one numbered list is shown at a time: the other tabs start hidden
    assert.equal((r.body.match(/<ol\b/g) ?? []).length, 3);
    assert.equal((r.body.match(/role="tabpanel"[^>]*hidden/g) ?? []).length, 2);
    // everything the page loads comes from this server's /assets/; no fetches, no imports
    assert.doesNotMatch(r.body, /@import|fetch\(|XMLHttpRequest|localStorage|sessionStorage|document\.cookie/);
    const loads = [
      ...r.body.matchAll(/\s(?:src|srcset)="([^"]+)"/g),
      ...r.body.matchAll(/url\(([^)]+)\)/g),
      ...r.body.matchAll(/<link[^>]+href="([^"]+)"/g),
    ].map((m) => m[1]);
    assert.ok(loads.length >= 6, loads.join(" "));
    for (const u of loads) assert.match(u, /^(\/assets\/(fonts|img)\/[\w.-]+|\/favicon\.ico|\/apple-touch-icon\.png)$/, u);
    for (const u of new Set(loads)) {
      const a = await call(port, u);
      assert.equal(a.status, 200, u);
      assert.match(String(a.headers["content-type"]), u.endsWith(".woff2") ? /font\/woff2/ : u.endsWith(".ico") ? /image\/x-icon/ : /image\/png/);
    }
    assert.equal((await call(port, "/assets/fonts/LICENSE-Inter.txt")).status, 200);
  });

  it("serves only the listed asset files and does not rate limit them", async () => {
    assert.equal((await call(port, "/assets/fonts/nope.woff2")).status, 404);
    assert.equal((await call(port, "/assets/../package.json")).status, 404);
    assert.equal((await call(port, "/assets/%2e%2e/package.json")).status, 404);
    assert.equal((await call(port, "/assets/img/panel-map-light.png", { method: "POST" })).status, 404);
    for (let i = 0; i < 8; i++) {
      const a = await call(port, "/assets/img/panel-map-light.png", { headers: { "cf-connecting-ip": "192.0.2.90" } });
      assert.equal(a.status, 200);
    }
  });

  it("shows people who open /mcp in a browser what the address is for", async () => {
    for (const accept of ["text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "*/*"]) {
      const r = await call(port, "/mcp", { headers: { accept, "cf-connecting-ip": "192.0.2.70" } });
      assert.equal(r.status, 200, accept);
      assert.match(String(r.headers["content-type"]), /text\/html/);
      assert.match(String(r.headers["content-security-policy"]), /default-src 'none'/);
      assert.equal(r.headers["set-cookie"], undefined);
      assert.match(r.body, /not a web page/);
      assert.match(r.body, /<code id="mcp-url">http:\/\/127\.0\.0\.1:\d+\/mcp<\/code>/);
      assert.match(r.body, /id="copy"/);
      assert.match(r.body, /href="\/#add"/);
      assert.match(r.body, /rel="icon" href="\/favicon\.ico"/);
    }
    const head = await call(port, "/mcp", { method: "HEAD", headers: { accept: "text/html", "cf-connecting-ip": "192.0.2.71" } });
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
  });

  it("answers MCP clients at /mcp exactly as before", async () => {
    for (const accept of ["text/event-stream", "application/json", "application/json, text/event-stream"]) {
      const r = await call(port, "/mcp", { headers: { accept, "cf-connecting-ip": "192.0.2.72" } });
      assert.equal(r.status, 405, accept);
      assert.equal(JSON.parse(r.body).error.message, "Method not allowed.");
    }
    const ok = await call(port, "/mcp", { method: "POST", body: INIT, headers: { "cf-connecting-ip": "192.0.2.73" } });
    assert.equal(ok.status, 200);
    assert.match(ok.body, /cyprus-open-data/);
  });

  it("serves a favicon and an apple-touch icon from the fixed list, not rate limited", async () => {
    for (let i = 0; i < 8; i++) {
      const ico = await call(port, "/favicon.ico", { headers: { "cf-connecting-ip": "192.0.2.80" } });
      assert.equal(ico.status, 200);
      assert.match(String(ico.headers["content-type"]), /image\/x-icon/);
    }
    const raw = await new Promise<Buffer>((resolve, reject) => {
      request({ host: "127.0.0.1", port, path: "/favicon.ico" }, (r) => {
        const chunks: Buffer[] = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => resolve(Buffer.concat(chunks)));
      })
        .on("error", reject)
        .end();
    });
    assert.deepEqual([...raw.subarray(0, 4)], [0, 0, 1, 0], "ICO header");
    for (const p of ["/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"]) {
      const a = await call(port, p);
      assert.equal(a.status, 200, p);
      assert.match(String(a.headers["content-type"]), /image\/png/);
    }
    const front = await call(port, "/", { headers: { "cf-connecting-ip": "192.0.2.81" } });
    assert.match(front.body, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
  });

  it("ships every runtime folder in package.json files", async () => {
    const { readFileSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(import.meta.dirname ?? ".", "..", "..");
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    for (const dir of ["dist/src", "panels", "assets"]) {
      assert.ok(pkg.files.includes(dir), `files is missing ${dir}`);
      assert.ok(existsSync(join(root, dir)), `${dir} does not exist`);
    }
  });

  it("keeps /health unlimited and rate limits everything else with a clear 429", async () => {
    const ip = { "cf-connecting-ip": "192.0.2.50" };
    for (let i = 0; i < 5; i++) assert.equal((await call(port, "/", { headers: ip })).status, 200);
    const limited = await call(port, "/mcp", { method: "POST", body: INIT, headers: ip });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers["retry-after"]) > 0);
    assert.match(JSON.parse(limited.body).error.message, /5 requests a minute/);
    assert.equal((await call(port, "/health", { headers: ip })).status, 200);
    // a different client is still served
    assert.equal((await call(port, "/", { headers: { "cf-connecting-ip": "192.0.2.51" } })).status, 200);
  });

  it("rejects oversized and malformed bodies, and still answers MCP", async () => {
    const big = await call(port, "/mcp", { method: "POST", body: JSON.stringify({ x: "a".repeat(5000) }), headers: { "cf-connecting-ip": "192.0.2.60" } });
    assert.ok(big.status === 413 || big.status === -1, `got ${big.status}`);
    const bad = await call(port, "/mcp", { method: "POST", body: "{not json", headers: { "cf-connecting-ip": "192.0.2.61" } });
    assert.equal(bad.status, 400);
    assert.equal(JSON.parse(bad.body).error.code, -32700);
    const ok = await call(port, "/mcp", { method: "POST", body: INIT, headers: { "cf-connecting-ip": "192.0.2.62" } });
    assert.equal(ok.status, 200);
    assert.match(ok.body, /cyprus-open-data/);
  });

  it("builds the shown URL from proxy headers and refuses unsafe hosts", () => {
    assert.equal(publicMcpUrl({ host: "example.org", "x-forwarded-proto": "https" }), "https://example.org/mcp");
    assert.equal(publicMcpUrl({ host: "example.org", "cf-visitor": '{"scheme":"https"}' }), "https://example.org/mcp");
    assert.equal(publicMcpUrl({ host: "localhost:8080" }), "http://localhost:8080/mcp");
    assert.equal(safeHost('evil.org"><script>'), undefined);
    assert.equal(publicMcpUrl({ host: '"><script>alert(1)</script>' }), "http://localhost/mcp");
    assert.doesNotMatch(frontPage('https://x.org/mcp"><b>'), /"><b>/);
  });
});
