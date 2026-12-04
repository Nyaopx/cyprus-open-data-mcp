import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { makeClient } from "./helpers.js";

let t: Awaited<ReturnType<typeof makeClient>>;
before(async () => {
  t = await makeClient();
});
after(async () => {
  await t.close();
});

describe("tool list", () => {
  it("exposes the expected tools, all read-only", async () => {
    const { tools } = await t.client.listTools();
    assert.deepEqual(tools.map((x) => x.name).sort(), [
      "describe_statistics_table",
      "get_company",
      "get_current_weather",
      "get_dataset",
      "get_mortgages",
      "get_property_sales",
      "get_sales_to_foreigners",
      "get_tourist_arrivals",
      "list_publishers",
      "query_statistics",
      "read_resource",
      "search_companies",
      "search_datasets",
      "search_public_contracts",
      "search_statistics",
      "what_can_you_answer",
    ]);
    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
      assert.ok((tool.description ?? "").length > 80, `${tool.name} needs a useful description`);
    }
  });

  it("has no tool that takes a person's name", async () => {
    const { tools } = await t.client.listTools();
    for (const tool of tools) {
      const props = Object.keys((tool.inputSchema as { properties?: object }).properties ?? {});
      for (const p of props) assert.doesNotMatch(p, /person|officer|director|owner|individual/i, `${tool.name}.${p}`);
    }
  });
});

describe("search_datasets", () => {
  it("matches English words to Greek titles", async () => {
    const r = await t.call("search_datasets", { query: "property sales" });
    assert.equal(r.isError, false);
    assert.equal(r.data.datasets[0].id, "60b3041d-66ff-4b70-ab95-30368edb48c9");
    assert.equal(r.data.datasets[0].title_el, "Στατιστικά Πωλήσεων - Μεταβιβάσεων Ακινήτων");
  });

  it("matches Greek without accents", async () => {
    const r = await t.call("search_datasets", { query: "αφιξεις τουριστων" });
    assert.equal(r.data.datasets[0].id, "cccc0000-0000-0000-0000-000000000001");
  });

  it("filters by organisation alias, date and format", async () => {
    const byOrg = await t.call("search_datasets", { organisation: "Land Registry" });
    assert.equal(byOrg.data.total_matches, 3);
    assert.ok(byOrg.data.datasets.every((d: any) => d.publisher === "Τμήμα Κτηματολογίου και Χωρομετρίας"));
    const recent = await t.call("search_datasets", { updated_since: "2026-11" });
    assert.equal(recent.data.total_matches, 4);
    const wms = await t.call("search_datasets", { format: "wms" });
    assert.equal(wms.data.datasets[0].id, "dddd0000-0000-0000-0000-000000000001");
    const english = await t.call("search_datasets", { query: "dams" });
    assert.equal(english.data.datasets[0].title_en, "Monthly water inflow to dams");
  });

  it("rejects a malformed date", async () => {
    const r = await t.call("search_datasets", { updated_since: "last week" });
    assert.equal(r.isError, true);
  });
});

describe("get_dataset and list_publishers", () => {
  it("returns resources with formats, links and licence", async () => {
    const r = await t.call("get_dataset", { id: "https://data.gov.cy/el/dataset/i/dddd0000-0000-0000-0000-000000000001" });
    assert.equal(r.data.publisher, "Δήμος Παραδείγματος");
    assert.equal(r.data.licence, "CC BY 4.0");
    assert.equal(r.data.update_frequency, "yearly");
    assert.equal(r.data.resources.length, 4);
    const wms = r.data.resources.find((x: any) => x.format === "wms");
    assert.equal(wms.readable_with_read_resource, false);
    assert.ok(wms.page_url);
  });

  it("errors on unknown ids", async () => {
    const r = await t.call("get_dataset", { id: "nope" });
    assert.equal(r.isError, true);
  });

  it("lists publishers with counts", async () => {
    const r = await t.call("list_publishers");
    assert.equal(r.data.publishers, 6);
    assert.ok(r.data.list.every((p: any) => p.datasets >= 1 && p.last_updated));
  });
});

