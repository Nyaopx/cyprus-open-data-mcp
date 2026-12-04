import { readFile } from "node:fs/promises";
import type { Catalog } from "../catalog.js";
import type { DataSource } from "../http.js";
import { fold, isGreek } from "../text.js";

/**
 * Generic access to the Statistical Service of Cyprus (CYSTAT) database through
 * its PxWeb API. About 1,000 of the datasets on data.gov.cy are CYSTAT tables;
 * the catalogue only links to them, so these tools read them directly.
 */
export const CYSTAT_API = "https://cystatdb.cystat.gov.cy/api/v1";
export const CYSTAT_DB = "8.CYSTAT-DB";
const DATASET_PREFIX = "eac58c16-1e4c-4524-9800-aife";

export type Lang = "en" | "el";

export interface TableRef {
  /** Folder path inside the database, e.g. "Price Indices/Consumer Price Index". */
  path: string;
  /** Table id without language letter and extension, e.g. "0410070". */
  base: string;
}

interface PxVariable {
  code: string;
  text: string;
  values: string[];
  valueTexts: string[];
  time?: boolean;
  elimination?: boolean;
}

export interface PxMeta {
  title: string;
  variables: PxVariable[];
}

interface PxSearchHit {
  id: string;
  path: string;
  title: string;
  score: number;
  published: string;
}

function idFor(ref: TableRef, lang: Lang): string {
  return `${ref.base}${lang === "el" ? "G" : "E"}.px`;
}

export function tableUrl(ref: TableRef, lang: Lang): string {
  const segs = [CYSTAT_DB, ...ref.path.split("/").filter(Boolean), idFor(ref, lang)].map(encodeURIComponent);
  return `${CYSTAT_API}/${lang}/${segs.join("/")}`;
}

export function tableRefString(ref: TableRef): string {
  return `${ref.path}/${ref.base}`;
}

export function datasetIdFor(ref: TableRef): string {
  return `${DATASET_PREFIX}${ref.base}G`;
}

/** Parse the many ways a table can be named. Returns undefined if a catalogue lookup is needed. */
export function parseTableRef(input: string): TableRef | undefined {
  let s = input.trim();
  // web page link from the catalogue: .../pxweb/el/8.CYSTAT-DB/8.CYSTAT-DB__A__B/0410070G.px/
  const web = /\/pxweb\/(?:en|el)\/8\.CYSTAT-DB\/8\.CYSTAT-DB__([^/]+)\/(\d+)[EG]\.px/i.exec(s);
  if (web) return { path: decodeURIComponent(web[1]).split("__").join("/"), base: web[2] };
  // API link: .../api/v1/en/8.CYSTAT-DB/A/B/0410070E.px
  const api = /\/api\/v1\/(?:en|el)\/8\.CYSTAT-DB\/(.+)\/(\d+)[EG]\.px/i.exec(s);
  if (api) return { path: decodeURIComponent(api[1]), base: api[2] };
  // path form: "Price Indices/Consumer Price Index/0410070E.px" or ".../0410070"
  s = s.replace(/^\/+/, "");
  const m = /^(.+)\/(\d{5,9})[EG]?(?:\.px)?$/i.exec(s);
  if (m) return { path: m[1].replace(/\/+$/, ""), base: m[2] };
  return undefined;
}

export class Cystat {
  constructor(
    private readonly source: DataSource,
    private readonly catalog?: Catalog,
  ) {}

  /** Resolve a table reference, using the catalogue for bare ids and data.gov.cy dataset ids. */
  async resolve(input: string): Promise<TableRef> {
    const direct = parseTableRef(input);
    if (direct) return direct;
    const t = input.trim();
    const bare = /^(\d{5,9})[EG]?(?:\.px)?$/i.exec(t)?.[1];
    const datasetId = bare ? `${DATASET_PREFIX}${bare}G` : t.split("/").pop()!;
    const ds = await this.catalog?.dataset(datasetId);
    const link = ds?.sourceUrl ? parseTableRef(ds.sourceUrl) : undefined;
    if (link) return link;
    throw new Error(
      `Cannot find CYSTAT table "${input}". Use the "table" value returned by search_statistics, e.g. "Price Indices/Consumer Price Index/0410070".`,
    );
  }

