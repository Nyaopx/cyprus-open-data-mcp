/// <reference lib="dom" />
/**
 * Render the HTTP front page (GET /) in headless Chromium at phone, tablet and
 * desktop widths, light and dark, and save docs/screenshots/front-*.png.
 * Fails on horizontal scrolling, any request that leaves the server, or a
 * console error.
 *
 *   npm run build && node dist/scripts/render-front.js
 */
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { Catalog } from "../src/catalog.js";
import { startHttpServer } from "../src/http-server.js";
import { FakeSource } from "../test/helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "..", "docs", "screenshots");
const WIDTHS = [360, 390, 430, 768, 1280];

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
  for (const p of ["/usr/bin/chromium", "/usr/bin/google-chrome"]) if (existsSync(p)) return p;
  throw new Error("No Chromium found; set CHROMIUM_PATH.");
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  // show a neutral address in the screenshots instead of the local test port
  process.env.CYPRUS_OPEN_DATA_PUBLIC_URL = "https://your-server.example/mcp";
  const source = new FakeSource();
  const server = await startHttpServer({ source, catalog: new Catalog(source) }, { port: 0, rateLimitPerMinute: 10_000 });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const browser = await chromium.launch({ executablePath: findChromium() });
  const problems: string[] = [];
  try {
    for (const scheme of ["light", "dark"] as const) {
      for (const width of WIDTHS) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: scheme });
        const tag = `${scheme} ${width}`;
        page.on("console", (m) => {
          if (m.type() === "error") problems.push(`${tag}: console error ${m.text()}`);
        });
        page.on("pageerror", (e) => problems.push(`${tag}: ${e.message}`));
        page.on("request", (r) => {
          if (!r.url().startsWith(origin) && !r.url().startsWith("data:")) problems.push(`${tag}: external request ${r.url()}`);
        });
        const res = await page.goto(origin + "/", { waitUntil: "networkidle" });
        if (res?.status() !== 200) problems.push(`${tag}: status ${res?.status()}`);
        await page.evaluate(() => document.fonts.ready);
        const fonts = await page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family));
        if (!fonts.some((f) => f.includes("Bricolage")) || !fonts.some((f) => f.includes("Inter"))) problems.push(`${tag}: web fonts not loaded (${fonts.join(", ")})`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (overflow > 0) problems.push(`${tag}: horizontal scroll of ${overflow}px`);
        const sizes = await page.evaluate(() => {
          const h1 = parseFloat(getComputedStyle(document.querySelector("h1")!).fontSize);
          const h2 = parseFloat(getComputedStyle(document.querySelector("h2")!).fontSize);
          return { h1, h2 };
        });
        if (sizes.h1 < sizes.h2 * 1.15) problems.push(`${tag}: hero ${sizes.h1}px is less than 1.15x h2 ${sizes.h2}px`);
        const visibleLists = await page.evaluate(() => [...document.querySelectorAll("ol")].filter((o) => o.offsetParent !== null).length);
        if (visibleLists !== 1) problems.push(`${tag}: ${visibleLists} numbered lists visible`);
        const cookies = await page.context().cookies();
        const storage = await page.evaluate(() => localStorage.length + sessionStorage.length);
        if (cookies.length || storage) problems.push(`${tag}: cookies or storage set`);
        const file = join(OUT, `front-${scheme}-${width}.png`);
        await page.screenshot({ path: file, fullPage: true });
        console.log(`saved ${file} (h1 ${sizes.h1}px, h2 ${sizes.h2}px)`);
        await page.close();
      }
    }
    // the page a browser gets at the connector address
    for (const scheme of ["light", "dark"] as const) {
      for (const width of [390, 1280]) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: scheme });
        const tag = `connector ${scheme} ${width}`;
        page.on("console", (m) => {
          if (m.type() === "error") problems.push(`${tag}: console error ${m.text()}`);
        });
        page.on("pageerror", (e) => problems.push(`${tag}: ${e.message}`));
        page.on("request", (r) => {
          if (!r.url().startsWith(origin) && !r.url().startsWith("data:")) problems.push(`${tag}: external request ${r.url()}`);
        });
        const res = await page.goto(origin + "/mcp", { waitUntil: "networkidle" });
        if (res?.status() !== 200) problems.push(`${tag}: status ${res?.status()}`);
        await page.evaluate(() => document.fonts.ready);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (overflow > 0) problems.push(`${tag}: horizontal scroll of ${overflow}px`);
        // checked from outside the page: the page's own CSP blocks fetch, as intended
        const icon = (await page.request.get(origin + "/favicon.ico")).status();
        if (icon !== 200) problems.push(`${tag}: favicon ${icon}`);
        const file = join(OUT, `connector-${scheme}-${width}.png`);
        await page.screenshot({ path: file, fullPage: true });
        console.log(`saved ${file}`);
        await page.close();
      }
    }
    // the tab switch shows one list at a time
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(origin + "/");
    await page.click("#t-chatgpt");
    const shown = await page.evaluate(() => [...document.querySelectorAll('[role="tabpanel"]')].filter((p) => !(p as HTMLElement).hidden).map((p) => p.id));
    if (shown.join() !== "p-chatgpt") problems.push(`tabs: showing ${shown.join()}`);
    await page.close();
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("front page: no horizontal scroll, no external requests, no console errors, fonts loaded, no cookies or storage");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
