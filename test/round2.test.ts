import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Catalog } from "../src/catalog.js";
import { parseTableRef } from "../src/datasets/cystat.js";
import { foreignMeasure, parseMonth } from "../src/datasets/land-registry.js";
import { WEATHER_URL, compass, distanceKm } from "../src/datasets/weather.js";
import { startHttpServer } from "../src/http-server.js";
import { FakeSource, makeClient } from "./helpers.js";

let t: Awaited<ReturnType<typeof makeClient>>;
before(async () => {
  t = await makeClient();
});
after(async () => {
  await t.close();
});

const CPI = "Price Indices/Consumer Price Index/0410070";

describe("search_statistics", () => {
  it("returns table references, hides archived tables, prefers recent among equal scores", async () => {
    const r = await t.call("search_statistics", { query: "consumer prices" });
    assert.equal(r.isError, false);
    assert.deepEqual(
      r.data.tables.map((x: any) => x.table),
      [CPI, "Price Indices/Harmonised Index of Consumer Prices/0420034"],
    );
    assert.equal(r.data.tables[0].updated, "2026-12-03");
    const all = await t.call("search_statistics", { query: "consumer prices", include_archive: true });
    assert.equal(all.data.tables.length, 3);
    assert.equal(all.data.tables[0].archive, true);
  });
});

describe("describe_statistics_table", () => {
  it("resolves a bare table id through the catalogue and lists variables", async () => {
    const r = await t.call("describe_statistics_table", { table: "0410070" });
    assert.equal(r.data.table, CPI);
    assert.deepEqual(r.data.variables.map((v: any) => v.code), ["COICOP18", "MONTH", "INDICATOR"]);
    const month = r.data.variables[1];
    assert.equal(month.time, true);
    assert.equal(month.count, 14);
    assert.deepEqual(month.values.slice(-1), ["2026M11"]);
    assert.match(r.data.dataset_url, /aife0410070G$/);
  });

  it("accepts the catalogue's PxWeb link and the data.gov.cy dataset id", async () => {
    const web = await t.call("describe_statistics_table", {
      table: "https://cystatdb23px.cystat.gov.cy/pxweb/el/8.CYSTAT-DB/8.CYSTAT-DB__Price%20Indices__Consumer%20Price%20Index/0410070G.px/",
    });
    assert.equal(web.data.table, CPI);
    const ds = await t.call("describe_statistics_table", { table: "eac58c16-1e4c-4524-9800-aife0410070G" });
    assert.equal(ds.data.table, CPI);
    const detail = await t.call("get_dataset", { id: "eac58c16-1e4c-4524-9800-aife0410070G" });
    assert.equal(detail.data.statistics_table, CPI);
  });

  it("explains unknown tables", async () => {
    const r = await t.call("describe_statistics_table", { table: "no such table" });
    assert.equal(r.isError, true);
    assert.match(r.data.error, /search_statistics/);
  });
});

