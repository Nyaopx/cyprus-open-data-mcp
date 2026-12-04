// @ts-check
/* Shared code for every panel: a minimal MCP Apps view client (JSON-RPC over
   postMessage, spec 2026-01-26), theming, number formats and an SVG chart.
   No network access: everything the panel shows comes from the host. */

/** @typedef {{ content?: { type: string, text?: string }[], structuredContent?: any, isError?: boolean }} ToolResult */

const PROTOCOL_VERSION = "2026-01-26";

const Host = (() => {
  let nextId = 1;
  /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
  const pending = new Map();
  /** @type {Record<string, ((params: any) => void)[]>} */
  const handlers = {};
  /** @type {any} */
  let context = {};
  /** @type {any} */
  let capabilities = {};
  /** @type {any} */
  let toolInput = {};

  /** @param {any} msg */
  function post(msg) {
    window.parent.postMessage({ jsonrpc: "2.0", ...msg }, "*");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const m = event.data;
    if (!m || m.jsonrpc !== "2.0") return;
    if (m.method === undefined && m.id !== undefined) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message || "Host error"));
      else p.resolve(m.result);
      return;
    }
    if (typeof m.method !== "string") return;
    if (m.id !== undefined) {
      // requests from the host
      if (m.method === "ui/resource-teardown" || m.method === "ping") post({ id: m.id, result: {} });
      else post({ id: m.id, error: { code: -32601, message: "Method not found" } });
      return;
    }
    for (const h of handlers[m.method] || []) h(m.params || {});
  });

  /** @param {string} method @param {any} params @returns {Promise<any>} */
  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      post({ id, method, params });
    });
  }

  /** @param {string} method @param {any} params */
  function notify(method, params) {
    post({ method, params });
  }

  /** @param {string} method @param {(params: any) => void} fn */
  function on(method, fn) {
    (handlers[method] = handlers[method] || []).push(fn);
  }

  /** Apply theme, host CSS variables, fonts and container sizing. @param {any} ctx */
  function applyContext(ctx) {
    const root = document.documentElement;
    if (ctx.theme === "light" || ctx.theme === "dark") root.dataset.theme = ctx.theme;
    const vars = ctx.styles && ctx.styles.variables;
    if (vars) for (const [k, v] of Object.entries(vars)) if (typeof v === "string" && k.startsWith("--")) root.style.setProperty(k, v);
    const fonts = ctx.styles && ctx.styles.css && ctx.styles.css.fonts;
    if (typeof fonts === "string" && !document.getElementById("host-fonts")) {
      const s = document.createElement("style");
      s.id = "host-fonts";
      s.textContent = fonts;
      document.head.appendChild(s);
    }
    const dim = ctx.containerDimensions;
    if (dim) {
      if ("height" in dim) root.style.height = "100vh";
      else if (dim.maxHeight) root.style.maxHeight = dim.maxHeight + "px";
      if ("width" in dim) root.style.width = "100vw";
      else if (dim.maxWidth) root.style.maxWidth = dim.maxWidth + "px";
    }
  }

  function autoResize() {
    let last = "";
    let timer = 0;
    const send = () => {
      const w = Math.ceil(document.documentElement.scrollWidth);
      const h = Math.ceil(document.body.getBoundingClientRect().height);
      const key = w + "x" + h;
      if (key === last) return;
      last = key;
      notify("ui/notifications/size-changed", { width: w, height: h });
    };
    new ResizeObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(send, 50);
    }).observe(document.body);
    send();
  }

  on("ui/notifications/host-context-changed", (p) => {
    context = { ...context, ...p };
    applyContext(p);
  });
  on("ui/notifications/tool-input", (p) => {
    toolInput = p.arguments || {};
  });

  return {
    on,
    /** @param {string} name */
    async connect(name) {
      const result = await request("ui/initialize", {
        appInfo: { name, version: "1.0.0" },
        appCapabilities: { availableDisplayModes: ["inline"] },
        protocolVersion: PROTOCOL_VERSION,
      });
      context = (result && result.hostContext) || {};
      capabilities = (result && result.hostCapabilities) || {};
      applyContext(context);
      notify("ui/notifications/initialized", {});
      autoResize();
    },
    get context() {
      return context;
    },
    get toolInput() {
      return toolInput;
    },
    /** Tool calls are only offered when the host says it proxies them. */
    get canCallTools() {
      return Boolean(capabilities.serverTools);
    },
    /** @param {string} name @param {any} args @returns {Promise<any>} */
    async callTool(name, args) {
      /** @type {ToolResult} */
      const res = await request("tools/call", { name, arguments: args });
      const data = readResult(res);
      if (res && res.isError) throw new Error((data && data.error) || "Tool error");
      return data;
    },
    /** @param {string} url */
    openLink(url) {
      if (capabilities.openLinks === undefined) return;
      request("ui/open-link", { url }).catch(() => undefined);
    },
    get canOpenLinks() {
      return capabilities.openLinks !== undefined;
    },
  };
})();

