import { readFile } from "node:fs/promises";
import type { Catalog } from "../catalog.js";
import { parseCsv, rowsToObjects } from "../csv.js";
import type { DataSource } from "../http.js";
import { decodeText } from "../http.js";
import { dmyToIso, fold, parseDateInput, round, truncate } from "../text.js";

/** Treasury of the Republic (e-procurement): awarded public contracts, one CSV per year. */
export const CONTRACTS_DATASET_ID = "ea6208d5-3180-4c00-8f89-34e585e1408d";

const CONTRACT_TYPE: Record<string, string> = { "Προμήθειες": "supplies", "Υπηρεσίες": "services", "Έργα": "works" };
const PROCEDURE_EN: Record<string, string> = {
  "Συνοπτική Διαδικασία": "Simplified procedure",
  "Ανοικτή": "Open procedure",
  "Κλειστή": "Restricted procedure",
  "Επισπευσμένη ανοικτή": "Accelerated open procedure",
  "Διαπραγμάτευση χωρίς προηγούμενη δημοσίευση": "Negotiated without prior publication",
  "Διαπραγμάτευση χωρίς προηγούμενη προκήρυξη": "Negotiated without prior call",
  "Διαπραγμάτευση με προηγούμενη προκήρυξη": "Negotiated with prior call",
  "Ειδική Σύμβαση": "Special contract",
  "Ειδική Σύμβαση ΔΣΑ": "Special contract (framework)",
  "Σύμβαση": "Contract",
};

/**
 * Supplier names can be people (sole traders, consultants). The supplier filter
 * only matches names that carry a legal-entity marker, so it cannot be used to
 * look a private person up by name.
 */
const ENTITY_MARKERS = [
  "ltd", "limited", "llc", "l l c", "plc", "inc", "corp", "corporation", "gmbh", "s a", "sa", "ag", "bv", "b v", "srl", "spa", "co",
  "company", "group", "holdings", "associates", "partners", "services", "trading", "enterprises", "international", "university",
  "bank", "authority", "λτδ", "λιμιτεδ", "επε", "αε", "οε", "εε", "εταιρεια", "εταιρια", "οργανισμοσ", "αρχη", "δημοσ", "συνεργατικ",
  "ομιλοσ", "επιχειρησεισ", "υπηρεσιεσ", "ινστιτουτο", "πανεπιστημιο", "τραπεζα", "ταμειο", "κοινοπραξια", "joint venture", "jv",
];

export function looksLikeOrganisation(name: string): boolean {
  const f = ` ${fold(name.replace(/[.,()'"&/\\-]+/g, " "))} `.replace(/\s+/g, " ");
  return ENTITY_MARKERS.some((m) => f.includes(` ${m} `));
}

export interface ContractsOptions {
  query?: string;
  buyer?: string;
  supplier?: string;
  cpv?: string;
  contractType?: "supplies" | "services" | "works";
  awardedFrom?: string;
  awardedTo?: string;
  minValue?: number;
  sort?: "date" | "value";
  summaryBy?: "buyer" | "supplier";
  limit?: number;
  offset?: number;
}

interface Award {
  tender_id: string;
  reference?: string;
  buyer: string;
  buyer_type?: string;
  title: string;
  procedure?: string;
  contract_type?: string;
  published?: string;
  awarded?: string;
  supplier: string;
  awardees_in_tender?: number;
  estimated_value_eur?: number;
  awarded_value_eur?: number;
  cpv: string[];
  above_eu_threshold?: boolean;
  eu_funded?: boolean;
}

function n(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const v = Number(s.replace(/[^\d.-]/g, ""));
  return s.trim() && Number.isFinite(v) ? v : undefined;
}

function yesNo(s: string | undefined): boolean | undefined {
  const f = fold(s ?? "");
  if (["ναι", "yes", "πανω", "above"].includes(f)) return true;
  if (["οχι", "no", "κατω", "below"].includes(f)) return false;
  return undefined;
}

