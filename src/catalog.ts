import { readFile } from "node:fs/promises";
import type { CachedFile, DataSource } from "./http.js";
import { DAY_MS } from "./http.js";
import { fold, foldWords, isGreek, tokens, truncate } from "./text.js";

/** data.gov.cy publishes its whole catalogue as one DCAT-AP JSON file. This URL redirects to it. */
export const CATALOG_URL = "https://data.gov.cy/data.json";
export const PORTAL = "https://data.gov.cy";

export interface Resource {
  id: string;
  title: string;
  format: string;
  /** Direct file link, when the resource is a file. */
  downloadUrl?: string;
  /** Portal page for the resource (or the external API for statistics tables). */
  pageUrl: string;
  bytes?: number;
  licence?: string;
  datasetId: string;
}

export interface Dataset {
  id: string;
  url: string;
  /** The catalogue's own link for the dataset (for CYSTAT tables, the PxWeb page). */
  sourceUrl?: string;
  title: string;
  description: string;
  publisher: string;
  issued?: string;
  modified?: string;
  frequency?: string;
  themes: string[];
  keywords: string[];
  languages: string[];
  resources: Resource[];
  /** folded search text with a leading space, so " stem" matches at word starts */
  hayTitle: string;
  hay: string;
}

const FREQUENCIES: Record<string, string> = {
  "R/P1D": "daily",
  "R/P1W": "weekly",
  "R/P2W": "every two weeks",
  "R/P1M": "monthly",
  "R/P3M": "quarterly",
  "R/P4M": "every four months",
  "R/P6M": "every six months",
  "R/P1Y": "yearly",
  "R/P2Y": "every two years",
  "R/PT1S": "continuously",
  irregular: "irregular",
};

const LICENCES: Record<string, string> = {
  "https://creativecommons.org/licenses/by/4.0/": "CC BY 4.0",
  "https://creativecommons.org/licenses/by-sa/4.0/": "CC BY-SA 4.0",
};

export function licenceName(url: string | undefined): string | undefined {
  if (!url) return undefined;
  return LICENCES[url] ?? url;
}

/**
 * English words agents are likely to use, mapped to folded Greek stems that
 * appear in catalogue titles (almost all titles are Greek only).
 */
