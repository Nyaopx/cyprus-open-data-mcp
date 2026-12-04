import { readFile } from "node:fs/promises";
import readXlsxFile from "read-excel-file/node";
import type { Catalog, Dataset, Resource } from "./catalog.js";
import { titles } from "./catalog.js";
import { parseCsv, rowsToObjects } from "./csv.js";
import type { DataSource } from "./http.js";
import { TooLargeError, assertAllowedUrl, decodeText } from "./http.js";
import { fold, truncate } from "./text.js";

/** Previews are capped so one call cannot pull a huge file. */
export const MAX_PREVIEW_BYTES = 50 * 1024 * 1024;
export const MAX_ROWS = 200;
const MAX_CELL = 300;

export interface ReadOptions {
  resource: string;
  limit?: number;
  offset?: number;
  columns?: string[];
  filter?: Record<string, string>;
  sheet?: string;
}

type Cell = string | number | boolean | null;

interface Table {
  columns: string[];
  records: Record<string, Cell>[];
  sheets?: string[];
  sheet?: string;
}

function formatFromUrl(url: string): string {
  const m = /\.([a-z0-9]+)(?:$|\?)/i.exec(decodeURIComponent(url));
  return m ? m[1].toLowerCase() : "";
}

function cellToValue(v: unknown): Cell {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "number" || typeof v === "boolean") return v;
  return String(v);
}

/** Pick the header row: the first of the top rows with the most filled cells. Skips title rows above the table. */
function headerIndex(rows: unknown[][]): number {
  let best = 0;
  let bestCount = -1;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const c = rows[i].filter((v) => v !== null && v !== undefined && String(v).trim() !== "").length;
    if (c > bestCount) {
      best = i;
      bestCount = c;
    }
  }
  return best;
}

async function readXlsx(path: string, sheet?: string): Promise<Table> {
  const sheets = await readXlsxFile(path);
  if (sheets.length === 0) return { columns: [], records: [], sheets: [] };
  const names = sheets.map((s) => s.sheet);
  let chosen = sheets[0];
  if (sheet) {
    const f = fold(sheet);
    const hit = sheets.find((s) => fold(s.sheet) === f) ?? sheets.find((s) => fold(s.sheet).includes(f));
    if (!hit) throw new Error(`Sheet "${sheet}" not found. Sheets: ${names.join(", ")}`);
    chosen = hit;
  }
  const rows = chosen.data as unknown[][];
  const h = headerIndex(rows);
  const stringRows = rows.slice(h).map((r) => r.map((v) => cellToValue(v)));
  const header = (stringRows[0] ?? []).map((v) => (v == null ? "" : String(v)));
  const { columns } = rowsToObjects([header]);
  const records = stringRows
    .slice(1)
    .filter((r) => r.some((v) => v !== null && v !== ""))
    .map((r) => {
      const o: Record<string, Cell> = {};
      columns.forEach((c, i) => (o[c] = r[i] ?? null));
      return o;
    });
  return { columns, records, sheets: names, sheet: chosen.sheet };
}

function readJson(text: string): Table {
  const doc = JSON.parse(text);
  let arr: unknown[] | undefined = Array.isArray(doc) ? doc : undefined;
  if (!arr && doc && typeof doc === "object") {
    // find the largest array of objects up to two levels deep
    let best: unknown[] | undefined;
    const visit = (o: Record<string, unknown>, depth: number) => {
      for (const v of Object.values(o)) {
        if (Array.isArray(v) && v.length && typeof v[0] === "object" && (!best || v.length > best.length)) best = v;
        else if (v && typeof v === "object" && !Array.isArray(v) && depth < 2) visit(v as Record<string, unknown>, depth + 1);
      }
    };
    visit(doc as Record<string, unknown>, 0);
    arr = best;
  }
  if (!arr) return { columns: ["value"], records: [{ value: truncate(JSON.stringify(doc), 4000) }] };
  const columns: string[] = [];
  const seen = new Set<string>();
  const records = arr.map((item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const o: Record<string, Cell> = {};
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        if (!seen.has(k)) {
          seen.add(k);
          columns.push(k);
        }
        o[k] = v !== null && typeof v === "object" ? JSON.stringify(v) : cellToValue(v);
      }
      return o;
    }
    if (!seen.has("value")) {
      seen.add("value");
      columns.push("value");
    }
    return { value: cellToValue(typeof item === "object" ? JSON.stringify(item) : item) };
  });
  return { columns, records };
}