describe("read_resource", () => {
  it("reads CSV with quotes, filter, columns and paging", async () => {
    const r = await t.call("read_resource", { resource: "dddd0001-0000-0000-0000-000000000001", filter: { district: "λεμεσος" }, columns: ["name"], limit: 1 });
    assert.equal(r.data.total_rows, 3);
    assert.equal(r.data.matched_rows, 2);
    assert.deepEqual(r.data.rows, [{ Name: "Example, Park" }]);
    assert.equal(r.data.next_offset, 1);
    const page2 = await t.call("read_resource", { resource: "dddd0001-0000-0000-0000-000000000001", filter: { district: "λεμεσος" }, offset: 1 });
    assert.equal(page2.data.rows[0].Name, 'Quote "Test" Place');
  });

  it("reads JSON records nested in an object", async () => {
    const r = await t.call("read_resource", { resource: "https://data.gov.cy/sites/default/files/sample.json" });
    assert.deepEqual(r.data.columns, ["id", "town", "count"]);
    assert.equal(r.data.rows[1].town, "Beta Village");
  });

  it("reads XLSX and skips a title row above the header", async () => {
    const r = await t.call("read_resource", { resource: "dddd0001-0000-0000-0000-000000000003" });
    assert.equal(r.data.sheet, "Visitors");
    assert.deepEqual(r.data.columns, ["Town", "Year", "Visitors"]);
    assert.deepEqual(r.data.rows[2], { Town: "Gamma Bay", Year: 2026, Visitors: 980 });
  });

  it("explains when a resource is a web service", async () => {
    const r = await t.call("read_resource", { resource: "dddd0001-0000-0000-0000-000000000004" });
    assert.equal(r.data.readable, false);
    assert.match(r.data.page_url, /dddd0001-0000-0000-0000-000000000004/);
  });

  it("refuses URLs outside the portal", async () => {
    const r = await t.call("read_resource", { resource: "https://example.com/file.csv" });
    assert.equal(r.isError, true);
    assert.match(r.data.error, /Only https URLs/);
  });

  it("names the columns when a filter column is wrong", async () => {
    const r = await t.call("read_resource", { resource: "dddd0001-0000-0000-0000-000000000001", filter: { nope: "x" } });
    assert.equal(r.isError, true);
    assert.match(r.data.error, /Columns: Name, District, Value/);
  });
});

describe("search_companies", () => {
  it("finds by name, ignoring LTD vs LIMITED, companies first", async () => {
    const r = await t.call("search_companies", { query: "alpha example trading ltd" });
    assert.equal(r.data.results[0].name, "ALPHA EXAMPLE TRADING LIMITED");
    assert.equal(r.data.results[0].registration_label, "HE 1001");
    // active before inactive, then companies before business names
    const all = await t.call("search_companies", { query: "alpha example" });
    assert.deepEqual(
      all.data.results.map((x: any) => [x.type, x.status_category]),
      [
        ["Company", "active"],
        ["Business name", "active"],
        ["Company", "strike_off_in_progress"],
      ],
    );
  });

  it("finds Greek names without accents and with ΛΤΔ for ΛΙΜΙΤΕΔ", async () => {
    const r = await t.call("search_companies", { query: "δελτα παραδειγμα λτδ" });
    assert.equal(r.data.results[0].registration_number, "1003");
    assert.equal(r.data.results[0].status, "Members' voluntary liquidation");
    assert.equal(r.data.results[0].status_category, "liquidation_or_administration");
  });

  it("finds by registration number with and without prefix", async () => {
    const bare = await t.call("search_companies", { query: "1001" });
    assert.equal(bare.data.matched_by, "registration_number");
    assert.equal(bare.data.total_matches, 2);
    const he = await t.call("search_companies", { query: "ΗΕ 1001" });
    assert.equal(he.data.total_matches, 1);
    assert.equal(he.data.results[0].type, "Company");
    const ae = await t.call("search_companies", { query: "AE77" });
    assert.equal(ae.data.results[0].name, "GAMMA OVERSEAS EXAMPLE INC");
  });

  it("filters active only and by type", async () => {
    const r = await t.call("search_companies", { query: "sample", active_only: true });
    assert.equal(r.data.total_matches, 0);
    const p = await t.call("search_companies", { query: "demo partners", type: "partnership" });
    assert.equal(p.data.results[0].name, "EPSILON, DEMO PARTNERS");
  });

  it("never matches officer names (no person search)", async () => {
    for (const q of ["JANE EXAMPLEPERSON", "john sample", "MARIA TESTOPOULOU", "PETROS DEMOU"]) {
      const r = await t.call("search_companies", { query: q });
      assert.equal(r.data.total_matches, 0, q);
    }
  });

  it("skips broken source rows", async () => {
    const r = await t.call("search_companies", { query: "broken name" });
    assert.equal(r.data.total_matches, 0);
  });
});

