import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Catalog } from "../src/catalog.js";
import { CompanyRegister } from "../src/companies.js";
import type { CachedFile, DataSource, FileOptions } from "../src/http.js";
import { TooLargeError } from "../src/http.js";
import { createServer } from "../src/server.js";
import { TOURISM_TABLE_URL } from "../src/datasets/tourism.js";
import { CYSTAT_API, tableUrl } from "../src/datasets/cystat.js";
import { WEATHER_URL } from "../src/datasets/weather.js";

export const CPI_URL = tableUrl({ path: "Price Indices/Consumer Price Index", base: "0410070" }, "en");

// compiled to dist/test/, fixtures stay in test/fixtures
export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures");

const F = "https://data.gov.cy/sites/default/files/";
export const URL_TO_FIXTURE: Record<string, string> = {
  "https://data.gov.cy/data.json": "catalog.json",
  [`${F}organisations_104.csv`]: "organisations.csv",
  [`${F}organisation_officials_90.csv`]: "officials.csv",
  [`${F}registered_office_105.csv`]: "addresses.csv",
  [`${F}sales2025.csv`]: "property-2025.csv",
  [`${F}sales2026.csv`]: "property-2026.csv",
  [`${F}contracts2025.csv`]: "contracts-2025.csv",
  [`${F}contracts2026.csv`]: "contracts-2026.csv",
  [`${F}sample.csv`]: "sample.csv",
  [`${F}sample.json`]: "sample.json",
  [`${F}sample.xlsx`]: "sample.xlsx",
  [TOURISM_TABLE_URL]: "tourism-meta.json",
  [`${F}foreign2025.csv`]: "foreign-2025.csv",
  [`${F}foreign2026.csv`]: "foreign-2026.csv",
  [`${F}mortgages2025.csv`]: "mortgages-2025.csv",
  [`${F}mortgages2026.csv`]: "mortgages-2026.csv",
  [`${CYSTAT_API}/en/8.CYSTAT-DB?query=consumer%20prices`]: "cystat-search.json",
  [CPI_URL]: "cystat-cpi-meta.json",
  [WEATHER_URL]: "weather.xml",
};

/** Serves fixture files instead of the network and records what was asked. */
export class FakeSource implements DataSource {
  requested: string[] = [];
  options: Record<string, FileOptions> = {};
  posts: unknown[] = [];

  async file(url: string, opts: FileOptions = {}): Promise<CachedFile> {
    this.requested.push(url);
    this.options[url] = opts;
    const name = URL_TO_FIXTURE[url];
    if (!name) throw new Error(`fixture missing for ${url}`);
    const path = join(FIXTURES, name);
    const bytes = (await stat(path)).size;
    if (opts.maxBytes && bytes > opts.maxBytes) throw new TooLargeError(url, bytes, opts.maxBytes);
    return { url, path, bytes, checkedAt: new Date().toISOString(), lastModified: "Wed, 02 Dec 2026 07:56:07 GMT", etag: '"fixture"' };
  }

  async postJson(url: string, body: any): Promise<unknown> {
    this.posts.push(body);
    if (url === CPI_URL) return this.fakeCpi(body);
    if (url !== TOURISM_TABLE_URL) throw new Error(`no fake data for ${url}`);
    return this.fakeTourism(body);
  }

  /** Fake CPI: value = 100 + month + 10 * category + 0.5 * indicator; the last month (13) has no data yet. */
  private fakeCpi(body: any) {
    const sel = (code: string): string[] => body.query.find((q: any) => q.code === code).selection.values;
    const data = [];
    for (const c of sel("COICOP18"))
      for (const m of sel("MONTH"))
        for (const i of sel("INDICATOR"))
          data.push({ key: [c, m, i], values: [m === "13" ? ".." : String(100 + Number(m) + 10 * Number(c) + 0.5 * Number(i))] });
    return {
      columns: [
        { code: "COICOP18", text: "COICOP18", type: "d" },
        { code: "MONTH", text: "MONTH", type: "t" },
        { code: "INDICATOR", text: "INDICATOR", type: "d" },
        { code: "CPI", text: "Consumer Price Index", type: "c" },
      ],
      data,
      metadata: [{ updated: "2026-12-03T06:00:00Z" }],
    };
  }

  /** Fake CYSTAT tourism: value = 1000 * (country + 1) + month index; Israel's first month is suppressed ("u"). */
  private fakeTourism(body: any) {
    const countries: string[] = body.query[0].selection.values;
    const months: string[] = body.query[1].selection.values;
    const data = [];
    for (const c of countries) {
      for (const m of months) {
        const v = c === "2" && m === "0" ? "u" : String(1000 * (Number(c) + 1) + Number(m));
        data.push({ key: [c, m], values: [v] });
      }
    }
    return { columns: [], data, metadata: [{ updated: "2026-11-17T06:00:00Z" }] };
  }
}

export async function makeClient(source = new FakeSource()) {
  const catalog = new Catalog(source);
  const companies = new CompanyRegister(source, catalog, 10_000);
  const server = createServer({ source, catalog, companies });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0].text;
    return { isError: Boolean(res.isError), data: JSON.parse(text) };
  };
  return { client, call, source, close: () => client.close() };
}
