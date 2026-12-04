/** Lower-case, strip accents (Greek tonos too), unify final sigma, collapse whitespace. */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/ς/g, "σ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Like {@link fold} but also turns punctuation into spaces. Used for names. */
export function foldWords(s: string): string {
  return fold(s.replace(/[.,;:'"`´΄’()\-\/\\&+*!?]+/g, " "));
}

export function tokens(s: string): string[] {
  return foldWords(s).split(" ").filter(Boolean);
}

export function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const hasGreek = /[Ͱ-Ͽἀ-῿]/;
export function isGreek(s: string): boolean {
  return hasGreek.test(s);
}

/** Parse dd/mm/yyyy or dd-mm-yyyy (optionally followed by a time) into yyyy-mm-dd. */
export function dmyToIso(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(s.trim());
  if (!m) return undefined;
  return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

/** Accepts yyyy, yyyy-mm or yyyy-mm-dd. Returns the normalised string or throws. */
export function parseDateInput(s: string, what: string): string {
  const t = s.trim();
  if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(t)) return t;
  throw new Error(`${what} must look like 2026, 2026-03 or 2026-03-31, got "${s}"`);
}

export function round(n: number, digits = 0): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** Cyprus districts with the English and Greek names used by the publishers. */
export const DISTRICTS: { en: string; el: string; aliases: string[] }[] = [
  { en: "Nicosia", el: "ΛΕΥΚΩΣΙΑ", aliases: ["nicosia", "lefkosia", "λευκωσια"] },
  { en: "Limassol", el: "ΛΕΜΕΣΟΣ", aliases: ["limassol", "lemesos", "λεμεσοσ", "λεμεσο"] },
  { en: "Larnaca", el: "ΛΑΡΝΑΚΑ", aliases: ["larnaca", "larnaka", "λαρνακα"] },
  { en: "Famagusta", el: "ΑΜΜΟΧΩΣΤΟΣ", aliases: ["famagusta", "ammochostos", "αμμοχωστοσ", "αμμοχωστο"] },
  { en: "Paphos", el: "ΠΑΦΟΣ", aliases: ["paphos", "pafos", "παφοσ", "παφο"] },
];

export function findDistrict(input: string): (typeof DISTRICTS)[number] | undefined {
  const f = fold(input);
  return DISTRICTS.find((d) => d.aliases.includes(f) || fold(d.el) === f || fold(d.en) === f);
}