  async search(query: string, opts: { lang?: Lang; limit?: number; includeArchive?: boolean }) {
    const lang = opts.lang ?? (isGreek(query) ? "el" : "en");
    const url = `${CYSTAT_API}/${lang}/${CYSTAT_DB}?query=${encodeURIComponent(query.trim())}`;
    const f = await this.source.file(url);
    const hits = JSON.parse((await readFile(f.path, "utf8")).replace(/^﻿/, "")) as PxSearchHit[];
    const rows = hits
      .map((h) => {
        const base = /^(\d+)[EG]\.px$/i.exec(h.id)?.[1] ?? h.id;
        const path = h.path.replace(/^\/+/, "");
        const archive = /(^|\/)archive(\/|$)/i.test(path) || /Αρχείο/i.test(path);
        return { h, base, path, archive };
      })
      .filter((x) => opts.includeArchive || !x.archive)
      // relevance first; among similar scores prefer recently updated tables
      .sort((a, b) => b.h.score - a.h.score || b.h.published.localeCompare(a.h.published));
    const limit = opts.limit ?? 10;
    return {
      total_matches: rows.length,
      tables: rows.slice(0, limit).map((x) => ({
        table: `${x.path}/${x.base}`,
        title: x.h.title,
        folder: x.path,
        updated: x.h.published?.slice(0, 10),
        archive: x.archive || undefined,
      })),
    };
  }

  async meta(ref: TableRef, lang: Lang): Promise<PxMeta> {
    const f = await this.source.file(tableUrl(ref, lang));
    const text = (await readFile(f.path, "utf8")).replace(/^﻿/, "");
    try {
      return JSON.parse(text) as PxMeta;
    } catch {
      throw new Error(`CYSTAT did not return table metadata for ${tableRefString(ref)} (${text.slice(0, 80)}).`);
    }
  }

  async describe(input: string, lang: Lang = "en") {
    const ref = await this.resolve(input);
    const meta = await this.meta(ref, lang);
    return {
      table: tableRefString(ref),
      title: meta.title,
      variables: meta.variables.map((v) => {
        const n = v.values.length;
        const show = (i: number) => (v.values[i] === v.valueTexts[i] ? v.valueTexts[i] : `${v.valueTexts[i]} [${v.values[i]}]`);
        let values: string[];
        if (v.time) values = n <= 6 ? v.valueTexts : [...v.valueTexts.slice(0, 2), "...", ...v.valueTexts.slice(-4)];
        else if (n <= 40) values = v.values.map((_, i) => show(i));
        else values = [...v.values.slice(0, 20).map((_, i) => show(i)), `... ${n - 25} more ...`, ...v.values.slice(-5).map((_, i) => show(n - 5 + i))];
        return { code: v.code, label: v.text, time: v.time || undefined, count: n, values, default: v.time ? "last 12 periods" : `first value only ("${v.valueTexts[0]}")` };
      }),
      how_to_query: "Call query_statistics with filters keyed by variable code or label, e.g. {\"MONTH\": \"last:13\", \"INDICATOR\": [\"% change - same month of previous year\"]}. Use \"*\" for all values, \"latest\" or \"last:N\" for time.",
      api_url: tableUrl(ref, lang),
      dataset_url: `https://data.gov.cy/el/dataset/i/${datasetIdFor(ref)}`,
    };
  }

