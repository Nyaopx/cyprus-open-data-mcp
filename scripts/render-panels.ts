/// <reference lib="dom" />
/**
 * Render every MCP Apps panel in headless Chromium, the way a host does:
 * the panel HTML from resources/read goes into a sandboxed iframe, and a small
 * host page answers the panel's postMessage JSON-RPC (ui/initialize, tool
 * input and result, tools/call proxied to the server, size changes).
 *
 * Uses the test fixtures (made-up companies and people), never the network.
 * Saves screenshots to docs/screenshots/ in light and dark at 400 and 800 px,
 * and fails if a panel makes any network request or logs a console error.
 *
 *   npm run build && node dist/scripts/render-panels.js
 *
 * Needs a Chromium: set CHROMIUM_PATH, or have Playwright's or the system's installed.
 */
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { makeClient } from "../test/helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "..", "docs", "screenshots");

function findChromium(): string {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const pw = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(pw)) {
    for (const d of readdirSync(pw).filter((x) => /^chromium(_headless_shell)?-\d+$/.test(x)).sort().reverse()) {
      for (const p of ["chrome-linux64/chrome", "chrome-linux/chrome", "chrome-linux-arm64/chrome", "chrome-headless-shell-linux64/chrome-headless-shell", "chrome-headless-shell-linux-arm64/chrome-headless-shell"]) {
        if (existsSync(join(pw, d, p))) return join(pw, d, p);
      }
    }
  }
  for (const p of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) if (existsSync(p)) return p;
  throw new Error("No Chromium found; set CHROMIUM_PATH.");
}

/** Host theme variables in the shape the spec describes (light-dark() values). */
const HOST_VARIABLES = {
  "--color-background-primary": "light-dark(#ffffff, #1f1f1e)",
  "--color-background-secondary": "light-dark(#f5f5f3, #262624)",
  "--color-background-tertiary": "light-dark(#ecebe8, #30302e)",
  "--color-text-primary": "light-dark(#1f1f1e, #f0efea)",
  "--color-text-secondary": "light-dark(#5e5d59, #a6a39a)",
  "--color-border-primary": "light-dark(rgba(31,31,30,0.15), rgba(240,239,234,0.15))",
  "--color-border-secondary": "light-dark(rgba(31,31,30,0.08), rgba(240,239,234,0.08))",
  "--font-sans": "system-ui, -apple-system, 'Segoe UI', sans-serif",
  "--border-radius-md": "8px",
};

const HOST_PAGE = `<!DOCTYPE html><html><head><style>
  html, body { margin: 0; padding: 0; }
  body { padding: 12px; }
  iframe { border: 1px solid #8884; border-radius: 10px; width: 100%; height: 120px; display: block; }
</style></head><body><iframe id="view" sandbox="allow-scripts"></iframe></body></html>`;

type Case = { panel: string; tool: string; args: Record<string, unknown> };
const CASES: Case[] = [
  { panel: "company-card", tool: "get_company", args: { registration_number: "HE 1001" } },
  { panel: "contracts-table", tool: "search_public_contracts", args: { awarded_from: "2025", summary_by: "buyer", limit: 3 } },
  { panel: "statistics-chart", tool: "query_statistics", args: { table: "Price Indices/Consumer Price Index/0410070", filters: { MONTH: "*", COICOP18: ["General", "Food"] } } },
  { panel: "tourism-chart", tool: "get_tourist_arrivals", args: { country: "United Kingdom", from: "2025" } },
  { panel: "district-map", tool: "get_property_sales", args: { from: "2025-01", group_by: "quarter" } },
];

async function main() {
  mkdirSync(OUT, { recursive: true });
  const t = await makeClient();
  const { tools } = await t.client.listTools();
  const browser = await chromium.launch({ executablePath: findChromium() });
  const problems: string[] = [];
  try {
    for (const c of CASES) {
      const tool = tools.find((x) => x.name === c.tool)!;
      const uri = (tool._meta as any)?.ui?.resourceUri as string;
      const resource = await t.client.readResource({ uri });
      const html = (resource.contents[0] as { text: string }).text;
      const result = await t.client.callTool({ name: c.tool, arguments: c.args });
      for (const theme of ["light", "dark"] as const) {
        for (const width of [400, 800]) {
          const page = await browser.newPage({ viewport: { width: width + 24, height: 900 }, colorScheme: theme });
          page.on("console", (m) => {
            if (m.type() === "error") problems.push(`${c.panel} ${theme} ${width}: console error ${m.text()}`);
          });
          page.on("pageerror", (e) => problems.push(`${c.panel} ${theme} ${width}: ${e.message}`));
          page.on("request", (r) => {
            if (!/^(data|about|blob):/.test(r.url())) problems.push(`${c.panel}: network request to ${r.url()}`);
          });
          await page.exposeFunction("__callTool", async (name: string, args: Record<string, unknown>) => t.client.callTool({ name, arguments: args }));
          await page.setContent(HOST_PAGE);
          await page.evaluate(
            ({ html, result, args, theme, vars, width, toolDef }) => {
              const frame = document.getElementById("view") as HTMLIFrameElement;
              const w = window as any;
              w.__sizeChanges = 0;
              const reply = (id: number, body: object) => frame.contentWindow!.postMessage({ jsonrpc: "2.0", id, ...body }, "*");
              const send = (method: string, params: object) => frame.contentWindow!.postMessage({ jsonrpc: "2.0", method, params }, "*");
              window.addEventListener("message", async (e) => {
                if (e.source !== frame.contentWindow) return;
                const m = e.data;
                if (m.method === "ui/initialize") {
                  reply(m.id, {
                    result: {
                      protocolVersion: "2026-01-26",
                      hostInfo: { name: "render-panels", version: "1" },
                      hostCapabilities: { serverTools: {}, openLinks: {} },
                      hostContext: { theme, styles: { variables: vars }, displayMode: "inline", availableDisplayModes: ["inline"], containerDimensions: { width, maxHeight: 4000 }, locale: "en-GB", toolInfo: { tool: toolDef } },
                    },
                  });
                } else if (m.method === "ui/notifications/initialized") {
                  send("ui/notifications/tool-input", { arguments: args });
                  send("ui/notifications/tool-result", result);
                } else if (m.method === "tools/call") {
                  const r = await w.__callTool(m.params.name, m.params.arguments);
                  reply(m.id, { result: r });
                } else if (m.method === "ui/notifications/size-changed") {
                  w.__sizeChanges++;
                  frame.style.height = m.params.height + "px";
                } else if (m.method === "ui/open-link") {
                  reply(m.id, { result: {} });
                } else if (m.id !== undefined) {
                  reply(m.id, { error: { code: -32601, message: "not supported here" } });
                }
              });
              frame.srcdoc = html;
            },
            { html, result, args: c.args, theme, vars: HOST_VARIABLES, width, toolDef: tool },
          );
          await page.waitForFunction(() => (window as any).__sizeChanges > 0, null, { timeout: 10_000 });
          await page.waitForTimeout(700); // let tool calls from the panel finish and sizes settle
          const frame = page.locator("#view");
          const file = join(OUT, `${c.panel}-${theme}-${width}.png`);
          await frame.screenshot({ path: file });
          const h = await frame.evaluate((f: HTMLIFrameElement) => f.clientHeight);
          if (h < 150) problems.push(`${c.panel} ${theme} ${width}: panel only ${h}px tall`);
          console.log(`saved ${file} (${h}px tall)`);
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
    await t.close();
  }
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("all panels rendered with no network requests and no console errors");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