function resolveColumn(columns: string[], wanted: string): string | undefined {
  const f = fold(wanted);
  return columns.find((c) => c === wanted) ?? columns.find((c) => fold(c) === f) ?? columns.find((c) => fold(c).includes(f));
}

export async function readResource(source: DataSource, catalog: Catalog, o: ReadOptions) {
  const found = await catalog.resource(o.resource);
  let resource: Resource | undefined = found?.resource;
  let dataset: Dataset | undefined = found?.dataset;
  let url = resource?.downloadUrl;
  if (!found) {
    if (/^https?:\/\//.test(o.resource)) {
      assertAllowedUrl(o.resource);
      url = o.resource;
    } else {
      throw new Error(`Unknown resource "${o.resource}". Pass a resource id from get_dataset, or its download_url.`);
    }
  }
  if (!url) {
    return {
      resource: resource?.id,
      title: resource?.title,
      format: resource?.format,
      readable: false,
      reason: `This resource is a ${resource?.format || "link"} (web service or page), not a downloadable file, so it cannot be previewed here. Open it directly.`,
      page_url: resource?.pageUrl,
    };
  }
  const format = (resource?.format || formatFromUrl(url)).toLowerCase();
  if (!["csv", "json", "xlsx", "txt", "geojson"].includes(format)) {
    return {
      resource: resource?.id,
      title: resource?.title,
      format,
      readable: false,
      reason: `Previews support CSV, JSON and XLSX. This resource is "${format}". Download it from download_url.`,
      download_url: url,
    };
  }

  let file;
  try {
    file = await source.file(url, { maxBytes: MAX_PREVIEW_BYTES });
  } catch (err) {
    if (err instanceof TooLargeError) {
      return {
        resource: resource?.id,
        title: resource?.title,
        readable: false,
        reason: `The file is larger than ${MAX_PREVIEW_BYTES / 1024 / 1024} MB, too big to preview. For the company register use search_companies and get_company.`,
        download_url: url,
      };
    }
    throw err;
  }

  let table: Table;
  if (format === "xlsx") {
    table = await readXlsx(file.path, o.sheet);
  } else {
    const buf = await readFile(file.path);
    if (format === "json" || format === "geojson") {
      table = readJson(decodeText(buf));
    } else {
      const text = decodeText(buf);
      const { columns, records } = rowsToObjects(parseCsv(Buffer.from(text, "utf8")));
      table = { columns, records };
    }
  }

  let records = table.records;
  if (o.filter && Object.keys(o.filter).length) {
    const conds = Object.entries(o.filter).map(([col, val]) => {
      const c = resolveColumn(table.columns, col);
      if (!c) throw new Error(`Filter column "${col}" not found. Columns: ${table.columns.join(", ")}`);
      return { c, v: fold(String(val)) };
    });
    records = records.filter((r) => conds.every(({ c, v }) => fold(String(r[c] ?? "")).includes(v)));
  }

  let columns = table.columns;
  if (o.columns?.length) {
    columns = o.columns.map((w) => {
      const c = resolveColumn(table.columns, w);
      if (!c) throw new Error(`Column "${w}" not found. Columns: ${table.columns.join(", ")}`);
      return c;
    });
  }

  const offset = Math.max(0, o.offset ?? 0);
  const limit = Math.min(Math.max(1, o.limit ?? 20), MAX_ROWS);
  const page = records.slice(offset, offset + limit).map((r) => {
    const out: Record<string, Cell> = {};
    for (const c of columns) {
      const v = r[c] ?? null;
      out[c] = typeof v === "string" ? truncate(v, MAX_CELL) : v;
    }
    return out;
  });

  return {
    resource: resource?.id,
    ...(resource ? { title: resource.title } : {}),
    dataset: dataset ? { id: dataset.id, ...titles(dataset.title), publisher: dataset.publisher, last_updated: dataset.modified?.slice(0, 10) } : undefined,
    format,
    sheet: table.sheet,
    sheets: table.sheets && table.sheets.length > 1 ? table.sheets : undefined,
    file_last_modified: file.lastModified,
    columns: table.columns,
    total_rows: table.records.length,
    matched_rows: records.length,
    offset,
    returned: page.length,
    next_offset: offset + page.length < records.length ? offset + page.length : undefined,
    rows: page,
    licence: resource?.licence,
    download_url: url,
  };
}
