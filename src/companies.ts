import { open } from "node:fs/promises";
import type { Catalog } from "./catalog.js";
import { scanCsvBuffer, scanCsvFile } from "./csv.js";
import type { CachedFile, DataSource } from "./http.js";
import { DAY_MS } from "./http.js";
import { dmyToIso, foldWords } from "./text.js";

/**
 * Registrar of Companies open data, published on data.gov.cy as three CSV files:
 * organisations, officials (directors, secretaries, partners, owners) and
 * registered office addresses. No shareholders are published.
 */
export const REGISTER_DATASET_ID = "340dbc18-9d24-4156-857a-607617412b83";
export const REGISTER_DATASET_URL = `https://data.gov.cy/el/dataset/i/${REGISTER_DATASET_ID}`;

export const REGISTER_FILES = {
  organisations: {
    resourceId: "b48bf3b6-51f2-4368-8eaa-63d61836aaa9",
    fallbackUrl: "https://data.gov.cy/sites/default/files/organisations_104.csv",
  },
  officials: {
    resourceId: "a1deb65d-102b-4e8e-9b9c-5b357d719477",
    fallbackUrl: "https://data.gov.cy/sites/default/files/organisation_officials_90.csv",
  },
  addresses: {
    resourceId: "31d675a2-4335-40ba-b63c-d830d6b5c55d",
    fallbackUrl: "https://data.gov.cy/sites/default/files/registered_office_105.csv",
  },
} as const;

export const TYPE_CODES = ["C", "B", "P", "O", "N"] as const;
export type TypeCode = (typeof TYPE_CODES)[number];

export const TYPE_EN: Record<TypeCode, string> = {
  C: "Company",
  B: "Business name",
  P: "Partnership",
  O: "Overseas company",
  N: "Partnership (business name)",
};

/** Prefixes commonly written in front of registration numbers. */
const PREFIX_TO_TYPE: Record<string, TypeCode[]> = {
  he: ["C"],
  ηε: ["C"],
  ae: ["O"],
  αε: ["O"],
  oe: ["P"],
  οε: ["P"],
  ee: ["P"],
  εε: ["P"],
  bn: ["B", "N"],
};

const LABEL_PREFIX: Partial<Record<TypeCode, string>> = { C: "HE", O: "AE" };

export const SUBTYPE_EN: Record<string, string> = {
  "Ιδιωτική": "Private",
  "Δημόσια": "Public",
  "Ομόρρυθμος": "General partnership",
  "Ετερόρρυθμος": "Limited partnership",
  "Δι΄ Εγγυήσεως Χωρίς Κεφάλαιο": "Limited by guarantee, no share capital",
  "Δι΄ Εγγυήσεως": "Limited by guarantee",
};

export type StatusCategory = "active" | "strike_off_in_progress" | "liquidation_or_administration" | "dissolved_or_struck_off" | "unknown";

export const STATUS: Record<string, { en: string; category: StatusCategory }> = {
  "Εγγεγραμμένη": { en: "Registered", category: "active" },
  "Διαγραμμένη": { en: "Struck off", category: "dissolved_or_struck_off" },
  "Στάληκε επιστολή Υπενθύμισης": { en: "Reminder letter sent before strike-off", category: "strike_off_in_progress" },
  "Δημοσιεύτηκε η Τρίμηνη": { en: "Three-month strike-off notice published", category: "strike_off_in_progress" },
  "Διάλυση λόγω Ολοκλήρωσης Εκούσιας Εκκαθάρισης": { en: "Dissolved after voluntary liquidation", category: "dissolved_or_struck_off" },
  "Εκούσια Εκκαθάριση από Μετόχους": { en: "Members' voluntary liquidation", category: "liquidation_or_administration" },
  "Διαλύθηκε λόγω συγχώνευσης": { en: "Dissolved by merger", category: "dissolved_or_struck_off" },
  "Εκκαθάριση με Διάταγμα Δικαστηρίου": { en: "Liquidation by court order", category: "liquidation_or_administration" },
  "Διάλυση λόγω Ολοκλήρωσης Εκκαθάρισης": { en: "Dissolved after liquidation", category: "dissolved_or_struck_off" },
  "Υπο Διαχείριση": { en: "Under receivership or administration", category: "liquidation_or_administration" },
  "Εκούσια Εκκαθάριση από Πιστωτές": { en: "Creditors' voluntary liquidation", category: "liquidation_or_administration" },
  "Υπο Διαχείριση & Υπο Εκκαθάριση": { en: "Under administration and in liquidation", category: "liquidation_or_administration" },
  "Διορισμός Προσωρινού Εκκαθαριστή": { en: "Provisional liquidator appointed", category: "liquidation_or_administration" },
  "Υπο Εκκαθάριση": { en: "In liquidation", category: "liquidation_or_administration" },
};

