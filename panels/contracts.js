// @ts-check
/* Contracts table for search_public_contracts: sort and filter in the panel,
   totals for what is shown, "load more" pages through the same search. */

/** @type {Record<string, (a: any) => any>} */
const SORT_KEYS = {
  awarded: (a) => a.awarded || "",
  buyer: (a) => (a.buyer || "").toLowerCase(),
  supplier: (a) => (a.supplier || "").toLowerCase(),
  value: (a) => a.awarded_value_eur ?? -1,
};

const CONTRACT_TYPES = { supplies: "Supplies", services: "Services", works: "Works" };

startPanel("contracts-table", (data, root) => {
  /** @type {any[]} */
  let awards = [...(data.awards || [])];
  let nextOffset = data.next_offset;
  let sortKey = "awarded";
  let sortDir = -1;
  let filter = "";

  const range = data.range || {};
  root.append(
    el("h1", {}, "Awarded public contracts"),
    el(
      "p",
      { class: "sub" },
      `${fmtNum(data.matched_awards)} awards worth ${fmtEur(data.total_awarded_value_eur)}`,
      range.awarded_from ? `, awarded from ${fmtDate(range.awarded_from)} to ${fmtDate(range.awarded_to)}` : "",
    ),
  );

  const summaryKey = Object.keys(data).find((k) => /^top_(buyer|supplier)s_by_value$/.test(k));
  if (summaryKey) {
    const who = summaryKey.includes("buyer") ? "Buyer" : "Supplier";
    const top = /** @type {any[]} */ (data[summaryKey]).slice(0, 8);
    root.append(
      el("h2", {}, `Top ${who.toLowerCase()}s by value`),
      el(
        "div",
        { class: "scroll" },
        el(
          "table",
          {},
          el("thead", {}, el("tr", {}, el("th", {}, who), el("th", { class: "right" }, "Awards"), el("th", { class: "right" }, "Value"))),
          el("tbody", {}, ...top.map((t) => el("tr", {}, el("td", {}, t.name), el("td", { class: "right num" }, fmtNum(t.awards)), el("td", { class: "right num" }, fmtEur(t.value_eur))))),
        ),
      ),
      el("h2", {}, "Awards"),
    );
  }

  const search = /** @type {HTMLInputElement} */ (el("input", { type: "search", placeholder: "Filter by buyer, supplier or title", "aria-label": "Filter awards" }));
  search.addEventListener("input", () => {
    filter = search.value.trim().toLowerCase();
    draw();
  });
  root.append(el("div", { class: "row", style: "margin-top:10px" }, search));

  const tableBox = el("div", { class: "scroll" });
  const foot = el("div", { class: "row", style: "margin-top:8px;justify-content:space-between" });
  root.append(tableBox, foot, sourceLine(data.source));

  /** @param {string} key @param {string} label @param {boolean} [right] */
  function header(key, label, right) {
    const arrow = sortKey === key ? (sortDir < 0 ? " ↓" : " ↑") : "";
    return el(
      "th",
      { class: right ? "right" : "", "aria-sort": sortKey === key ? (sortDir < 0 ? "descending" : "ascending") : "none" },
      el(
        "button",
        {
          type: "button",
          onclick: () => {
            if (sortKey === key) sortDir = -sortDir;
            else {
              sortKey = key;
              sortDir = key === "buyer" || key === "supplier" ? 1 : -1;
            }
            draw();
          },
        },
        label + arrow,
      ),
    );
  }

  function draw() {
    const shown = awards
      .filter((a) => !filter || `${a.buyer} ${a.supplier} ${a.title} ${a.reference || ""}`.toLowerCase().includes(filter))
      .sort((a, b) => {
        const ka = SORT_KEYS[sortKey](a);
        const kb = SORT_KEYS[sortKey](b);
        return (ka < kb ? -1 : ka > kb ? 1 : 0) * sortDir;
      });
    const total = shown.reduce((s, a) => s + (a.awarded_value_eur || 0), 0);
    tableBox.innerHTML = "";
    const compact = root.clientWidth < 560;
    /** @param {any} a */
    const meta = (a) => [CONTRACT_TYPES[/** @type {"supplies"} */ (a.contract_type)] || a.contract_type, a.cpv && a.cpv[0] ? `CPV ${a.cpv[0]}` : ""].filter(Boolean).join(" · ");
    const head = compact
      ? el("tr", {}, header("awarded", "Contract"), header("value", "Value", true))
      : el("tr", {}, header("awarded", "Awarded"), header("buyer", "Buyer"), header("supplier", "Supplier"), header("value", "Value", true));
    const body = shown.map((a) =>
      compact
        ? el(
            "tr",
            {},
            el(
              "td",
              {},
              el("div", { class: "muted small num" }, fmtDate(a.awarded)),
              el("div", { style: "font-weight:500" }, a.buyer),
              el("div", { class: "muted" }, a.title),
              el("div", {}, "To ", a.supplier),
              el("div", { class: "muted" }, meta(a)),
            ),
            el("td", { class: "right num" }, fmtEur(a.awarded_value_eur)),
          )
        : el(
            "tr",
            {},
            el("td", { class: "num" }, fmtDate(a.awarded)),
            el("td", {}, a.buyer, el("div", { class: "muted", title: a.title }, a.title)),
            el("td", {}, a.supplier, el("div", { class: "muted" }, meta(a))),
            el("td", { class: "right num" }, fmtEur(a.awarded_value_eur)),
          ),
    );
    tableBox.append(
      el(
        "table",
        {},
        el("thead", {}, head),
        el("tbody", {}, ...body),
        el("tfoot", {}, el("tr", {}, el("td", { colspan: compact ? 1 : 3 }, `Total of ${fmtNum(shown.length)} shown`), el("td", { class: "right num" }, fmtEur(total)))),
      ),
    );
    foot.innerHTML = "";
    foot.append(el("span", { class: "muted small" }, `${fmtNum(awards.length)} of ${fmtNum(data.matched_awards)} loaded`));
    if (nextOffset !== undefined && Host.canCallTools) {
      foot.append(
        el(
          "button",
          {
            type: "button",
            class: "btn",
            onclick: async (/** @type {Event} */ e) => {
              const b = /** @type {HTMLButtonElement} */ (e.currentTarget);
              b.disabled = true;
              b.textContent = "Loading…";
              try {
                const more = await Host.callTool("search_public_contracts", { ...Host.toolInput, offset: nextOffset, limit: 50 });
                awards = awards.concat(more.awards || []);
                nextOffset = more.next_offset;
              } catch (err) {
                b.textContent = "Could not load more";
                return;
              }
              draw();
            },
          },
          "Load more",
        ),
      );
    }
  }
  draw();
  // switch between the compact and the wide table when the panel width crosses the breakpoint
  let wasCompact = root.clientWidth < 560;
  new ResizeObserver(() => {
    const isCompact = root.clientWidth < 560;
    if (isCompact !== wasCompact) {
      wasCompact = isCompact;
      draw();
    }
  }).observe(root);
});