export function toAward(r: Record<string, string>): Award | undefined {
  const g = (k: string) => (r[k] ?? "").trim();
  const id = g("CFTID");
  if (!id) return undefined;
  const ct = g("Contract Type El");
  const proc = g("Procedure El");
  return {
    tender_id: id,
    reference: g("CfT CA Unique ID") || undefined,
    buyer: g("ORGANIZATIONNAME"),
    buyer_type: g("CA_TYPE") || undefined,
    title: truncate(g("CFTTITLE"), 300),
    procedure: PROCEDURE_EN[proc] ?? (proc || undefined),
    contract_type: CONTRACT_TYPE[ct] ?? (ct || undefined),
    published: dmyToIso(g("Date Published")),
    awarded: dmyToIso(g("AWARDDATE")),
    supplier: g("EONAME"),
    awardees_in_tender: n(g("EOs number")),
    estimated_value_eur: n(g("Estimated Value")),
    awarded_value_eur: n(g("AWARDEDCONTRVALUE")),
    cpv: g("CPVCODES").split(/[,;\s]+/).filter(Boolean),
    above_eu_threshold: yesNo(g("Above or Below threshold")),
    eu_funded: yesNo(g("EU funding")),
  };
}

function yearsOfTitle(title: string): number[] {
  const m = /(20\d{2})\s*-\s*(20\d{2})/.exec(title);
  if (m) {
    const out: number[] = [];
    for (let y = Number(m[1]); y <= Number(m[2]); y++) out.push(y);
    return out;
  }
  const y = /(20\d{2})/.exec(title)?.[1];
  return y ? [Number(y)] : [];
}