describe("get_company", () => {
  it("returns status, address and officers of that company only", async () => {
    const r = await t.call("get_company", { registration_number: "HE1001" });
    assert.equal(r.isError, false);
    assert.equal(r.data.name, "ALPHA EXAMPLE TRADING LIMITED");
    assert.equal(r.data.type_detail, "Private");
    assert.equal(r.data.registration_date, "2010-03-15");
    assert.equal(r.data.registered_office, "Example Avenue, 10, EXAMPLE HOUSE, Floor 2, 1065, Λευκωσία, Κύπρος");
    // includes the officer listed out of order at the end of the file
    assert.deepEqual(r.data.officers, [
      { name: "JANE EXAMPLEPERSON", role: "Director", role_el: "Διευθυντής" },
      { name: "JOHN SAMPLE", role: "Director", role_el: "Διευθυντής" },
      { name: "ACME SECRETARIAL SERVICES LTD", role: "Secretary", role_el: "Γραμματέας" },
    ]);
    assert.equal(r.data.source.data_file_date, "2026-12-02");
    assert.equal(r.data.source.licence, "CC BY 4.0");
  });

  it("asks for a type when a number is shared", async () => {
    const r = await t.call("get_company", { registration_number: "1001" });
    assert.equal(r.data.ambiguous, true);
    assert.equal(r.data.candidates.length, 2);
    const cafe = await t.call("get_company", { registration_number: "1001", type: "business_name" });
    assert.deepEqual(cafe.data.officers, [{ name: "MARIA TESTOPOULOU", role: "Owner", role_el: "Ιδιοκτήτης" }]);
    assert.equal(cafe.data.registered_office, undefined);
  });

  it("reports struck-off companies and status dates", async () => {
    const r = await t.call("get_company", { registration_number: "1002" });
    assert.equal(r.data.status, "Struck off");
    assert.equal(r.data.status_date, "2019-06-20");
    assert.equal(r.data.registered_office, "Οδός Δοκιμής, 5, 3036, Λεμεσός, Κύπρος");
  });

  it("rejects names passed as numbers", async () => {
    const r = await t.call("get_company", { registration_number: "Jane Exampleperson" });
    assert.equal(r.isError, true);
    assert.match(r.data.error, /not a registration number/);
  });
});

describe("get_property_sales", () => {
  it("defaults to the last 12 published months by quarter", async () => {
    const r = await t.call("get_property_sales", {});
    assert.equal(r.data.latest_month_published, "2026-09");
    assert.deepEqual(r.data.range, { from: "2025-10", to: "2026-09" });
    const periods = [...new Set(r.data.rows.map((x: any) => x.period))];
    assert.deepEqual(periods, ["2025-Q4", "2026-Q1", "2026-Q2", "2026-Q3"]);
    assert.equal(r.data.rows.filter((x: any) => x.district === "All districts").length, 4);
  });

  it("sums a district quarter correctly", async () => {
    const r = await t.call("get_property_sales", { district: "Λεμεσός", from: "2026-07", to: "2026-09" });
    assert.equal(r.data.rows.length, 1);
    const q = r.data.rows[0];
    // fixture: Limassol month m has 200 + m transfers and (200 + m) * 1000.5 declared
    assert.equal(q.period, "2026-Q3");
    assert.equal(q.district, "Limassol");
    assert.equal(q.transfers, 207 + 208 + 209);
    assert.equal(q.declared_value_eur, Math.round((207 + 208 + 209) * 1000.5));
    assert.equal(q.avg_declared_value_per_transfer_eur, 1001);
  });

  it("groups by month and year", async () => {
    const m = await t.call("get_property_sales", { district: "paphos", from: "2026-01", to: "2026-02", group_by: "month" });
    assert.deepEqual(m.data.rows.map((x: any) => [x.period, x.transfers]), [["2026-01", 31], ["2026-02", 32]]);
    const y = await t.call("get_property_sales", { district: "Nicosia", from: "2025", to: "2025", group_by: "year" });
    assert.equal(y.data.rows[0].transfers, 12 * 100 + 78);
  });

  it("rejects unknown districts", async () => {
    const r = await t.call("get_property_sales", { district: "Kyrenia" });
    assert.equal(r.isError, true);
  });
});