export const EN_TO_EL: Record<string, string[]> = {
  company: ["εταιρει", "εταιρι"],
  companies: ["εταιρει", "εταιρι"],
  business: ["επιχειρησ", "εμπορικ"],
  register: ["μητρω"],
  registry: ["μητρω"],
  tourism: ["τουρισ"],
  tourist: ["τουρισ"],
  tourists: ["τουρισ"],
  arrivals: ["αφιξ"],
  hotel: ["ξενοδοχ"],
  hotels: ["ξενοδοχ"],
  property: ["ακινητ"],
  properties: ["ακινητ"],
  "real estate": ["ακινητ"],
  land: ["κτηματολογ", "γη"],
  sales: ["πωλησ"],
  sale: ["πωλησ"],
  prices: ["τιμ"],
  price: ["τιμ"],
  inflation: ["τιμων καταναλωτη"],
  cpi: ["τιμων καταναλωτη"],
  population: ["πληθυσμ"],
  census: ["απογραφ"],
  unemployment: ["ανεργ"],
  employment: ["απασχολ"],
  wages: ["απολαβ", "μισθ"],
  salaries: ["απολαβ", "μισθ"],
  pension: ["συνταξ"],
  pensions: ["συνταξ"],
  crime: ["εγκλημ"],
  police: ["αστυνομ"],
  traffic: ["τροχαι", "κυκλοφορ"],
  accidents: ["ατυχηματ"],
  road: ["οδικ", "δρομ"],
  roads: ["οδικ", "δρομ"],
  vehicles: ["οχηματ"],
  cars: ["αυτοκινητ", "οχηματ"],
  bus: ["λεωφορει"],
  buses: ["λεωφορει"],
  transport: ["μεταφορ"],
  airport: ["αεροδρομ", "αερολιμεν"],
  airports: ["αεροδρομ", "αερολιμεν"],
  aviation: ["αεροπορ"],
  port: ["λιμαν"],
  ports: ["λιμαν"],
  shipping: ["ναυτιλ"],
  water: ["υδατ", "νερ"],
  dams: ["φραγμ"],
  rainfall: ["βροχοπτωσ"],
  weather: ["μετεωρολογ", "καιρ"],
  air: ["ατμοσφαιρ", "αερ"],
  "air quality": ["ατμοσφαιρικων ρυπων", "ποιοτητα του αερα", "ποιοτητα αερα"],
  pollution: ["ρυπαν", "ρυπ"],
  house: ["κατοικ"],
  houses: ["κατοικ"],
  housing: ["κατοικ", "στεγασ"],
  homes: ["κατοικ"],
  rent: ["ενοικ"],
  rents: ["ενοικ"],
  environment: ["περιβαλλ"],
  waste: ["αποβλητ", "αποβλ"],
  forest: ["δασ"],
  forests: ["δασ"],
  fires: ["πυρκαγι"],
  fire: ["πυρκαγι", "πυροσβεστ"],
  energy: ["ενεργει"],
  electricity: ["ηλεκτρ"],
  fuel: ["καυσιμ", "πετρελαιοειδ"],
  petrol: ["πετρελαιοειδ", "βενζιν"],
  health: ["υγει"],
  hospital: ["νοσοκομει"],
  hospitals: ["νοσοκομει"],
  pharmacy: ["φαρμακει"],
  pharmacies: ["φαρμακει"],
  medicines: ["φαρμακ"],
  doctors: ["ιατρ"],
  school: ["σχολ"],
  schools: ["σχολ"],
  education: ["εκπαιδευσ", "παιδει"],
  students: ["μαθητ", "φοιτητ"],
  university: ["πανεπιστημ"],
  budget: ["προυπολογισμ"],
  contracts: ["συμβασ"],
  tenders: ["προσφορ", "συμβασ"],
  procurement: ["προμηθει", "συμβασ"],
  trade: ["εμπορι"],
  imports: ["εισαγωγ"],
  exports: ["εξαγωγ"],
  gdp: ["ακαθαριστο εγχωριο προιον"],
  agriculture: ["γεωργ"],
  wine: ["οιν", "κρασ"],
  fish: ["αλιει", "ψαρ"],
  fishing: ["αλιει"],
  animals: ["ζω"],
  beaches: ["παραλι", "ακτ"],
  beach: ["παραλι", "ακτ"],
  municipality: ["δημο"],
  municipalities: ["δημο"],
  elections: ["εκλογ"],
  births: ["γεννησ"],
  deaths: ["θανατ"],
  marriages: ["γαμ"],
  migration: ["μεταναστ"],
  immigration: ["μεταναστ"],
  court: ["δικαστ"],
  courts: ["δικαστ"],
  map: ["χαρτ"],
  maps: ["χαρτ"],
  addresses: ["διευθυνσ"],
  postcodes: ["ταχυδρομικ"],
  nicosia: ["λευκωσια"],
  limassol: ["λεμεσ"],
  larnaca: ["λαρνακ"],
  paphos: ["παφ"],
  famagusta: ["αμμοχωστ"],
  statistics: ["στατιστικ"],
  monthly: ["μηνιαια"],
  annual: ["ετησια"],
  yearly: ["ετησια"],
  quarterly: ["τριμηνιαια"],
};

/** English names for the larger publishers, so agents can filter in English. */
export const PUBLISHER_ALIASES: Record<string, string> = {
  "statistical service": "στατιστικη υπηρεσια",
  cystat: "στατιστικη υπηρεσια",
  "land registry": "κτηματολογιου και χωρομετριασ",
  "lands and surveys": "κτηματολογιου και χωρομετριασ",
  "registrar of companies": "εφορου εταιρειων",
  treasury: "γενικο λογιστηριο",
  "environment department": "τμημα περιβαλλοντοσ",
  "department of environment": "τμημα περιβαλλοντοσ",
  police: "αστυνομια κυπρου",
  "forestry department": "τμημα δασων",
  "water development": "αναπτυξεωσ υδατων",
  "civil aviation": "πολιτικησ αεροποριασ",
  customs: "τελωνειων",
  "ministry of health": "υπουργειο υγειασ",
  "ministry of interior": "υπουργειο εσωτερικων",
  "nicosia municipality": "δημοσ λευκωσιασ",
  "social insurance": "κοινωνικων ασφαλισεων",
  "labour inspection": "επιθεωρησησ εργασιασ",
  "road transport": "οδικων μεταφορων",
  "deputy ministry of tourism": "υφυπουργειο τουρισμου",
};

