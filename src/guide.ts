import type { Catalog } from "./catalog.js";
import { REGISTER_DATASET_ID } from "./companies.js";
import { CONTRACTS_DATASET_ID } from "./datasets/public-contracts.js";
import { PROPERTY_SALES_DATASET_ID } from "./datasets/property-sales.js";
import { FOREIGN_SALES_DATASET_ID, MORTGAGES_DATASET_ID } from "./datasets/land-registry.js";

interface Topic {
  topic: string;
  tools: string[];
  covers: string;
  updated: string;
  datasetId?: string;
  examples: string[];
  not_covered?: string;
}

export const TOPICS: Topic[] = [
  {
    topic: "Companies and business names",
    tools: ["search_companies", "get_company"],
    covers: "Every company, business name, partnership and overseas company in the Registrar of Companies: status, type, registration date, registered office, directors, secretaries, partners and owners.",
    updated: "about monthly by the Registrar",
    datasetId: REGISTER_DATASET_ID,
    examples: ["Is Bank of Cyprus still active and who are its directors?", "When was HE 165 registered and where is its office?"],
    not_covered: "Shareholders, accounts, filings, former names. No search by a person's name.",
  },
  {
    topic: "Public contracts",
    tools: ["search_public_contracts"],
    covers: "Contracts awarded by ministries, municipalities and public bodies since 2009: buyer, title, winning company, values, dates, CPV codes. Totals and top buyers or suppliers.",
    updated: "monthly by the Treasury",
    datasetId: CONTRACTS_DATASET_ID,
    examples: [
      "Which public bodies bought advertising services (CPV 7934) in the last 12 months, from whom and for how much?",
      "Has Cyfield Ltd won public contracts this year?",
    ],
  },
  {
    topic: "Property market",
    tools: ["get_property_sales", "get_sales_to_foreigners", "get_mortgages"],
    covers: "Land Registry monthly figures by district: sale transfers and their declared value, sales and sale contracts by foreign buyers (EU and non-EU), and mortgages registered.",
    updated: "quarterly by the Department of Lands and Surveys",
    datasetId: PROPERTY_SALES_DATASET_ID,
    examples: ["What did property sell for in Limassol last quarter?", "Sales to foreigners in Paphos this year vs last?", "How many mortgages were registered in Nicosia in 2026?"],
    not_covered: "Individual transactions, and any split by apartment, house or land. For a price index use the CYSTAT House Price Index via search_statistics.",
  },
  {
    topic: "Official statistics (CYSTAT)",
    tools: ["search_statistics", "describe_statistics_table", "query_statistics", "get_tourist_arrivals"],
    covers: "The whole CYSTAT database: inflation (CPI, HICP), GDP, earnings, employment, population and census, tourism, trade, construction, energy, house price index and more.",
    updated: "continuously; each table shows its own update date",
    examples: ["Cyprus inflation last month vs a year ago?", "Average gross monthly earnings by sector?", "GDP growth last quarter?", "Population by district in the 2021 census?", "Tourist arrivals from Israel this year?"],
    not_covered: "There is no official rent index; residential rents are only in census tables.",
  },
  {
    topic: "Weather now",
    tools: ["get_current_weather"],
    covers: "Current readings from about 50 automatic stations of the Department of Meteorology: temperature, day max and min, humidity, wind, rain, pressure, solar radiation at some stations. Nearest station to a town or coordinates.",
    updated: "every 10 minutes",
    examples: ["Current temperature and wind in Paphos?", "Is it raining anywhere in Cyprus right now?", "How cold is it on Troodos?"],
    not_covered: "Forecasts and warnings.",
  },
  {
    topic: "Anything else on data.gov.cy",
    tools: ["search_datasets", "get_dataset", "read_resource", "list_publishers"],
    covers: "About 2,000 datasets from about 100 public bodies: environment, water, air quality, health, education, transport, crime, municipalities, maps.",
    updated: "varies by dataset; get_dataset shows the last update",
    examples: ["Is there open data on air quality?", "Show me the latest rows of the water dams inflow file."],
    not_covered: "Web services such as maps and APIs are listed but not read, except CYSTAT tables and the weather feed.",
  },
];

export async function whatCanYouAnswer(catalog: Catalog) {
  const topics = [];
  for (const t of TOPICS) {
    let lastUpdated: string | undefined;
    if (t.datasetId) {
      try {
        lastUpdated = (await catalog.dataset(t.datasetId))?.modified?.slice(0, 10);
      } catch {
        // catalogue unreachable: leave freshness out
      }
    }
    topics.push({
      topic: t.topic,
      tools: t.tools,
      covers: t.covers,
      update_frequency: t.updated,
      dataset_last_updated: lastUpdated,
      example_questions: t.examples,
      not_covered: t.not_covered,
    });
  }
  return {
    topics,
    tips: [
      "Prefer the typed tools (companies, contracts, property, weather, tourism) over reading raw files.",
      "For any statistic, call search_statistics first, then describe_statistics_table, then query_statistics with filters.",
      "Catalogue titles and many values are Greek. English words are mapped for search; answer the user in their language.",
      "Cite the source block and its dates in answers.",
    ],
    privacy: "Companies are looked up by company name or registration number only. There is no search by a person's name and no list of a person's companies.",
  };
}
