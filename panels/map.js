// @ts-check
/* District map for get_property_sales, get_sales_to_foreigners and get_mortgages:
   the six districts shaded by the chosen measure for one period, hover for
   numbers, and a trend chart for the selected district. No tiles, no network. */

/** English labels for the numeric fields the Land Registry tools return. */
const MEASURES = {
  transfers: { label: "Sale transfers", eur: false },
  declared_value_eur: { label: "Declared value", eur: true },
  avg_declared_value_per_transfer_eur: { label: "Average per transfer", eur: true },
  accepted_value_eur: { label: "Accepted value", eur: true },
  parcels: { label: "Parcels", eur: false },
  sales_total: { label: "Sales to foreign buyers", eur: false },
  sales_eu_buyers: { label: "Sales, EU buyers", eur: false },
  sales_non_eu_buyers: { label: "Sales, non-EU buyers", eur: false },
  sale_contracts_total: { label: "Sale contracts by foreign buyers", eur: false },
  buyers_in_sales: { label: "Foreign buyers", eur: false },
  mortgages: { label: "Mortgages", eur: false },
  amount_eur: { label: "Mortgage amount", eur: true },
  avg_amount_eur: { label: "Average mortgage", eur: true },
};
/** @type {Record<string, string>} */
const TITLES = { transfers: "Property sales by district", sales_total: "Property sales to foreign buyers", mortgages: "Mortgages by district" };