export async function searchPublicContracts(source: DataSource, catalog: Catalog, o: ContractsOptions) {
  const ds = await catalog.dataset(CONTRACTS_DATASET_ID);
  if (!ds) throw new Error("The public contracts dataset is missing from the catalogue.");

  const files = new Map<string, number[]>();
  for (const r of ds.resources) {
    if (r.format !== "csv" || !r.downloadUrl) continue;
    files.set(r.downloadUrl, yearsOfTitle(r.title));
  }
  const allYears = [...files.values()].flat();
  const maxYear = Math.max(...allYears);

  const from = o.awardedFrom ? parseDateInput(o.awardedFrom, "awarded_from") : undefined;
  const to = o.awardedTo ? parseDateInput(o.awardedTo, "awarded_to") : undefined;
  // default window: the last twelve months covered by the data
  const fromYear = from ? Number(from.slice(0, 4)) : maxYear - 1;
  const toYear = to ? Number(to.slice(0, 4)) : maxYear;

  if (o.supplier && !looksLikeOrganisation(o.supplier)) {
    throw new Error(
      "The supplier filter only accepts organisation names that include a legal form (for example LTD, LIMITED, ΛΤΔ, PLC, LLC). Searching suppliers by a private person's name is not supported.",
    );
  }

  const awards: Award[] = [];
  let lastModified: string | undefined;
  for (const [url, years] of files) {
    if (!years.some((y) => y >= fromYear && y <= toYear)) continue;
    const f = await source.file(url);
    if (f.lastModified && (!lastModified || Date.parse(f.lastModified) > Date.parse(lastModified))) lastModified = f.lastModified;
    const { records } = rowsToObjects(parseCsv(Buffer.from(decodeText(await readFile(f.path)), "utf8")));
    for (const r of records) {
      const a = toAward(r);
      if (a) awards.push(a);
    }
  }
  let latest = awards.reduce((m, a) => (a.awarded && a.awarded > m ? a.awarded : m), "");
  let start = from;
  if (!from && !to && latest) {
    const d = new Date(`${latest}T00:00:00Z`);
    d.setUTCFullYear(d.getUTCFullYear() - 1);
    start = d.toISOString().slice(0, 10);
  }

  const q = o.query ? fold(o.query).split(" ").filter(Boolean) : [];
  const buyer = o.buyer ? fold(o.buyer) : undefined;
  const supplier = o.supplier ? fold(o.supplier.replace(/[.,]/g, " ")).replace(/\s+/g, " ") : undefined;
  // CPV codes are hierarchical: trailing zeros mark a family, so 79340000 covers 79341000, 79342200 and so on
  const cpvDigits = o.cpv?.replace(/\D/g, "").slice(0, 8);
  const cpv = cpvDigits ? cpvDigits.replace(/0+$/, "").padEnd(2, "0") : undefined;

  let hits = awards.filter((a) => {
    // dates are yyyy-mm-dd; bounds may be yyyy, yyyy-mm or yyyy-mm-dd, so compare prefixes
    if (start && (!a.awarded || a.awarded.slice(0, start.length) < start)) return false;
    if (to && (!a.awarded || a.awarded.slice(0, to.length) > to)) return false;
    if (o.contractType && a.contract_type !== o.contractType) return false;
    if (o.minValue !== undefined && (a.awarded_value_eur ?? 0) < o.minValue) return false;
    if (buyer && !fold(a.buyer).includes(buyer)) return false;
    if (supplier) {
      if (!looksLikeOrganisation(a.supplier)) return false;
      if (!fold(a.supplier.replace(/[.,]/g, " ")).replace(/\s+/g, " ").includes(supplier.replace(/\b(ltd|limited)\b/g, "").trim())) return false;
    }
    if (cpv && !a.cpv.some((c) => c.startsWith(cpv))) return false;
    if (q.length) {
      const hay = fold(`${a.title} ${a.reference ?? ""} ${a.buyer}`);
      if (!q.every((t) => hay.includes(t))) return false;
    }
    return true;
  });

  const sort = o.sort ?? "date";
  hits.sort((a, b) =>
    sort === "value"
      ? (b.awarded_value_eur ?? 0) - (a.awarded_value_eur ?? 0)
      : (b.awarded ?? "").localeCompare(a.awarded ?? "") || (b.awarded_value_eur ?? 0) - (a.awarded_value_eur ?? 0),
  );

  const total = hits.reduce((s, a) => s + (a.awarded_value_eur ?? 0), 0);
  const byType: Record<string, { awards: number; value_eur: number }> = {};
  for (const a of hits) {
    const k = a.contract_type ?? "other";
    byType[k] ??= { awards: 0, value_eur: 0 };
    byType[k].awards++;
    byType[k].value_eur += a.awarded_value_eur ?? 0;
  }
  for (const v of Object.values(byType)) v.value_eur = round(v.value_eur);

  let summary: { name: string; awards: number; value_eur: number }[] | undefined;
  if (o.summaryBy) {
    const m = new Map<string, { name: string; awards: number; value_eur: number }>();
    for (const a of hits) {
      const name = o.summaryBy === "buyer" ? a.buyer : a.supplier;
      const k = fold(name);
      const g = m.get(k) ?? { name, awards: 0, value_eur: 0 };
      g.awards++;
      g.value_eur += a.awarded_value_eur ?? 0;
      m.set(k, g);
    }
    summary = [...m.values()].sort((x, y) => y.value_eur - x.value_eur).slice(0, 25).map((g) => ({ ...g, value_eur: round(g.value_eur) }));
  }

  const offset = Math.max(0, o.offset ?? 0);
  const limit = Math.min(Math.max(1, o.limit ?? 20), 100);
  const page = hits.slice(offset, offset + limit);
  latest ||= "unknown";
  return {
    what: "Awarded public contracts reported by Cyprus contracting authorities through the national e-procurement system. One row per award to one supplier; a tender with several lots or winners has several rows.",
    range: { awarded_from: start, awarded_to: to ?? latest },
    latest_award_in_data: latest,
    matched_awards: hits.length,
    total_awarded_value_eur: round(total),
    by_contract_type: byType,
    ...(summary ? { [`top_${o.summaryBy}s_by_value`]: summary } : {}),
    offset,
    returned: page.length,
    next_offset: offset + page.length < hits.length ? offset + page.length : undefined,
    awards: page,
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
