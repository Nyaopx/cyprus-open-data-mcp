import { readFile } from "node:fs/promises";
import type { Catalog } from "../catalog.js";
import { parseCsv } from "../csv.js";
import type { DataSource } from "../http.js";
import { decodeText } from "../http.js";
import { DISTRICTS, findDistrict, parseDateInput, round } from "../text.js";

/** Department of Lands and Surveys: monthly sale transfers by district, one CSV per year. */
export const PROPERTY_SALES_DATASET_ID = "60b3041d-66ff-4b70-ab95-30368edb48c9";

export interface PropertySalesOptions {
  district?: string;
  from?: string;
  to?: string;
  groupBy?: "month" | "quarter" | "year";
}

interface MonthRow {
  month: string; // yyyy-mm
  district: string; // Greek, as published
  transfers: number;
  parcels: number;
  declared: number;
  accepted: number;
}

function num(s: string | undefined): number | undefined {
  if (s == null) return undefined;
  const t = s.trim().replace(/\s/g, "");
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

function periodOf(month: string, g: "month" | "quarter" | "year"): string {
  if (g === "month") return month;
  const [y, m] = month.split("-");
  if (g === "year") return y;
  return `${y}-Q${Math.ceil(Number(m) / 3)}`;
}

function monthFloor(s: string): string {
  return s.length === 4 ? `${s}-01` : s.slice(0, 7);
}
function monthCeil(s: string): string {
  return s.length === 4 ? `${s}-12` : s.slice(0, 7);
}

export async function getPropertySales(source: DataSource, catalog: Catalog, o: PropertySalesOptions) {
  const ds = await catalog.dataset(PROPERTY_SALES_DATASET_ID);
  if (!ds) throw new Error("The Land Registry sales dataset is missing from the catalogue.");
  const groupBy = o.groupBy ?? "quarter";
  const district = o.district ? findDistrict(o.district) : undefined;
  if (o.district && !district) {
    throw new Error(`Unknown district "${o.district}". Use one of: ${DISTRICTS.map((d) => d.en).join(", ")}.`);
  }
  const from = o.from ? monthFloor(parseDateInput(o.from, "from")) : undefined;
  const to = o.to ? monthCeil(parseDateInput(o.to, "to")) : undefined;

  // one CSV per year; the year is in the resource title
  const byYear = new Map<number, string>();
  for (const r of ds.resources) {
    const y = /(20\d{2})/.exec(r.title)?.[1];
    if (r.format === "csv" && r.downloadUrl && y) byYear.set(Number(y), r.downloadUrl);
  }
  const years = [...byYear.keys()].sort();
  if (years.length === 0) throw new Error("No yearly CSV files found in the Land Registry sales dataset.");
  const lastYear = years[years.length - 1];
  const fromYear = from ? Number(from.slice(0, 4)) : lastYear - 1;
  const toYear = to ? Number(to.slice(0, 4)) : lastYear;
  const wanted = years.filter((y) => y >= fromYear && y <= toYear);

  const rows: MonthRow[] = [];
  let lastModified: string | undefined;
  for (const y of wanted) {
    const f = await source.file(byYear.get(y)!);
    if (f.lastModified && (!lastModified || Date.parse(f.lastModified) > Date.parse(lastModified))) lastModified = f.lastModified;
    const table = parseCsv(Buffer.from(decodeText(await readFile(f.path)), "utf8"));
    const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
    const ix = (name: string) => header.indexOf(name);
    const iMonth = ix("month");
    const iDistrict = ix("district");
    const iCases = ix("cases");
    const iParcels = ix("temaxia");
    const iDeclared = ix("total declared amount");
    const iAccepted = ix("total accepted amount");
    if ([iMonth, iDistrict, iCases].some((i) => i < 0)) throw new Error(`Unexpected columns in the ${y} sales file: ${table[0]?.join(", ")}`);
    for (const r of table.slice(1)) {
      const m = /^(\d{1,2})\/(\d{4})$/.exec((r[iMonth] ?? "").trim());
      const transfers = num(r[iCases]);
      if (!m || transfers === undefined) continue; // months not yet published are blank
      rows.push({
        month: `${m[2]}-${m[1].padStart(2, "0")}`,
        district: (r[iDistrict] ?? "").trim(),
        transfers,
        parcels: num(r[iParcels]) ?? 0,
        declared: num(r[iDeclared]) ?? 0,
        accepted: num(r[iAccepted]) ?? 0,
      });
    }
  }
  if (rows.length === 0) throw new Error("No published months in the requested range.");
  const latestMonth = rows.reduce((a, r) => (r.month > a ? r.month : a), "");

  // default range: the twelve months up to the latest published month
  let start = from;
  let end = to;
  if (!start && !end) {
    end = latestMonth;
    const [y, m] = latestMonth.split("-").map(Number);
    const startQ = new Date(Date.UTC(y, m - 1 - 11, 1));
    start = startQ.toISOString().slice(0, 7);
  }
  const inRange = rows.filter((r) => (!start || r.month >= start) && (!end || r.month <= end));

  const groups = new Map<string, MonthRow & { months: Set<string> }>();
  for (const r of inRange) {
    const d = DISTRICTS.find((x) => x.el === r.district);
    if (district && d !== district) continue;
    const p = periodOf(r.month, groupBy);
    for (const label of district ? [district.en] : [d?.en ?? r.district, "All districts"]) {
      const k = `${p}|${label}`;
      const g = groups.get(k) ?? { month: p, district: label, transfers: 0, parcels: 0, declared: 0, accepted: 0, months: new Set<string>() };
      g.transfers += r.transfers;
      g.parcels += r.parcels;
      g.declared += r.declared;
      g.accepted += r.accepted;
      g.months.add(r.month);
      groups.set(k, g);
    }
  }
  const order = [...DISTRICTS.map((d) => d.en), "All districts"];
  const out = [...groups.values()]
    .sort((a, b) => a.month.localeCompare(b.month) || order.indexOf(a.district) - order.indexOf(b.district))
    .map((g) => ({
      period: g.month,
      district: g.district,
      months_with_data: groupBy === "month" ? undefined : g.months.size,
      transfers: g.transfers,
      parcels: g.parcels,
      declared_value_eur: round(g.declared),
      accepted_value_eur: round(g.accepted),
      avg_declared_value_per_transfer_eur: g.transfers ? round(g.declared / g.transfers) : null,
    }));

  return {
    what: "Property sale transfers registered at the Department of Lands and Surveys, by district. All property types together (no split into apartments, houses or land). Declared value is the price stated by the parties; accepted value is the value accepted by the Department.",
    group_by: groupBy,
    range: { from: start ?? inRange[0]?.month, to: end ?? latestMonth },
    latest_month_published: latestMonth,
    rows: out,
    source: {
      dataset: ds.title,
      publisher: ds.publisher,
      dataset_url: ds.url,
      dataset_last_updated: ds.modified?.slice(0, 10),
      file_last_modified: lastModified,
      licence: ds.resources[0]?.licence,
    },
  };
}
