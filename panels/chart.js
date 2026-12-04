// @ts-check
/* Chart panel for query_statistics and get_tourist_arrivals.
   Different measures (an index and a % change, say) never share an axis:
   they are drawn as separate small charts. */

const PERIOD_RE = /^\d{4}(?:M\d{2}|-\d{2}|-?Q\d)?$/;

/** @param {any[]} rows @returns {{ time: string | undefined, dims: string[] }} */
function findDims(rows) {
  const keys = Object.keys(rows[0] || {}).filter((k) => typeof rows[0][k] === "string");
  const time = keys.find((k) => rows.every((r) => PERIOD_RE.test(String(r[k]))));
  return { time, dims: keys.filter((k) => k !== time) };
}

/**
 * Turn rows into chart specs: one chart per measure, one series per remaining dimension combination.
 * @param {any[]} rows @param {string} valueKey @param {string | undefined} title
 */
function buildSpecs(rows, valueKey, title) {
  const { time, dims } = findDims(rows);
  if (!time) return { specs: [], time };
  const varying = dims.filter((d) => new Set(rows.map((r) => r[d])).size > 1);
  const facetDim = varying.find((d) => /indicator|measure|unit|type of data/i.test(d));
  const seriesDims = varying.filter((d) => d !== facetDim);
  const periods = [...new Set(rows.map((r) => String(r[time])))].sort();
  const facets = facetDim ? [...new Set(rows.map((r) => r[facetDim]))] : [undefined];
  const specs = facets.map((f) => {
    const sub = rows.filter((r) => f === undefined || r[facetDim || ""] === f);
    const names = [...new Set(sub.map((r) => seriesDims.map((d) => r[d]).join(" · ") || title || "Value"))];
    const series = names.slice(0, 8).map((name) => ({
      name,
      values: periods.map((p) => {
        const r = sub.find((x) => String(x[time]) === p && (seriesDims.map((d) => x[d]).join(" · ") || title || "Value") === name);
        return r && typeof r[valueKey] === "number" ? r[valueKey] : null;
      }),
    }));
    const label = f === undefined ? "" : String(f);
    return { periods, series, label, eur: /€|eur/i.test(label), unit: /%/.test(label) ? "%" : "", more: names.length - series.length };
  });
  return { specs, time };
}

/** Sum monthly values into years (only for counts such as arrivals). @param {any} spec */
function toYears(spec) {
  const years = [...new Set(spec.periods.map((/** @type {string} */ p) => p.slice(0, 4)))];
  return {
    ...spec,
    periods: years,
    series: spec.series.map((/** @type {any} */ s) => ({
      name: s.name,
      values: years.map((y) => {
        const vals = spec.periods.map((/** @type {string} */ p, /** @type {number} */ i) => (p.startsWith(String(y)) ? s.values[i] : null)).filter((/** @type {any} */ v) => v !== null);
        return vals.length ? vals.reduce((/** @type {number} */ a, /** @type {number} */ b) => a + b, 0) : null;
      }),
    })),
  };
}

startPanel("statistics-chart", (data, root) => {
  const rows = data.rows || [];
  const isTourism = rows.length && "arrivals" in rows[0];
  const valueKey = isTourism ? "arrivals" : "value";
  const title = data.title || (data.source && data.source.table) || "Statistics";
  root.append(el("h1", {}, isTourism ? "Tourist arrivals in Cyprus" : title));
  const subParts = [];
  if (data.range) subParts.push(`${fmtPeriod(data.range.from)} to ${fmtPeriod(data.range.to)}`);
  if (isTourism && data.countries) subParts.push(data.countries.map((/** @type {string} */ c) => (c === "TOTAL" ? "All countries" : c)).join(", "));
  if (data.periods_without_data && data.periods_without_data.length) subParts.push(`not yet published: ${data.periods_without_data.map(fmtPeriod).join(", ")}`);
  if (subParts.length) root.append(el("p", { class: "sub" }, subParts.join(" · ")));
  if (!rows.length) {
    root.append(el("p", { class: "empty" }, "No rows in this result."));
    root.append(sourceLine(data.source));
    return;
  }

  const prepared = isTourism ? rows.map((/** @type {any} */ r) => ({ period: r.period, country: r.country === "TOTAL" ? "All countries" : r.country, arrivals: r.arrivals })) : rows;
  const { specs } = buildSpecs(prepared, valueKey, isTourism ? "Arrivals" : undefined);
  if (!specs.length) {
    root.append(el("p", { class: "empty" }, "This result has no time dimension to chart."));
    root.append(sourceLine(data.source));
    return;
  }

  const monthly = specs[0].periods.some((/** @type {string} */ p) => /M\d{2}$|-\d{2}$/.test(p));
  let grain = "month";
  let span = "all";
  const controls = el("div", { class: "row", style: "margin-top:10px" });
  const charts = el("div");
  root.append(controls, charts, sourceLine(data.source));

  function draw() {
    charts.innerHTML = "";
    for (const base of specs) {
      let spec = isTourism && monthly && grain === "year" ? toYears(base) : base;
      if (span !== "all") {
        const k = Number(span);
        spec = { ...spec, periods: spec.periods.slice(-k), series: spec.series.map((/** @type {any} */ s) => ({ ...s, values: s.values.slice(-k) })) };
      }
      const box = el("div", { style: "margin-top:12px" });
      if (spec.label) box.append(el("div", { class: "small", style: "font-weight:600" }, spec.label));
      charts.append(box);
      drawChart(box, { ...spec, label: `${spec.label || title} chart` });
      if (base.more > 0) box.append(el("p", { class: "muted small" }, `${base.more} more series not drawn; narrow the query.`));
    }
  }

  if (isTourism && monthly) controls.append(segmented(["month", "year"], grain, (v) => ((grain = v), draw()), { month: "Monthly", year: "Yearly" }));
  if (specs[0].periods.length > 12) {
    const opts = ["12", "24", "all"].filter((o) => o === "all" || Number(o) < specs[0].periods.length);
    controls.append(segmented(opts, span, (v) => ((span = v), draw()), { "12": "Last 12", "24": "Last 24", all: "All" }));
  }
  draw();
});
