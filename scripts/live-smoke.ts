/**
 * Opt-in live smoke test: starts the built server over stdio, like an MCP
 * client would, and calls every tool once against the real portal.
 *
 *   npm run smoke
 *
 * Uses the normal cache folder (or CYPRUS_OPEN_DATA_CACHE). The first run
 * downloads the company register, about 240 MB.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, "..", "src", "index.js");

type Check = { tool: string; args: Record<string, unknown>; expect: (r: any) => string | undefined };

const checks: Check[] = [
  {
    tool: "search_datasets",
    args: { query: "tourist arrivals", limit: 3 },
    expect: (r) => (r.datasets?.length ? undefined : "no datasets"),
  },
  {
    tool: "get_dataset",
    args: { id: "340dbc18-9d24-4156-857a-607617412b83" },
    expect: (r) => (r.resources?.length >= 3 ? undefined : "expected 3 register resources"),
  },
  {
    tool: "list_publishers",
    args: { min_datasets: 20 },
    expect: (r) => (r.list?.length ? undefined : "no publishers"),
  },
  {
    tool: "read_resource",
    args: { resource: "b2f430f2-bb83-41d6-a71e-fadb1fbdb460", limit: 2 },
    expect: (r) => (r.rows?.length === 2 ? undefined : "expected 2 rows"),
  },
  {
    tool: "search_companies",
    args: { query: "bank of cyprus", limit: 3 },
    expect: (r) => (r.status === "loading" ? "register still loading" : r.results?.length ? undefined : "no companies"),
  },
  {
    tool: "get_company",
    args: { registration_number: "HE 165" },
    expect: (r) => (r.status === "loading" ? "register still loading" : r.name ? undefined : "no company"),
  },
  {
    tool: "get_property_sales",
    args: { district: "Limassol", group_by: "quarter" },
    expect: (r) => (r.rows?.length ? undefined : "no rows"),
  },
  {
    tool: "search_public_contracts",
    args: { sort: "value", limit: 3 },
    expect: (r) => (r.awards?.length ? undefined : "no awards"),
  },
  {
    tool: "get_tourist_arrivals",
    args: { country: "United Kingdom" },
    expect: (r) => (r.rows?.length ? undefined : "no rows"),
  },
  {
    tool: "search_statistics",
    args: { query: "consumer price index monthly", limit: 3 },
    expect: (r) => (r.tables?.length ? undefined : "no tables"),
  },
  {
    tool: "describe_statistics_table",
    args: { table: "Price Indices/Consumer Price Index/0410070" },
    expect: (r) => (r.variables?.some((v: any) => v.time) ? undefined : "no time variable"),
  },
  {
    tool: "query_statistics",
    args: { table: "Price Indices/Consumer Price Index/0410070", filters: { MONTH: "last:2", INDICATOR: "% change - same month of previous year" } },
    expect: (r) => (r.rows?.some((x: any) => typeof x.value === "number") ? undefined : "no numbers"),
  },
  {
    tool: "get_current_weather",
    args: { place: "Paphos" },
    expect: (r) => (typeof r.stations?.[0]?.temperature_c === "number" ? undefined : "no temperature"),
  },
  {
    tool: "get_sales_to_foreigners",
    args: { district: "Limassol", group_by: "year" },
    expect: (r) => (r.rows?.length ? undefined : "no rows"),
  },
  {
    tool: "get_mortgages",
    args: { group_by: "year" },
    expect: (r) => (r.rows?.length ? undefined : "no rows"),
  },
  {
    tool: "what_can_you_answer",
    args: {},
    expect: (r) => (r.topics?.length >= 6 ? undefined : "no topics"),
  },
];

async function main() {
  const transport = new StdioClientTransport({ command: process.execPath, args: [serverPath], stderr: "inherit" });
  const client = new Client({ name: "live-smoke", version: "0" });
  await client.connect(transport);
  const tools = await client.listTools();
  console.log(`tools: ${tools.tools.map((t) => t.name).join(", ")}`);
  let failed = 0;
  for (const c of checks) {
    const t0 = Date.now();
    let problem: string | undefined;
    let preview = "";
    try {
      const res = await client.callTool({ name: c.tool, arguments: c.args }, undefined, { timeout: 600_000 });
      const text = (res.content as { text: string }[])[0]?.text ?? "";
      preview = text.slice(0, 300);
      const parsed = JSON.parse(text);
      problem = res.isError ? `error: ${parsed.error}` : c.expect(parsed);
    } catch (err) {
      problem = (err as Error).message;
    }
    const ms = Date.now() - t0;
    if (problem) failed++;
    console.log(`${problem ? "FAIL" : "ok  "} ${c.tool} (${ms} ms)${problem ? `: ${problem}` : ""}`);
    if (process.env.VERBOSE) console.log(`     ${preview}`);
  }
  await client.close();
  if (failed) {
    console.log(`${failed} of ${checks.length} live checks failed`);
    process.exit(1);
  }
  console.log(`all ${checks.length} live checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