describe("query_statistics", () => {
  it("applies defaults: first value of each dimension, last 12 periods, and flags periods without data", async () => {
    const r = await t.call("query_statistics", { table: CPI });
    assert.equal(r.isError, false);
    assert.equal(r.data.rows.length, 12);
    assert.deepEqual(r.data.defaults_applied, ["COICOP18", "MONTH", "INDICATOR"]);
    assert.deepEqual(r.data.rows[0], { COICOP18: "General Consumer Price Index", MONTH: "2025M12", INDICATOR: "Index-Monthly", value: 102 });
    assert.deepEqual(r.data.periods_without_data, ["2026M11"]);
    assert.equal(r.data.source.table_updated, "2026-12-03T06:00:00Z");
  });

  it("filters by labels, partial labels, lists, ranges and latest", async () => {
    const r = await t.call("query_statistics", {
      table: CPI,
      filters: { MONTH: "2026M10", indicator: "% change", COICOP18: ["food", "clothing"] },
    });
    assert.deepEqual(
      r.data.rows.map((x: any) => [x.COICOP18, x.value]),
      [
        ["Food and non-alcoholic beverages", 122.5],
        ["Clothing and footwear", 132.5],
      ],
    );
    const range = await t.call("query_statistics", { table: CPI, filters: { MONTH: "2025M12..2026M02" } });
    assert.deepEqual(range.data.rows.map((x: any) => x.MONTH), ["2025M12", "2026M01", "2026M02"]);
    const latest = await t.call("query_statistics", { table: CPI, filters: { MONTH: "last:2" } });
    assert.deepEqual(latest.data.rows.map((x: any) => x.value), [112, null]);
  });

  it("enforces the cell limit and names the variables to narrow", async () => {
    const all = await t.call("query_statistics", { table: CPI, filters: { COICOP18: "*", MONTH: "*", INDICATOR: "*" } });
    assert.equal(all.data.rows.length, 84);
    const tooMany = await t.call("query_statistics", { table: CPI, filters: { COICOP18: "*", MONTH: "*", INDICATOR: "*" }, limit: 50 });
    assert.equal(tooMany.isError, true);
    assert.match(tooMany.data.error, /84 cells/);
    assert.match(tooMany.data.error, /MONTH has 14 values/);
  });

  it("lists variables or values when a filter does not match", async () => {
    const badVar = await t.call("query_statistics", { table: CPI, filters: { DISTRICT: "Limassol" } });
    assert.match(badVar.data.error, /Unknown variable.*COICOP18/);
    const badVal = await t.call("query_statistics", { table: CPI, filters: { COICOP18: "spaceships" } });
    assert.match(badVal.data.error, /Clothing and footwear/);
  });

  it("parses table references", () => {
    assert.deepEqual(parseTableRef("/Price Indices/Consumer Price Index/0410070E.px"), { path: "Price Indices/Consumer Price Index", base: "0410070" });
    assert.deepEqual(parseTableRef("https://cystatdb.cystat.gov.cy/api/v1/en/8.CYSTAT-DB/Tourism/Tourists/Monthly/2021010E.px"), {
      path: "Tourism/Tourists/Monthly",
      base: "2021010",
    });
    assert.equal(parseTableRef("0410070"), undefined);
  });
});

describe("get_current_weather", () => {
  it("returns the nearest stations to a town with converted wind and distance, cached for 10 minutes", async () => {
    const r = await t.call("get_current_weather", { place: "Πάφος", nearest: 2 });
    assert.equal(r.isError, false);
    const [paphos, airport] = r.data.stations;
    assert.equal(paphos.station, "PAPHOS");
    assert.equal(paphos.temperature_c, 18.5);
    assert.equal(paphos.wind_speed_knots, 10);
    assert.equal(paphos.wind_speed_kmh, 18.5);
    assert.equal(paphos.wind_from, "W");
    assert.ok(paphos.distance_km < 2);
    assert.equal(paphos.observed_at, "2026-12-04T13:10 Cyprus time");
    // airports report wind per runway
    assert.equal(airport.name, "Paphos Airport");
    assert.equal(airport.wind_speed_kmh, 9.3);
    assert.equal(airport.wind_measured_at, "Runway 29");
    assert.equal(airport.pressure_msl_hpa, 1015.2);
    assert.equal(t.source.options[WEATHER_URL].maxAgeMs, 10 * 60 * 1000);
  });

  it("finds a station by name or by coordinates, with snow and radiation", async () => {
    const byName = await t.call("get_current_weather", { station: "troodos" });
    assert.equal(byName.data.stations[0].snow_depth_cm, 12);
    assert.equal(byName.data.stations[0].global_radiation_w_m2, 250);
    const byCoords = await t.call("get_current_weather", { latitude: 34.93, longitude: 32.87 });
    assert.equal(byCoords.data.stations[0].station, "TROODOS");
  });

  it("gives an island overview with no arguments", async () => {
    const r = await t.call("get_current_weather", {});
    assert.equal(r.data.station_count, 3);
    assert.deepEqual(r.data.warmest, { station: "Paphos Airport", temperature_c: 19 });
    assert.deepEqual(r.data.coldest, { station: "Troodos", temperature_c: -1.5 });
    assert.deepEqual(r.data.raining_now, ["Paphos Airport"]);
  });

  it("lists known places for an unknown one", async () => {
    const r = await t.call("get_current_weather", { place: "Atlantis" });
    assert.equal(r.isError, true);
    assert.match(r.data.error, /Ayia Napa/);
  });

  it("has working geometry helpers", () => {
    assert.equal(compass(0), "N");
    assert.equal(compass(225), "SW");
    assert.ok(Math.abs(distanceKm(34.7754, 32.4245, 34.6841, 33.0379) - 57) < 3);
  });
});