export const ROLE_EN: Record<string, string> = {
  "Διευθυντής": "Director",
  "Γραμματέας": "Secretary",
  "Ιδιοκτήτης": "Owner",
  "Ομόρρυθμος Συνέταιρος": "General partner",
  "Ετερόρρυθμος Συνέταιρος": "Limited partner",
  "Αντικαταστάτης Διευθυντής": "Alternate director",
  "Εξουσιοδοτημένο Πρόσωπο": "Authorised person",
  "Βοηθός Γραμματέας": "Assistant secretary",
  "Αναπληρωτής Γραμματέας": "Deputy secretary",
};
const ROLE_ORDER = Object.keys(ROLE_EN);

function dateInt(s: string): number {
  const iso = dmyToIso(s);
  return iso ? Number(iso.replace(/-/g, "")) : 0;
}

function intToIso(n: number): string | undefined {
  if (!n) return undefined;
  const s = String(n);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** Name folding for matching: accents, case, punctuation, and LIMITED / ΛΙΜΙΤΕΔ / ΛΤΔ all read as "ltd". */
export function normName(s: string): string {
  return foldWords(s)
    .split(" ")
    .map((t) => (t === "limited" || t === "λιμιτεδ" || t === "λτδ" ? "ltd" : t))
    .join(" ");
}

const KEY_MUL = 1e9;
function key(typeIdx: number, regNo: number): number {
  return typeIdx * KEY_MUL + regNo;
}

/** Sorted (key, start, end) ranges with binary search. */
class RangeIndex {
  constructor(
    readonly keys: Float64Array,
    readonly starts: Float64Array,
    readonly ends: Float64Array,
  ) {}

  static build(keys: number[], starts: number[], ends: number[]): RangeIndex {
    const order = new Int32Array(keys.length);
    for (let i = 0; i < order.length; i++) order[i] = i;
    order.sort((a, b) => keys[a] - keys[b] || starts[a] - starts[b]);
    const k = new Float64Array(order.length);
    const s = new Float64Array(order.length);
    const e = new Float64Array(order.length);
    order.forEach((o, i) => {
      k[i] = keys[o];
      s[i] = starts[o];
      e[i] = ends[o];
    });
    return new RangeIndex(k, s, e);
  }

  find(k: number): [number, number][] {
    let lo = 0;
    let hi = this.keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.keys[mid] < k) lo = mid + 1;
      else hi = mid;
    }
    const out: [number, number][] = [];
    for (let i = lo; i < this.keys.length && this.keys[i] === k; i++) out.push([this.starts[i], this.ends[i]]);
    return out;
  }
}

function headerMap(r: { count: number; get(i: number): string }): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < r.count; i++) m.set(r.get(i).trim().toUpperCase(), i);
  return m;
}

function col(h: Map<string, number>, name: string): number {
  const i = h.get(name);
  if (i === undefined) throw new Error(`Company register file is missing column ${name}. The publisher may have changed the format.`);
  return i;
}

export interface RegisterPaths {
  organisations: string;
  officials: string;
  addresses: string;
}

export interface CompanySummary {
  name: string;
  registration_number: string;
  registration_label?: string;
  type: string;
  status: string;
  status_category: StatusCategory;
  registration_date?: string;
}

/** In-memory index over the three register files. Officers and addresses stay on disk and are read by byte range. */
export class RegisterIndex {
  n = 0;
  names: string[] = [];
  norm: string[] = [];
  regNo!: Int32Array;
  type!: Uint8Array;
  subtype!: Uint8Array;
  status!: Uint8Array;
  regDate!: Int32Array;
  statusDate!: Int32Array;
  addr!: Float64Array;
  subtypes: string[] = [""];
  statuses: string[] = [""];
  byKey!: RangeIndex;
  officials!: RangeIndex;
  addresses!: RangeIndex;
  skippedRows = 0;

