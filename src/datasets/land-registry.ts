import { readFile } from "node:fs/promises";
import type { Catalog, Dataset } from "../catalog.js";
import { parseCsv } from "../csv.js";
import type { DataSource } from "../http.js";
import { decodeText } from "../http.js";
import { DISTRICTS, findDistrict, fold, parseDateInput, round } from "../text.js";

/** Department of Lands and Surveys datasets published as one CSV per year. */
export const FOREIGN_SALES_DATASET_ID = "a3705724-fac9-44ed-8ce4-b6a7fbd53ee3";
export const MORTGAGES_DATASET_ID = "26c81c93-8de9-49c5-80ad-552e5744c69d";

type Group = "month" | "quarter" | "year";

export interface PeriodOptions {
  district?: string;
  from?: string;
  to?: string;
  groupBy?: Group;
}

/** "01/2025", "1/2026" or "01/01/2025" to "2025-01". */
export function parseMonth(s: string): string | undefined {
  const m = /^(?:\d{1,2}\/)?(\d{1,2})\/(\d{4})$/.exec(s.trim());
  return m ? `${m[2]}-${m[1].padStart(2, "0")}` : undefined;
}

export function periodOf(month: string, g: Group): string {
  if (g === "month") return month;
  const [y, m] = month.split("-");
  return g === "year" ? y : `${y}-Q${Math.ceil(Number(m) / 3)}`;
}

function num(s: string | undefined): number | undefined {
  const t = (s ?? "").trim().replace(/\s/g, "");
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** Load the yearly CSV files of a Land Registry dataset covering the requested years. */
async function loadYears(source: DataSource, ds: Dataset, fromYear: number | undefined, toYear: number | undefined) {
  const byYear = new Map<number, string>();
  for (const r of ds.resources) {
    const y = /(20\d{2})/.exec(r.title)?.[1];
    if (r.format === "csv" && r.downloadUrl && y && !/όλα|ολα/i.test(fold(r.title))) byYear.set(Number(y), r.downloadUrl);
  }
  const years = [...byYear.keys()].sort();
  if (!years.length) throw new Error(`No yearly CSV files in dataset ${ds.id}.`);
  const last = years[years.length - 1];
  const lo = fromYear ?? last - 1;
  const hi = toYear ?? last;
  const out: { year: number; rows: string[][] }[] = [];
  let lastModified: string | undefined;
  for (const y of years.filter((x) => x >= lo && x <= hi)) {
    const f = await source.file(byYear.get(y)!);
    if (f.lastModified && (!lastModified || Date.parse(f.lastModified) > Date.parse(lastModified))) lastModified = f.lastModified;
    out.push({ year: y, rows: parseCsv(Buffer.from(decodeText(await readFile(f.path)), "utf8")) });
  }
  return { files: out, lastModified };
}

function range(o: PeriodOptions) {
  const from = o.from ? parseDateInput(o.from, "from") : undefined;
  const to = o.to ? parseDateInput(o.to, "to") : undefined;
  return {
    start: from ? (from.length === 4 ? `${from}-01` : from.slice(0, 7)) : undefined,
    end: to ? (to.length === 4 ? `${to}-12` : to.slice(0, 7)) : undefined,
    fromYear: from ? Number(from.slice(0, 4)) : undefined,
    toYear: to ? Number(to.slice(0, 4)) : undefined,
  };
}

function lastTwelve(latest: string): string {
  const [y, m] = latest.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 - 11, 1)).toISOString().slice(0, 7);
}

function districtFilter(o: PeriodOptions) {
  if (!o.district) return undefined;
  const d = findDistrict(o.district);
  if (!d) throw new Error(`Unknown district "${o.district}". Use one of: ${DISTRICTS.map((x) => x.en).join(", ")}.`);
  return d;
}

function sourceBlock(ds: Dataset, lastModified?: string) {
  return {
    dataset: ds.title,
    publisher: ds.publisher,
    dataset_url: ds.url,
    dataset_last_updated: ds.modified?.slice(0, 10),
    file_last_modified: lastModified,
    licence: ds.resources.find((r) => r.licence)?.licence,
  };
}