type Json = Record<string, any>;

function asArray<T>(x: T | T[] | undefined | null): T[] {
  if (x == null) return [];
  return Array.isArray(x) ? x : [x];
}

function lastSegment(u: string): string {
  return u.replace(/\/+$/, "").split("/").pop() ?? u;
}

/** Turn the DCAT-AP JSON into plain dataset objects. */
export function parseCatalog(doc: Json): Dataset[] {
  const resById = new Map<string, Json>();
  for (const d of asArray<Json>(doc["dcat:Distribution"])) {
    const access = d["dcat:accessURL"]?.["@rdf:resource"];
    if (access) resById.set(lastSegment(access), d);
  }
  const datasets: Dataset[] = [];
  for (const wrapper of asArray<Json>(doc["dcat:Catalog"]?.["dcat:dataset"])) {
    const x = wrapper["dcat:Dataset"] ?? wrapper;
    const id: string = x["dct:identifier"];
    if (!id) continue;
    const publisher = asArray<Json>(x["dct:publisher"])
      .map((p) => p["foaf:Agent"]?.["foaf:name"])
      .filter(Boolean)
      .join(", ")
      .trim();
    const resources: Resource[] = [];
    for (const ref of asArray<Json>(x["dcat:Distribution"])) {
      const link: string | undefined = ref["@rdf:resource"];
      if (!link) continue;
      const rid = lastSegment(link);
      const r = resById.get(rid);
      if (!r) continue;
      const size = Number(r["dcat:byteSize"]?.["#"]);
      resources.push({
        id: rid,
        title: String(r["dct:title"] ?? "").trim(),
        format: String(r["dct:format"]?.["dct:MediaTypeOrExtent"]?.["rdf:value"] ?? "").trim().toLowerCase(),
        downloadUrl: r["dcat:downloadURL"]?.["@rdf:resource"],
        pageUrl: r["dcat:accessURL"]?.["@rdf:resource"] ?? link,
        bytes: Number.isFinite(size) && size > 0 ? size : undefined,
        licence: licenceName(r["dct:license"]?.["@rdf:resource"]),
        datasetId: id,
      });
    }
    const title = String(x["dct:title"] ?? "").trim();
    const description = String(x["dct:description"] ?? "").trim();
    const keywords = asArray<string>(x["dcat:keyword"]).map(String);
    const themes = asArray<Json>(x["dcat:theme"])
      .map((t) => t["skos:Concept"]?.["skos:prefLabel"])
      .filter(Boolean);
    const freq = x["dct:accrualPeriodicity"]?.["dct:Frequency"]?.["rdf:value"];
    const languages = asArray<Json>(x["dct:language"])
      .map((l) => l["dct:LinguisticSystem"]?.["rdf:language"])
      .filter(Boolean);
    datasets.push({
      id,
      url: `${PORTAL}/el/dataset/i/${id}`,
      sourceUrl: x["@rdf:about"],
      title,
      description,
      publisher,
      issued: x["dct:issued"]?.["#"],
      modified: x["dct:modified"]?.["#"],
      frequency: freq ? (FREQUENCIES[freq] ?? freq) : undefined,
      themes,
      keywords,
      languages,
      resources,
      hayTitle: ` ${foldWords(title)}`,
      hay: ` ${foldWords([title, description, keywords.join(" "), publisher, themes.join(" ")].join(" "))}`,
    });
  }
  return datasets;
}