describe("get_sales_to_foreigners", () => {
  it("sums EU and non-EU buyers for a district and year, from both month formats", async () => {
    const r = await t.call("get_sales_to_foreigners", { district: "Limassol", from: "2026", group_by: "year" });
    assert.equal(r.isError, false);
    assert.equal(r.data.latest_month_published, "2026-09");
    assert.deepEqual(r.data.rows, [
      {
        period: "2026",
        district: "Limassol",
        months_with_data: 9,
        sales_total: 1224,
        sales_eu_buyers: 162,
        sales_non_eu_buyers: 1062,
        sale_contracts_total: 1404,
        sale_contracts_eu_buyers: 252,
        sale_contracts_non_eu_buyers: 1152,
        buyers_in_sales: 1584,
      },
    ]);
  });

  it("defaults to the last 12 months by quarter for every district and skips the all-years file", async () => {
    const r = await t.call("get_sales_to_foreigners", {});
    assert.deepEqual(r.data.range, { from: "2025-10", to: "2026-09" });
    assert.equal(r.data.rows.length, 4 * 6);
    const q = r.data.rows.filter((x: any) => x.period === "2026-Q1");
    const total = q.find((x: any) => x.district === "All districts");
    const sum = q.filter((x: any) => x.district !== "All districts").reduce((s: number, x: any) => s + x.sales_total, 0);
    assert.equal(total.sales_total, sum);
    assert.ok(!t.source.requested.some((u) => u.includes("foreign-all")));
  });

  it("classifies the four published measures", () => {
    assert.equal(foreignMeasure("ΑΡΙΘΜΟΣ ΑΚΙΝΗTΩΝ ΠΟΥ ΕΧΟΥΝ ΜΕΤΑΒΙΒΑΣΘΕΙ (ΠΩΛΗΣΕΙΣ)"), "sales");
    assert.equal(foreignMeasure("ΑΡΙΘΜΟΣ ΑΚΙΝΗTΩΝ ΓΙΑ ΤΑ ΟΠΟΙΑ ΕΧΟΥΝ ΚΑΤΑΤΕΘΕΙ ΠΩΛΗΤΗΡΙΑ ΕΓΓΡΑΦΑ"), "sale_contracts");
    assert.equal(foreignMeasure("ΑΡΙΘΜΟΣ ΑΓΟΡΑΣΤΩΝ - ΜΕΤΑΒΙΒΑΣΕΙΣ (ΠΩΛΗΣΕΙΣ)"), "buyers_sales");
    assert.equal(foreignMeasure("ΑΡΙΘΜΟΣ ΑΓΟΡΑΣΤΩΝ - ΚΑΤΑΘΕΣΗ ΠΩΛΗΤΗΡΙΟΥ ΕΓΓΡΑΦΟΥ"), "buyers_sale_contracts");
    assert.equal(parseMonth("1/2026"), "2026-01");
    assert.equal(parseMonth("01/01/2025"), "2025-01");
  });
});

describe("get_mortgages", () => {
  it("returns counts, amounts and averages by district", async () => {
    const y = await t.call("get_mortgages", { district: "Lemesos", from: "2025", to: "2025", group_by: "year" });
    assert.deepEqual(y.data.rows, [
      { period: "2025", district: "Limassol", months_with_data: 12, mortgages: 3678, amount_eur: 735_600_000, avg_amount_eur: 200000 },
    ]);
    const q = await t.call("get_mortgages", { district: "Nicosia", from: "2026-07", to: "2026-09" });
    assert.equal(q.data.rows[0].period, "2026-Q3");
    assert.equal(q.data.rows[0].mortgages, 407 + 408 + 409);
    const all = await t.call("get_mortgages", {});
    assert.equal(all.data.rows.filter((x: any) => x.district === "All districts").length, 4);
  });
});

