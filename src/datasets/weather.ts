import { readFile } from "node:fs/promises";
import type { DataSource } from "../http.js";
import { fold, round } from "../text.js";

/**
 * Department of Meteorology: current readings from automatic weather stations,
 * one XML file refreshed every 10 minutes (catalogue dataset
 * "Τρέχουσες Καταγραφές Μετεωρολογικών Σταθμών (API)").
 */
export const WEATHER_URL = "https://dom.org.cy/AWS/OpenData/CyDoM.xml";
export const WEATHER_DATASET_URL = "https://data.gov.cy/el/dataset/i/06ff6684-00bd-44fd-99a3-ec0d0f44551c";
const TEN_MINUTES = 10 * 60 * 1000;

/** Readable names for station codes that are not self-explanatory. */
const STATION_LABELS: Record<string, string> = {
  LCLK: "Larnaca Airport",
  LCPH: "Paphos Airport",
  LEFKOSIA: "Nicosia (Lefkosia)",
  LIMASSOL: "Limassol",
  PAPHOS: "Paphos",
  TEPAK: "Limassol (Cyprus University of Technology)",
  ATHALASSA: "Athalassa (Nicosia)",
  CAVO_GRECO: "Cape Greco",
  KPYRGOS: "Kato Pyrgos",
  PANAGIA_BRIDGE: "Panagia Bridge",
  POLIS: "Polis Chrysochous",
  TROODOS: "Troodos",
  CYTASAT: "CYTA satellite station (Makarios)",
};

/** Towns and places with approximate coordinates, for "nearest station to ...". */
export const PLACES: { name: string; aliases: string[]; lat: number; lon: number }[] = [
  { name: "Nicosia", aliases: ["lefkosia", "λευκωσια"], lat: 35.1725, lon: 33.365 },
  { name: "Limassol", aliases: ["lemesos", "λεμεσοσ"], lat: 34.6841, lon: 33.0379 },
  { name: "Larnaca", aliases: ["larnaka", "λαρνακα"], lat: 34.9182, lon: 33.6201 },
  { name: "Paphos", aliases: ["pafos", "παφοσ"], lat: 34.7754, lon: 32.4245 },
  { name: "Famagusta", aliases: ["ammochostos", "αμμοχωστοσ"], lat: 35.1174, lon: 33.9418 },
  { name: "Ayia Napa", aliases: ["agia napa", "αγια ναπα"], lat: 34.9886, lon: 34.0003 },
  { name: "Protaras", aliases: ["πρωταρασ"], lat: 35.0125, lon: 34.0583 },
  { name: "Paralimni", aliases: ["παραλιμνι"], lat: 35.0379, lon: 33.9822 },
  { name: "Polis Chrysochous", aliases: ["polis", "πολη χρυσοχουσ"], lat: 35.0359, lon: 32.4257 },
  { name: "Troodos", aliases: ["τροοδοσ"], lat: 34.9214, lon: 32.8807 },
  { name: "Platres", aliases: ["πλατρεσ"], lat: 34.889, lon: 32.8634 },
  { name: "Kakopetria", aliases: ["κακοπετρια"], lat: 34.9894, lon: 32.9036 },
  { name: "Larnaca Airport", aliases: ["lca"], lat: 34.8751, lon: 33.6249 },
  { name: "Paphos Airport", aliases: ["pfo"], lat: 34.718, lon: 32.4857 },
  { name: "Strovolos", aliases: ["στροβολοσ"], lat: 35.1428, lon: 33.3417 },
  { name: "Germasogeia", aliases: ["γερμασογεια"], lat: 34.7167, lon: 33.0833 },
  { name: "Pissouri", aliases: ["πισσουρι"], lat: 34.6667, lon: 32.7 },
  { name: "Coral Bay", aliases: ["peyia", "pegeia", "πεγεια"], lat: 34.854, lon: 32.366 },
  { name: "Akamas", aliases: ["ακαμασ"], lat: 35.05, lon: 32.32 },
  { name: "Dali", aliases: ["idalion", "δαλι"], lat: 35.0217, lon: 33.4206 },
  { name: "Athienou", aliases: ["αθηαινου"], lat: 35.0614, lon: 33.5416 },
  { name: "Xylofagou", aliases: ["ξυλοφαγου"], lat: 34.9712, lon: 33.8487 },
  { name: "Kyrenia", aliases: ["keryneia", "κερυνεια"], lat: 35.3364, lon: 33.3182 },
];