describe("search_public_contracts", () => {
  it("defaults to the 12 months before the latest award", async () => {
    const r = await t.call("search_public_contracts", {});
    assert.equal(r.data.latest_award_in_data, "2026-10-30");
    assert.equal(r.data.range.awarded_from, "2025-10-30");
    assert.equal(r.data.matched_awards, 4);
    assert.equal(r.data.total_awarded_value_eur, 400000 + 250000 + 19000 + 8500);
  });

  it("filters by buyer, words, type and value, and sorts by value", async () => {
    const r = await t.call("search_public_contracts", { buyer: "δημος παραδειγματος", awarded_from: "2025", sort: "value" });
    assert.deepEqual(r.data.awards.map((a: any) => a.supplier), ["ROAD SAMPLE LTD", "ASPHALT DEMO LIMITED", "CLEAN EXAMPLE LTD"]);
    const works = await t.call("search_public_contracts", { contract_type: "works", min_value: 300000 });
    assert.equal(works.data.matched_awards, 1);
    assert.deepEqual(works.data.awards[0].cpv, ["45233252", "45233141"]);
    assert.equal(works.data.awards[0].eu_funded, true);
    const words = await t.call("search_public_contracts", { query: "λογισμικου", awarded_from: "2025-01-01" });
    assert.equal(words.data.matched_awards, 2);
    const cpv = await t.call("search_public_contracts", { cpv: "72" });
    assert.equal(cpv.data.awards[0].supplier, "CODE DEMO LTD");
  });

  it("filters by supplier company but refuses a person's name", async () => {
    const r = await t.call("search_public_contracts", { supplier: "Clean Example Limited", awarded_from: "2025" });
    assert.equal(r.data.matched_awards, 1);
    const person = await t.call("search_public_contracts", { supplier: "Nikos Freelancer" });
    assert.equal(person.isError, true);
    assert.match(person.data.error, /private person/);
  });
});

describe("get_tourist_arrivals", () => {
  it("returns the total for the last 12 months by default", async () => {
    const r = await t.call("get_tourist_arrivals", {});
    assert.deepEqual(r.data.countries, ["TOTAL"]);
    assert.equal(r.data.range.from, "2025-03");
    assert.equal(r.data.range.to, "2026-02");
    assert.equal(r.data.rows.length, 12);
    assert.equal(r.data.rows[0].arrivals, 1002);
  });

  it("matches country aliases and aggregates by year with suppressed months", async () => {
    const uk = await t.call("get_tourist_arrivals", { country: "UK", from: "2026" });
    assert.deepEqual(uk.data.countries, ["United Kingdom"]);
    assert.deepEqual(uk.data.rows.map((x: any) => x.arrivals), [2012, 2013]);
    const il = await t.call("get_tourist_arrivals", { country: "israel", from: "2025", to: "2025", group_by: "year" });
    assert.equal(il.data.rows[0].months, 12);
    assert.match(il.data.rows[0].note, /1 month/);
    assert.equal(il.data.rows[0].arrivals, [...Array(11)].reduce((s, _, i) => s + 3000 + i + 1, 0));
  });

  it("lists available countries when there is no match", async () => {
    const r = await t.call("get_tourist_arrivals", { country: "Atlantis" });
    assert.equal(r.isError, true);
    assert.match(r.data.error, /United Kingdom/);
  });
});
