#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Catalog } from "./catalog.js";
import { CompanyRegister } from "./companies.js";
import { PoliteHttp } from "./http.js";
import { USER_AGENT, VERSION } from "./meta.js";
import { createServer } from "./server.js";
import { startHttpServer } from "./http-server.js";

const HELP = `cyprus-open-data-mcp ${VERSION}
MCP server for Cyprus public data: data.gov.cy catalogue, company register,
public contracts, Land Registry, CYSTAT statistics and live weather.

Usage:
  cyprus-open-data-mcp             start the MCP server on stdio (what MCP clients run)
  cyprus-open-data-mcp --http 8080 [--host 127.0.0.1]
                                   serve Streamable HTTP at http://<host>:<port>/mcp instead of stdio
                                   (default host 127.0.0.1; use --host 0.0.0.0 only behind a proxy)
                                   GET / shows how to add the server; --rate-limit N sets requests
                                   per minute per client (default 60)
  cyprus-open-data-mcp --prefetch  download and index the catalogue and company register now, then exit
  cyprus-open-data-mcp --version
  cyprus-open-data-mcp --help

Environment:
  CYPRUS_OPEN_DATA_CACHE        cache folder (default ~/.cache/cyprus-open-data-mcp)
  CYPRUS_OPEN_DATA_PUBLIC_URL   MCP URL shown on the front page (default: taken from the request)
`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return;
  }
  if (args.includes("--version") || args.includes("-v")) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const source = new PoliteHttp();
  const catalog = new Catalog(source);
  const companies = new CompanyRegister(source, catalog, 0);

  if (args.includes("--prefetch")) {
    process.stderr.write(`Cache: ${source.cacheDir}\nUser-Agent: ${USER_AGENT}\n`);
    const datasets = await catalog.all();
    process.stderr.write(`Catalogue: ${datasets.length} datasets\n`);
    const timer = setInterval(() => process.stderr.write(`Company register: ${companies.progress()}\n`), 5000);
    try {
      await companies.warm();
    } finally {
      clearInterval(timer);
    }
    const ix = await companies.get();
    process.stderr.write(`Company register: ${ix.n} organisations indexed (file date ${companies.dataDate ?? "unknown"})\n`);
    return;
  }

  const httpAt = args.indexOf("--http");
  if (httpAt !== -1) {
    const port = Number(args[httpAt + 1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--http needs a port number, e.g. --http 8080");
    const hostAt = args.indexOf("--host");
    const host = hostAt !== -1 ? args[hostAt + 1] : undefined;
    const rlAt = args.indexOf("--rate-limit");
    const rateLimitPerMinute = rlAt !== -1 ? Number(args[rlAt + 1]) : undefined;
    if (rateLimitPerMinute !== undefined && !(Number.isInteger(rateLimitPerMinute) && rateLimitPerMinute > 0)) throw new Error("--rate-limit needs a positive whole number");
    await startHttpServer({ source, catalog, companies: new CompanyRegister(source, catalog) }, { port, host, rateLimitPerMinute });
    process.stderr.write(`cyprus-open-data-mcp ${VERSION} serving Streamable HTTP at http://${host ?? "127.0.0.1"}:${port}/mcp\n`);
    return;
  }

  const server = createServer({ source, catalog, companies: new CompanyRegister(source, catalog) });
  await server.connect(new StdioServerTransport());
  process.stderr.write(`cyprus-open-data-mcp ${VERSION} running on stdio\n`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