/** The tool result as data: structuredContent, or the JSON text fallback. @param {ToolResult} res */
function readResult(res) {
  if (!res) return undefined;
  if (res.structuredContent) return res.structuredContent;
  const text = res.content && res.content.find((c) => c.type === "text");
  if (!text || !text.text) return undefined;
  try {
    return JSON.parse(text.text);
  } catch {
    return { message: text.text };
  }
}

/**
 * Start a panel: connect, then render every tool result.
 * @param {string} name
 * @param {(data: any, root: HTMLElement) => void} render
 */
function startPanel(name, render) {
  const root = /** @type {HTMLElement} */ (document.getElementById("app"));
  root.innerHTML = `<p class="muted small">Loading…</p>`;
  Host.on("ui/notifications/tool-result", (/** @type {ToolResult} */ res) => {
    const data = readResult(res);
    root.innerHTML = "";
    if (res.isError || (data && data.error)) {
      root.appendChild(el("div", { class: "error" }, (data && data.error) || "The tool returned an error."));
      return;
    }
    if (data && data.status === "loading") {
      root.appendChild(el("p", { class: "muted" }, data.message || "Still loading. Ask again in a minute."));
      return;
    }
    try {
      render(data, root);
    } catch (err) {
      root.appendChild(el("div", { class: "error" }, "Could not draw this result: " + String(/** @type {Error} */ (err).message || err)));
    }
  });
  Host.on("ui/notifications/tool-cancelled", () => {
    root.innerHTML = `<p class="muted">Cancelled.</p>`;
  });
  Host.connect(name).catch(() => {
    root.innerHTML = `<p class="muted">This panel needs an MCP Apps host.</p>`;
  });
}

/* ---------- DOM and format helpers ---------- */

/**
 * @param {string} tag
 * @param {Record<string, any>} [attrs]
 * @param {...(Node | string | number | null | undefined | false)} children
 * @returns {HTMLElement}
 */
function el(tag, attrs, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== undefined && c !== null && c !== false) n.append(c instanceof Node ? c : String(c));
  return n;
}

const SVG_NS = "http://www.w3.org/2000/svg";
/** @param {string} tag @param {Record<string, any>} [attrs] @returns {SVGElement} */
function svgEl(tag, attrs) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== undefined && v !== null) n.setAttribute(k, String(v));
  return n;
}

