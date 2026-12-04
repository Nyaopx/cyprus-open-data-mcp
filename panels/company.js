// @ts-check
/* Company card for get_company. */

/** @param {string} cat */
function statusClass(cat) {
  if (cat === "active") return "ok";
  if (cat === "strike_off_in_progress" || cat === "liquidation_or_administration") return "warn";
  if (cat === "dissolved_or_struck_off") return "bad";
  return "";
}

/** @param {any} c */
function contractsSection(c) {
  const box = el("section", {}, el("h2", {}, "Public contracts won"));
  if (!Host.canCallTools) {
    box.append(el("p", { class: "muted small" }, "Ask the assistant whether this company has won public contracts."));
    return box;
  }
  const status = el("p", { class: "muted small" }, "Checking awarded public contracts since 2009…");
  box.append(status);
  Host.callTool("search_public_contracts", { supplier: c.name, awarded_from: "2009", sort: "date", limit: 6 })
    .then((r) => {
      status.remove();
      if (!r || !r.matched_awards) {
        box.append(el("p", { class: "muted small" }, "No awards to this name in the Treasury's e-procurement reports since 2009."));
        return;
      }
      box.append(
        el("p", { class: "small" }, el("strong", { class: "num" }, fmtNum(r.matched_awards)), ` award${r.matched_awards === 1 ? "" : "s"}, `, el("strong", { class: "num" }, fmtEur(r.total_awarded_value_eur)), " in total"),
      );
      const rows = (r.awards || []).map((/** @type {any} */ a) =>
        el("tr", {}, el("td", { class: "num" }, fmtDate(a.awarded)), el("td", {}, a.buyer, el("div", { class: "muted" }, a.title)), el("td", { class: "right num" }, fmtEur(a.awarded_value_eur))),
      );
      box.append(
        el(
          "div",
          { class: "scroll" },
          el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Awarded"), el("th", {}, "Buyer and contract"), el("th", { class: "right" }, "Value"))), el("tbody", {}, ...rows)),
        ),
      );
      if (r.matched_awards > rows.length) box.append(el("p", { class: "muted small" }, `Latest ${rows.length} shown.`));
      box.append(sourceLine(r.source));
    })
    .catch((/** @type {Error} */ err) => {
      status.textContent = /legal form/.test(err.message)
        ? "Contracts are matched by company name with a legal form; this name has none."
        : "Could not check public contracts: " + err.message;
    });
  return box;
}

startPanel("company-card", (c, root) => {
  if (c.ambiguous) {
    root.append(el("h1", {}, "Several organisations share this number"));
    root.append(
      el(
        "ul",
        {},
        ...(c.candidates || []).map((/** @type {any} */ x) => el("li", {}, `${x.name} (${x.type}, ${x.status}, ${x.registration_label || x.registration_number})`)),
      ),
    );
    return;
  }
  const officers = c.officers || [];
  root.append(
    el(
      "div",
      { class: "spread" },
      el("div", {}, el("h1", {}, c.name), el("p", { class: "sub" }, [c.registration_label || `No. ${c.registration_number}`, c.type, c.type_detail].filter(Boolean).join(" · "))),
      el("span", { class: `badge ${statusClass(c.status_category)}`, title: c.status_el || "" }, c.status),
    ),
  );
  root.append(
    el(
      "dl",
      { class: "facts" },
      el("dt", {}, "Registered"),
      el("dd", {}, fmtDate(c.registration_date)),
      c.status_date ? el("dt", {}, "Status since") : null,
      c.status_date ? el("dd", {}, fmtDate(c.status_date)) : null,
      el("dt", {}, "Registered office"),
      el("dd", {}, c.registered_office || el("span", { class: "muted" }, "Not published")),
      c.status_el ? el("dt", {}, "Status (Greek)") : null,
      c.status_el ? el("dd", { lang: "el" }, c.status_el) : null,
    ),
  );

  root.append(el("h2", {}, `Officers (${fmtNum(c.officers_total ?? officers.length)})`));
  if (!officers.length) root.append(el("p", { class: "muted small" }, "No officers listed in the register extract."));
  else {
    root.append(
      el(
        "div",
        { class: "scroll" },
        el(
          "table",
          {},
          el("thead", {}, el("tr", {}, el("th", {}, "Name"), el("th", {}, "Role"))),
          el("tbody", {}, ...officers.map((/** @type {any} */ o) => el("tr", {}, el("td", {}, o.name), el("td", { title: o.role_el || "" }, o.role)))),
        ),
      ),
    );
    if (c.officers_truncated) root.append(el("p", { class: "muted small" }, `${c.officers_truncated} more not shown.`));
  }
  root.append(el("p", { class: "muted small" }, "The register does not publish shareholders."));
  if (c.status_category !== undefined) root.append(contractsSection(c));
  root.append(sourceLine(c.source));
});
