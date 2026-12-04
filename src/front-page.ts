import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "./meta.js";

export const REPO_URL = "https://github.com/Nyaopx/cyprus-open-data-mcp";
export const MAKER_URL = "https://maxiftw.com";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Only plain host names and ports, so a forged Host header cannot inject markup. */
export function safeHost(host: string | undefined): string | undefined {
  const h = (host ?? "").trim().toLowerCase();
  return /^[a-z0-9.-]+(:\d{1,5})?$/.test(h) || /^\[[0-9a-f:]+\](:\d{1,5})?$/.test(h) ? h : undefined;
}

/**
 * The MCP URL to show on the page: CYPRUS_OPEN_DATA_PUBLIC_URL if set, otherwise
 * built from the request (Cloudflare and proxies tell us the original scheme).
 */
export function publicMcpUrl(headers: Record<string, string | string[] | undefined>): string {
  const fixed = process.env.CYPRUS_OPEN_DATA_PUBLIC_URL;
  if (fixed && /^https?:\/\/[a-z0-9.:[\]-]+(\/[\w./-]*)?$/i.test(fixed)) return fixed.replace(/\/+$/, "");
  const host = safeHost(String(headers["x-forwarded-host"] ?? headers.host ?? "")) ?? "localhost";
  const forwarded = String(headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
  const cfVisitor = String(headers["cf-visitor"] ?? "");
  const scheme = forwarded === "https" || /"scheme":"https"/.test(cfVisitor) ? "https" : "http";
  return `${scheme}://${host}/mcp`;
}

/**
 * Content Security Policy for the page: fonts and images only from this server,
 * the inline style and the small tab and copy script; nothing from anywhere else.
 */
export const FRONT_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/* ---------- static assets (fonts and the panel preview) ---------- */

const ASSET_TYPES: Record<string, string> = {
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

/** Well-known root paths browsers and link previews ask for, served from the same fixed list. */
const ROOT_ALIASES: Record<string, string> = {
  "/favicon.ico": "/assets/img/favicon.ico",
  "/apple-touch-icon.png": "/assets/img/apple-touch-icon.png",
  "/apple-touch-icon-precomposed.png": "/assets/img/apple-touch-icon.png",
};
export function isRootAsset(pathname: string): boolean {
  return pathname in ROOT_ALIASES;
}

/** Files under assets/ that may be served, by URL path. Built once; nothing else is reachable. */
let assetIndex: Map<string, { file: string; type: string }> | undefined;
export function assetFor(pathname: string): { body: Buffer; type: string } | undefined {
  if (!assetIndex) {
    assetIndex = new Map();
    for (const dir of ["fonts", "img"]) {
      let names: string[] = [];
      try {
        names = readdirSync(join(ROOT, "assets", dir));
      } catch {
        continue;
      }
      for (const n of names) {
        const ext = n.slice(n.lastIndexOf("."));
        if (ASSET_TYPES[ext] && /^[\w.-]+$/.test(n)) assetIndex.set(`/assets/${dir}/${n}`, { file: join(ROOT, "assets", dir, n), type: ASSET_TYPES[ext] });
      }
    }
  }
  const a = assetIndex.get(ROOT_ALIASES[pathname] ?? pathname);
  return a ? { body: readFileSync(a.file), type: a.type } : undefined;
}

/* ---------- the Cyprus line drawing ---------- */

/** Five towns at their real positions (WGS84), with a label placement that keeps text off the coastline. */
const TOWNS: { name: string; lat: number; lon: number; dx: number; dy: number; anchor: "start" | "middle" | "end" }[] = [
  { name: "Nicosia", lat: 35.1725, lon: 33.365, dx: 12, dy: 5, anchor: "start" },
  { name: "Limassol", lat: 34.6786, lon: 33.0413, dx: 16, dy: 22, anchor: "start" },
  { name: "Larnaca", lat: 34.9182, lon: 33.6201, dx: 16, dy: 28, anchor: "start" },
  { name: "Paphos", lat: 34.7754, lon: 32.4245, dx: -4, dy: 44, anchor: "middle" },
  { name: "Ayia Napa", lat: 34.9823, lon: 34.0001, dx: 10, dy: 26, anchor: "start" },
];

let mapSvg: string | undefined;
function cyprusSvg(): string {
  if (mapSvg) return mapSvg;
  let paths = "";
  let w = 600;
  let h = 359;
  // same equirectangular projection the outline generator used (scripts/build-district-map.py)
  let proj = { k: 0.8191520443, minx: 26.4335699314, maxy: 35.7087057926, scale: 313.4369138771 };
  try {
    const src = readFileSync(join(ROOT, "panels", "district-shapes.js"), "utf8");
    w = Number(/MAP_WIDTH = (\d+)/.exec(src)?.[1] ?? w);
    h = Number(/MAP_HEIGHT = (\d+)/.exec(src)?.[1] ?? h);
    const pm = /MAP_PROJECTION = \{ k: ([\d.]+), minx: ([\d.]+), maxy: ([\d.]+), scale: ([\d.]+) \}/.exec(src);
    if (pm) proj = { k: Number(pm[1]), minx: Number(pm[2]), maxy: Number(pm[3]), scale: Number(pm[4]) };
    paths = [...src.matchAll(/d: "([^"]+)"/g)].map((m) => `<path d="${m[1]}"/>`).join("");
  } catch {
    // outline missing: the page still works without the drawing
  }
  const dots = TOWNS.map((t, i) => {
    const x = Math.round((t.lon * proj.k - proj.minx) * proj.scale * 10) / 10;
    const y = Math.round((proj.maxy - t.lat) * proj.scale * 10) / 10;
    return `<g class="pt" style="--d:${(i * 0.7).toFixed(1)}s"><circle class="halo" cx="${x}" cy="${y}" r="16"/><circle class="dot" cx="${x}" cy="${y}" r="5"/><text x="${x + t.dx}" y="${y + t.dy}" text-anchor="${t.anchor}">${t.name}</text></g>`;
  }).join("");
  mapSvg = `<svg class="cyprus" viewBox="-10 -10 ${w + 20} ${h + 20}" role="img" aria-label="Line drawing of Cyprus with its six districts and the towns of Nicosia, Limassol, Larnaca, Paphos and Ayia Napa"><g class="outline">${paths}</g>${dots}</svg>`;
  return mapSvg;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const ARROW = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h9M8.5 4 12.5 8l-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const OUT = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 11 11 5M6 5h5v5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const CSS = `
@font-face { font-family: "Inter"; font-style: normal; font-display: swap; font-weight: 100 900; src: url(/assets/fonts/inter-latin-wght-normal.woff2) format("woff2-variations"), url(/assets/fonts/inter-latin-wght-normal.woff2) format("woff2"); unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD; }
@font-face { font-family: "Inter"; font-style: normal; font-display: swap; font-weight: 100 900; src: url(/assets/fonts/inter-greek-wght-normal.woff2) format("woff2-variations"), url(/assets/fonts/inter-greek-wght-normal.woff2) format("woff2"); unicode-range: U+0370-0377,U+037A-037F,U+0384-038A,U+038C,U+038E-03A1,U+03A3-03FF; }
@font-face { font-family: "Bricolage Grotesque"; font-style: normal; font-display: swap; font-weight: 200 800; src: url(/assets/fonts/bricolage-grotesque-latin-wght-normal.woff2) format("woff2-variations"), url(/assets/fonts/bricolage-grotesque-latin-wght-normal.woff2) format("woff2"); unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD; }

:root {
  color-scheme: light dark;
  --paper: light-dark(#fbfbf6, #0c0c0f);
  --paper-2: light-dark(#f2f2ea, #141419);
  --surface: light-dark(#ffffff, #1c1c22);
  --ink: light-dark(#0b0b0c, #f4f4ee);
  --ink-2: light-dark(#3a3a40, #c6c6cf);
  --muted: light-dark(#6b6b73, #8b8b95);
  --line: light-dark(#e6e6dc, #2a2a31);
  --neon: #c6ff3a;
  --neon-2: #a8ee1f;
  --violet: #7a5cff;
  --blue: #2fa1ff;
  --coral: #ff6a4d;
  --display: "Bricolage Grotesque", "Inter", system-ui, sans-serif;
  --body: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 400 16px/1.6 var(--body); overflow-x: hidden; }
::selection { background: var(--neon); color: #0b0b0c; }
a { color: inherit; text-decoration-color: var(--neon-2); text-decoration-thickness: 2px; text-underline-offset: 3px; }
a:hover { text-decoration-color: currentColor; }
:focus-visible { outline: 2px solid var(--violet); outline-offset: 3px; border-radius: 6px; }
svg { display: block; }
.wrap { width: min(1120px, 100%); margin: 0 auto; padding: 0 20px; }
.display { font-family: var(--display); letter-spacing: -0.02em; line-height: 1.02; font-weight: 700; }
h2 { font-family: var(--display); letter-spacing: -0.02em; line-height: 1.05; font-weight: 700; font-size: clamp(1.6rem, 4.2vw, 2.6rem); margin: 0 0 14px; }
h3 { font-family: var(--display); letter-spacing: -0.01em; font-weight: 650; font-size: 1.15rem; margin: 0 0 6px; line-height: 1.2; }
p { margin: 0 0 12px; }
.muted { color: var(--muted); }
.eyebrow { display: inline-flex; align-items: center; gap: 8px; font-size: 0.82rem; font-weight: 600; letter-spacing: 0.02em; color: var(--ink-2); border: 1px solid var(--line); background: var(--surface); border-radius: 999px; padding: 5px 12px 5px 8px; }
.eyebrow i { width: 8px; height: 8px; border-radius: 50%; background: var(--neon); box-shadow: 0 0 0 3px color-mix(in srgb, var(--neon) 35%, transparent); }

/* top bar */
.top { display: flex; justify-content: space-between; align-items: center; padding-block: 18px; gap: 12px; }
.brand { font-family: var(--display); font-weight: 750; font-size: 1.05rem; letter-spacing: -0.01em; text-decoration: none; display: inline-flex; align-items: center; gap: 8px; }
.brand b { display: inline-block; width: 12px; height: 12px; border-radius: 4px; background: var(--neon); }
.top a.gh { font-size: 0.9rem; font-weight: 600; text-decoration: none; display: inline-flex; gap: 4px; align-items: center; }
.top a.gh svg { width: 14px; height: 14px; }

/* hero: paper with a faint grid and soft glows */
.hero { position: relative; isolation: isolate; overflow: hidden; padding: 28px 0 56px; }
.hero::before { content: ""; position: absolute; inset: 0; z-index: -2;
  background-image: linear-gradient(var(--line) 1px, transparent 1px), linear-gradient(90deg, var(--line) 1px, transparent 1px);
  background-size: 44px 44px; opacity: 0.55;
  mask-image: radial-gradient(ellipse 90% 80% at 50% 30%, #000 40%, transparent 85%); }
.hero::after { content: ""; position: absolute; z-index: -1; inset: -20% -10% auto auto; width: 70vw; height: 70vw; max-width: 760px; max-height: 760px;
  background: radial-gradient(circle at 35% 40%, color-mix(in srgb, var(--neon) 34%, transparent), transparent 58%), radial-gradient(circle at 70% 65%, color-mix(in srgb, var(--violet) 26%, transparent), transparent 60%);
  filter: blur(30px); }
.hero-grid { display: grid; grid-template-columns: 1fr; gap: 28px; align-items: center; }
.hero h1 { font-size: clamp(2.55rem, 10.5vw, 5.6rem); margin: 18px 0 18px; }
.hero h1 .l2 { display: inline; text-decoration-line: underline; text-decoration-color: var(--neon); text-decoration-thickness: 0.14em; text-underline-offset: 0.1em; text-decoration-skip-ink: none; }
.hero .lead { font-size: clamp(1.05rem, 2.6vw, 1.25rem); color: var(--ink-2); max-width: 36ch; }
.actions { display: flex; flex-wrap: wrap; gap: 12px 18px; align-items: center; margin: 22px 0 18px; }
.btn { display: inline-flex; align-items: center; gap: 12px; background: var(--ink); color: var(--paper); text-decoration: none; font-weight: 600; border-radius: 999px; padding: 7px 8px 7px 22px; }
.btn span.c { width: 34px; height: 34px; border-radius: 50%; background: var(--neon); color: #0b0b0c; display: grid; place-items: center; transition: transform .2s; }
.btn span.c svg { width: 16px; height: 16px; }
.btn:hover span.c { transform: translateX(3px); }
.see { font-weight: 600; text-decoration: none; display: inline-flex; align-items: center; gap: 4px; }
.see svg { width: 15px; height: 15px; }
.see:hover { text-decoration: underline; text-decoration-color: var(--neon-2); }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 0; margin: 0; list-style: none; }
.chips li { font-size: 0.86rem; font-weight: 550; border: 1px solid var(--line); background: color-mix(in srgb, var(--surface) 80%, transparent); border-radius: 999px; padding: 4px 12px; }
.chips li::before { content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--neon-2); margin-right: 8px; vertical-align: middle; }

.cyprus { width: 100%; height: auto; overflow: visible; }
.cyprus .outline path { fill: color-mix(in srgb, var(--surface) 55%, transparent); stroke: var(--ink-2); stroke-width: 1.1; stroke-linejoin: round; vector-effect: non-scaling-stroke; opacity: 0.85; }
.cyprus .dot { fill: var(--neon); stroke: var(--ink); stroke-width: 1.5; vector-effect: non-scaling-stroke; }
.cyprus .halo { fill: var(--neon); opacity: 0.28; transform-box: fill-box; transform-origin: center; }
.cyprus text { font: 600 15px var(--body); fill: var(--ink); paint-order: stroke; stroke: var(--paper); stroke-width: 4px; }
@media (prefers-reduced-motion: no-preference) {
  .cyprus .halo { animation: pulse 3.2s ease-in-out infinite; animation-delay: var(--d); }
  @keyframes pulse { 0%, 100% { transform: scale(0.6); opacity: 0.35; } 50% { transform: scale(1.35); opacity: 0.08; } }
}

/* add it: a surface card */
.add { padding: 8px 0 56px; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 28px; padding: clamp(20px, 4vw, 40px); box-shadow: 0 1px 0 var(--line), 0 24px 60px -32px color-mix(in srgb, var(--ink) 30%, transparent); }
.url { display: flex; gap: 8px; margin: 18px 0 8px; align-items: stretch; }
.url code { flex: 1; min-width: 0; overflow-wrap: anywhere; font: 500 0.95rem/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--paper-2); border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; }
.copy { font: inherit; font-weight: 600; border: 0; border-radius: 14px; padding: 0 18px; background: var(--neon); color: #0b0b0c; cursor: pointer; }
.copy:hover { background: var(--neon-2); }
.status { min-height: 1.4em; font-size: 0.9rem; color: var(--muted); margin: 0 0 14px; }
.tabs { display: inline-flex; gap: 4px; padding: 4px; border-radius: 999px; background: var(--paper-2); border: 1px solid var(--line); margin: 6px 0 18px; max-width: 100%; overflow-x: auto; }
.tabs button { font: inherit; font-weight: 600; font-size: 0.95rem; border: 0; background: transparent; color: var(--ink-2); border-radius: 999px; padding: 8px 16px; cursor: pointer; white-space: nowrap; }
.tabs button[aria-selected="true"] { background: var(--ink); color: var(--paper); }
.steps { margin: 0; padding: 0; list-style: none; counter-reset: s; display: grid; gap: 12px; }
.steps li { counter-increment: s; display: grid; grid-template-columns: 34px 1fr; gap: 12px; align-items: start; }
.steps li::before { content: counter(s); font-family: var(--display); font-weight: 700; width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; background: var(--neon); color: #0b0b0c; }
.cmd { display: block; font: 500 0.9rem/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--paper-2); border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; overflow-wrap: anywhere; margin-top: 6px; }
.note { margin: 18px 0 0; padding: 12px 16px; border-radius: 16px; background: color-mix(in srgb, var(--coral) 10%, var(--surface)); border: 1px solid color-mix(in srgb, var(--coral) 35%, var(--line)); font-size: 0.95rem; color: var(--ink-2); }

/* what you can ask: a paper-2 band */
.ask { background: var(--paper-2); border-block: 1px solid var(--line); padding: 56px 0; }
.cards { display: grid; grid-template-columns: 1fr; gap: 14px; margin-top: 20px; }
.q { background: var(--surface); border: 1px solid var(--line); border-radius: 20px; padding: 20px; position: relative; overflow: hidden; }
.q::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: var(--accent); }
.q .num { font-family: var(--display); font-weight: 750; font-size: clamp(1.7rem, 6vw, 2.2rem); letter-spacing: -0.02em; line-height: 1.05; margin: 10px 0 4px; }
.q p { margin: 0; }
.q .src { font-size: 0.82rem; color: var(--muted); margin-top: 10px; }

/* preview: plain paper */
.preview { padding: 56px 0; }
.preview-grid { display: grid; grid-template-columns: 1fr; gap: 24px; align-items: center; }
.shot { border-radius: 22px; border: 1px solid var(--line); overflow: hidden; background: var(--surface); box-shadow: 0 30px 70px -40px color-mix(in srgb, var(--violet) 55%, transparent); }
.shot img { display: block; width: 100%; height: auto; }

/* trust: surface card */
.trust { padding: 0 0 56px; }
.cols { display: grid; grid-template-columns: 1fr; gap: 24px; }

/* Greek: an ink block */
.greek { background: var(--ink); color: var(--paper); padding: 48px 0; }
.greek h2 { color: var(--paper); }
.greek p { color: color-mix(in srgb, var(--paper) 82%, transparent); max-width: 70ch; }
.greek .hl { color: var(--paper); font-weight: 600; text-decoration: underline; text-decoration-color: var(--neon); text-decoration-thickness: 3px; text-underline-offset: 4px; }

footer { padding: 28px 0 40px; font-size: 0.92rem; color: var(--muted); }
footer .row { display: flex; flex-wrap: wrap; gap: 10px 22px; justify-content: space-between; }
footer a { color: var(--ink); font-weight: 600; }

@media (min-width: 760px) {
  .hero { padding: 40px 0 80px; }
  .hero-grid { grid-template-columns: 1.3fr 1fr; }
  .hero h1 { font-size: clamp(3.2rem, 6.6vw, 4.6rem); }
  .cards { grid-template-columns: repeat(2, 1fr); }
  .preview-grid { grid-template-columns: 1fr 1.2fr; }
  .cols { grid-template-columns: 1fr 1fr; gap: 40px; }
}
@media (min-width: 1100px) { .cards { grid-template-columns: repeat(4, 1fr); } }
@media (max-width: 420px) { .cyprus text { font-size: 20px; } }
`;

const SCRIPT = `
(function () {
  var copy = document.getElementById("copy"), url = document.getElementById("mcp-url"), status = document.getElementById("copied");
  copy.addEventListener("click", function () {
    var text = url.textContent || "";
    function done() { status.textContent = "Copied. Now paste it in the steps below."; copy.textContent = "Copied"; setTimeout(function () { copy.textContent = "Copy"; }, 2000); }
    function select() { var r = document.createRange(); r.selectNodeContents(url); var s = window.getSelection(); s.removeAllRanges(); s.addRange(r); status.textContent = "Press Ctrl+C or Cmd+C to copy."; }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, select); else select();
  });
  var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
  function show(t, focus) {
    tabs.forEach(function (x) {
      var on = x === t;
      x.setAttribute("aria-selected", on ? "true" : "false");
      x.tabIndex = on ? 0 : -1;
      document.getElementById(x.getAttribute("aria-controls")).hidden = !on;
    });
    if (focus) t.focus();
  }
  tabs.forEach(function (t, i) {
    t.addEventListener("click", function () { show(t, false); });
    t.addEventListener("keydown", function (e) {
      if (e.key === "ArrowRight") { e.preventDefault(); show(tabs[(i + 1) % tabs.length], true); }
      if (e.key === "ArrowLeft") { e.preventDefault(); show(tabs[(i + tabs.length - 1) % tabs.length], true); }
    });
  });
})();
`;

export function frontPage(mcpUrl: string): string {
  const url = esc(mcpUrl);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<meta name="description" content="Add official Cyprus public data to Claude or ChatGPT: companies, public contracts, property, statistics and live weather. No login, read-only.">
<title>Cyprus Open Data for Claude and ChatGPT</title>
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/assets/fonts/bricolage-grotesque-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/assets/fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<style>${CSS}</style>
</head>
<body>

<div class="wrap top">
  <a class="brand" href="/"><b aria-hidden="true"></b>Cyprus Open Data</a>
  <a class="gh" href="${REPO_URL}" rel="noreferrer">GitHub ${OUT}</a>
</div>

<header class="hero">
  <div class="wrap hero-grid">
    <div>
      <span class="eyebrow"><i aria-hidden="true"></i>An MCP server for official Cyprus data</span>
      <h1 class="display">Cyprus data,<br><span class="l2">in your AI chat.</span></h1>
      <p class="lead">Ask Claude or ChatGPT about companies, public contracts, property, statistics and live weather. Answers come from official sources, with the source and date.</p>
      <div class="actions">
        <a class="btn" href="#add">Add it in one minute <span class="c">${ARROW}</span></a>
        <a class="see" href="${REPO_URL}" rel="noreferrer">See the code on GitHub ${OUT}</a>
      </div>
      <ul class="chips" aria-label="What it costs you">
        <li>No login</li><li>No password</li><li>No payment</li><li>Read-only public data</li>
      </ul>
    </div>
    ${cyprusSvg()}
  </div>
</header>

<main>
<section class="add" id="add" aria-labelledby="add-h">
  <div class="wrap">
    <div class="card">
      <h2 id="add-h">Add it</h2>
      <p class="muted">Copy this address, then follow the steps for your app.</p>
      <div class="url"><code id="mcp-url">${url}</code><button type="button" class="copy" id="copy" aria-label="Copy the server address">Copy</button></div>
      <p class="status" id="copied" aria-live="polite"></p>
      <div class="tabs" role="tablist" aria-label="Choose your app">
        <button type="button" role="tab" id="t-claude" aria-controls="p-claude" aria-selected="true">Claude</button>
        <button type="button" role="tab" id="t-chatgpt" aria-controls="p-chatgpt" aria-selected="false" tabindex="-1">ChatGPT</button>
        <button type="button" role="tab" id="t-code" aria-controls="p-code" aria-selected="false" tabindex="-1">Claude Code</button>
      </div>
      <div role="tabpanel" id="p-claude" aria-labelledby="t-claude">
        <ol class="steps">
          <li><span>Open <strong>Settings</strong>, then <strong>Connectors</strong>.</span></li>
          <li><span>Choose <strong>Add custom connector</strong>.</span></li>
          <li><span>Name it, for example "Cyprus Open Data", paste the address and add it. No authentication is needed.</span></li>
        </ol>
      </div>
      <div role="tabpanel" id="p-chatgpt" aria-labelledby="t-chatgpt" hidden>
        <ol class="steps">
          <li><span>Open <strong>Settings</strong>, then <strong>Apps</strong> (called <strong>Connectors</strong> or <strong>Plugins</strong> in some versions).</span></li>
          <li><span>Choose <strong>Add custom MCP server</strong>. If you do not see it, turn on <strong>Developer mode</strong> in the advanced settings, then create a new app or connector.</span></li>
          <li><span>Paste the address and choose <strong>No authentication</strong>.</span></li>
        </ol>
        <p class="note">ChatGPT shows a risk warning for every custom tool. That is normal for any server you add yourself. This one only reads public data and changes nothing.</p>
      </div>
      <div role="tabpanel" id="p-code" aria-labelledby="t-code" hidden>
        <ol class="steps">
          <li><span>In a terminal, run:<code class="cmd">claude mcp add --transport http cyprus-open-data ${url}</code></span></li>
          <li><span>Start Claude Code and ask a question about Cyprus.</span></li>
        </ol>
      </div>
    </div>
  </div>
</section>

<section class="ask" aria-labelledby="ask-h">
  <div class="wrap">
    <h2 id="ask-h">What you can ask</h2>
    <p class="muted">Real answers the tools gave on 4 December 2026.</p>
    <div class="cards">
      <article class="q" style="--accent: var(--neon-2)"><h3>Cyprus inflation last month?</h3><div class="num">+4.79%</div><p>Consumer prices in November 2026, against November 2025.</p><p class="src">Statistical Service (CYSTAT)</p></article>
      <article class="q" style="--accent: var(--violet)"><h3>Property sales in Limassol last quarter?</h3><div class="num">1,340</div><p>Sale transfers in Q3 2026, €481.8 million declared in total.</p><p class="src">Department of Lands and Surveys</p></article>
      <article class="q" style="--accent: var(--blue)"><h3>Who bought advertising in the last 12 months?</h3><div class="num">€8.68m</div><p>135 awards. The biggest buyer was the Deputy Ministry of Tourism.</p><p class="src">Treasury, awarded public contracts</p></article>
      <article class="q" style="--accent: var(--coral)"><h3>Is Ledra Advertising active, and has it won contracts?</h3><div class="num">Since 1974</div><p>Registered and active. 7 public contracts since 2009, €791,200.</p><p class="src">Registrar of Companies and Treasury</p></article>
    </div>
  </div>
</section>

<section class="preview" aria-labelledby="prev-h">
  <div class="wrap preview-grid">
    <div>
      <h2 id="prev-h">Maps and charts, right in the chat</h2>
      <p>In Claude and ChatGPT, answers about companies, contracts, property and statistics come with a small panel: a company card, a sortable contracts table, a chart, or this district map.</p>
      <p class="muted">Panels follow your app's light or dark theme and never load anything from the internet.</p>
    </div>
    <figure class="shot" style="margin:0">
      <picture>
        <source srcset="/assets/img/panel-map-dark.png" media="(prefers-color-scheme: dark)">
        <img src="/assets/img/panel-map-light.png" width="800" height="506" loading="lazy" alt="District map panel: property sale transfers shaded by district, with sample data">
      </picture>
    </figure>
  </div>
</section>

<section class="trust" aria-labelledby="trust-h">
  <div class="wrap">
    <div class="card cols">
      <div>
        <h2 id="trust-h">Private by design</h2>
        <p>The server asks for no personal data and does not store your questions. No account, no cookies, no tracking. The host keeps only standard access logs.</p>
        <p>Companies are looked up by company name or number only. There is no search by a person's name.</p>
      </div>
      <div>
        <h3>Sources and licences</h3>
        <p>Data from <a href="https://data.gov.cy" rel="noreferrer">data.gov.cy</a>, the national open data portal, and the bodies that publish there: the Department of Registrar of Companies, the Department of Lands and Surveys, the Treasury of the Republic, the <a href="https://www.cystat.gov.cy" rel="noreferrer">Statistical Service of Cyprus (CYSTAT)</a> and the Department of Meteorology.</p>
        <p>Published under <a href="https://creativecommons.org/licenses/by/4.0/" rel="noreferrer">CC BY 4.0</a> unless a dataset says otherwise (see the portal's <a href="https://data.gov.cy/en/faq" rel="noreferrer">FAQ</a>). Every answer names its source and date. This is not an official government service; for legal certainty use official documents.</p>
      </div>
    </div>
  </div>
</section>

<section class="greek" lang="el" aria-labelledby="el-h">
  <div class="wrap">
    <h2 id="el-h">Ελληνικά</h2>
    <p>Ρωτήστε το Claude ή το ChatGPT για εταιρείες, δημόσιες συμβάσεις, ακίνητα, επίσημα στατιστικά και τον καιρό στην Κύπρο. Οι απαντήσεις βασίζονται σε επίσημα ανοικτά δεδομένα, με πηγή και ημερομηνία.</p>
    <p><span class="hl">Χωρίς εγγραφή, χωρίς κωδικό, χωρίς χρέωση.</span> Μόνο ανάγνωση δημόσιων δεδομένων.</p>
    <p><strong>Claude:</strong> Settings, Connectors, Add custom connector, επικολλήστε τη διεύθυνση. <strong>ChatGPT:</strong> Settings, Apps (ή Connectors), Add custom MCP server (ή μέσω Developer mode), επικολλήστε τη διεύθυνση και επιλέξτε No authentication. Το ChatGPT εμφανίζει προειδοποίηση κινδύνου για κάθε προσαρμοσμένο εργαλείο· είναι αναμενόμενο.</p>
    <p>Ο διακομιστής δεν ζητά προσωπικά δεδομένα και δεν αποθηκεύει τις ερωτήσεις σας. Δεδομένα: data.gov.cy και δημόσιοι φορείς, άδεια CC BY 4.0.</p>
  </div>
</section>
</main>

<footer>
  <div class="wrap row">
    <span>Made by <a href="${MAKER_URL}" rel="noreferrer">Max (MaxiFTW)</a> · Open source, MIT: <a href="${REPO_URL}" rel="noreferrer">GitHub</a></span>
    <span>Version ${esc(VERSION)} · <a href="/health">Status</a> · Fonts under the SIL OFL: <a href="/assets/fonts/LICENSE-Inter.txt">Inter</a>, <a href="/assets/fonts/LICENSE-BricolageGrotesque.txt">Bricolage Grotesque</a></span>
  </div>
</footer>

<script>${SCRIPT}</script>
</body>
</html>`;
}

/**
 * What a browser sees at /mcp: people open the connector address from a chat
 * message and should learn what it is, not see a JSON error.
 */
export function connectorPage(mcpUrl: string): string {
  const url = esc(mcpUrl);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<meta name="description" content="The connector address for adding Cyprus Open Data to Claude or ChatGPT.">
<title>Connector address · Cyprus Open Data</title>
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/assets/fonts/bricolage-grotesque-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/assets/fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<style>${CSS}
.connector { padding: 28px 0 64px; }
.connector h1 { font-size: clamp(2.2rem, 8.5vw, 4rem); margin: 18px 0 14px; max-width: 16ch; }
.connector h1 .l2 { text-decoration-line: underline; text-decoration-color: var(--neon); text-decoration-thickness: 0.14em; text-underline-offset: 0.1em; text-decoration-skip-ink: none; }
.connector .lead { font-size: clamp(1.05rem, 2.6vw, 1.2rem); color: var(--ink-2); max-width: 44ch; }
.connector .card { margin-top: 26px; max-width: 760px; }
.connector .actions { margin-top: 18px; }
</style>
</head>
<body>
<div class="wrap top">
  <a class="brand" href="/"><b aria-hidden="true"></b>Cyprus Open Data</a>
  <a class="gh" href="${REPO_URL}" rel="noreferrer">GitHub ${OUT}</a>
</div>
<main class="hero connector">
  <div class="wrap">
    <span class="eyebrow"><i aria-hidden="true"></i>Connector address</span>
    <h1 class="display">This address is for <span class="l2">Claude and ChatGPT</span>, not a web page.</h1>
    <p class="lead">Nothing is broken. Copy the address below and paste it into Claude or ChatGPT as a custom connector. Your AI assistant then reads official Cyprus data through it.</p>
    <div class="card">
      <h2>Copy the address</h2>
      <div class="url"><code id="mcp-url">${url}</code><button type="button" class="copy" id="copy" aria-label="Copy the connector address">Copy</button></div>
      <p class="status" id="copied" aria-live="polite"></p>
      <p class="muted">Claude: Settings, Connectors, Add custom connector. ChatGPT: Settings, Apps, Add custom MCP server. No login, no password, no payment.</p>
      <div class="actions">
        <a class="btn" href="/#add">See how to add it <span class="c">${ARROW}</span></a>
        <a class="see" href="/">About this service</a>
      </div>
    </div>
  </div>
</main>
<footer>
  <div class="wrap row">
    <span>Made by <a href="${MAKER_URL}" rel="noreferrer">Max (MaxiFTW)</a> · Open source, MIT: <a href="${REPO_URL}" rel="noreferrer">GitHub</a></span>
    <span lang="el">Αυτή η διεύθυνση είναι για το Claude και το ChatGPT, όχι ιστοσελίδα.</span>
  </div>
</footer>
<script>${SCRIPT}</script>
</body>
</html>`;
}
