import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Catalog, datasetDetail, datasetSummary, searchDatasets } from "./catalog.js";
import type { TypeCode } from "./companies.js";
import { CompanyRegister, NotReadyError, REGISTER_DATASET_URL, TYPE_CODES, parseRegistrationNumber } from "./companies.js";
import { getPropertySales } from "./datasets/property-sales.js";
import { searchPublicContracts } from "./datasets/public-contracts.js";
import { getTouristArrivals } from "./datasets/tourism.js";
import { Cystat } from "./datasets/cystat.js";
import { getMortgages, getSalesToForeigners } from "./datasets/land-registry.js";
import { getCurrentWeather } from "./datasets/weather.js";
import { whatCanYouAnswer } from "./guide.js";
import type { DataSource } from "./http.js";
import { VERSION } from "./meta.js";
import { readResource } from "./resources.js";
import { parseDateInput } from "./text.js";
import { PANELS, PANEL_UI_META, TOOL_PANELS, UI_MIME_TYPE, panelHtml, toolUiMeta } from "./ui.js";

export interface ServerDeps {
  source: DataSource;
  catalog?: Catalog;
  companies?: CompanyRegister;
  cystat?: Cystat;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function fail(err: unknown): ToolResult {
  if (err instanceof NotReadyError) {
    return ok({ status: "loading", message: err.message });
  }
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true };
}

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return fail(err);
  }
}

const TYPE_NAMES = {
  company: ["C"],
  business_name: ["B", "N"],
  partnership: ["P", "N"],
  overseas_company: ["O"],
} as const satisfies Record<string, readonly TypeCode[]>;

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

export const INSTRUCTIONS = `Cyprus public data from official sources: the national open data portal data.gov.cy, the Registrar of Companies, the Land Registry, the Treasury, the Statistical Service (CYSTAT) and the Department of Meteorology.
If unsure which tool fits, call what_can_you_answer first: it lists topics, freshness and example questions.
Pick the right tool first time:
- A company (status, registration, office, directors): search_companies, then get_company.
- Public spending, tenders, who won what: search_public_contracts (filter by cpv, buyer, supplier company; summary_by for top buyers or suppliers).
- Property market by district: get_property_sales, get_sales_to_foreigners, get_mortgages.
- Any official statistic (inflation, GDP, wages, population, employment, house price index, tourism): search_statistics, then describe_statistics_table, then query_statistics. get_tourist_arrivals is a shortcut for arrivals by country.
- Weather right now: get_current_weather with a place.
- Anything else: search_datasets, get_dataset, read_resource.
Privacy: companies are looked up only by company name or registration number. There is no search by a person's name and no list of a person's companies; do not try to work around this.
Always cite the source block and its dates. Data is CC BY 4.0 unless a resource says otherwise.

`;

