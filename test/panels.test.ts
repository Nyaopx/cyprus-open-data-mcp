import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PANELS, TOOL_PANELS, UI_MIME_TYPE } from "../src/ui.js";
import { makeClient } from "./helpers.js";

let t: Awaited<ReturnType<typeof makeClient>>;
before(async () => {
  t = await makeClient();
});
after(async () => {
  await t.close();
});

const PANEL_CALLS: Record<string, Record<string, unknown>> = {
  get_company: { registration_number: "HE 1001" },
  search_public_contracts: { summary_by: "buyer" },
  query_statistics: { table: "Price Indices/Consumer Price Index/0410070" },
  get_tourist_arrivals: { country: "UK" },
  get_property_sales: {},
  get_sales_to_foreigners: {},
  get_mortgages: {},
};

describe("MCP Apps panels", () => {
  it("lists four ui:// resources with the MCP Apps MIME type", async () => {
    const { resources } = await t.client.listResources();
    const ui = resources.filter((r) => r.uri.startsWith("ui://"));
    assert.deepEqual(ui.map((r) => r.uri).sort(), Object.values(PANELS).map((p) => p.uri).sort());
    for (const r of ui) assert.equal(r.mimeType, UI_MIME_TYPE);
  });

  it("serves self-contained HTML under 150 KB that declares no external domains", async () => {
    for (const p of Object.values(PANELS)) {
      const res = await t.client.readResource({ uri: p.uri });
      const c = res.contents[0] as { uri: string; mimeType: string; text: string; _meta?: any };
      assert.equal(c.mimeType, "text/html;profile=mcp-app");
      assert.match(c.text, /^<!DOCTYPE html>/);
      const kb = Buffer.byteLength(c.text) / 1024;
      assert.ok(kb < 150, `${p.key} is ${kb.toFixed(0)} KB`);
      const csp = c._meta?.ui?.csp;
      assert.deepEqual(csp, { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] });
      assert.equal(c._meta?.ui?.prefersBorder, true);
      // no network APIs and no external references in the panel code
      for (const bad of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /EventSource/, /\bimport\s*\(/, /<link\b/i, /\bsrc\s*=\s*["']https?:/i, /@import/]) {
        assert.doesNotMatch(c.text, bad, `${p.key} contains ${bad}`);
      }
      const urls = (c.text.match(/https?:\/\/[^\s"'`)<]+/g) ?? []).filter((u) => u !== "http://www.w3.org/2000/svg");
      assert.deepEqual(urls, [], `${p.key} references ${urls.join(", ")}`);
      // its own CSP blocks every network request even if a host is lax
      assert.match(c.text, /connect-src 'none'/);
      // speaks the 2026-01-26 protocol
      assert.match(c.text, /"ui\/initialize"/);
      assert.match(c.text, /2026-01-26/);
    }
  });

  it("links exactly the panel tools to their panels, with the standard and legacy keys", async () => {
    const { tools } = await t.client.listTools();
    const uris = new Set(Object.values(PANELS).map((p) => p.uri));
    for (const tool of tools) {
      const meta = tool._meta as any;
      const expected = TOOL_PANELS[tool.name];
      if (expected) {
        assert.equal(meta?.ui?.resourceUri, expected.uri, tool.name);
        assert.equal(meta?.["ui/resourceUri"], expected.uri, tool.name);
        assert.ok(uris.has(meta.ui.resourceUri));
        // visibility left at the default: callable by the model and by the panel
        assert.equal(meta.ui.visibility, undefined);
      } else {
        assert.equal(meta?.ui, undefined, `${tool.name} should have no panel`);
      }
    }
    assert.equal(Object.keys(TOOL_PANELS).length, 7);
  });

  for (const [tool, args] of Object.entries(PANEL_CALLS)) {
    it(`${tool} returns the panel data and the same text fallback`, async () => {
      const res = await t.client.callTool({ name: tool, arguments: args });
      assert.ok(!res.isError, JSON.stringify(res.content));
      const text = (res.content as { type: string; text: string }[])[0];
      assert.equal(text.type, "text");
      const parsed = JSON.parse(text.text);
      assert.deepEqual(res.structuredContent, parsed);
      assert.ok(parsed.source, "every panel result carries a source block");
    });
  }

  it("keeps errors as plain text without structured content", async () => {
    const res = await t.client.callTool({ name: "get_property_sales", arguments: { district: "Kyrenia" } });
    assert.equal(res.isError, true);
    assert.equal(res.structuredContent, undefined);
  });

  it("does not add structured content to tools without a panel", async () => {
    const res = await t.client.callTool({ name: "get_current_weather", arguments: { place: "Paphos" } });
    assert.equal(res.structuredContent, undefined);
  });
});