  constructor(readonly paths: RegisterPaths) {}

  static async build(paths: RegisterPaths): Promise<RegisterIndex> {
    const ix = new RegisterIndex(paths);
    await ix.buildOrganisations();
    await ix.buildOfficials();
    await ix.buildAddresses();
    return ix;
  }

  private dictIndex(dict: string[], v: string): number {
    let i = dict.indexOf(v);
    if (i === -1) {
      dict.push(v);
      i = dict.length - 1;
    }
    return i;
  }

  private async buildOrganisations(): Promise<void> {
    // plain arrays while reading, compact typed arrays afterwards
    const regNo: number[] = [];
    const type: number[] = [];
    const subtype: number[] = [];
    const status: number[] = [];
    const regDate: number[] = [];
    const statusDate: number[] = [];
    const addr: number[] = [];
    const keys: number[] = [];
    const rows: number[] = [];
    let h: Map<string, number> | undefined;
    let c = { name: 0, reg: 0, type: 0, sub: 0, regDate: 0, status: 0, statusDate: 0, addr: 0 };
    await scanCsvFile(this.paths.organisations, (r) => {
      if (!h) {
        h = headerMap(r);
        c = {
          name: col(h, "ORGANISATION_NAME"),
          reg: col(h, "REGISTRATION_NO"),
          type: col(h, "ORGANISATION_TYPE_CODE"),
          sub: col(h, "ORGANISATION_SUB_TYPE"),
          regDate: col(h, "REGISTRATION_DATE"),
          status: col(h, "ORGANISATION_STATUS"),
          statusDate: col(h, "ORGANISATION_STATUS_DATE"),
          addr: col(h, "ADDRESS_SEQ_NO"),
        };
        return;
      }
      const reg = r.get(c.reg).trim();
      const t = TYPE_CODES.indexOf(r.get(c.type).trim() as TypeCode);
      const name = r.get(c.name).replace(/\s+/g, " ").trim();
      if (!/^\d+$/.test(reg) || t === -1 || !name) {
        this.skippedRows++;
        return;
      }
      const i = this.n++;
      this.names.push(name);
      this.norm.push(normName(name));
      regNo.push(Number(reg));
      type.push(t);
      subtype.push(this.dictIndex(this.subtypes, r.get(c.sub).trim()));
      status.push(this.dictIndex(this.statuses, r.get(c.status).trim()));
      regDate.push(dateInt(r.get(c.regDate)));
      statusDate.push(dateInt(r.get(c.statusDate)));
      const a = r.get(c.addr).trim();
      addr.push(/^\d+$/.test(a) ? Number(a) : -1);
      keys.push(key(t, Number(reg)));
      rows.push(i);
    });
    this.regNo = Int32Array.from(regNo);
    this.type = Uint8Array.from(type);
    this.subtype = Uint8Array.from(subtype);
    this.status = Uint8Array.from(status);
    this.regDate = Int32Array.from(regDate);
    this.statusDate = Int32Array.from(statusDate);
    this.addr = Float64Array.from(addr);
    this.byKey = RangeIndex.build(keys, rows, rows);
  }

  private async buildOfficials(): Promise<void> {
    const keys: number[] = [];
    const starts: number[] = [];
    const ends: number[] = [];
    let h: Map<string, number> | undefined;
    let cReg = 0;
    let cType = 0;
    await scanCsvFile(this.paths.officials, (r) => {
      if (!h) {
        h = headerMap(r);
        cReg = col(h, "REGISTRATION_NO");
        cType = col(h, "ORGANISATION_TYPE_CODE");
        return;
      }
      const reg = r.get(cReg).trim();
      const t = TYPE_CODES.indexOf(r.get(cType).trim() as TypeCode);
      if (!/^\d+$/.test(reg) || t === -1) return;
      const k = key(t, Number(reg));
      const last = keys.length - 1;
      if (last >= 0 && keys[last] === k && ends[last] === r.start) {
        ends[last] = r.end;
      } else {
        keys.push(k);
        starts.push(r.start);
        ends.push(r.end);
      }
    });
    this.officials = RangeIndex.build(keys, starts, ends);
  }

