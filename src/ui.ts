import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * MCP Apps panels (spec 2026-01-26, extension io.modelcontextprotocol/ui).
 * Each panel is one self-contained HTML document served as a ui:// resource;
 * tools point at it with _meta.ui.resourceUri. Hosts without MCP Apps support
 * ignore the metadata and use the text result, which is unchanged.
 */
export const UI_MIME_TYPE = "text/html;profile=mcp-app";

export interface Panel {
  key: string;
  uri: string;
  title: string;
  description: string;
  scripts: string[];
}

export const PANELS: Record<"company" | "contracts" | "chart" | "map", Panel> = {
  company: {
    key: "company",
    uri: "ui://cyprus-open-data/company-card.html",
    title: "Company card",
    description: "One company from the Cyprus register: status, registration, registered office, officers, and public contracts won.",
    scripts: ["company.js"],
  },
  contracts: {
    key: "contracts",
    uri: "ui://cyprus-open-data/contracts-table.html",
    title: "Public contracts table",
    description: "Awarded public contracts with sorting, filtering, totals and paging.",
    scripts: ["contracts.js"],
  },
  chart: {
    key: "chart",
    uri: "ui://cyprus-open-data/statistics-chart.html",
    title: "Statistics chart",
    description: "Line or bar chart of CYSTAT figures or tourist arrivals, with a period switch and a table view.",
    scripts: ["chart.js"],
  },
  map: {
    key: "map",
    uri: "ui://cyprus-open-data/district-map.html",
    title: "District map",
    description: "Map of the six Cyprus districts shaded by Land Registry figures, with a trend chart per district.",
    scripts: ["district-shapes.js", "map.js"],
  },
};

/** Which tool renders with which panel. */
export const TOOL_PANELS: Record<string, Panel> = {
  get_company: PANELS.company,
  search_public_contracts: PANELS.contracts,
  query_statistics: PANELS.chart,
  get_tourist_arrivals: PANELS.chart,
  get_property_sales: PANELS.map,
  get_sales_to_foreigners: PANELS.map,
  get_mortgages: PANELS.map,
};

/** No external origins at all: the panels only talk to the host. */
export const PANEL_UI_META = {
  csp: { connectDomains: [] as string[], resourceDomains: [] as string[], frameDomains: [] as string[], baseUriDomains: [] as string[] },
  prefersBorder: true,
};

/** _meta for a tool definition: the standard key plus the deprecated flat key older hosts read. */
export function toolUiMeta(tool: string): Record<string, unknown> | undefined {
  const p = TOOL_PANELS[tool];
  return p ? { ui: { resourceUri: p.uri }, "ui/resourceUri": p.uri } : undefined;
}

function panelsDir(): string {
  // compiled to dist/src/ui.js; panel sources ship in <package>/panels
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "panels");
}

const cache = new Map<string, string>();
function asset(name: string): string {
  let s = cache.get(name);
  if (s === undefined) {
    s = readFileSync(join(panelsDir(), name), "utf8");
    cache.set(name, s);
  }
  return s;
}

/** The panel's own CSP, on top of whatever the host enforces: nothing may load from anywhere. */
const PANEL_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

export function panelHtml(p: Panel): string {
  const js = [asset("common.js"), ...p.scripts.map(asset)].join("\n;\n").replace(/<\/script/gi, "<\\/script");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${PANEL_CSP}">
<title>${p.title}</title>
<style>${asset("panel.css")}</style>
</head>
<body>
<div id="app"></div>
<script>${js}</script>
</body>
</html>`;
}
