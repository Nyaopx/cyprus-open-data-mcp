/**
 * Call one tool from the command line, through the real stdio server.
 *
 *   node dist/scripts/call-tool.js search_companies '{"query":"bank of cyprus"}'
 *
 * Handy when adding a dataset tool or checking an answer by hand.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

async function main() {
  const [tool, json] = process.argv.slice(2);
  if (!tool) {
    console.error("usage: node dist/scripts/call-tool.js <tool> '<json arguments>'");
    process.exit(2);
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(here, "..", "src", "index.js")] });
  const client = new Client({ name: "call-tool", version: "0" });
  await client.connect(transport);
  const res = await client.callTool({ name: tool, arguments: json ? JSON.parse(json) : {} }, undefined, { timeout: 600_000 });
  const text = (res.content as { text: string }[])[0]?.text ?? "";
  try {
    console.log(JSON.stringify(JSON.parse(text), null, 2));
  } catch {
    console.log(text);
  }
  await client.close();
  if (res.isError) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