  private async buildAddresses(): Promise<void> {
    const keys: number[] = [];
    const starts: number[] = [];
    const ends: number[] = [];
    let h: Map<string, number> | undefined;
    let cSeq = 0;
    await scanCsvFile(this.paths.addresses, (r) => {
      if (!h) {
        h = headerMap(r);
        cSeq = col(h, "ADDRESS_SEQ_NO");
        return;
      }
      const seq = r.get(cSeq).trim();
      if (!/^\d+$/.test(seq)) return;
      keys.push(Number(seq));
      starts.push(r.start);
      ends.push(r.end);
    });
    this.addresses = RangeIndex.build(keys, starts, ends);
  }

  summary(i: number): CompanySummary {
    const t = TYPE_CODES[this.type[i]];
    const st = this.statuses[this.status[i]];
    const prefix = LABEL_PREFIX[t];
    return {
      name: this.names[i],
      registration_number: String(this.regNo[i]),
      registration_label: prefix ? `${prefix} ${this.regNo[i]}` : undefined,
      type: TYPE_EN[t],
      status: STATUS[st]?.en ?? st,
      status_category: STATUS[st]?.category ?? "unknown",
      registration_date: intToIso(this.regDate[i]),
    };
  }

  /** Rows with this registration number, optionally limited to some organisation types. */
  findByNumber(regNo: number, types: readonly TypeCode[] = TYPE_CODES): number[] {
    const out: number[] = [];
    for (const t of types) {
      for (const [row] of this.byKey.find(key(TYPE_CODES.indexOf(t), regNo))) out.push(row);
    }
    return out;
  }

