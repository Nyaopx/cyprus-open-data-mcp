import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseRegistrationNumber, normName } from "../src/companies.js";
import { parseCsv, scanCsvBuffer, scanCsvFile } from "../src/csv.js";
import { looksLikeOrganisation } from "../src/datasets/public-contracts.js";
import { cleanCountry } from "../src/datasets/tourism.js";
import { PoliteHttp, TooLargeError, decodeText } from "../src/http.js";
import { USER_AGENT } from "../src/meta.js";
import { dmyToIso, findDistrict, fold } from "../src/text.js";
import { FIXTURES } from "./helpers.js";

describe("csv", () => {
  it("handles BOM, quotes, escaped quotes, embedded commas and newlines, CRLF", () => {
    const buf = Buffer.from('﻿a,b,c\r\n"x, y","say ""hi""","multi\nline"\r\n1,,\n\n', "utf8");
    assert.deepEqual(parseCsv(buf), [
      ["a", "b", "c"],
      ["x, y", 'say "hi"', "multi\nline"],
      ["1", "", ""],
    ]);
  });

  it("reports byte offsets that slice back to the record", () => {
    const text = "h1,h2\nΑλφα,1\nbeta,2\n";
    const buf = Buffer.from(text, "utf8");
    const slices: string[] = [];
    scanCsvBuffer(buf, (r) => slices.push(buf.toString("utf8", r.start, r.end)));
    assert.deepEqual(slices, ["h1,h2\n", "Αλφα,1\n", "beta,2\n"]);
  });

  it("scans files in small chunks with the same records and absolute offsets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cod-"));
    try {
      const text = '﻿name,n\r\n"Alpha, ""A""",1\r\n"multi\nline name",2\r\nΔέλτα,3\r\nlast,4';
      const path = join(dir, "x.csv");
      await writeFile(path, text);
      const whole = Buffer.from(text, "utf8");
      for (const size of [3, 7, 16, 1 << 20]) {
        const seen: string[][] = [];
        await scanCsvFile(
          path,
          (r) => {
            seen.push([r.get(0), r.get(1), whole.toString("utf8", r.start, r.end).replace(/\r?\n$/, "")]);
          },
          size,
        );
        assert.deepEqual(
          seen.map((s) => s.slice(0, 2)),
          parseCsv(whole),
          `chunk size ${size}`,
        );
        assert.equal(seen[3][2], "Δέλτα,3");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("detects semicolon delimiters", () => {
    assert.deepEqual(parseCsv(Buffer.from("a;b\n1;2\n")), [
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("decodes Windows-1253 Greek when the bytes are not UTF-8", () => {
    const greek1253 = Buffer.from([0xc1, 0xe8, 0xde, 0xed, 0xe1]); // Αθήνα
    assert.equal(decodeText(greek1253), "Αθήνα");
    assert.equal(decodeText(Buffer.from("﻿Αθήνα", "utf8")), "Αθήνα");
  });
});

describe("text", () => {
  it("folds Greek accents, case and final sigma", () => {
    assert.equal(fold("  Λεμεσός  ΚΎΠΡΟΣ "), "λεμεσοσ κυπροσ");
  });
  it("parses dd/mm/yyyy and dd-mm-yyyy with times", () => {
    assert.equal(dmyToIso("5/3/2010"), "2010-03-05");
    assert.equal(dmyToIso("30-12-2025 00:00:00"), "2025-12-30");
    assert.equal(dmyToIso(""), undefined);
  });
  it("finds districts in English, Greek and transliterated", () => {
    assert.equal(findDistrict("Lemesos")?.en, "Limassol");
    assert.equal(findDistrict("ΛΕΥΚΩΣΙΑ")?.en, "Nicosia");
    assert.equal(findDistrict("Πάφος")?.en, "Paphos");
    assert.equal(findDistrict("Kyrenia"), undefined);
  });
});

describe("company helpers", () => {
  it("parses registration numbers with Latin and Greek prefixes", () => {
    assert.deepEqual(parseRegistrationNumber("HE 12345"), { number: 12345, types: ["C"] });
    assert.deepEqual(parseRegistrationNumber("ΗΕ12345"), { number: 12345, types: ["C"] });
    assert.deepEqual(parseRegistrationNumber("12345"), { number: 12345, types: undefined });
    assert.equal(parseRegistrationNumber("John Smith"), undefined);
    assert.equal(parseRegistrationNumber("XYZ 12"), undefined);
  });
  it("normalises LIMITED, ΛΙΜΙΤΕΔ and ΛΤΔ to ltd", () => {
    assert.equal(normName("Alpha Ltd."), normName("ALPHA LIMITED"));
    assert.equal(normName("ΔΕΛΤΑ ΛΙΜΙΤΕΔ"), normName("Δέλτα ΛΤΔ"));
  });
  it("only treats names with a legal form as organisations", () => {
    assert.equal(looksLikeOrganisation("Cyfield Asphalt Co LTD"), true);
    assert.equal(looksLikeOrganisation("Example Consulting and Associates L.L.C."), true);
    assert.equal(looksLikeOrganisation("ΕΡΓΟΛΗΠΤΙΚΕΣ ΕΡΓΑΣΙΕΣ ΚΑΙ ΥΙΟΣ ΛΤΔ"), true);
    assert.equal(looksLikeOrganisation("Nikos Freelancer"), false);
    assert.equal(looksLikeOrganisation("A.Sampleman"), false);
  });
  it("cleans CYSTAT country notes", () => {
    assert.equal(cleanCountry("Bulgaria (It is included in the E.U. since 2007 )"), "Bulgaria");
  });
});

/** A scripted fetch: each call takes the next response, and the calls are recorded. */
function scriptedFetch(responses: (() => Response)[]) {
  const calls: { url: string; init: RequestInit; at: number }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init, at: Date.now() });
    const next = responses.shift();
    if (!next) throw new Error("network down");
    return next();
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("PoliteHttp", () => {
  it("sends the User-Agent, caches for a day, and revalidates with ETag", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cod-"));
    try {
      const { impl, calls } = scriptedFetch([
        () => new Response("a,b\n1,2\n", { status: 200, headers: { etag: '"v1"', "last-modified": "Wed, 02 Dec 2026 07:56:07 GMT" } }),
        () => new Response(null, { status: 304 }),
      ]);
      const http = new PoliteHttp(dir, 0, impl);
      const url = "https://data.gov.cy/sites/default/files/x.csv";
      const first = await http.file(url);
      assert.equal(await readFile(first.path, "utf8"), "a,b\n1,2\n");
      assert.equal((calls[0].init.headers as Record<string, string>)["User-Agent"], USER_AGENT);
      assert.match(USER_AGENT, /^cyprus-open-data-mcp\/\d+\.\d+\.\d+/);
      assert.doesNotMatch(USER_AGENT, /@/);

      await http.file(url); // fresh: no request
      assert.equal(calls.length, 1);

      const again = await http.file(url, { maxAgeMs: 0 }); // stale: conditional request, 304
      assert.equal(calls.length, 2);
      assert.equal((calls[1].init.headers as Record<string, string>)["If-None-Match"], '"v1"');
      assert.equal(await readFile(again.path, "utf8"), "a,b\n1,2\n");
      assert.equal(again.lastModified, "Wed, 02 Dec 2026 07:56:07 GMT");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("waits at least the minimum interval between requests, redirects included", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cod-"));
    try {
      const { impl, calls } = scriptedFetch([
        () => new Response(null, { status: 302, headers: { location: "/sites/default/files/real.json" } }),
        () => new Response("{}", { status: 200 }),
        () => new Response("{}", { status: 200 }),
      ]);
      const http = new PoliteHttp(dir, 150, impl);
      await http.file("https://data.gov.cy/data.json");
      await http.file("https://data.gov.cy/other.json");
      assert.equal(calls.length, 3);
      assert.equal(calls[1].url, "https://data.gov.cy/sites/default/files/real.json");
      assert.ok(calls[1].at - calls[0].at >= 140, "redirect hop was rate limited");
      assert.ok(calls[2].at - calls[1].at >= 140, "second file was rate limited");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses other hosts, enforces size limits, and falls back to a stale copy offline", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cod-"));
    try {
      const { impl } = scriptedFetch([
        () => new Response("x".repeat(100), { status: 200, headers: { "content-length": "100" } }),
        () => new Response("ok", { status: 200 }),
      ]);
      const http = new PoliteHttp(dir, 0, impl);
      await assert.rejects(http.file("https://evil.example/x.csv"), /Only https URLs/);
      await assert.rejects(http.file("http://data.gov.cy/x.csv"), /Only https URLs/);
      await assert.rejects(http.file("https://data.gov.cy/big.csv", { maxBytes: 10 }), TooLargeError);
      const url = "https://data.gov.cy/small.csv";
      await http.file(url);
      const offline = await http.file(url, { maxAgeMs: 0 }); // the scripted fetch now throws
      assert.equal(offline.stale, true);
      assert.equal(await readFile(offline.path, "utf8"), "ok");
      assert.ok(!(await readdir(dir)).some((f) => f.endsWith(".part")), "no partial files left");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("repository rules", () => {
  it("has no em dashes in source, docs or fixtures", async () => {
    const root = join(FIXTURES, "..", "..");
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (["node_modules", "dist", ".git"].includes(e.name)) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else if (/\.(ts|js|json|md|yml|yaml|csv)$/.test(e.name) || e.name === "LICENSE") files.push(p);
      }
    };
    await walk(root);
    assert.ok(files.length > 10);
    for (const f of files) {
      const text = await readFile(f, "utf8");
      assert.equal(text.includes(String.fromCharCode(0x2014)), false, `em dash in ${f}`);
    }
  });
});