const FOREIGN_COLUMNS: Record<string, string> = {
  NICOSIA: "Nicosia",
  FAMAGUSTA: "Famagusta",
  LARNACA: "Larnaca",
  LIMASSOL: "Limassol",
  PAFOS: "Paphos",
  PAPHOS: "Paphos",
  "ALL DISTRICTS": "All districts",
};

type ForeignMeasure = "sales" | "sale_contracts" | "buyers_sales" | "buyers_sale_contracts";

export function foreignMeasure(description: string): ForeignMeasure | undefined {
  const f = fold(description);
  if (f.includes("αγοραστων")) return f.includes("πωλητηρι") ? "buyers_sale_contracts" : "buyers_sales";
  if (f.includes("πωλητηρι")) return "sale_contracts";
  if (f.includes("μεταβιβασ")) return "sales";
  return undefined;
}

export async function getSalesToForeigners(source: DataSource, catalog: Catalog, o: PeriodOptions) {
  const ds = await catalog.dataset(FOREIGN_SALES_DATASET_ID);
  if (!ds) throw new Error("The sales to foreigners dataset is missing from the catalogue.");
  const district = districtFilter(o);
  const groupBy = o.groupBy ?? "quarter";
  const r = range(o);
  const { files, lastModified } = await loadYears(source, ds, r.fromYear, r.toYear);

  const cells: { month: string; district: string; measure: ForeignMeasure; eu: boolean; value: number }[] = [];
  for (const { rows } of files) {
    const header = rows[0]?.map((h) => h.trim().toUpperCase()) ?? [];
    const iMonth = header.indexOf("MONTH");
    const iDesc = header.indexOf("DESCRIPTION");
    const iCat = header.indexOf("CATEGORY");
    if (iMonth < 0 || iDesc < 0 || iCat < 0) throw new Error(`Unexpected columns in the sales to foreigners file: ${rows[0]?.join(", ")}`);
    for (const row of rows.slice(1)) {
      const month = parseMonth(row[iMonth] ?? "");
      const measure = foreignMeasure(row[iDesc] ?? "");
      if (!month || !measure) continue;
      const eu = fold(row[iCat] ?? "").startsWith("εντοσ");
      header.forEach((h, i) => {
        const d = FOREIGN_COLUMNS[h];
        const v = num(row[i]);
        if (d && v !== undefined) cells.push({ month, district: d, measure, eu, value: v });
      });
    }
  }
  if (!cells.length) throw new Error("No published months in the requested range.");
  const latest = cells.reduce((a, c) => (c.month > a ? c.month : a), "");
  const start = r.start ?? (r.end ? undefined : lastTwelve(latest));
  const end = r.end ?? latest;

  const groups = new Map<string, { period: string; district: string; monthSet: Set<string>; n: Record<string, number> }>();
  for (const c of cells) {
    if ((start && c.month < start) || c.month > end) continue;
    if (district && c.district !== district.en) continue;
    const period = periodOf(c.month, groupBy);
    const k = `${period}|${c.district}`;
    const g = groups.get(k) ?? { period, district: c.district, monthSet: new Set<string>(), n: {} };
    const field = `${c.measure}_${c.eu ? "eu" : "non_eu"}`;
    g.n[field] = (g.n[field] ?? 0) + c.value;
    g.monthSet.add(c.month);
    groups.set(k, g);
  }
  const order = [...DISTRICTS.map((d) => d.en), "All districts"];
  const out = [...groups.values()]
    .sort((a, b) => a.period.localeCompare(b.period) || order.indexOf(a.district) - order.indexOf(b.district))
    .map((g) => {
      const v = (k: string) => g.n[k] ?? 0;
      return {
        period: g.period,
        district: g.district,
        months_with_data: groupBy === "month" ? undefined : g.monthSet.size,
        sales_total: v("sales_eu") + v("sales_non_eu"),
        sales_eu_buyers: v("sales_eu"),
        sales_non_eu_buyers: v("sales_non_eu"),
        sale_contracts_total: v("sale_contracts_eu") + v("sale_contracts_non_eu"),
        sale_contracts_eu_buyers: v("sale_contracts_eu"),
        sale_contracts_non_eu_buyers: v("sale_contracts_non_eu"),
        buyers_in_sales: v("buyers_sales_eu") + v("buyers_sales_non_eu"),
      };
    });

  return {
    what: "Properties sold (transferred) to foreign buyers and sale contracts deposited by foreign buyers at the Department of Lands and Surveys, by district, split into buyers from EU countries and from outside the EU. Counts of properties, not values. Sale contracts usually lead transfers by months or years.",
    group_by: groupBy,
    range: { from: start, to: end },
    latest_month_published: latest,
    rows: out,
    source: sourceBlock(ds, lastModified),
  };
}