startPanel("district-map", (data, root) => {
  const rows = /** @type {any[]} */ (data.rows || []);
  const fields = Object.keys(MEASURES).filter((f) => rows.some((r) => typeof r[f] === "number"));
  if (!rows.length || !fields.length) {
    root.append(el("p", { class: "empty" }, "No district figures in this result."), sourceLine(data.source));
    return;
  }
  const periods = [...new Set(rows.map((r) => r.period))].sort();
  let measure = fields[0];
  let period = periods[periods.length - 1];
  const hasTotal = rows.some((r) => r.district === "All districts");
  let selected = hasTotal ? "All districts" : rows[0].district;

  const titleKey = Object.keys(TITLES).find((k) => fields.includes(k));
  root.append(el("h1", {}, titleKey ? TITLES[titleKey] : "Figures by district"));
  root.append(el("p", { class: "sub" }, `Department of Lands and Surveys · ${periods.length > 1 ? `${fmtPeriod(periods[0])} to ${fmtPeriod(periods[periods.length - 1])}` : fmtPeriod(periods[0])}`));

  /** @type {HTMLSelectElement} */
  const measureSel = /** @type {any} */ (el("select", { "aria-label": "Measure" }, ...fields.map((f) => el("option", { value: f }, MEASURES[/** @type {"transfers"} */ (f)].label))));
  measureSel.addEventListener("change", () => ((measure = measureSel.value), draw()));
  /** @type {HTMLSelectElement} */
  const periodSel = /** @type {any} */ (el("select", { "aria-label": "Period" }, ...periods.map((p) => el("option", { value: p }, fmtPeriod(p)))));
  periodSel.value = period;
  periodSel.addEventListener("change", () => ((period = periodSel.value), draw()));

  const mapBox = el("div", { class: "chart map" });
  const scale = el("div", { class: "scale" });
  const trend = el("div");
  const list = el("div", { class: "scroll" });
  root.append(el("div", { class: "row", style: "margin-top:10px" }, measureSel, periodSel), mapBox, scale, trend, list);
  if (data.what) root.append(el("p", { class: "muted small" }, data.what));
  root.append(sourceLine(data.source));

  /** @param {number | null | undefined} v */
  const fmt = (v) => (MEASURES[/** @type {"transfers"} */ (measure)].eur ? fmtEur(v) : fmtNum(v));

  function draw() {
    const info = MEASURES[/** @type {"transfers"} */ (measure)];
    /** @type {Map<string, any>} */
    const byDistrict = new Map(rows.filter((r) => r.period === period).map((r) => [r.district, r]));
    const values = DISTRICT_SHAPES.map((d) => byDistrict.get(d.en)?.[measure]).filter((v) => typeof v === "number");
    const max = Math.max(...values, 0);
    /** @param {number | undefined} v */
    const step = (v) => (typeof v !== "number" ? "none" : String(Math.min(5, Math.max(1, Math.ceil((v / (max || 1)) * 5)))));

    mapBox.innerHTML = "";
    // keep labels and outlines a constant size on screen whatever the panel width
    const k = MAP_WIDTH / Math.min(Math.max(root.clientWidth - 32, 240), 620);
    const svg = svgEl("svg", { viewBox: `0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`, role: "img", "aria-label": `${info.label} by district, ${fmtPeriod(period)}` });
    const tip = el("div", { class: "tooltip", hidden: true });
    for (const d of DISTRICT_SHAPES) {
      const r = byDistrict.get(d.en);
      const v = r ? r[measure] : undefined;
      const s = step(v);
      const path = svgEl("path", { d: d.d, "stroke-width": (selected === d.en ? 2 : 1.5) * k, class: `district${selected === d.en ? " selected" : ""}`, fill: s === "none" ? "var(--seq-none)" : `var(--seq-${s})`, tabindex: 0 });
      const show = (/** @type {PointerEvent | FocusEvent} */ e) => {
        tip.innerHTML = "";
        tip.append(el("div", { style: "font-weight:600" }, `${d.en} `, el("span", { class: "muted", lang: "el" }, d.el)));
        if (!r) tip.append(el("div", { class: "muted" }, "No figures published"));
        else {
          tip.append(el("div", {}, `${info.label}: `, el("strong", { class: "num" }, fmt(v))));
          for (const f of fields.filter((f) => f !== measure).slice(0, 3)) {
            const m = MEASURES[/** @type {"transfers"} */ (f)];
            tip.append(el("div", { class: "muted" }, `${m.label}: `, el("span", { class: "num" }, m.eur ? fmtEur(r[f]) : fmtNum(r[f]))));
          }
        }
        tip.hidden = false;
        const box = mapBox.getBoundingClientRect();
        const px = "clientX" in e ? e.clientX - box.left : (d.cx / MAP_WIDTH) * box.width;
        const py = "clientY" in e ? e.clientY - box.top : (d.cy / MAP_HEIGHT) * box.height;
        tip.style.left = Math.min(Math.max(0, px + 12), box.width - tip.offsetWidth - 4) + "px";
        tip.style.top = Math.max(0, py - tip.offsetHeight - 8) + "px";
      };
      path.addEventListener("pointermove", /** @type {any} */ (show));
      path.addEventListener("focus", /** @type {any} */ (show));
      path.addEventListener("pointerleave", () => (tip.hidden = true));
      path.addEventListener("blur", () => (tip.hidden = true));
      path.addEventListener("click", () => {
        if (!r) return;
        selected = selected === d.en ? (hasTotal ? "All districts" : d.en) : d.en;
        draw();
      });
      svg.append(path);
    }
    for (const d of DISTRICT_SHAPES) {
      const r = byDistrict.get(d.en);
      const t = svgEl("text", { class: "label", x: d.cx, y: d.cy, "text-anchor": "middle", style: `font-size:${11 * k}px;stroke-width:${3 * k}px` });
      t.textContent = d.en;
      svg.append(t);
      if (r) {
        const v = svgEl("text", { class: "label", x: d.cx, y: d.cy + 14 * k, "text-anchor": "middle", style: `font-size:${11 * k}px;stroke-width:${3 * k}px` });
        v.textContent = info.eur ? fmtShort(r[measure], true) : fmtNum(r[measure]);
        svg.append(v);
      }
    }
    mapBox.append(svg, tip);

    // legend for the five shades
    scale.innerHTML = "";
    scale.append("Low");
    for (let i = 1; i <= 5; i++) scale.append(el("span", { class: "box", style: `background:var(--seq-${i})` }));
    scale.append(`High (${fmt(max)})`, el("span", { class: "box", style: "background:var(--seq-none);margin-left:10px" }), "No figures");

    // the same numbers as a table, with the island total
    const ordered = [...byDistrict.values()].filter((r) => r.district !== "All districts").sort((a, b) => (b[measure] ?? 0) - (a[measure] ?? 0));
    const total = byDistrict.get("All districts");
    list.innerHTML = "";
    list.append(
      el(
        "table",
        { style: "margin-top:10px" },
        el("thead", {}, el("tr", {}, el("th", {}, `District, ${fmtPeriod(period)}`), el("th", { class: "right" }, info.label))),
        el("tbody", {}, ...ordered.map((r) => el("tr", {}, el("td", {}, r.district), el("td", { class: "right num" }, fmt(r[measure]))))),
        total ? el("tfoot", {}, el("tr", {}, el("td", {}, "All districts"), el("td", { class: "right num" }, fmt(total[measure])))) : null,
      ),
    );

    // trend for the selected district across all periods in the result
    trend.innerHTML = "";
    if (periods.length > 1) {
      trend.append(el("h2", {}, `${info.label}: ${selected}`));
      trend.append(el("p", { class: "muted small", style: "margin:0" }, "Click a district on the map to see its trend."));
      drawChart(trend, {
        periods,
        series: [{ name: selected, values: periods.map((p) => rows.find((r) => r.period === p && r.district === selected)?.[measure] ?? null) }],
        eur: info.eur,
        label: `${info.label} over time, ${selected}`,
      });
    }
  }
  draw();
  let lastWidth = root.clientWidth;
  new ResizeObserver(() => {
    if (Math.abs(root.clientWidth - lastWidth) > 24) {
      lastWidth = root.clientWidth;
      draw();
    }
  }).observe(root);
});