export interface SearchOptions {
  query?: string;
  organisation?: string;
  updatedSince?: string;
  format?: string;
  limit?: number;
  offset?: number;
}

function expandToken(t: string): string[] {
  const alts = new Set<string>([t]);
  for (const g of EN_TO_EL[t] ?? []) alts.add(g);
  // light English plural handling
  if (t.endsWith("s") && EN_TO_EL[t.slice(0, -1)]) for (const g of EN_TO_EL[t.slice(0, -1)]) alts.add(g);
  return [...alts];
}

function publisherNeedle(org: string): string {
  const f = fold(org);
  for (const [en, el] of Object.entries(PUBLISHER_ALIASES)) if (f.includes(en)) return el;
  return f;
}

export function searchDatasets(all: Dataset[], o: SearchOptions): { total: number; results: Dataset[] } {
  let list = all;
  if (o.organisation) {
    const needle = publisherNeedle(o.organisation);
    list = list.filter((d) => fold(d.publisher).includes(needle));
  }
  if (o.updatedSince) {
    const since = o.updatedSince;
    list = list.filter((d) => (d.modified ?? "").slice(0, since.length) >= since);
  }
  if (o.format) {
    const f = o.format.toLowerCase().replace(/^\./, "");
    list = list.filter((d) => d.resources.some((r) => r.format === f));
  }

  let scored: { d: Dataset; score: number }[];
  const q = o.query?.trim();
  if (q) {
    // keep two-word English phrases ("real estate") together before splitting
    let rest = fold(q);
    const groups: string[][] = [];
    for (const phrase of Object.keys(EN_TO_EL).filter((k) => k.includes(" "))) {
      if (rest.includes(phrase)) {
        groups.push([phrase, ...EN_TO_EL[phrase]]);
        rest = rest.replace(phrase, " ");
      }
    }
    for (const t of tokens(rest)) if (t.length > 1) groups.push(expandToken(t));

    const hit = (d: Dataset, g: string[]) => g.some((a) => d.hay.includes(` ${a}`));
    // rare words count more than common ones (inverse document frequency)
    const weights = groups.map((g) => Math.log((list.length + 1) / (1 + list.filter((d) => hit(d, g)).length)) + 0.1);
    const scoreOf = (d: Dataset, requireAll: boolean): number => {
      let score = 0;
      let matched = 0;
      groups.forEach((g, gi) => {
        const inTitle = g.some((a) => d.hayTitle.includes(` ${a}`));
        const inAny = inTitle || hit(d, g);
        if (inAny) matched++;
        score += (inTitle ? 3 : inAny ? 1 : 0) * weights[gi];
      });
      if (requireAll && matched < groups.length) return 0;
      return score;
    };
    scored = list.map((d) => ({ d, score: scoreOf(d, true) })).filter((x) => x.score > 0);
    if (scored.length === 0) scored = list.map((d) => ({ d, score: scoreOf(d, false) })).filter((x) => x.score > 0);
  } else {
    scored = list.map((d) => ({ d, score: 0 }));
  }
  scored.sort((a, b) => b.score - a.score || (b.d.modified ?? "").localeCompare(a.d.modified ?? ""));
  const offset = o.offset ?? 0;
  const limit = o.limit ?? 10;
  return { total: scored.length, results: scored.slice(offset, offset + limit).map((x) => x.d) };
}

/** Title fields: Greek and English when present. The portal publishes most titles in Greek only. */
export function titles(title: string): { title_el?: string; title_en?: string } {
  return isGreek(title) ? { title_el: title } : { title_en: title };
}

export function datasetSummary(d: Dataset) {
  return {
    id: d.id,
    ...titles(d.title),
    publisher: d.publisher,
    last_updated: d.modified?.slice(0, 10),
    update_frequency: d.frequency,
    formats: [...new Set(d.resources.map((r) => r.format).filter(Boolean))],
    resources: d.resources.length,
    statistics_table: cystatTable(d),
    url: d.url,
  };
}