export async function getMortgages(source: DataSource, catalog: Catalog, o: PeriodOptions) {
  const ds = await catalog.dataset(MORTGAGES_DATASET_ID);
  if (!ds) throw new Error("The mortgages dataset is missing from the catalogue.");
  const district = districtFilter(o);
  const groupBy = o.groupBy ?? "quarter";
  const r = range(o);
  const { files, lastModified } = await loadYears(source, ds, r.fromYear, r.toYear);

  const rows: { month: string; district: string; count: number; amount: number }[] = [];
  for (const f of files) {
    const header = f.rows[0]?.map((h) => h.trim().toLowerCase()) ?? [];
    const iMonth = header.indexOf("month");
    const iDistrict = header.indexOf("district");
    const iCount = header.indexOf("mortgages");
    const iAmount = header.indexOf("total amount");
    if ([iMonth, iDistrict, iCount].some((i) => i < 0)) throw new Error(`Unexpected columns in the ${f.year} mortgages file: ${f.rows[0]?.join(", ")}`);
    for (const row of f.rows.slice(1)) {
      const month = parseMonth(row[iMonth] ?? "");
      const count = num(row[iCount]);
      if (!month || count === undefined) continue;
      const d = DISTRICTS.find((x) => x.el === (row[iDistrict] ?? "").trim());
      rows.push({ month, district: d?.en ?? (row[iDistrict] ?? "").trim(), count, amount: num(row[iAmount]) ?? 0 });
    }
  }
  if (!rows.length) throw new Error("No published months in the requested range.");
  const latest = rows.reduce((a, x) => (x.month > a ? x.month : a), "");
  const start = r.start ?? (r.end ? undefined : lastTwelve(latest));
  const end = r.end ?? latest;

  const groups = new Map<string, { period: string; district: string; count: number; amount: number; months: Set<string> }>();
  for (const x of rows) {
    if ((start && x.month < start) || x.month > end) continue;
    if (district && x.district !== district.en) continue;
    const period = periodOf(x.month, groupBy);
    for (const label of district ? [x.district] : [x.district, "All districts"]) {
      const k = `${period}|${label}`;
      const g = groups.get(k) ?? { period, district: label, count: 0, amount: 0, months: new Set<string>() };
      g.count += x.count;
      g.amount += x.amount;
      g.months.add(x.month);
      groups.set(k, g);
    }
  }
  const order = [...DISTRICTS.map((d) => d.en), "All districts"];
  const out = [...groups.values()]
    .sort((a, b) => a.period.localeCompare(b.period) || order.indexOf(a.district) - order.indexOf(b.district))
    .map((g) => ({
      period: g.period,
      district: g.district,
      months_with_data: groupBy === "month" ? undefined : g.months.size,
      mortgages: g.count,
      amount_eur: round(g.amount),
      avg_amount_eur: g.count ? round(g.amount / g.count) : null,
    }));
  return {
    what: "Mortgages registered on property at the Department of Lands and Surveys, by district: number of mortgages and total amount secured in EUR.",
    group_by: groupBy,
    range: { from: start, to: end },
    latest_month_published: latest,
    rows: out,
    source: sourceBlock(ds, lastModified),
  };
}
