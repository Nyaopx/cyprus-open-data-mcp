/**
 * Small CSV readers. The byte scanner works directly on a Buffer so large
 * register files can be indexed by byte offset without building one huge
 * string. UTF-8 multi-byte sequences never contain the ASCII bytes for comma,
 * quote, CR or LF, so scanning bytes is safe.
 */

const QUOTE = 0x22;
const CR = 0x0d;
const LF = 0x0a;

export interface CsvRecordView {
  /** Byte offset where the record starts. */
  start: number;
  /** Byte offset just after the record's line ending. */
  end: number;
  count: number;
  get(i: number): string;
}

/**
 * Calls `onRecord` for every record in `buf` (header included).
 * Fields are decoded lazily with `get(i)`.
 */
export function scanCsvBuffer(buf: Buffer, onRecord: (r: CsvRecordView) => void, delimiter = 0x2c): void {
  let pos = 0;
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) pos = 3;
  const n = buf.length;
  const starts: number[] = [];
  const ends: number[] = [];
  const quoted: boolean[] = [];
  let count = 0;
  let recStart = pos;

  const view: CsvRecordView = {
    start: 0,
    end: 0,
    count: 0,
    get(i: number): string {
      if (i >= count) return "";
      const s = buf.toString("utf8", starts[i], ends[i]);
      return quoted[i] ? s.replace(/""/g, '"') : s;
    },
  };

  while (pos < n) {
    // read one field
    let fStart: number;
    let fEnd: number;
    let isQuoted = false;
    if (buf[pos] === QUOTE) {
      isQuoted = true;
      fStart = pos + 1;
      let p = fStart;
      for (;;) {
        const q = buf.indexOf(QUOTE, p);
        if (q === -1) {
          p = n;
          fEnd = n;
          break;
        }
        if (buf[q + 1] === QUOTE) {
          p = q + 2;
          continue;
        }
        fEnd = q;
        p = q + 1;
        break;
      }
      // skip anything up to the delimiter or line end (malformed input)
      while (p < n && buf[p] !== delimiter && buf[p] !== LF && buf[p] !== CR) p++;
      pos = p;
    } else {
      fStart = pos;
      let p = pos;
      while (p < n && buf[p] !== delimiter && buf[p] !== LF && buf[p] !== CR) p++;
      fEnd = p;
      pos = p;
    }
    starts[count] = fStart;
    ends[count] = fEnd!;
    quoted[count] = isQuoted;
    count++;

    if (pos < n && buf[pos] === delimiter) {
      pos++;
      if (pos === n) {
        // trailing delimiter at end of file: one more empty field
        starts[count] = pos;
        ends[count] = pos;
        quoted[count] = false;
        count++;
      } else {
        continue;
      }
    }
    // end of record
    if (pos < n && buf[pos] === CR) pos++;
    if (pos < n && buf[pos] === LF) pos++;
    view.start = recStart;
    view.end = pos;
    view.count = count;
    if (!(count === 1 && ends[0] === starts[0])) onRecord(view);
    count = 0;
    recStart = pos;
  }
}

/**
 * Scan a large CSV file in chunks so memory stays small. Record offsets are
 * absolute positions in the file. Chunks are cut after the last line break
 * that is not inside a quoted field.
 */
export async function scanCsvFile(path: string, onRecord: (r: CsvRecordView) => void, chunkSize = 8 * 1024 * 1024): Promise<void> {
  const { open } = await import("node:fs/promises");
  const fh = await open(path, "r");
  try {
    let carry = Buffer.alloc(0);
    let base = 0; // file offset of carry[0]
    let eof = false;
    const shifted: CsvRecordView = { start: 0, end: 0, count: 0, get: () => "" };
    while (!eof) {
      const chunk = Buffer.alloc(chunkSize);
      const { bytesRead } = await fh.read(chunk, 0, chunkSize, base + carry.length);
      eof = bytesRead < chunkSize;
      const buf = carry.length ? Buffer.concat([carry, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
      let cut = buf.length;
      if (!eof) {
        // find the last LF outside quotes; parity of quotes from the start of buf (a record boundary)
        let inQuotes = false;
        let lastLf = -1;
        for (let i = 0; i < buf.length; i++) {
          const b = buf[i];
          if (b === QUOTE) inQuotes = !inQuotes;
          else if (b === LF && !inQuotes) lastLf = i;
        }
        cut = lastLf + 1;
        if (cut === 0) {
          // a single record longer than the chunk: read more before scanning
          carry = buf;
          continue;
        }
      }
      const part = buf.subarray(0, cut);
      const partBase = base;
      scanCsvBuffer(part, (r) => {
        shifted.start = r.start + partBase;
        shifted.end = r.end + partBase;
        shifted.count = r.count;
        shifted.get = r.get;
        onRecord(shifted);
      });
      carry = Buffer.from(buf.subarray(cut));
      base += cut;
    }
  } finally {
    await fh.close();
  }
}

/** Parse a whole CSV buffer into rows of strings. Fine for files of a few MB. */
export function parseCsv(buf: Buffer, delimiter?: string): string[][] {
  const d = delimiter ?? detectDelimiter(buf);
  const rows: string[][] = [];
  scanCsvBuffer(
    buf,
    (r) => {
      const row: string[] = [];
      for (let i = 0; i < r.count; i++) row.push(r.get(i));
      rows.push(row);
    },
    d.charCodeAt(0),
  );
  return rows;
}

export function detectDelimiter(buf: Buffer): string {
  const head = buf.toString("utf8", 0, Math.min(buf.length, 4096));
  const firstLine = head.split(/\r?\n/)[0] ?? "";
  let best = ",";
  let bestCount = 0;
  for (const d of [",", ";", "\t", "|"]) {
    const c = firstLine.split(d).length - 1;
    if (c > bestCount) {
      best = d;
      bestCount = c;
    }
  }
  return best;
}

/** Turn rows (first row = header) into objects. Blank or duplicate header names get a suffix. */
export function rowsToObjects(rows: string[][]): { columns: string[]; records: Record<string, string>[] } {
  if (rows.length === 0) return { columns: [], records: [] };
  const seen = new Map<string, number>();
  const columns = rows[0].map((h, i) => {
    let name = h.trim() || `column_${i + 1}`;
    const k = seen.get(name) ?? 0;
    seen.set(name, k + 1);
    if (k > 0) name = `${name}_${k + 1}`;
    return name;
  });
  const records = rows.slice(1).map((r) => {
    const o: Record<string, string> = {};
    columns.forEach((c, i) => (o[c] = r[i] ?? ""));
    return o;
  });
  return { columns, records };
}