  async query(input: string, opts: { filters?: Record<string, string | string[]>; limit?: number; lang?: Lang }) {
    const lang = opts.lang ?? "en";
    const ref = await this.resolve(input);
    const meta = await this.meta(ref, lang);
    const limit = Math.min(Math.max(1, opts.limit ?? 200), 1000);
    const filters = opts.filters ?? {};

    const used = new Set<string>();
    const selection = meta.variables.map((v) => {
      const key = Object.keys(filters).find((k) => k === v.code || fold(k) === fold(v.code) || fold(k) === fold(v.text));
      if (key) used.add(key);
      const want = key === undefined ? undefined : filters[key];
      const idx = pickValues(v, want);
      return { v, idx, defaulted: want === undefined };
    });
    const unknown = Object.keys(filters).filter((k) => !used.has(k));
    if (unknown.length) {
      throw new Error(`Unknown variable(s) ${unknown.join(", ")}. Variables: ${meta.variables.map((v) => `${v.code} (${v.text})`).join("; ")}`);
    }
    const cells = selection.reduce((n, s) => n * s.idx.length, 1);
    if (cells > limit) {
      throw new Error(
        `That selection has ${cells} cells, more than the limit of ${limit}. Narrow it: ${selection
          .filter((s) => s.idx.length > 1)
          .map((s) => `${s.v.code} has ${s.idx.length} values`)
          .join(", ")}. Raise limit up to 1000 if needed.`,
      );
    }

    const body = {
      query: selection.map((s) => ({ code: s.v.code, selection: { filter: "item", values: s.idx.map((i) => s.v.values[i]) } })),
      response: { format: "json" },
    };
    const data = (await this.source.postJson(tableUrl(ref, lang), body, { maxAgeMs: 6 * 60 * 60 * 1000 })) as {
      columns: { code: string; text: string; type: string }[];
      data: { key: string[]; values: string[] }[];
      metadata?: { updated?: string; source?: string }[];
    };

    const dimCols = data.columns.filter((c) => c.type !== "c");
    const valueCols = data.columns.filter((c) => c.type === "c");
    const labelOf = new Map(meta.variables.map((v) => [v.code, new Map(v.values.map((code, i) => [code, v.valueTexts[i]]))]));
    let suppressed = 0;
    const rows = data.data.map((d) => {
      const row: Record<string, string | number | null> = {};
      dimCols.forEach((c, i) => (row[c.text] = labelOf.get(c.code)?.get(d.key[i]) ?? d.key[i]));
      valueCols.forEach((c, i) => {
        const raw = (d.values[i] ?? "").trim();
        const n = Number(raw);
        const name = valueCols.length === 1 ? "value" : c.text;
        if (raw !== "" && Number.isFinite(n)) row[name] = n;
        else {
          row[name] = null;
          suppressed++;
        }
      });
      return row;
    });

    // time periods present in the table but without any number yet
    const timeVar = meta.variables.find((v) => v.time);
    const timeCol = timeVar ? dimCols.find((c) => c.code === timeVar.code)?.text : undefined;
    let emptyPeriods: string[] = [];
    if (timeCol) {
      const has = new Map<string, boolean>();
      for (const r of rows) {
        const p = String(r[timeCol]);
        const filled = Object.entries(r).some(([k, v]) => !dimCols.some((c) => c.text === k) && v !== null);
        has.set(p, (has.get(p) ?? false) || filled);
      }
      emptyPeriods = [...has.entries()].filter(([, v]) => !v).map(([p]) => p);
    }

    return {
      table: tableRefString(ref),
      title: meta.title,
      periods_without_data: emptyPeriods.length ? emptyPeriods : undefined,
      selection: Object.fromEntries(
        selection.map((s) => [
          s.v.code,
          s.idx.length > 8 ? `${s.idx.length} values: ${s.v.valueTexts[s.idx[0]]} ... ${s.v.valueTexts[s.idx[s.idx.length - 1]]}` : s.idx.map((i) => s.v.valueTexts[i]),
        ]),
      ),
      defaults_applied: selection.filter((s) => s.defaulted).map((s) => s.v.code),
      rows,
      note: suppressed ? `${suppressed} value(s) are not available or confidential (empty or marked by CYSTAT).` : undefined,
      source: {
        publisher: "Statistical Service of Cyprus (CYSTAT)",
        table_updated: data.metadata?.[0]?.updated,
        api_url: tableUrl(ref, lang),
        dataset_url: `https://data.gov.cy/el/dataset/i/${datasetIdFor(ref)}`,
        licence: "CC BY 4.0",
      },
    };
  }
}

/** Choose value indexes for one variable from a filter. */
export function pickValues(v: PxVariable, want: string | string[] | undefined): number[] {
  const n = v.values.length;
  const all = [...Array(n).keys()];
  if (want === undefined) return v.time ? all.slice(-12) : [0];
  const list = Array.isArray(want) ? want : [want];
  const out = new Set<number>();
  for (const w of list) {
    const s = String(w).trim();
    if (s === "*") return all;
    if (v.time && /^latest$/i.test(s)) {
      out.add(n - 1);
      continue;
    }
    const last = /^last:(\d+)$/i.exec(s);
    if (last) {
      for (const i of all.slice(-Number(last[1]))) out.add(i);
      continue;
    }
    // time ranges like 2025M01..2026M10 or 2024..2026
    const range = /^(.+?)\.\.(.+)$/.exec(s);
    if (v.time && range) {
      const [a, b] = [range[1].trim(), range[2].trim()];
      all.filter((i) => v.valueTexts[i] >= a && v.valueTexts[i].slice(0, b.length) <= b).forEach((i) => out.add(i));
      continue;
    }
    const f = fold(s);
    let hits = all.filter((i) => v.values[i] === s || fold(v.valueTexts[i]) === f);
    if (!hits.length) hits = all.filter((i) => fold(v.valueTexts[i]).startsWith(f));
    if (!hits.length) hits = all.filter((i) => fold(v.valueTexts[i]).includes(f));
    if (!hits.length) {
      const sample = v.valueTexts.length > 30 ? [...v.valueTexts.slice(0, 25), "..."] : v.valueTexts;
      throw new Error(`No value of ${v.code} matches "${s}". Values: ${sample.join(" | ")}`);
    }
    hits.forEach((i) => out.add(i));
  }
  return [...out].sort((a, b) => a - b);
}