describe("search_public_contracts summary_by", () => {
  it("ranks buyers and suppliers by total value", async () => {
    const r = await t.call("search_public_contracts", { summary_by: "buyer" });
    assert.deepEqual(r.data.top_buyers_by_value, [
      { name: "Δήμος Παραδείγματος", awards: 2, value_eur: 650000 },
      { name: "Υπουργείο Δοκιμών", awards: 2, value_eur: 27500 },
    ]);
    const s = await t.call("search_public_contracts", { summary_by: "supplier", cpv: "4523" });
    assert.deepEqual(s.data.top_suppliers_by_value.map((x: any) => x.name), ["ROAD SAMPLE LTD", "ASPHALT DEMO LIMITED"]);
  });

  it("treats a full CPV code with trailing zeros as its whole family", async () => {
    // fixture awards carry 45233252 and 45233141; 45230000 is their family, 45233100 only matches the second
    const family = await t.call("search_public_contracts", { cpv: "45230000" });
    assert.equal(family.data.matched_awards, 2);
    const exact = await t.call("search_public_contracts", { cpv: "45233252" });
    assert.equal(exact.data.matched_awards, 2);
    const none = await t.call("search_public_contracts", { cpv: "45234000" });
    assert.equal(none.data.matched_awards, 0);
  });
});

describe("what_can_you_answer", () => {
  it("lists topics with existing tools, freshness and examples", async () => {
    const r = await t.call("what_can_you_answer");
    const { tools } = await t.client.listTools();
    const names = new Set(tools.map((x) => x.name));
    assert.ok(r.data.topics.length >= 6);
    for (const topic of r.data.topics) {
      assert.ok(topic.example_questions.length >= 1, topic.topic);
      for (const tool of topic.tools) assert.ok(names.has(tool), `${topic.topic} names unknown tool ${tool}`);
    }
    const companies = r.data.topics.find((x: any) => x.topic.startsWith("Companies"));
    assert.equal(companies.dataset_last_updated, "2026-12-02");
    assert.match(r.data.privacy, /no search by a person's name/);
    // every tool is reachable from the guide
    const listed = new Set(r.data.topics.flatMap((x: any) => x.tools));
    for (const n of names) if (n !== "what_can_you_answer") assert.ok(listed.has(n), `${n} missing from the guide`);
  });
});

describe("Streamable HTTP transport", () => {
  it("serves MCP on /mcp, health on /health, and refuses foreign Host headers", async () => {
    const source = new FakeSource();
    const server = await startHttpServer({ source, catalog: new Catalog(source) }, { port: 0 });
    const { port } = server.address() as AddressInfo;
    try {
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(((await health.json()) as { ok: boolean }).ok, true);

      const client = new Client({ name: "http-test", version: "0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
      const { tools } = await client.listTools();
      assert.equal(tools.length, 16);
      const res = await client.callTool({ name: "get_current_weather", arguments: { place: "Troodos" } });
      assert.match((res.content as { text: string }[])[0].text, /TROODOS/);
      // MCP Apps panels are served over HTTP too (the hosted connector case)
      const panel = await client.readResource({ uri: "ui://cyprus-open-data/district-map.html" });
      assert.equal((panel.contents[0] as { mimeType: string }).mimeType, "text/html;profile=mcp-app");
      const companyTool = tools.find((x) => x.name === "get_company");
      assert.equal((companyTool?._meta as any)?.ui?.resourceUri, "ui://cyprus-open-data/company-card.html");
      await client.close();

      const status = await new Promise<number>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: "/health", headers: { host: "evil.example" } }, (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      });
      assert.equal(status, 403);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