  searchByName(query: string, opts: { types?: readonly TypeCode[]; activeOnly?: boolean; limit: number; offset: number }) {
    const q = normName(query);
    if (!q) return { total: 0, rows: [] as number[] };
    const allowed = new Set((opts.types ?? TYPE_CODES).map((t) => TYPE_CODES.indexOf(t)));
    const activeStatus = new Set(this.statuses.map((s, i) => (STATUS[s]?.category === "active" ? i : -1)).filter((i) => i >= 0));
    const qTokens = q.split(" ");
    const hits: { i: number; rank: number }[] = [];
    for (let i = 0; i < this.n; i++) {
      if (!allowed.has(this.type[i])) continue;
      if (opts.activeOnly && !activeStatus.has(this.status[i])) continue;
      const nm = this.norm[i];
      let rank = -1;
      if (nm === q) rank = 0;
      else if (nm.startsWith(q)) rank = nm.startsWith(`${q} `) ? 1 : 2;
      else if (nm.includes(` ${q}`)) rank = 3;
      else if (nm.includes(q)) rank = 4;
      else if (qTokens.length > 1 && qTokens.every((t) => nm.includes(t))) rank = 5;
      if (rank >= 0) hits.push({ i, rank });
    }
    // companies first, then overseas companies, partnerships and business names
    const typeRank = [0, 3, 2, 1, 4];
    hits.sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(!activeStatus.has(this.status[a.i])) - Number(!activeStatus.has(this.status[b.i])) ||
        typeRank[this.type[a.i]] - typeRank[this.type[b.i]] ||
        this.norm[a.i].length - this.norm[b.i].length ||
        this.regNo[b.i] - this.regNo[a.i],
    );
    return { total: hits.length, rows: hits.slice(opts.offset, opts.offset + opts.limit).map((h) => h.i) };
  }

  private async readRanges(path: string, ranges: [number, number][]): Promise<Buffer[]> {
    if (ranges.length === 0) return [];
    const fh = await open(path, "r");
    try {
      const out: Buffer[] = [];
      for (const [s, e] of ranges) {
        const b = Buffer.alloc(e - s);
        await fh.read(b, 0, e - s, s);
        out.push(b);
      }
      return out;
    } finally {
      await fh.close();
    }
  }

  async officers(i: number): Promise<{ name: string; role: string; role_el?: string }[]> {
    const ranges = this.officials.find(key(this.type[i], this.regNo[i]));
    const bufs = await this.readRanges(this.paths.officials, ranges);
    // header column positions are fixed by the publisher; read them once from the file start
    const cols = await this.officialColumns();
    const out: { name: string; role: string; role_el?: string }[] = [];
    for (const b of bufs) {
      scanCsvBuffer(b, (r) => {
        const name = r.get(cols.person).replace(/\s+/g, " ").trim();
        const roleEl = r.get(cols.role).trim();
        if (!name) return;
        out.push({ name, role: ROLE_EN[roleEl] ?? (roleEl || "Not stated"), role_el: roleEl || undefined });
      });
    }
    out.sort((a, b) => {
      const ra = ROLE_ORDER.indexOf(a.role_el ?? "");
      const rb = ROLE_ORDER.indexOf(b.role_el ?? "");
      return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb) || a.name.localeCompare(b.name);
    });
    return out;
  }

  private officialCols?: { person: number; role: number };
  private async officialColumns(): Promise<{ person: number; role: number }> {
    if (this.officialCols) return this.officialCols;
    const fh = await open(this.paths.officials, "r");
    try {
      const b = Buffer.alloc(4096);
      const { bytesRead } = await fh.read(b, 0, 4096, 0);
      let h: Map<string, number> | undefined;
      const head = b.subarray(0, bytesRead);
      const nl = head.indexOf(10);
      scanCsvBuffer(nl === -1 ? head : head.subarray(0, nl + 1), (r) => {
        if (!h) h = headerMap(r);
      });
      this.officialCols = { person: col(h!, "PERSON_OR_ORGANISATION_NAME"), role: col(h!, "OFFICIAL_POSITION") };
      return this.officialCols;
    } finally {
      await fh.close();
    }
  }

  async address(i: number): Promise<string | undefined> {
    const seq = this.addr[i];
    if (seq < 0) return undefined;
    const bufs = await this.readRanges(this.paths.addresses, this.addresses.find(seq));
    const parts: string[] = [];
    for (const b of bufs.slice(0, 1)) {
      scanCsvBuffer(b, (r) => {
        // ADDRESS_SEQ_NO, STREET, BUILDING, TERRITORY
        for (let k = 1; k < r.count; k++) {
          const v = r.get(k).trim().replace(/,\s*$/, "").trim();
          if (v) parts.push(v);
        }
      });
    }
    return parts.length ? parts.join(", ").replace(/\s+/g, " ") : undefined;
  }

  async detail(i: number, maxOfficers = 100) {
    const t = TYPE_CODES[this.type[i]];
    const st = this.statuses[this.status[i]];
    const sub = this.subtypes[this.subtype[i]];
    const officers = await this.officers(i);
    return {
      ...this.summary(i),
      type_detail: sub ? (SUBTYPE_EN[sub] ?? sub) : undefined,
      type_code: t,
      status_el: st || undefined,
      status_date: intToIso(this.statusDate[i]),
      registered_office: await this.address(i),
      officers: officers.slice(0, maxOfficers),
      officers_total: officers.length,
      officers_truncated: officers.length > maxOfficers ? officers.length - maxOfficers : undefined,
    };
  }
}

export class NotReadyError extends Error {
  constructor(message: string) {
    super(message);
  }
}

/** Parses "HE 12345", "ΗΕ12345", "12345" and similar. */
export function parseRegistrationNumber(input: string): { number: number; types?: TypeCode[] } | undefined {
  const m = /^\s*([A-Za-zΑ-Ωα-ω]{1,3})?\s*[-.]?\s*(\d{1,9})\s*$/.exec(input);
  if (!m) return undefined;
  const prefix = m[1] ? foldWords(m[1]).replace(/\s/g, "") : undefined;
  const types = prefix ? PREFIX_TO_TYPE[prefix] : undefined;
  if (prefix && !types) return undefined;
  return { number: Number(m[2]), types };
}

type LoadState =
  | { state: "idle" }
  | { state: "downloading"; done: number; total?: number; since: number }
  | { state: "indexing"; since: number }
  | { state: "ready" }
  | { state: "error"; message: string };

