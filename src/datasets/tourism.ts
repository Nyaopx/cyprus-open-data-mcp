import { readFile } from "node:fs/promises";
import type { DataSource } from "../http.js";
import { fold, parseDateInput } from "../text.js";

/**
 * Statistical Service of Cyprus (CYSTAT) table "Arrivals of Tourists by Country
 * of Usual Residence, Monthly", read through CYSTAT's PxWeb API (the portal lists
 * it as dataset eac58c16-1e4c-4524-9800-aife2021010G).
 */
export const TOURISM_TABLE_URL = "https://cystatdb.cystat.gov.cy/api/v1/en/8.CYSTAT-DB/Tourism/Tourists/Monthly/2021010E.px";
export const TOURISM_DATASET_URL = "https://data.gov.cy/el/dataset/i/eac58c16-1e4c-4524-9800-aife2021010G";

interface PxVariable {
  code: string;
  text: string;
  values: string[];
  valueTexts: string[];
  time?: boolean;
}

interface PxMeta {
  title: string;
  variables: PxVariable[];
}

interface PxData {
  data: { key: string[]; values: string[] }[];
  metadata?: { updated?: string; source?: string }[];
}

export interface TourismOptions {
  country?: string;
  from?: string;
  to?: string;
  groupBy?: "month" | "year";
}

/** Country labels carry notes like "(It is included in the E.U. since 2007 )". Keep the name, drop the notes. */
export function cleanCountry(label: string): string {
  return label.replace(/\s*\(.*$/, "").trim();
}

const COUNTRY_ALIASES: Record<string, string> = {
  uk: "united kingdom",
  britain: "united kingdom",
  "great britain": "united kingdom",
  england: "united kingdom",
  usa: "united states",
  us: "united states",
  america: "united states",
  uae: "united arab emirates",
  eu: "e.u. countries",
  "european union": "e.u. countries",
  all: "total",
  "all countries": "total",
};

function pxMonthToIso(code: string): string {
  // 2026M10 -> 2026-10
  const m = /^(\d{4})M(\d{2})$/.exec(code);
  return m ? `${m[1]}-${m[2]}` : code;
}

export async function getTouristArrivals(source: DataSource, o: TourismOptions) {
  const metaFile = await source.file(TOURISM_TABLE_URL);
  const meta = JSON.parse((await readFile(metaFile.path, "utf8")).replace(/^﻿/, "")) as PxMeta;
  const countryVar = meta.variables.find((v) => !v.time);
  const monthVar = meta.variables.find((v) => v.time);
  if (!countryVar || !monthVar) throw new Error("Unexpected layout of the CYSTAT tourism table.");

  const countries = countryVar.values.map((code, i) => ({ code, label: countryVar.valueTexts[i], name: cleanCountry(countryVar.valueTexts[i]) }));
  let chosen = countries.filter((c) => c.code === countryVar.values[0]); // TOTAL
  if (o.country) {
    const want = COUNTRY_ALIASES[fold(o.country)] ?? fold(o.country);
    const exact = countries.filter((c) => fold(c.name) === want);
    chosen = exact.length ? exact : countries.filter((c) => fold(c.name).includes(want));
    if (chosen.length === 0) {
      throw new Error(`No country matching "${o.country}". Available: ${countries.map((c) => c.name).join(", ")}`);
    }
    chosen = chosen.slice(0, 5);
  }

  const months = monthVar.values.map((code, i) => ({ code, month: pxMonthToIso(monthVar.valueTexts[i]) }));
  const latest = months[months.length - 1].month;
  const from = o.from ? parseDateInput(o.from, "from").slice(0, 7) : undefined;
  const to = o.to ? parseDateInput(o.to, "to").slice(0, 7) : undefined;
  let start = from && from.length === 4 ? `${from}-01` : from;
  const end = to && to.length === 4 ? `${to}-12` : to;
  if (!start && !end) {
    // default: the last 12 published months
    start = months[Math.max(0, months.length - 12)].month;
  }
  const picked = months.filter((m) => (!start || m.month >= start) && (!end || m.month <= end));
  if (picked.length === 0) throw new Error(`No months in range. Data covers ${months[0].month} to ${latest}.`);

  const body = {
    query: [
      { code: countryVar.code, selection: { filter: "item", values: chosen.map((c) => c.code) } },
      { code: monthVar.code, selection: { filter: "item", values: picked.map((m) => m.code) } },
    ],
    response: { format: "json" },
  };
  const data = (await source.postJson(TOURISM_TABLE_URL, body)) as PxData;
  const monthOf = new Map(months.map((m) => [m.code, m.month]));
  const countryOf = new Map(countries.map((c) => [c.code, c.name]));

  const groupBy = o.groupBy ?? "month";
  const agg = new Map<string, { period: string; country: string; arrivals: number | null; months: number; suppressed: number }>();
  for (const d of data.data) {
    const [cc, mc] = d.key;
    const month = monthOf.get(mc) ?? mc;
    const period = groupBy === "year" ? month.slice(0, 4) : month;
    const country = countryOf.get(cc) ?? cc;
    const k = `${country}|${period}`;
    const g = agg.get(k) ?? { period, country, arrivals: 0, months: 0, suppressed: 0 };
    const v = Number(d.values[0]);
    g.months++;
    if (Number.isFinite(v)) g.arrivals = (g.arrivals ?? 0) + v;
    else g.suppressed++;
    agg.set(k, g);
  }
  const rows = [...agg.values()]
    .sort((a, b) => a.country.localeCompare(b.country) || a.period.localeCompare(b.period))
    .map((g) => ({
      period: g.period,
      country: g.country,
      arrivals: g.suppressed === g.months ? null : g.arrivals,
      months: groupBy === "year" ? g.months : undefined,
      note: g.suppressed ? `${g.suppressed} month(s) not published (marked "u" by CYSTAT)` : undefined,
    }));

  return {
    what: "Tourist arrivals in Cyprus by country of usual residence (CYSTAT, Passenger Survey). Arrivals are trips, not unique people.",
    group_by: groupBy,
    countries: chosen.map((c) => c.name),
    range: { from: picked[0].month, to: picked[picked.length - 1].month },
    latest_month_published: latest,
    rows,
    source: {
      table: meta.title,
      publisher: "Statistical Service of Cyprus (CYSTAT)",
      table_updated: data.metadata?.[0]?.updated,
      api_url: TOURISM_TABLE_URL,
      dataset_url: TOURISM_DATASET_URL,
      licence: "CC BY 4.0",
    },
  };
}