export function createServer(deps: ServerDeps): McpServer {
  const source = deps.source;
  const catalog = deps.catalog ?? new Catalog(source);
  const companies = deps.companies ?? new CompanyRegister(source, catalog);

  const server = new McpServer({ name: "cyprus-open-data", version: VERSION }, { instructions: INSTRUCTIONS });

  // MCP Apps panels: one ui:// resource each, self-contained HTML, no external domains
  for (const p of Object.values(PANELS)) {
    server.registerResource(p.key, p.uri, { title: p.title, description: p.description, mimeType: UI_MIME_TYPE, _meta: { ui: PANEL_UI_META } }, async () => ({
      contents: [{ uri: p.uri, mimeType: UI_MIME_TYPE, text: panelHtml(p), _meta: { ui: PANEL_UI_META } }],
    }));
  }

  /**
   * registerTool, plus: tools with a panel declare it in _meta and also return the
   * result as structuredContent for the panel. The text content stays the same,
   * so clients without MCP Apps work exactly as before.
   */
  const register: typeof server.registerTool = ((name: string, config: any, cb: any) => {
    if (!TOOL_PANELS[name]) return server.registerTool(name, config, cb);
    return server.registerTool(name, { ...config, _meta: { ...(config._meta ?? {}), ...toolUiMeta(name) } }, async (...args: any[]) => {
      const res = await cb(...args);
      if (!res.isError) {
        try {
          return { ...res, structuredContent: JSON.parse(res.content[0].text) };
        } catch {
          return res;
        }
      }
      return res;
    });
  }) as any;

  register(
    "search_datasets",
    {
      title: "Search Cyprus open data catalogue",
      description:
        "Search the about 2,000 datasets on data.gov.cy, the Cyprus national open data portal. Titles are mostly Greek; English words such as tourism, property, companies, prices, water or crime are matched to their Greek terms. Greek queries work too (accents optional). Returns dataset ids, titles, publisher, last update and formats. Next step: get_dataset with an id.",
      inputSchema: {
        query: z.string().optional().describe("Words to look for in title, description, keywords and publisher, e.g. 'tourist arrivals' or 'αφίξεις τουριστών'."),
        organisation: z.string().optional().describe("Publisher name or part of it, Greek or English, e.g. 'Statistical Service', 'Land Registry', 'Τμήμα Δασών'."),
        updated_since: z.string().optional().describe("Only datasets updated on or after this date: 2026, 2026-06 or 2026-06-30."),
        format: z.string().optional().describe("Only datasets with a resource in this format: csv, xlsx, json, api, pdf, wms, shp..."),
        limit: z.number().int().min(1).max(50).optional().describe("Results to return, default 10, max 50."),
        offset: z.number().int().min(0).optional().describe("Skip this many results, for paging."),
      },
      annotations: READ_ONLY,
    },
    (a) =>
      run(async () => {
        const all = await catalog.all();
        const updatedSince = a.updated_since ? parseDateInput(a.updated_since, "updated_since") : undefined;
        const { total, results } = searchDatasets(all, { query: a.query, organisation: a.organisation, updatedSince, format: a.format, limit: a.limit ?? 10, offset: a.offset });
        return {
          total_matches: total,
          returned: results.length,
          datasets: results.map(datasetSummary),
          catalogue_size: all.length,
          catalogue_file_last_modified: catalog.fileInfo?.lastModified,
        };
      }),
  );

  register(
    "get_dataset",
    {
      title: "Get one dataset with its resources",
      description:
        "Full details of one data.gov.cy dataset: title, description, publisher, first published and last updated dates, update frequency, licence, and every resource (file or API) with its format and download link. Use a resource id with read_resource to preview rows.",
      inputSchema: {
        id: z.string().describe("Dataset id from search_datasets, or the dataset URL."),
      },
      annotations: READ_ONLY,
    },
    (a) =>
      run(async () => {
        const d = await catalog.dataset(a.id);
        if (!d) throw new Error(`No dataset with id "${a.id}". Use search_datasets to find ids.`);
        return datasetDetail(d);
      }),
  );

  register(
    "list_publishers",
    {
      title: "List data publishers",
      description: "List the public bodies that publish on data.gov.cy with how many datasets each has and when they last updated one. Use a name with search_datasets(organisation=...).",
      inputSchema: {
        min_datasets: z.number().int().min(1).optional().describe("Only publishers with at least this many datasets."),
      },
      annotations: READ_ONLY,
    },
    (a) =>
      run(async () => {
        const all = await catalog.all();
        const m = new Map<string, { datasets: number; last_updated: string }>();
        for (const d of all) {
          const p = m.get(d.publisher) ?? { datasets: 0, last_updated: "" };
          p.datasets++;
          const mod = d.modified?.slice(0, 10) ?? "";
          if (mod > p.last_updated) p.last_updated = mod;
          m.set(d.publisher, p);
        }
        const list = [...m.entries()]
          .filter(([, v]) => v.datasets >= (a.min_datasets ?? 1))
          .sort((x, y) => y[1].datasets - x[1].datasets)
          .map(([name, v]) => ({ name, ...v }));
        return { publishers: list.length, list };
      }),
  );

  register(
    "read_resource",
    {
      title: "Preview rows of a data file",
      description:
        "Read rows from a CSV, JSON or XLSX resource on data.gov.cy, with paging, column selection and simple filters. Files up to 50 MB; at most 200 rows per call. Web services (api, wms, esri rest) cannot be read here; their page_url is returned instead. Cells are returned as published (often Greek).",
      inputSchema: {
        resource: z.string().describe("Resource id from get_dataset, or the resource download_url."),
        limit: z.number().int().min(1).max(200).optional().describe("Rows to return, default 20, max 200."),
        offset: z.number().int().min(0).optional().describe("Skip this many (filtered) rows, for paging."),
        columns: z.array(z.string()).optional().describe("Only return these columns (names as in the file; partial, case and accent insensitive)."),
        filter: z.record(z.string(), z.string()).optional().describe("Keep rows where each given column contains the text, e.g. {\"DISTRICT\": \"Λεμεσός\"}. Case and accent insensitive."),
        sheet: z.string().optional().describe("XLSX only: sheet name. Default the first sheet."),
      },
      annotations: READ_ONLY,
    },
    (a) => run(() => readResource(source, catalog, a)),
  );

  register(
    "search_companies",
    {
      title: "Search the Cyprus company register",
      description:
        "Find companies, business names, partnerships and overseas companies in the Cyprus Registrar of Companies open data, by organisation name or registration number (e.g. 'HE 12345' or '12345'). Name matching ignores case, accents and LTD vs LIMITED. Returns name, registration number, type, status and registration date. Only organisation names are searched: it does not search people, and cannot list the companies a person is involved in. The first call may take a minute while the register (about 240 MB) is downloaded and cached.",
      inputSchema: {
        query: z.string().min(2).describe("Company name or part of it, or a registration number with or without prefix (HE, AE)."),
        type: z.enum(["company", "business_name", "partnership", "overseas_company"]).optional().describe("Only this kind of organisation."),
        active_only: z.boolean().optional().describe("Only organisations whose status is Registered (active). Default false."),
        limit: z.number().int().min(1).max(50).optional().describe("Results to return, default 10, max 50."),
        offset: z.number().int().min(0).optional(),
      },
      annotations: READ_ONLY,
    },
    (a) =>
      run(async () => {
        const ix = await companies.get();
        const types = a.type ? TYPE_NAMES[a.type] : undefined;
        const limit = a.limit ?? 10;
        const offset = a.offset ?? 0;
        const reg = parseRegistrationNumber(a.query);
        let rows: number[];
        let total: number;
        let matchedBy: string;
        if (reg) {
          const t = (types ?? reg.types ?? TYPE_CODES).filter((x) => !reg.types || reg.types.includes(x));
          const all = ix.findByNumber(reg.number, t);
          total = all.length;
          rows = all.slice(offset, offset + limit);
          matchedBy = "registration_number";
        } else {
          const r = ix.searchByName(a.query, { types, activeOnly: a.active_only, limit, offset });
          total = r.total;
          rows = r.rows;
          matchedBy = "name";
        }
        return {
          matched_by: matchedBy,
          total_matches: total,
          returned: rows.length,
          results: rows.map((i) => ix.summary(i)),
          next_step: rows.length ? "Call get_company with registration_number (and type when several organisations share the number) for address and officers." : undefined,
          source: {
            dataset: "Registrar of Companies: register of companies, business names and partnerships",
            dataset_url: REGISTER_DATASET_URL,
            data_file_date: companies.dataDate,
            licence: "CC BY 4.0",
          },
        };
      }),
  );

  register(
    "get_company",
    {
      title: "Get one company from the register",
      description:
        "Details of one organisation in the Cyprus company register by registration number: name, type, status and status date, registration date, registered office address, and its officers (directors, secretaries, partners, owners) with their roles. Shareholders are not published. Use only for the organisation asked about; do not use officer names to search for other companies.",
      inputSchema: {
        registration_number: z.string().describe("Registration number, e.g. 'HE 12345', 'ΗΕ12345' or '12345'."),
        type: z.enum(["company", "business_name", "partnership", "overseas_company"]).optional().describe("Needed only when several organisation types share the number."),
      },
      annotations: READ_ONLY,
    },
    (a) =>
      run(async () => {
        const reg = parseRegistrationNumber(a.registration_number);
        if (!reg) throw new Error(`"${a.registration_number}" is not a registration number. Use search_companies to look up a name.`);
        const ix = await companies.get();
        const types = a.type ? TYPE_NAMES[a.type] : (reg.types ?? TYPE_CODES);
        const rows = ix.findByNumber(reg.number, types);
        if (rows.length === 0) throw new Error(`No organisation with registration number ${reg.number}${a.type ? ` of type ${a.type}` : ""}.`);
        if (rows.length > 1) {
          // a company (C) with this number is the usual intent; say so but let the agent choose
          return {
            ambiguous: true,
            message: "Several organisations share this number. Call again with type, or use a prefix such as HE for companies.",
            candidates: rows.map((i) => ix.summary(i)),
          };
        }
        return {
          ...(await ix.detail(rows[0])),
          source: {
            dataset: "Registrar of Companies: register of companies, business names and partnerships",
            publisher: "Department of Registrar of Companies and Intellectual Property",
            dataset_url: REGISTER_DATASET_URL,
            data_file_date: companies.dataDate,
            licence: "CC BY 4.0",
            note: "Open data extract, refreshed by the publisher about monthly. For legal certainty order an official certificate from the Registrar.",
          },
        };
      }),
  );

  register(
    "get_property_sales",
    {
      title: "Property sales by district (Land Registry)",
      description:
        "Monthly property sale transfers registered at the Cyprus Department of Lands and Surveys, by district (Nicosia, Limassol, Larnaca, Famagusta, Paphos), from 2017 to the latest published month. Gives number of transfers, parcels, total declared and accepted value in EUR, and the average declared value per transfer. All property types together: there is no split by apartment, house or land. Default: the last 12 published months by quarter, all districts.",
      inputSchema: {
        district: z.string().optional().describe("District in English or Greek, e.g. Limassol or Λεμεσός. Omit for all districts plus a total."),
        from: z.string().optional().describe("Start month: 2025, 2025-07 ..."),
        to: z.string().optional().describe("End month: 2026, 2026-09 ..."),
        group_by: z.enum(["month", "quarter", "year"]).optional().describe("Default quarter."),
      },
      annotations: READ_ONLY,
    },
    (a) => run(() => getPropertySales(source, catalog, { district: a.district, from: a.from, to: a.to, groupBy: a.group_by })),
  );

  register(
    "search_public_contracts",
    {
      title: "Search awarded public contracts",
      description:
        "Search contracts awarded by Cyprus public bodies (ministries, municipalities, semi-government organisations) from the national e-procurement reports, 2009 to the latest month. Filter by words in the title, buyer, supplier company, CPV code, contract type, award dates and minimum value. Returns each award with buyer, title, supplier, values in EUR and dates, plus totals. Default window: the last 12 months in the data. The supplier filter accepts company names only (with LTD, LIMITED, PLC and similar), not names of private persons.",
      inputSchema: {
        query: z.string().optional().describe("Words that must all appear in the tender title, reference or buyer. Titles are mostly Greek, e.g. 'καθαρισμός' (cleaning), 'λογισμικό' (software)."),
        buyer: z.string().optional().describe("Contracting authority name or part of it, e.g. 'Δήμος Λεμεσού', 'Υπουργείο Υγείας'."),
        supplier: z.string().optional().describe("Winning company name or part of it, including its legal form, e.g. 'Cyfield Ltd'."),
        cpv: z.string().optional().describe("CPV code; a code covers its whole family (trailing zeros), so 79340000 (advertising and marketing) also matches 79341000 and 79342200. A prefix like 72 (IT services) works too."),
        contract_type: z.enum(["supplies", "services", "works"]).optional(),
        awarded_from: z.string().optional().describe("Award date from: 2025, 2025-06 or 2025-06-01."),
        awarded_to: z.string().optional().describe("Award date to (inclusive)."),
        min_value: z.number().min(0).optional().describe("Minimum awarded value in EUR."),
        sort: z.enum(["date", "value"]).optional().describe("Newest first (default) or largest value first."),
        summary_by: z.enum(["buyer", "supplier"]).optional().describe("Also return the top 25 buyers or suppliers by total awarded value across all matches."),
        limit: z.number().int().min(1).max(100).optional().describe("Awards to return, default 20, max 100."),
        offset: z.number().int().min(0).optional(),
      },
      annotations: READ_ONLY,
    },
    (a) =>
      run(() =>
        searchPublicContracts(source, catalog, {
          query: a.query,
          buyer: a.buyer,
          supplier: a.supplier,
          cpv: a.cpv,
          contractType: a.contract_type,
          awardedFrom: a.awarded_from,
          awardedTo: a.awarded_to,
          minValue: a.min_value,
          sort: a.sort,
          summaryBy: a.summary_by,
          limit: a.limit,
          offset: a.offset,
        }),
      ),
  );

  register(
    "get_tourist_arrivals",
    {
      title: "Tourist arrivals by country (CYSTAT)",
      description:
        "Monthly tourist arrivals in Cyprus from the Statistical Service (CYSTAT), in total or by country of usual residence (e.g. United Kingdom, Israel, Germany, Poland) or region (Europe, E.U. countries, Asia), from 2002 to the latest published month. Default: total arrivals for the last 12 published months.",
      inputSchema: {
        country: z.string().optional().describe("Country or region in English, e.g. 'United Kingdom', 'UK', 'Israel', 'EU'. Omit for the total."),
        from: z.string().optional().describe("Start month: 2025 or 2025-01."),
        to: z.string().optional().describe("End month: 2026 or 2026-10."),
        group_by: z.enum(["month", "year"]).optional().describe("Default month."),
      },
      annotations: READ_ONLY,
    },
    (a) => run(() => getTouristArrivals(source, { country: a.country, from: a.from, to: a.to, groupBy: a.group_by })),
  );

  const cystat = deps.cystat ?? new Cystat(source, catalog);
  const lang = z.enum(["en", "el"]).optional().describe("Table language: en (default) or el for Greek labels.");

  register(
    "search_statistics",
    {
      title: "Find CYSTAT statistics tables",
      description:
        "Search the Statistical Service of Cyprus (CYSTAT) database, about 1,000 tables: inflation (CPI, HICP), GDP, earnings and wages, employment, population and census, tourism, trade, construction, energy, house price index and more. Search in English or Greek. Returns table references (use the 'table' value), titles and update dates; archived base-year series are hidden unless include_archive is true. Next: describe_statistics_table, then query_statistics.",
      inputSchema: {
        query: z.string().min(2).describe("Words to look for, e.g. 'consumer price index monthly', 'average earnings', 'population district', 'δείκτης τιμών'."),
        language: lang,
        include_archive: z.boolean().optional().describe("Also return archived tables (old base years). Default false."),
        limit: z.number().int().min(1).max(30).optional().describe("Default 10."),
      },
      annotations: READ_ONLY,
    },
    (a) => run(() => cystat.search(a.query, { lang: a.language, limit: a.limit, includeArchive: a.include_archive })),
  );

  register(
    "describe_statistics_table",
    {
      title: "Show a CYSTAT table's dimensions",
      description:
        "List the variables (dimensions) of one CYSTAT table with their codes and values, for example MONTH, INDICATOR or DISTRICT, and what query_statistics selects by default. Accepts the 'table' value from search_statistics, a data.gov.cy CYSTAT dataset id, or a statistics_table value from get_dataset.",
      inputSchema: { table: z.string().describe("Table reference, e.g. 'Price Indices/Consumer Price Index/0410070'."), language: lang },
      annotations: READ_ONLY,
    },
    (a) => run(() => cystat.describe(a.table, a.language)),
  );

  register(
    "query_statistics",
    {
      title: "Get numbers from a CYSTAT table",
      description:
        "Query one CYSTAT table with filters per variable and get labelled rows of numbers. Filters are keyed by variable code or label; each value can be a label (case and accent insensitive, partial match allowed), a list of labels, '*' for all, and for the time variable 'latest', 'last:N' or a range like '2024M01..2026M10'. Variables you do not filter default to the first value (usually the total) and time defaults to the last 12 periods; defaults_applied lists them. At most 'limit' cells (default 200, max 1000).",
      inputSchema: {
        table: z.string().describe("Table reference from search_statistics."),
        filters: z
          .record(z.string(), z.union([z.string(), z.array(z.string())]))
          .optional()
          .describe("e.g. {\"MONTH\": \"last:13\", \"INDICATOR\": \"% change - same month of previous year\", \"COICOP18\": \"General Consumer Price Index\"}"),
        limit: z.number().int().min(1).max(1000).optional(),
        language: lang,
      },
      annotations: READ_ONLY,
    },
    (a) => run(() => cystat.query(a.table, { filters: a.filters, limit: a.limit, lang: a.language })),
  );

  register(
    "get_current_weather",
    {
      title: "Current weather from Met stations",
      description:
        "Live readings from the Cyprus Department of Meteorology's automatic weather stations (refreshed every 10 minutes): temperature, today's max and min, humidity, wind speed (km/h and knots) and direction, rain in the last 10 minutes, and pressure, solar radiation or snow depth where the station measures them. Give a town (e.g. Paphos, Limassol, Troodos, Ayia Napa), a station, or coordinates to get the nearest stations with distance; with no arguments returns all stations plus warmest, coldest and where it is raining. No forecasts.",
      inputSchema: {
        place: z.string().optional().describe("Town or place in English or Greek, e.g. 'Paphos', 'Λεμεσός', 'Troodos', 'Larnaca Airport'."),
        station: z.string().optional().describe("Station code or name, e.g. 'LCLK' (Larnaca Airport) or 'ATHALASSA'."),
        latitude: z.number().min(34).max(36).optional(),
        longitude: z.number().min(32).max(35).optional(),
        nearest: z.number().int().min(1).max(10).optional().describe("How many nearest stations to return, default 1."),
      },
      annotations: READ_ONLY,
    },
    (a) => run(() => getCurrentWeather(source, a)),
  );

  const periodInput = {
    district: z.string().optional().describe("District in English or Greek. Omit for every district (and the total)."),
    from: z.string().optional().describe("Start month: 2025 or 2025-01."),
    to: z.string().optional().describe("End month: 2026 or 2026-09."),
    group_by: z.enum(["month", "quarter", "year"]).optional().describe("Default quarter. Year totals show months_with_data, so compare like with like."),
  };

  register(
    "get_sales_to_foreigners",
    {
      title: "Property sales to foreign buyers (Land Registry)",
      description:
        "Monthly counts of properties sold (transferred) to foreign buyers and of sale contracts deposited by foreign buyers, by district, split into EU and non-EU buyers, from the Department of Lands and Surveys, 2017 to the latest published month. Counts only, no values. Default: last 12 published months by quarter.",
      inputSchema: periodInput,
      annotations: READ_ONLY,
    },
    (a) => run(() => getSalesToForeigners(source, catalog, { district: a.district, from: a.from, to: a.to, groupBy: a.group_by })),
  );

  register(
    "get_mortgages",
    {
      title: "Mortgages registered (Land Registry)",
      description:
        "Monthly number of mortgages registered on property and total amount secured in EUR, by district, from the Department of Lands and Surveys, 2017 to the latest published month. Default: last 12 published months by quarter.",
      inputSchema: periodInput,
      annotations: READ_ONLY,
    },
    (a) => run(() => getMortgages(source, catalog, { district: a.district, from: a.from, to: a.to, groupBy: a.group_by })),
  );

  register(
    "what_can_you_answer",
    {
      title: "What this server can answer",
      description:
        "Start here when unsure. Lists the topics this server covers (companies, public contracts, property market, official statistics, weather, the open data catalogue), which tool to use for each, how fresh the data is, what is not covered, and example questions.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () => run(() => whatCanYouAnswer(catalog)),
  );

  return server;
}
