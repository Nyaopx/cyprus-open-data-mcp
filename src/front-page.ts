import { VERSION } from "./meta.js";

export const REPO_URL = "https://github.com/Nyaopx/cyprus-open-data-mcp";

/** Only plain host names and ports, so a forged Host header cannot inject markup. */
export function safeHost(host: string | undefined): string | undefined {
  const h = (host ?? "").trim().toLowerCase();
  return /^[a-z0-9.-]+(:\d{1,5})?$/.test(h) || /^\[[0-9a-f:]+\](:\d{1,5})?$/.test(h) ? h : undefined;
}

/**
 * The MCP URL to show on the page: CYPRUS_OPEN_DATA_PUBLIC_URL if set, otherwise
 * built from the request (Cloudflare and proxies tell us the original scheme).
 */
export function publicMcpUrl(headers: Record<string, string | string[] | undefined>): string {
  const fixed = process.env.CYPRUS_OPEN_DATA_PUBLIC_URL;
  if (fixed && /^https?:\/\/[a-z0-9.:[\]-]+(\/[\w./-]*)?$/i.test(fixed)) return fixed.replace(/\/+$/, "");
  const host = safeHost(String(headers["x-forwarded-host"] ?? headers.host ?? "")) ?? "localhost";
  const forwarded = String(headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
  const cfVisitor = String(headers["cf-visitor"] ?? "");
  const scheme = forwarded === "https" || /"scheme":"https"/.test(cfVisitor) ? "https" : "http";
  return `${scheme}://${host}/mcp`;
}

/** Content Security Policy for the page: nothing loads from anywhere, only the inline style and copy script run. */
export const FRONT_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function frontPage(mcpUrl: string): string {
  const url = esc(mcpUrl);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>Cyprus Open Data for AI assistants</title>
<style>
:root { color-scheme: light dark; --bg: light-dark(#ffffff, #171716); --fg: light-dark(#1d1d1b, #efeee9); --muted: light-dark(#5f5e5a, #a5a399); --line: light-dark(#e6e5e0, #2f2e2b); --box: light-dark(#f6f5f1, #22211f); --accent: light-dark(#1f6fd1, #6aabf1); }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 640px; margin: 0 auto; padding: 28px 18px 48px; }
h1 { font-size: 1.5rem; line-height: 1.25; margin: 0 0 8px; }
h2 { font-size: 1.05rem; margin: 30px 0 8px; }
p { margin: 8px 0; }
.lead { color: var(--muted); }
.url { display: flex; gap: 8px; align-items: stretch; margin: 14px 0 6px; }
.url code { flex: 1; min-width: 0; overflow-wrap: anywhere; background: var(--box); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; font: 0.95rem ui-monospace, SFMono-Regular, Menlo, monospace; }
button { font: inherit; font-size: 0.95rem; border: 1px solid var(--line); background: var(--box); color: var(--fg); border-radius: 8px; padding: 0 14px; cursor: pointer; }
button:focus-visible, a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
ol { padding-left: 1.3em; margin: 6px 0; }
li { margin: 4px 0; }
.note { border-left: 3px solid var(--line); padding: 2px 0 2px 12px; color: var(--muted); }
.pill { display: inline-block; background: var(--box); border: 1px solid var(--line); border-radius: 999px; padding: 2px 10px; margin: 2px 4px 2px 0; font-size: 0.9rem; }
a { color: var(--accent); }
footer { margin-top: 36px; padding-top: 14px; border-top: 1px solid var(--line); color: var(--muted); font-size: 0.9rem; }
</style>
</head>
<body>
<main>
<h1>Cyprus Open Data for AI assistants</h1>
<p class="lead">Ask Claude or ChatGPT about Cyprus companies, public contracts, property sales, official statistics and live weather, answered from official public sources with the source and date.</p>
<p><span class="pill">No login</span><span class="pill">No password</span><span class="pill">No payment</span><span class="pill">Read-only public data</span></p>

<div class="url"><code id="mcp-url">${url}</code><button type="button" id="copy" aria-label="Copy the server URL">Copy</button></div>
<p class="lead" id="copied" aria-live="polite"></p>

<h2>Add it to Claude</h2>
<ol>
<li>Open <strong>Settings</strong>, then <strong>Connectors</strong>.</li>
<li>Choose <strong>Add custom connector</strong>.</li>
<li>Give it a name, for example "Cyprus Open Data", paste the URL above and add it. No authentication is needed.</li>
</ol>
<p>Claude Code: <code>claude mcp add --transport http cyprus-open-data ${url}</code></p>

<h2>Add it to ChatGPT</h2>
<ol>
<li>Open <strong>Settings</strong>, then <strong>Apps</strong> (called <strong>Connectors</strong> or <strong>Plugins</strong> in some versions).</li>
<li>Choose <strong>Add custom MCP server</strong>. If you do not see it, turn on <strong>Developer mode</strong> under the advanced settings first, then create a new app or connector.</li>
<li>Paste the URL above and choose <strong>No authentication</strong>.</li>
</ol>
<p class="note">ChatGPT shows a risk warning for every custom tool. That is normal for any server you add yourself. This one only reads public data and changes nothing.</p>

<h2>What you can ask</h2>
<ul>
<li>Is a company still active, when was it registered, and who are its directors?</li>
<li>Which public bodies bought advertising in the last 12 months, and from whom?</li>
<li>What did property sell for in Limassol last quarter?</li>
<li>Cyprus inflation last month compared with a year ago?</li>
<li>Current temperature and wind in Paphos?</li>
</ul>

<h2>Privacy</h2>
<p>The server asks for no personal data and does not store your questions. The host keeps only standard access logs. Companies are looked up by company name or number only: there is no search by a person's name.</p>

<h2>Sources and licences</h2>
<p>All data comes from public sources and is published under <a href="https://creativecommons.org/licenses/by/4.0/" rel="noreferrer">CC BY 4.0</a> unless a dataset says otherwise:
<a href="https://data.gov.cy" rel="noreferrer">data.gov.cy</a> (the national open data portal),
the Department of Registrar of Companies,
the Department of Lands and Surveys,
the Treasury of the Republic (public contracts),
the <a href="https://www.cystat.gov.cy" rel="noreferrer">Statistical Service of Cyprus (CYSTAT)</a>
and the Department of Meteorology. Every answer names its source and date. The portal's licence terms are in its <a href="https://data.gov.cy/en/faq" rel="noreferrer">FAQ</a>.</p>

<h2 lang="el">Ελληνικά</h2>
<div lang="el">
<p>Ρωτήστε το Claude ή το ChatGPT για εταιρείες, δημόσιες συμβάσεις, πωλήσεις ακινήτων, επίσημα στατιστικά και τον καιρό στην Κύπρο. Οι απαντήσεις βασίζονται σε επίσημα ανοικτά δεδομένα, με πηγή και ημερομηνία.</p>
<p>Χωρίς εγγραφή, χωρίς κωδικό, χωρίς χρέωση. Μόνο ανάγνωση δημόσιων δεδομένων.</p>
<p><strong>Claude:</strong> Settings, Connectors, Add custom connector, και επικολλήστε τη διεύθυνση πιο πάνω.<br>
<strong>ChatGPT:</strong> Settings, Apps (ή Connectors), Add custom MCP server (ή μέσω Developer mode), επικολλήστε τη διεύθυνση και επιλέξτε No authentication. Το ChatGPT εμφανίζει προειδοποίηση κινδύνου για κάθε προσαρμοσμένο εργαλείο· είναι αναμενόμενο.</p>
<p>Ο διακομιστής δεν ζητά προσωπικά δεδομένα και δεν αποθηκεύει τις ερωτήσεις σας. Δεδομένα: data.gov.cy και δημόσιοι φορείς, άδεια CC BY 4.0.</p>
</div>

<footer>
<p>Open source (MIT): <a href="${REPO_URL}" rel="noreferrer">${REPO_URL.replace("https://", "")}</a> · version ${esc(VERSION)} · <a href="/health">status</a></p>
<p>Not an official government service. Data as published by the sources; for legal certainty use official documents.</p>
</footer>
</main>
<script>
(function () {
  var b = document.getElementById("copy"), u = document.getElementById("mcp-url"), s = document.getElementById("copied");
  b.addEventListener("click", function () {
    var text = u.textContent || "";
    var done = function () { s.textContent = "Copied."; b.textContent = "Copied"; setTimeout(function () { b.textContent = "Copy"; s.textContent = ""; }, 2000); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { select(); });
    else select();
    function select() { var r = document.createRange(); r.selectNodeContents(u); var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); s.textContent = "Press Ctrl+C or Cmd+C to copy."; }
  });
})();
</script>
</body>
</html>`;
}