const NF0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const NF2 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
/** 1,234 or 4.79 @param {number | null | undefined} n */
function fmtNum(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  return Math.abs(n) >= 1000 || Number.isInteger(n) ? NF0.format(n) : NF2.format(n);
}
/** €1,234 @param {number | null | undefined} n */
function fmtEur(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  return (n < 0 ? "-€" : "€") + NF0.format(Math.abs(n));
}
/** €481.8m, €1.68bn, €45k @param {number} n @param {boolean} [eur] */
function fmtShort(n, eur) {
  const p = eur ? "€" : "";
  const a = Math.abs(n);
  const s = n < 0 ? "-" : "";
  if (a >= 1e9) return s + p + NF2.format(a / 1e9) + "bn";
  if (a >= 1e6) return s + p + NF2.format(Math.round((a / 1e6) * 10) / 10) + "m";
  if (a >= 1e4) return s + p + NF0.format(a / 1e3) + "k";
  return s + p + fmtNum(a);
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 2026-09-28 to 28 Sep 2026 @param {string | undefined} iso */
function fmtDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : iso || "–";
}
/** Period labels: 2026M10 or 2026-10 to Oct 2026; 2026-Q3 or 2026Q3 to Q3 2026. @param {string} p */
function fmtPeriod(p) {
  let m = /^(\d{4})[-M](\d{2})$/.exec(p);
  if (m) return `${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  m = /^(\d{4})-?Q(\d)$/.exec(p);
  if (m) return `Q${m[2]} ${m[1]}`;
  return p;
}

/** English names for publishers the catalogue lists in Greek. */
/** @type {Record<string, string>} */
const PUBLISHERS_EN = {
  "Γενικό Λογιστήριο": "Treasury of the Republic",
  "Τμήμα Κτηματολογίου και Χωρομετρίας": "Department of Lands and Surveys",
  "Τμήμα Εφόρου Εταιρειών και Διανοητικής Ιδιοκτησίας": "Registrar of Companies",
  "Στατιστική Υπηρεσία": "Statistical Service (CYSTAT)",
};

/** Source footer with an optional link opened through the host. @param {any} src */
function sourceLine(src) {
  if (!src) return el("div");
  const raw = src.publisher || src.dataset || "";
  const who = PUBLISHERS_EN[raw] ? `${PUBLISHERS_EN[raw]} (${raw})` : raw;
  const when = src.data_file_date || src.dataset_last_updated || (src.table_updated || "").slice(0, 10) || src.feed_last_modified || "";
  const url = src.dataset_url || src.api_url;
  const parts = [`Source: ${who}`];
  if (when) parts.push(`updated ${/^\d{4}-\d{2}-\d{2}/.test(when) ? fmtDate(when) : when}`);
  if (src.licence) parts.push(String(src.licence).split(";")[0]);
  const line = el("div", { class: "source" }, parts.join(" · "));
  if (url && Host.canOpenLinks) {
    line.append(" · ", el("span", { class: "link", role: "link", tabindex: 0, onclick: () => Host.openLink(url) }, "open on data.gov.cy"));
  }
  return line;
}

/* ---------- chart ---------- */

/**
 * @typedef {{ name: string, values: (number | null)[] }} Series
 * @typedef {{ periods: string[], series: Series[], kind?: "line" | "bar", eur?: boolean, unit?: string, label?: string }} ChartSpec
 */

/** Nice tick step for an axis. @param {number} max @param {number} min */
function niceTicks(min, max) {
  if (min === max) max = min + 1;
  const raw = (max - min) / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= raw) || raw;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

/**
 * Draw a line or bar chart into `box`. Single y-axis, recessive grid,
 * crosshair tooltip, legend for 2+ series, and a table view.
 * @param {HTMLElement} box @param {ChartSpec} spec
 */
function drawChart(box, spec) {
  const series = spec.series.slice(0, 8);
  const n = spec.periods.length;
  if (!n || !series.length) {
    box.append(el("p", { class: "empty" }, "No numbers to chart."));
    return;
  }
  const kind = spec.kind || (n <= 8 && series.length <= 3 ? "bar" : "line");
  const wrap = el("div", { class: "chart", role: "img", "aria-label": spec.label || "Chart" });
  box.append(wrap);

  const render = () => {
    wrap.querySelectorAll("svg, .tooltip").forEach((x) => x.remove());
    const W = Math.max(280, wrap.clientWidth || 600);
    const H = Math.round(Math.min(300, Math.max(180, W * 0.42)));
    const m = { top: 10, right: 12, bottom: 26, left: 52 };
    const iw = W - m.left - m.right;
    const ih = H - m.top - m.bottom;
    const all = series.flatMap((s) => s.values).filter((v) => v !== null && Number.isFinite(v));
    let min = Math.min(0, ...all.map(Number));
    let max = Math.max(...all.map(Number));
    if (kind === "line" && min === 0 && Math.min(...all.map(Number)) > max * 0.5) min = Math.min(...all.map(Number)); // indices near 100: do not force zero
    const ticks = niceTicks(min, max);
    min = ticks[0];
    max = ticks[ticks.length - 1];
    const y = (/** @type {number} */ v) => m.top + ih - ((v - min) / (max - min || 1)) * ih;
    const band = iw / n;
    const x = (/** @type {number} */ i) => m.left + band * i + band / 2;

    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
    for (const t of ticks) {
      svg.append(svgEl("line", { class: t === 0 ? "axis" : "grid", x1: m.left, x2: W - m.right, y1: y(t), y2: y(t) }));
      const lab = svgEl("text", { x: m.left - 6, y: y(t) + 4, "text-anchor": "end" });
      lab.textContent = fmtShort(t, spec.eur);
      svg.append(lab);
    }
    const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 64))));
    spec.periods.forEach((p, i) => {
      if (i % every !== 0 && i !== n - 1) return;
      if (i !== n - 1 && n - 1 - i < every && i % every === 0 && i !== 0) return; // avoid colliding with the last label
      const lab = svgEl("text", { x: x(i), y: H - 8, "text-anchor": i === n - 1 && n > 1 ? "end" : i === 0 && n > 1 ? "start" : "middle" });
      if (n > 1 && i === n - 1) lab.setAttribute("x", String(Math.min(x(i) + band / 2, W - m.right)));
      if (n > 1 && i === 0) lab.setAttribute("x", String(m.left));
      lab.textContent = fmtPeriod(p);
      svg.append(lab);
    });

    if (kind === "bar") {
      const gap = 2;
      const groupW = Math.min(band * 0.72, 22 * series.length + gap * (series.length - 1));
      const bw = (groupW - gap * (series.length - 1)) / series.length;
      series.forEach((s, si) => {
        s.values.forEach((v, i) => {
          if (v === null || !Number.isFinite(v)) return;
          const x0 = x(i) - groupW / 2 + si * (bw + gap);
          const top = y(Math.max(0, v));
          const h = Math.max(1, Math.abs(y(v) - y(0)));
          const r = Math.min(4, bw / 2, h);
          // rounded data end, square at the baseline
          const yTop = v >= 0 ? top : y(0);
          const d =
            v >= 0
              ? `M${x0},${yTop + h}V${yTop + r}Q${x0},${yTop} ${x0 + r},${yTop}H${x0 + bw - r}Q${x0 + bw},${yTop} ${x0 + bw},${yTop + r}V${yTop + h}Z`
              : `M${x0},${yTop}V${yTop + h - r}Q${x0},${yTop + h} ${x0 + r},${yTop + h}H${x0 + bw - r}Q${x0 + bw},${yTop + h} ${x0 + bw},${yTop + h - r}V${yTop}Z`;
          svg.append(svgEl("path", { d, fill: `var(--series-${si + 1})` }));
        });
      });
    } else {
      series.forEach((s, si) => {
        let d = "";
        let pen = false;
        s.values.forEach((v, i) => {
          if (v === null || !Number.isFinite(v)) {
            pen = false;
            return;
          }
          d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
          pen = true;
        });
        svg.append(svgEl("path", { d, fill: "none", stroke: `var(--series-${si + 1})`, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
        // mark the last point so the end value is easy to find
        const lastI = s.values.map((v, i) => (v === null ? -1 : i)).filter((i) => i >= 0).pop();
        if (lastI !== undefined) {
          svg.append(svgEl("circle", { cx: x(lastI), cy: y(/** @type {number} */ (s.values[lastI])), r: 4, fill: `var(--series-${si + 1})`, stroke: "var(--color-background-primary)", "stroke-width": 2 }));
        }
      });
    }

    // hover layer: crosshair and tooltip per period
    const cross = svgEl("line", { class: "crosshair", y1: m.top, y2: m.top + ih, visibility: "hidden" });
    svg.append(cross);
    const tip = el("div", { class: "tooltip", hidden: true });
    spec.periods.forEach((p, i) => {
      const hit = svgEl("rect", { x: m.left + band * i, y: m.top, width: band, height: ih, fill: "transparent" });
      hit.addEventListener("pointerenter", () => {
        cross.setAttribute("x1", String(x(i)));
        cross.setAttribute("x2", String(x(i)));
        cross.setAttribute("visibility", kind === "line" ? "visible" : "hidden");
        tip.innerHTML = "";
        tip.append(el("div", { style: "font-weight:600;margin-bottom:2px" }, fmtPeriod(p)));
        series.forEach((s, si) =>
          tip.append(el("div", {}, el("span", { class: "sw", style: `background:var(--series-${si + 1})` }), series.length > 1 ? s.name + ": " : "", el("span", { class: "num" }, spec.eur ? fmtEur(s.values[i]) : fmtNum(s.values[i]) + (spec.unit || "")))),
        );
        tip.hidden = false;
        const left = Math.min(Math.max(0, x(i) + 10), W - tip.offsetWidth - 4);
        tip.style.left = (x(i) > W * 0.6 ? Math.max(0, x(i) - tip.offsetWidth - 10) : left) + "px";
        tip.style.top = m.top + "px";
      });
      hit.addEventListener("pointerleave", () => {
        tip.hidden = true;
        cross.setAttribute("visibility", "hidden");
      });
      svg.append(hit);
    });
    wrap.append(svg, tip);
  };
  render();
  let lastW = wrap.clientWidth;
  new ResizeObserver(() => {
    if (Math.abs(wrap.clientWidth - lastW) > 4) {
      lastW = wrap.clientWidth;
      render();
    }
  }).observe(wrap);

  if (series.length > 1) {
    box.append(el("div", { class: "legend" }, ...series.map((s, si) => el("span", {}, el("span", { class: "sw", style: `background:var(--series-${si + 1})` }), s.name))));
  }
  // table view: the accessible equivalent of the chart
  const table = el(
    "table",
    {},
    el("thead", {}, el("tr", {}, el("th", {}, "Period"), ...series.map((s) => el("th", { class: "right" }, s.name)))),
    el(
      "tbody",
      {},
      ...spec.periods.map((p, i) => el("tr", {}, el("td", {}, fmtPeriod(p)), ...series.map((s) => el("td", { class: "right num" }, spec.eur ? fmtEur(s.values[i]) : fmtNum(s.values[i]))))),
    ),
  );
  box.append(el("details", { class: "table-view" }, el("summary", {}, "Show as table"), el("div", { class: "scroll" }, table)));
}

/**
 * Segmented control.
 * @param {string[]} options @param {string} value @param {(v: string) => void} onChange @param {Record<string,string>} [labels]
 */
function segmented(options, value, onChange, labels) {
  const box = el("div", { class: "seg", role: "group" });
  for (const o of options) {
    box.append(
      el(
        "button",
        {
          type: "button",
          "aria-pressed": o === value ? "true" : "false",
          onclick: () => {
            box.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", "false"));
            box.querySelector(`[data-v="${CSS.escape(o)}"]`)?.setAttribute("aria-pressed", "true");
            onChange(o);
          },
          "data-v": o,
        },
        (labels && labels[o]) || o,
      ),
    );
  }
  return box;
}