/**
 * Downloads (and caches) the register files and keeps an index in memory.
 * The first use downloads about 240 MB, so tools wait a bounded time and
 * otherwise report progress instead of hanging.
 */
export class CompanyRegister {
  private index?: RegisterIndex;
  private files?: CachedFile[];
  private loading?: Promise<void>;
  private loadedAt = 0;
  private status: LoadState = { state: "idle" };

  constructor(
    private readonly source: DataSource,
    private readonly catalog: Catalog | undefined,
    private readonly waitMs = Number(process.env.CYPRUS_OPEN_DATA_COMPANY_WAIT_MS ?? 45_000),
  ) {}

  private async urls(): Promise<{ organisations: string; officials: string; addresses: string }> {
    const pick = async (f: { resourceId: string; fallbackUrl: string }) => {
      try {
        const r = await this.catalog?.resource(f.resourceId);
        if (r?.resource.downloadUrl) return r.resource.downloadUrl;
      } catch {
        // catalogue not reachable: use the last known file URL
      }
      return f.fallbackUrl;
    };
    return {
      organisations: await pick(REGISTER_FILES.organisations),
      officials: await pick(REGISTER_FILES.officials),
      addresses: await pick(REGISTER_FILES.addresses),
    };
  }

  private async load(): Promise<void> {
    try {
      const urls = await this.urls();
      const order = ["organisations", "officials", "addresses"] as const;
      const files: CachedFile[] = [];
      let doneBefore = 0;
      this.status = { state: "downloading", done: 0, since: Date.now() };
      for (const k of order) {
        const f = await this.source.file(urls[k], {
          onProgress: (done) => {
            this.status = { state: "downloading", done: doneBefore + done, total: 243_000_000, since: (this.status as { since?: number }).since ?? Date.now() };
          },
        });
        doneBefore += f.bytes;
        files.push(f);
      }
      const unchanged =
        this.index && this.files && files.every((f, i) => f.etag === this.files![i].etag && f.lastModified === this.files![i].lastModified && f.bytes === this.files![i].bytes);
      if (!unchanged) {
        this.status = { state: "indexing", since: Date.now() };
        this.index = await RegisterIndex.build({ organisations: files[0].path, officials: files[1].path, addresses: files[2].path });
      }
      this.files = files;
      this.loadedAt = Date.now();
      this.status = { state: "ready" };
    } catch (err) {
      this.status = { state: "error", message: (err as Error).message };
      if (!this.index) throw err;
    }
  }

  /** Starts loading in the background (used at start-up and by the --prefetch flag). */
  warm(): Promise<void> {
    if (!this.loading) this.loading = this.load().finally(() => (this.loading = undefined));
    return this.loading;
  }

  progress(): string {
    const s = this.status;
    switch (s.state) {
      case "downloading": {
        const mb = (s.done / 1e6).toFixed(0);
        const pct = s.total ? ` (about ${Math.min(99, Math.round((100 * s.done) / s.total))}%)` : "";
        return `downloading the register files from data.gov.cy, ${mb} MB so far${pct}`;
      }
      case "indexing":
        return "building the search index";
      case "error":
        return `last attempt failed: ${s.message}`;
      default:
        return s.state;
    }
  }

  /** Last-Modified of the organisations file, i.e. when the publisher last refreshed the register. */
  get dataDate(): string | undefined {
    const lm = this.files?.[0]?.lastModified;
    return lm ? new Date(lm).toISOString().slice(0, 10) : undefined;
  }

  get skippedRows(): number {
    return this.index?.skippedRows ?? 0;
  }

  async get(): Promise<RegisterIndex> {
    if (this.index) {
      // refresh in the background once a day; keep serving the current index meanwhile
      if (Date.now() - this.loadedAt > DAY_MS && !this.loading) void this.warm().catch(() => undefined);
      return this.index;
    }
    const p = this.warm();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), this.waitMs)));
    try {
      const res = await Promise.race([p.then(() => "ok" as const), timeout]);
      if (res === "timeout" || !this.index) {
        throw new NotReadyError(
          `The company register is not ready yet: ${this.progress()}. The first use downloads about 240 MB once and then caches it for a day. Please call this tool again in a minute.`,
        );
      }
      return this.index;
    } finally {
      clearTimeout(timer);
    }
  }
}