/** For CYSTAT datasets, the table reference to use with describe_statistics / query_statistics. */
export function cystatTable(d: Dataset): string | undefined {
  const m = /\/pxweb\/(?:en|el)\/8\.CYSTAT-DB\/8\.CYSTAT-DB__([^/]+)\/(\d+)[EG]\.px/i.exec(d.sourceUrl ?? "");
  return m ? `${decodeURIComponent(m[1]).split("__").join("/")}/${m[2]}` : undefined;
}

export function datasetDetail(d: Dataset, maxResources = 50) {
  const licences = [...new Set(d.resources.map((r) => r.licence).filter(Boolean))];
  return {
    id: d.id,
    ...titles(d.title),
    description: d.description && d.description !== d.title ? truncate(d.description, 1500) : undefined,
    publisher: d.publisher,
    first_published: d.issued?.slice(0, 10),
    last_updated: d.modified?.slice(0, 10),
    update_frequency: d.frequency,
    themes: d.themes,
    keywords: d.keywords.length ? d.keywords : undefined,
    licence: licences.join(", ") || undefined,
    url: d.url,
    statistics_table: cystatTable(d),
    resource_count: d.resources.length,
    resources: d.resources.slice(0, maxResources).map((r) => ({
      id: r.id,
      title: r.title,
      format: r.format,
      download_url: r.downloadUrl,
      page_url: r.downloadUrl ? undefined : r.pageUrl,
      size_bytes: r.bytes,
      readable_with_read_resource: Boolean(r.downloadUrl) && ["csv", "json", "xlsx", "txt"].includes(r.format),
    })),
    resources_truncated: d.resources.length > maxResources ? d.resources.length - maxResources : undefined,
  };
}

/** Keeps the parsed catalogue in memory and refreshes it at most once a day. */
export class Catalog {
  private datasets?: Dataset[];
  private byId = new Map<string, Dataset>();
  private byResource = new Map<string, Resource>();
  private byDownload = new Map<string, Resource>();
  private file?: CachedFile;
  private loading?: Promise<void>;
  private loadedAt = 0;

  constructor(
    private readonly source: DataSource,
    private readonly url = CATALOG_URL,
  ) {}

  async all(): Promise<Dataset[]> {
    await this.ensure();
    return this.datasets!;
  }

  get fileInfo(): CachedFile | undefined {
    return this.file;
  }

  private async ensure(): Promise<void> {
    if (this.datasets && Date.now() - this.loadedAt < DAY_MS) return;
    if (!this.loading) {
      this.loading = this.load().finally(() => (this.loading = undefined));
    }
    await this.loading;
  }

  private async load(): Promise<void> {
    const f = await this.source.file(this.url);
    const changed = !this.file || f.etag !== this.file.etag || f.lastModified !== this.file.lastModified || f.bytes !== this.file.bytes;
    if (changed || !this.datasets) {
      const doc = JSON.parse((await readFile(f.path, "utf8")).replace(/^﻿/, ""));
      const datasets = parseCatalog(doc);
      this.byId.clear();
      this.byResource.clear();
      this.byDownload.clear();
      for (const d of datasets) {
        this.byId.set(d.id, d);
        for (const r of d.resources) {
          this.byResource.set(r.id, r);
          if (r.downloadUrl) this.byDownload.set(r.downloadUrl, r);
        }
      }
      this.datasets = datasets;
    }
    this.file = f;
    this.loadedAt = Date.now();
  }

  /** Accepts a dataset UUID or any portal URL that ends with one. */
  async dataset(idOrUrl: string): Promise<Dataset | undefined> {
    await this.ensure();
    const id = lastSegment(idOrUrl.trim());
    return this.byId.get(id) ?? this.byId.get(idOrUrl.trim());
  }

  /** Accepts a resource UUID, a resource page URL or a download URL. */
  async resource(ref: string): Promise<{ resource: Resource; dataset: Dataset } | undefined> {
    await this.ensure();
    const t = ref.trim();
    const r = this.byDownload.get(t) ?? this.byResource.get(lastSegment(t));
    if (!r) return undefined;
    return { resource: r, dataset: this.byId.get(r.datasetId)! };
  }
}