export interface StationReading {
  station: string;
  name: string;
  latitude: number;
  longitude: number;
  observed_at?: string;
  temperature_c?: number;
  day_max_c?: number;
  day_min_c?: number;
  humidity_pct?: number;
  wind_speed_kmh?: number;
  wind_speed_knots?: number;
  wind_direction_deg?: number;
  wind_from?: string;
  wind_measured_at?: string;
  rain_last_10min_mm?: number;
  rain_last_24h_mm?: number;
  pressure_msl_hpa?: number;
  global_radiation_w_m2?: number;
  direct_solar_radiation_w_m2?: number;
  snow_depth_cm?: number;
  readings?: { name: string; value: number | string; unit: string }[];
}

function tag(xml: string, name: string): string | undefined {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return m ? m[1].trim() : undefined;
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export function compass(deg: number): string {
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

function titleCase(code: string): string {
  return code
    .split("_")
    .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
    .join(" ");
}

/** "2026-12-04 13:10 (Local Time)" in Cyprus time. Returned without conversion, marked as local. */
function localTime(s: string | undefined): string | undefined {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(s ?? "");
  return m ? `${m[1]}T${m[2]} Cyprus time` : s;
}

export function parseWeatherXml(xml: string): StationReading[] {
  const coords = new Map<string, { lat: number; lon: number }>();
  for (const block of xml.match(/<station>[\s\S]*?<\/station>/g) ?? []) {
    const code = tag(block, "station_code");
    const lat = Number(tag(block, "station_latitude"));
    const lon = Number(tag(block, "station_longitude"));
    if (code && Number.isFinite(lat) && Number.isFinite(lon)) coords.set(code, { lat, lon });
  }
  const out: StationReading[] = [];
  for (const block of xml.match(/<observations>[\s\S]*?<\/observations>/g) ?? []) {
    const code = tag(block, "station_code");
    if (!code) continue;
    const c = coords.get(code);
    const r: StationReading = {
      station: code,
      name: STATION_LABELS[code] ?? titleCase(code),
      latitude: c?.lat ?? NaN,
      longitude: c?.lon ?? NaN,
      observed_at: localTime(tag(block, "date_time")),
      readings: [],
    };
    for (const ob of block.match(/<observation>[\s\S]*?<\/observation>/g) ?? []) {
      const name = tag(ob, "observation_name") ?? "";
      const raw = tag(ob, "observation_value") ?? "";
      const unit = tag(ob, "observation_unit") ?? "";
      const v = Number(raw);
      r.readings!.push({ name, value: Number.isFinite(v) && raw !== "" ? v : raw, unit });
      if (!Number.isFinite(v) || raw === "") continue;
      // airports report wind per runway only; use the first runway reading as the station wind
      if (/^Wind Speed \(10m\) at /.test(name) && r.wind_speed_kmh === undefined) {
        r.wind_speed_knots = /knot/i.test(unit) ? v : undefined;
        r.wind_speed_kmh = round(/knot/i.test(unit) ? v * 1.852 : v * 3.6, 1);
        r.wind_measured_at = name.replace(/^Wind Speed \(10m\) at /, "");
      }
      if (/^Wind Direction \(10m\) at /.test(name) && r.wind_direction_deg === undefined) {
        r.wind_direction_deg = v;
        r.wind_from = compass(v);
      }
      switch (name) {
        case "Air Temperature (1.2m)":
          r.temperature_c = v;
          break;
        case "Extreme Day Max. Temp.":
          r.day_max_c = v;
          break;
        case "Extreme Day Min. Temp.":
          r.day_min_c = v;
          break;
        case "Relative Humidity (1.2m)":
          r.humidity_pct = v;
          break;
        case "Wind Speed (10m)":
          if (/knot/i.test(unit)) {
            r.wind_speed_knots = v;
            r.wind_speed_kmh = round(v * 1.852, 1);
          } else if (/m\/s/i.test(unit)) {
            r.wind_speed_kmh = round(v * 3.6, 1);
          }
          break;
        case "Wind Direction (10m)":
          r.wind_direction_deg = v;
          r.wind_from = compass(v);
          break;
        case "Accumulated Rainfall (10 min.)":
          r.rain_last_10min_mm = v;
          break;
        case "Accumulated Rainfall (24 hours)":
          r.rain_last_24h_mm = v;
          break;
        case "Atmospheric Pressure (Mean Sea Level)":
          r.pressure_msl_hpa = v;
          break;
        case "Global Radiation":
          r.global_radiation_w_m2 = v;
          break;
        case "Direct Solar Radiation":
          r.direct_solar_radiation_w_m2 = v;
          break;
        case "Snow Depth":
          r.snow_depth_cm = v;
          break;
      }
    }
    out.push(r);
  }
  return out;
}

export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

export interface WeatherOptions {
  place?: string;
  station?: string;
  latitude?: number;
  longitude?: number;
  nearest?: number;
}

export async function getCurrentWeather(source: DataSource, o: WeatherOptions) {
  const f = await source.file(WEATHER_URL, { maxAgeMs: TEN_MINUTES });
  const stations = parseWeatherXml(await readFile(f.path, "utf8"));
  if (stations.length === 0) throw new Error("The Department of Meteorology feed returned no stations.");
  const n = Math.min(Math.max(1, o.nearest ?? 1), 10);
  const sourceBlock = {
    publisher: "Department of Meteorology, Republic of Cyprus",
    feed: WEATHER_URL,
    feed_last_modified: f.lastModified,
    dataset_url: WEATHER_DATASET_URL,
    licence: "CC BY 4.0 (catalogue); the feed says: Weather Data Copyright The Cyprus Department of Meteorology",
    note: "Automatic station readings, refreshed every 10 minutes, not quality controlled. Wind is the 10 m mean.",
  };

  let target: { lat: number; lon: number; label: string } | undefined;
  let picked: StationReading[] = [];
  if (o.station) {
    const want = fold(o.station).replace(/\s+/g, "_");
    picked = stations.filter((s) => fold(s.station) === want || fold(s.name) === fold(o.station!));
    if (!picked.length) picked = stations.filter((s) => fold(s.name).includes(fold(o.station!)) || fold(s.station).includes(want));
    if (!picked.length) throw new Error(`No station "${o.station}". Stations: ${stations.map((s) => s.station).join(", ")}`);
    picked = picked.slice(0, n);
  } else if (o.latitude !== undefined && o.longitude !== undefined) {
    target = { lat: o.latitude, lon: o.longitude, label: `${o.latitude}, ${o.longitude}` };
  } else if (o.place) {
    const f2 = fold(o.place);
    const p = PLACES.find((x) => fold(x.name) === f2 || x.aliases.includes(f2)) ?? PLACES.find((x) => fold(x.name).includes(f2));
    if (p) target = { lat: p.lat, lon: p.lon, label: p.name };
    else {
      const st = stations.find((s) => fold(s.name).includes(f2) || fold(s.station) === f2.replace(/\s+/g, "_"));
      if (!st) {
        throw new Error(
          `Unknown place "${o.place}". Pass latitude and longitude, or one of: ${PLACES.map((x) => x.name).join(", ")}; or a station: ${stations.map((s) => s.name).join(", ")}`,
        );
      }
      picked = [st];
    }
  }

  if (target) {
    const t = target;
    picked = stations
      .filter((s) => Number.isFinite(s.latitude) && s.temperature_c !== undefined)
      .map((s) => ({ s, d: distanceKm(t.lat, t.lon, s.latitude, s.longitude) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, n)
      .map(({ s, d }) => ({ ...s, distance_km: round(d, 1) }));
  }

  if (picked.length) {
    return { place: target?.label ?? o.place, stations: picked, source: sourceBlock };
  }

  // no filter: a compact overview of every station
  const temps = stations.filter((s) => s.temperature_c !== undefined);
  const hottest = temps.reduce((a, b) => ((b.temperature_c ?? -99) > (a.temperature_c ?? -99) ? b : a));
  const coldest = temps.reduce((a, b) => ((b.temperature_c ?? 99) < (a.temperature_c ?? 99) ? b : a));
  const raining = stations.filter((s) => (s.rain_last_10min_mm ?? 0) > 0).map((s) => s.name);
  return {
    observed_at: stations[0].observed_at,
    station_count: stations.length,
    warmest: { station: hottest.name, temperature_c: hottest.temperature_c },
    coldest: { station: coldest.name, temperature_c: coldest.temperature_c },
    raining_now: raining,
    stations: stations.map((s) => ({
      station: s.station,
      name: s.name,
      temperature_c: s.temperature_c,
      humidity_pct: s.humidity_pct,
      wind_speed_kmh: s.wind_speed_kmh,
      wind_from: s.wind_from,
      rain_last_10min_mm: s.rain_last_10min_mm,
    })),
    source: sourceBlock,
  };
}
