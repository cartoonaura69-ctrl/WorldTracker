import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import type {
  AircraftRecord,
  AsteroidsResponse,
  AstronautRecord,
  CrewInSpaceResponse,
  EarthquakeEvent,
  EarthquakesResponse,
  FeedMeta,
  FlightsResponse,
  LaunchesResponse,
  NaturalEvent,
  NaturalEventsResponse,
  NearEarthAsteroid,
  OverviewResponse,
  RocketLaunch,
  SatelliteCategory,
  SatellitesResponse,
  SatelliteTle,
  SpaceWeatherData,
  WeatherResponse,
  WeatherStation,
} from './src/types/worldtrack.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
  ttlMs: number;
}

const caches: {
  earthquakes?: CacheEntry<EarthquakesResponse>;
  flights?: CacheEntry<FlightsResponse>;
  satellites?: CacheEntry<SatellitesResponse>;
  weather?: CacheEntry<WeatherResponse>;
  naturalEvents?: CacheEntry<NaturalEventsResponse>;
  spaceWeather?: CacheEntry<SpaceWeatherData>;
  asteroids?: CacheEntry<AsteroidsResponse>;
  launches?: CacheEntry<LaunchesResponse>;
  crew?: CacheEntry<CrewInSpaceResponse>;
} = {};

const inFlight = new Map<string, Promise<unknown>>();

function isFresh<T>(entry: CacheEntry<T> | undefined): entry is CacheEntry<T> {
  return Boolean(entry && Date.now() - entry.fetchedAt < entry.ttlMs);
}

function runSingleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = fn().finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

async function fetchJson(url: string, timeoutMs = 10000): Promise<{ status: number; data: unknown }> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'WORLDTRACK-GlobalMonitor/1.0',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    return { status: res.status, data: null };
  }
  const data = await res.json();
  return { status: res.status, data };
}

async function fetchText(url: string, timeoutMs = 10000): Promise<{ status: number; text: string }> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'WORLDTRACK-GlobalMonitor/1.0',
      Accept: 'text/plain',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    return { status: res.status, text: '' };
  }
  const text = await res.text();
  return { status: res.status, text };
}

// ---------------------------------------------------------------------------
// 1. USGS Earthquakes (Real 24h GeoJSON)
// ---------------------------------------------------------------------------
async function getEarthquakes(): Promise<EarthquakesResponse> {
  if (isFresh(caches.earthquakes)) {
    return caches.earthquakes.data;
  }

  return runSingleFlight('earthquakes', async () => {
    try {
      const { status, data } = await fetchJson(
        'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson',
        10000
      );
      if (status !== 200 || !data || typeof data !== 'object') {
        throw new Error(`USGS HTTP ${status}`);
      }

      const raw = data as {
        features?: Array<{
          id?: string;
          properties?: {
            mag?: number | null;
            place?: string | null;
            time?: number | null;
            tsunami?: number | null;
            url?: string | null;
          };
          geometry?: {
            coordinates?: number[];
          };
        }>;
      };

      const events: EarthquakeEvent[] = [];
      for (const f of raw.features ?? []) {
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 3) continue;
        const lon = Number(coords[0]);
        const lat = Number(coords[1]);
        const depthKm = Number(coords[2]);
        const mag = Number(f.properties?.mag ?? 0);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(mag)) continue;
        if (mag < 1.0) continue;

        const safeUrl =
          typeof f.properties?.url === 'string' && f.properties.url.startsWith('https://')
            ? f.properties.url
            : 'https://earthquake.usgs.gov/earthquakes/map/';

        events.push({
          id: String(f.id ?? `${lat}_${lon}_${f.properties?.time ?? 0}`),
          magnitude: Number(mag.toFixed(1)),
          place: String(f.properties?.place ?? 'Unknown location'),
          lat,
          lon,
          depthKm: Number.isFinite(depthKm) ? Number(depthKm.toFixed(1)) : 0,
          time: Number(f.properties?.time ?? Date.now()),
          tsunami: Number(f.properties?.tsunami ?? 0) === 1,
          url: safeUrl,
        });
      }

      const recent = [...events].sort((a, b) => b.time - a.time).slice(0, 18);
      events.sort((a, b) => b.magnitude - a.magnitude || b.time - a.time);
      const totalAll = raw.features?.length ?? events.length;
      const now = Date.now();

      const response: EarthquakesResponse = {
        meta: {
          status: 'live',
          source: 'USGS Earthquake Hazards Program',
          updatedAt: now,
        },
        total: totalAll,
        strongest: events[0] ?? null,
        recent,
        events: events.slice(0, 180),
      };

      caches.earthquakes = { data: response, fetchedAt: now, ttlMs: 60_000 };
      return response;
    } catch {
      if (caches.earthquakes) {
        return {
          ...caches.earthquakes.data,
          meta: {
            ...caches.earthquakes.data.meta,
            status: 'cached',
            message: 'Showing last verified USGS feed snapshot.',
          },
        };
      }
      return {
        meta: {
          status: 'unavailable',
          source: 'USGS Earthquake Hazards Program',
          updatedAt: null,
          message: 'USGS earthquake feed is currently unreachable.',
        },
        total: 0,
        strongest: null,
        recent: [],
        events: [],
      };
    }
  });
}

// ---------------------------------------------------------------------------
// 2. OpenSky Network Live Aircraft (Real ADS-B state vectors)
// ---------------------------------------------------------------------------
function sampleGloballyBalanced<T extends { lat: number; lon: number }>(
  items: T[],
  maxCount: number
): T[] {
  if (items.length <= maxCount) return items;
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const latBin = Math.floor((item.lat + 90) / 18);
    const lonBin = Math.floor((item.lon + 180) / 18);
    const key = `${latBin}:${lonBin}`;
    const list = buckets.get(key);
    if (list) list.push(item);
    else buckets.set(key, [item]);
  }
  const result: T[] = [];
  const bucketArrays = Array.from(buckets.values());
  let round = 0;
  while (result.length < maxCount) {
    let added = false;
    for (const arr of bucketArrays) {
      if (round < arr.length) {
        result.push(arr[round]);
        added = true;
        if (result.length >= maxCount) break;
      }
    }
    if (!added) break;
    round += 1;
  }
  return result;
}

// Global aviation corridor query centers (250nm radius each) for live ADS-B coverage
const ADSB_CORRIDORS: Array<{ lat: number; lon: number; label: string }> = [
  { lat: 40.7, lon: -74.0, label: 'US East' },
  { lat: 34.0, lon: -118.2, label: 'US West' },
  { lat: 41.9, lon: -87.6, label: 'US Midwest' },
  { lat: 51.5, lon: -0.1, label: 'UK / North Sea' },
  { lat: 48.8, lon: 2.3, label: 'Central Europe' },
  { lat: 41.0, lon: 28.9, label: 'East Med' },
  { lat: 25.2, lon: 55.3, label: 'Persian Gulf' },
  { lat: 28.6, lon: 77.2, label: 'North India' },
  { lat: 1.35, lon: 103.8, label: 'Southeast Asia' },
  { lat: 35.7, lon: 139.7, label: 'East Asia' },
  { lat: -33.9, lon: 151.2, label: 'Australia East' },
  { lat: -23.5, lon: -46.6, label: 'South America East' },
];

interface AdsbAircraftJson {
  hex?: string;
  flight?: string;
  r?: string;
  t?: string;
  desc?: string;
  lat?: number;
  lon?: number;
  alt_baro?: number | string;
  alt_geom?: number;
  gs?: number;
  track?: number;
  baro_rate?: number;
  seen_pos?: number;
}

async function fetchAdsbCorridors(): Promise<{ aircraft: AircraftRecord[]; totalSeen: number; source: string }> {
  const byHex = new Map<string, AircraftRecord>();
  let anyAdsbLol = false;
  let anyAdsbFi = false;
  const nowSec = Math.floor(Date.now() / 1000);

  const results = await Promise.allSettled(
    ADSB_CORRIDORS.map(async (c, idx) => {
      // Split across both real open feeds to stay polite on rate limits
      const useFi = idx % 2 === 1;
      const url = useFi
        ? `https://opendata.adsb.fi/api/v2/lat/${c.lat}/lon/${c.lon}/dist/250`
        : `https://api.adsb.lol/v2/point/${c.lat}/${c.lon}/250`;
      const { status, data } = await fetchJson(url, 8000);
      if (status !== 200 || !data || typeof data !== 'object') return [];
      const payload = data as { ac?: AdsbAircraftJson[]; aircraft?: AdsbAircraftJson[] };
      const list = payload.ac ?? payload.aircraft ?? [];
      if (list.length > 0) {
        if (useFi) anyAdsbFi = true;
        else anyAdsbLol = true;
      }
      return list;
    })
  );

  let totalRaw = 0;
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const a of r.value) {
      if (!a || typeof a.lat !== 'number' || typeof a.lon !== 'number') continue;
      if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
      const hex = String(a.hex ?? '').trim().toLowerCase();
      if (!hex || byHex.has(hex)) continue;
      if (a.alt_baro === 'ground') continue;

      const altFt =
        typeof a.alt_geom === 'number'
          ? a.alt_geom
          : typeof a.alt_baro === 'number'
          ? a.alt_baro
          : 0;
      if (altFt < 300) continue;

      totalRaw += 1;
      const gsKt = typeof a.gs === 'number' && Number.isFinite(a.gs) ? a.gs : 0;
      const heading = typeof a.track === 'number' && Number.isFinite(a.track) ? a.track : 0;
      const vRateFpm = typeof a.baro_rate === 'number' && Number.isFinite(a.baro_rate) ? a.baro_rate : 0;
      const seenSec = typeof a.seen_pos === 'number' && Number.isFinite(a.seen_pos) ? a.seen_pos : 0;

      byHex.set(hex, {
        icao24: hex,
        callsign: String(a.flight ?? a.r ?? hex).trim().toUpperCase() || hex.toUpperCase(),
        country: String(a.desc ?? a.t ?? 'Live ADS-B').trim(),
        aircraftType: a.t ? String(a.t).trim().toUpperCase() : undefined,
        lat: a.lat,
        lon: a.lon,
        altitudeM: Math.round(altFt * 0.3048),
        velocityMs: Number((gsKt * 0.514444).toFixed(1)),
        headingDeg: Number(heading.toFixed(1)),
        verticalRateMs: Number((vRateFpm * 0.00508).toFixed(1)),
        lastContact: (nowSec - seenSec) * 1000,
      });
    }
  }

  const source =
    anyAdsbLol && anyAdsbFi
      ? 'ADSB.lol & adsb.fi Open ADS-B'
      : anyAdsbLol
      ? 'ADSB.lol Open ADS-B'
      : 'adsb.fi Open ADS-B';

  return { aircraft: Array.from(byHex.values()), totalSeen: totalRaw, source };
}

async function getFlights(): Promise<FlightsResponse> {
  if (isFresh(caches.flights)) {
    return caches.flights.data;
  }

  return runSingleFlight('flights', async () => {
    // 1. Primary: real live open ADS-B corridors (ADSB.lol & adsb.fi)
    try {
      const adsb = await fetchAdsbCorridors();
      if (adsb.aircraft.length > 0) {
        const sampled = sampleGloballyBalanced(adsb.aircraft, 420);
        const now = Date.now();
        const response: FlightsResponse = {
          meta: {
            status: 'live',
            source: adsb.source,
            updatedAt: now,
          },
          totalReported: adsb.totalSeen,
          displayedCount: sampled.length,
          aircraft: sampled,
        };
        caches.flights = { data: response, fetchedAt: now, ttlMs: 45_000 };
        return response;
      }
    } catch {
      // Fall through to OpenSky backup
    }

    // 2. Fallback: OpenSky Network global state vectors
    try {
      const { status, data } = await fetchJson(
        'https://opensky-network.org/api/states/all',
        10000
      );

      if (status === 429) {
        if (caches.flights) {
          return {
            ...caches.flights.data,
            meta: {
              ...caches.flights.data.meta,
              status: 'rate_limited',
              message: 'OpenSky rate limit active. Showing most recent verified snapshot.',
            },
          };
        }
        return {
          meta: {
            status: 'rate_limited',
            source: 'OpenSky Network ADS-B',
            updatedAt: null,
            message: 'Public aviation rate limit reached. Retrying automatically.',
          },
          totalReported: 0,
          displayedCount: 0,
          aircraft: [],
        };
      }

      if (status !== 200 || !data || typeof data !== 'object') {
        throw new Error(`OpenSky HTTP ${status}`);
      }

      const raw = data as {
        time?: number;
        states?: Array<Array<string | number | boolean | null>>;
      };

      const airborne: AircraftRecord[] = [];
      for (const s of raw.states ?? []) {
        if (!Array.isArray(s) || s.length < 12) continue;
        const onGround = Boolean(s[8]);
        const lon = typeof s[5] === 'number' ? s[5] : NaN;
        const lat = typeof s[6] === 'number' ? s[6] : NaN;
        if (onGround || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;

        const baroAlt = typeof s[7] === 'number' && Number.isFinite(s[7]) ? s[7] : 0;
        const geoAlt = typeof s[13] === 'number' && Number.isFinite(s[13]) ? s[13] : baroAlt;
        const alt = geoAlt > 0 ? geoAlt : baroAlt;
        const velocity = typeof s[9] === 'number' && Number.isFinite(s[9]) ? s[9] : 0;
        const heading = typeof s[10] === 'number' && Number.isFinite(s[10]) ? s[10] : 0;
        const vRate = typeof s[11] === 'number' && Number.isFinite(s[11]) ? s[11] : 0;
        const callsign = String(s[1] ?? '').trim() || String(s[0] ?? 'N/A').toUpperCase();

        airborne.push({
          icao24: String(s[0] ?? ''),
          callsign,
          country: String(s[2] ?? 'Unknown'),
          lat,
          lon,
          altitudeM: Math.round(Math.max(0, alt)),
          velocityMs: Number(velocity.toFixed(1)),
          headingDeg: Number(heading.toFixed(1)),
          verticalRateMs: Number(vRate.toFixed(1)),
          lastContact: typeof s[4] === 'number' ? s[4] * 1000 : Date.now(),
        });
      }

      const sampled = sampleGloballyBalanced(airborne, 380);
      const now = Date.now();
      const response: FlightsResponse = {
        meta: {
          status: 'live',
          source: 'OpenSky Network ADS-B',
          updatedAt: typeof raw.time === 'number' ? raw.time * 1000 : now,
        },
        totalReported: airborne.length,
        displayedCount: sampled.length,
        aircraft: sampled,
      };

      caches.flights = { data: response, fetchedAt: now, ttlMs: 60_000 };
      return response;
    } catch {
      if (caches.flights) {
        return {
          ...caches.flights.data,
          meta: {
            ...caches.flights.data.meta,
            status: 'cached',
            message: 'Live ADS-B temporarily unreachable. Showing last verified snapshot.',
          },
        };
      }
      return {
        meta: {
          status: 'unavailable',
          source: 'Open ADS-B Feeds',
          updatedAt: null,
          message: 'Live aircraft feed is currently unreachable.',
        },
        totalReported: 0,
        displayedCount: 0,
        aircraft: [],
      };
    }
  });
}

// ---------------------------------------------------------------------------
// 3. Real NORAD Orbital TLEs (TLE API mirror + WhereTheISS.at + CelesTrak)
// ---------------------------------------------------------------------------
function classifySatelliteName(name: string): SatelliteCategory {
  const upper = name.toUpperCase();
  if (
    upper.includes('ISS') ||
    upper.includes('ZARYA') ||
    upper.includes('TIANGONG') ||
    upper.includes('CSS') ||
    upper.includes('STATION')
  ) {
    return 'station';
  }
  if (
    upper.includes('NOAA') ||
    upper.includes('METOP') ||
    upper.includes('GOES') ||
    upper.includes('METEOSAT') ||
    upper.includes('SUOMI') ||
    upper.includes('FENGYUN')
  ) {
    return 'weather';
  }
  if (
    upper.includes('HST') ||
    upper.includes('HUBBLE') ||
    upper.includes('LANDSAT') ||
    upper.includes('SENTINEL') ||
    upper.includes('TERRA') ||
    upper.includes('AQUA') ||
    upper.includes('AURA') ||
    upper.includes('JAMES WEBB')
  ) {
    return 'science';
  }
  return 'visual';
}

function parseTleText(text: string, category: SatelliteCategory, maxCount: number): SatelliteTle[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  const results: SatelliteTle[] = [];

  for (let i = 0; i + 2 < lines.length && results.length < maxCount; i += 3) {
    const name = lines[i].trim();
    const line1 = lines[i + 1].trim();
    const line2 = lines[i + 2].trim();
    if (!line1.startsWith('1 ') || !line2.startsWith('2 ')) {
      i -= 2;
      continue;
    }
    const noradId = line1.slice(2, 7).trim();
    if (!noradId) continue;
    results.push({ noradId, name, line1, line2, category });
  }
  return results;
}

async function getSatellites(): Promise<SatellitesResponse> {
  if (isFresh(caches.satellites)) {
    return caches.satellites.data;
  }

  return runSingleFlight('satellites', async () => {
    const seen = new Set<string>();
    const combined: SatelliteTle[] = [];
    let sourceLabel = 'CelesTrak NORAD Orbital Elements (SGP4)';

    const addUnique = (items: SatelliteTle[]) => {
      for (const item of items) {
        if (seen.has(item.noradId)) continue;
        seen.add(item.noradId);
        combined.push(item);
      }
    };

    // 1. Query fast reliable TLE API mirror + WhereTheISS.at in parallel
    const [tleApiRes, issRes] = await Promise.allSettled([
      fetchJson('https://tle.ivanstanojevic.me/api/tle/?page-size=48&sort=popularity', 9000),
      fetchJson('https://api.wheretheiss.at/v1/satellites/25544/tles', 8000),
    ]);

    if (issRes.status === 'fulfilled' && issRes.value.status === 200 && issRes.value.data) {
      const iss = issRes.value.data as { line1?: string; line2?: string };
      if (iss.line1?.startsWith('1 ') && iss.line2?.startsWith('2 ')) {
        addUnique([
          {
            noradId: '25544',
            name: 'ISS (ZARYA)',
            line1: iss.line1.trim(),
            line2: iss.line2.trim(),
            category: 'station',
          },
        ]);
      }
    }

    if (tleApiRes.status === 'fulfilled' && tleApiRes.value.status === 200 && tleApiRes.value.data) {
      const payload = tleApiRes.value.data as {
        member?: Array<{
          satelliteId?: number | string;
          name?: string;
          line1?: string;
          line2?: string;
        }>;
      };
      const items: SatelliteTle[] = [];
      for (const m of payload.member ?? []) {
        if (!m.line1?.startsWith('1 ') || !m.line2?.startsWith('2 ')) continue;
        const name = String(m.name ?? 'SATELLITE').trim();
        const noradId = String(m.satelliteId ?? m.line1.slice(2, 7)).trim();
        if (!noradId) continue;
        items.push({
          noradId,
          name,
          line1: m.line1.trim(),
          line2: m.line2.trim(),
          category: classifySatelliteName(name),
        });
      }
      if (items.length > 0) {
        addUnique(items);
        sourceLabel = 'NORAD TLE Catalog (SGP4)';
      }
    }

    // 2. Supplement with CelesTrak if few objects returned
    if (combined.length < 10) {
      const sources: Array<{ url: string; category: SatelliteCategory; limit: number }> = [
        {
          url: 'https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle',
          category: 'station',
          limit: 12,
        },
        {
          url: 'https://celestrak.org/NORAD/elements/gp.php?GROUP=weather&FORMAT=tle',
          category: 'weather',
          limit: 14,
        },
        {
          url: 'https://celestrak.org/NORAD/elements/gp.php?GROUP=science&FORMAT=tle',
          category: 'science',
          limit: 12,
        },
      ];
      const settled = await Promise.allSettled(
        sources.map(async (src) => {
          const res = await fetchText(src.url, 6000);
          if (res.status !== 200 || !res.text) return [];
          return parseTleText(res.text, src.category, src.limit);
        })
      );
      for (const r of settled) {
        if (r.status === 'fulfilled') addUnique(r.value);
      }
    }

    // Ensure ISS is first for easy hero/cinematic selection
    combined.sort((a, b) => {
      if (a.noradId === '25544') return -1;
      if (b.noradId === '25544') return 1;
      const order: Record<SatelliteCategory, number> = {
        station: 0,
        science: 1,
        weather: 2,
        visual: 3,
      };
      return order[a.category] - order[b.category];
    });

    const now = Date.now();
    if (combined.length > 0) {
      const response: SatellitesResponse = {
        meta: {
          status: 'live',
          source: sourceLabel,
          updatedAt: now,
        },
        total: combined.length,
        satellites: combined,
      };
      caches.satellites = { data: response, fetchedAt: now, ttlMs: 6 * 60 * 60 * 1000 };
      return response;
    }

    if (caches.satellites) {
      return {
        ...caches.satellites.data,
        meta: {
          ...caches.satellites.data.meta,
          status: 'cached',
          message: 'Using last verified NORAD TLE orbital elements.',
        },
      };
    }

    return {
      meta: {
        status: 'unavailable',
        source: 'CelesTrak NORAD Orbital Elements',
        updatedAt: null,
        message: 'Orbital element feeds are currently unreachable.',
      },
      total: 0,
      satellites: [],
    };
  });
}

// ---------------------------------------------------------------------------
// 4. Open-Meteo Global Weather Stations (Real current measurements)
// ---------------------------------------------------------------------------
const WEATHER_STATIONS: Array<{ id: string; name: string; country: string; lat: number; lon: number }> = [
  { id: 'nyc', name: 'New York', country: 'United States', lat: 40.71, lon: -74.01 },
  { id: 'lax', name: 'Los Angeles', country: 'United States', lat: 34.05, lon: -118.24 },
  { id: 'anc', name: 'Anchorage', country: 'United States', lat: 61.22, lon: -149.9 },
  { id: 'mex', name: 'Mexico City', country: 'Mexico', lat: 19.43, lon: -99.13 },
  { id: 'bog', name: 'Bogotá', country: 'Colombia', lat: 4.71, lon: -74.07 },
  { id: 'sao', name: 'São Paulo', country: 'Brazil', lat: -23.55, lon: -46.63 },
  { id: 'bue', name: 'Buenos Aires', country: 'Argentina', lat: -34.6, lon: -58.38 },
  { id: 'rek', name: 'Reykjavik', country: 'Iceland', lat: 64.15, lon: -21.94 },
  { id: 'lon', name: 'London', country: 'United Kingdom', lat: 51.51, lon: -0.13 },
  { id: 'par', name: 'Paris', country: 'France', lat: 48.86, lon: 2.35 },
  { id: 'mad', name: 'Madrid', country: 'Spain', lat: 40.42, lon: -3.7 },
  { id: 'cai', name: 'Cairo', country: 'Egypt', lat: 30.04, lon: 31.24 },
  { id: 'lag', name: 'Lagos', country: 'Nigeria', lat: 6.52, lon: 3.38 },
  { id: 'nai', name: 'Nairobi', country: 'Kenya', lat: -1.29, lon: 36.82 },
  { id: 'cpt', name: 'Cape Town', country: 'South Africa', lat: -33.92, lon: 18.42 },
  { id: 'mow', name: 'Moscow', country: 'Russia', lat: 55.76, lon: 37.62 },
  { id: 'dxb', name: 'Dubai', country: 'UAE', lat: 25.2, lon: 55.27 },
  { id: 'del', name: 'New Delhi', country: 'India', lat: 28.61, lon: 77.21 },
  { id: 'bkk', name: 'Bangkok', country: 'Thailand', lat: 13.76, lon: 100.5 },
  { id: 'sin', name: 'Singapore', country: 'Singapore', lat: 1.35, lon: 103.82 },
  { id: 'sha', name: 'Shanghai', country: 'China', lat: 31.23, lon: 121.47 },
  { id: 'tyo', name: 'Tokyo', country: 'Japan', lat: 35.68, lon: 139.65 },
  { id: 'syd', name: 'Sydney', country: 'Australia', lat: -33.87, lon: 151.21 },
  { id: 'akl', name: 'Auckland', country: 'New Zealand', lat: -36.85, lon: 174.76 },
  { id: 'hnl', name: 'Honolulu', country: 'United States', lat: 21.31, lon: -157.86 },
];

function wmoCondition(code: number): string {
  if (code === 0) return 'Clear Sky';
  if (code === 1) return 'Mainly Clear';
  if (code === 2) return 'Partly Cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain Showers';
  if (code >= 85 && code <= 86) return 'Snow Showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Mixed Conditions';
}

async function getWeather(): Promise<WeatherResponse> {
  if (isFresh(caches.weather)) {
    return caches.weather.data;
  }

  return runSingleFlight('weather', async () => {
    try {
      const lats = WEATHER_STATIONS.map((s) => s.lat).join(',');
      const lons = WEATHER_STATIONS.map((s) => s.lon).join(',');
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
        `&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,cloud_cover,surface_pressure,wind_speed_10m,wind_direction_10m` +
        `&timezone=GMT`;

      const { status, data } = await fetchJson(url, 10000);
      if (status !== 200 || !Array.isArray(data)) {
        throw new Error(`Open-Meteo HTTP ${status}`);
      }

      const stations: WeatherStation[] = [];
      for (let i = 0; i < WEATHER_STATIONS.length && i < data.length; i++) {
        const meta = WEATHER_STATIONS[i];
        const entry = data[i] as {
          current?: {
            time?: string;
            temperature_2m?: number;
            relative_humidity_2m?: number;
            precipitation?: number;
            weather_code?: number;
            cloud_cover?: number;
            surface_pressure?: number;
            wind_speed_10m?: number;
            wind_direction_10m?: number;
          };
        };
        const cur = entry.current;
        if (!cur) continue;
        const code = Number(cur.weather_code ?? 0);
        stations.push({
          ...meta,
          temperatureC: Number((cur.temperature_2m ?? 0).toFixed(1)),
          humidityPct: Math.round(cur.relative_humidity_2m ?? 0),
          precipitationMm: Number((cur.precipitation ?? 0).toFixed(1)),
          cloudCoverPct: Math.round(cur.cloud_cover ?? 0),
          pressureHpa: Math.round(cur.surface_pressure ?? 1013),
          windSpeedKmh: Number((cur.wind_speed_10m ?? 0).toFixed(1)),
          windDirectionDeg: Math.round(cur.wind_direction_10m ?? 0),
          weatherCode: code,
          condition: wmoCondition(code),
          observedAt: cur.time ? `${cur.time}Z` : new Date().toISOString(),
        });
      }

      const now = Date.now();
      const response: WeatherResponse = {
        meta: {
          status: 'live',
          source: 'Open-Meteo Global Observations',
          updatedAt: now,
        },
        stations,
      };
      caches.weather = { data: response, fetchedAt: now, ttlMs: 10 * 60 * 1000 };
      return response;
    } catch {
      if (caches.weather) {
        return {
          ...caches.weather.data,
          meta: {
            ...caches.weather.data.meta,
            status: 'cached',
            message: 'Showing last verified Open-Meteo observations.',
          },
        };
      }
      return {
        meta: {
          status: 'unavailable',
          source: 'Open-Meteo Global Observations',
          updatedAt: null,
          message: 'Weather observations feed is currently unreachable.',
        },
        stations: [],
      };
    }
  });
}

// ---------------------------------------------------------------------------
// 5. NASA EONET Open Natural Events (Storms, Volcanoes, Wildfires, Sea Ice)
// ---------------------------------------------------------------------------
async function getNaturalEvents(): Promise<NaturalEventsResponse> {
  if (isFresh(caches.naturalEvents)) {
    return caches.naturalEvents.data;
  }

  return runSingleFlight('naturalEvents', async () => {
    try {
      const { status, data } = await fetchJson(
        'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=40',
        10000
      );
      if (status !== 200 || !data || typeof data !== 'object') {
        throw new Error(`EONET HTTP ${status}`);
      }

      const raw = data as {
        events?: Array<{
          id?: string;
          title?: string;
          link?: string;
          categories?: Array<{ title?: string }>;
          geometry?: Array<{ date?: string; type?: string; coordinates?: unknown }>;
        }>;
      };

      const events: NaturalEvent[] = [];
      for (const ev of raw.events ?? []) {
        const geomList = ev.geometry ?? [];
        const latest = geomList[geomList.length - 1];
        if (!latest || !Array.isArray(latest.coordinates)) continue;

        let lon = NaN;
        let lat = NaN;
        if (latest.type === 'Point' && latest.coordinates.length >= 2) {
          lon = Number(latest.coordinates[0]);
          lat = Number(latest.coordinates[1]);
        } else if (
          latest.type === 'Polygon' &&
          Array.isArray(latest.coordinates[0]) &&
          Array.isArray(latest.coordinates[0][0])
        ) {
          const ring = latest.coordinates[0] as number[][];
          lon = Number(ring[0][0]);
          lat = Number(ring[0][1]);
        }
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

        const safeUrl =
          typeof ev.link === 'string' && ev.link.startsWith('https://')
            ? ev.link
            : 'https://eonet.gsfc.nasa.gov/';

        events.push({
          id: String(ev.id ?? ev.title ?? `${lat}_${lon}`),
          title: String(ev.title ?? 'Active natural event'),
          category: String(ev.categories?.[0]?.title ?? 'Natural Event'),
          lat,
          lon,
          date: String(latest.date ?? new Date().toISOString()),
          sourceUrl: safeUrl,
        });
      }

      const now = Date.now();
      const response: NaturalEventsResponse = {
        meta: {
          status: 'live',
          source: 'NASA EONET Earth Observatory',
          updatedAt: now,
        },
        total: events.length,
        events,
      };
      caches.naturalEvents = { data: response, fetchedAt: now, ttlMs: 5 * 60 * 1000 };
      return response;
    } catch {
      if (caches.naturalEvents) {
        return {
          ...caches.naturalEvents.data,
          meta: {
            ...caches.naturalEvents.data.meta,
            status: 'cached',
            message: 'Showing last verified NASA EONET snapshot.',
          },
        };
      }
      return {
        meta: {
          status: 'unavailable',
          source: 'NASA EONET Earth Observatory',
          updatedAt: null,
          message: 'NASA EONET feed is currently unreachable.',
        },
        total: 0,
        events: [],
      };
    }
  });
}

function getMaritimeStatus(): FeedMeta {
  return {
    status: 'unavailable',
    source: 'Live AIS Vessel Feed',
    updatedAt: null,
    message: 'No live vessel API feed connected. Simulated ships are intentionally disabled.',
  };
}

// ---------------------------------------------------------------------------
// Express Application & API Routes
// ---------------------------------------------------------------------------
async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  app.get('/api/earthquakes', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json(await getEarthquakes());
  });

  app.get('/api/flights', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json(await getFlights());
  });

  app.get('/api/satellites', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(await getSatellites());
  });

  app.get('/api/weather', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json(await getWeather());
  });

  app.get('/api/events', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json(await getNaturalEvents());
  });

function classifyKpStorm(kp: number): string {
  if (kp >= 8.67) return 'G5 Extreme';
  if (kp >= 7.67) return 'G4 Severe';
  if (kp >= 6.67) return 'G3 Strong';
  if (kp >= 5.67) return 'G2 Moderate';
  if (kp >= 4.67) return 'G1 Minor';
  if (kp >= 3.67) return 'Active';
  return 'G0 Quiet';
}

function classifyXrayFlux(flux: number | null): string {
  if (!flux || !Number.isFinite(flux) || flux <= 0) return '—';
  if (flux >= 1e-4) return `X${(flux / 1e-4).toFixed(1)}`;
  if (flux >= 1e-5) return `M${(flux / 1e-5).toFixed(1)}`;
  if (flux >= 1e-6) return `C${(flux / 1e-6).toFixed(1)}`;
  if (flux >= 1e-7) return `B${(flux / 1e-7).toFixed(1)}`;
  return `A${(flux / 1e-8).toFixed(1)}`;
}

async function getSpaceWeather(): Promise<SpaceWeatherData> {
  if (isFresh(caches.spaceWeather)) return caches.spaceWeather.data;
  return runSingleFlight('spaceWeather', async () => {
    const [kpRes, windRes, magRes, xrayRes] = await Promise.allSettled([
      fetchJson('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', 8000),
      fetchJson('https://services.swpc.noaa.gov/products/summary/solar-wind-speed.json', 8000),
      fetchJson('https://services.swpc.noaa.gov/products/summary/solar-wind-mag-field.json', 8000),
      fetchJson('https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json', 8000),
    ]);

    let kpIndex = NaN;
    let observedAt: string | null = null;
    let solarWindSpeedKms: number | null = null;
    let imfBtNt: number | null = null;
    let imfBzNt: number | null = null;
    let xrayFlux: number | null = null;

    if (kpRes.status === 'fulfilled' && Array.isArray(kpRes.value.data) && kpRes.value.data.length > 0) {
      const last = kpRes.value.data[kpRes.value.data.length - 1] as { Kp?: number | string; time_tag?: string };
      const val = Number(last?.Kp);
      if (Number.isFinite(val)) {
        kpIndex = Number(val.toFixed(2));
        if (typeof last.time_tag === 'string') observedAt = last.time_tag;
      }
    }

    if (windRes.status === 'fulfilled' && Array.isArray(windRes.value.data) && windRes.value.data.length > 0) {
      const entry = windRes.value.data[0] as { proton_speed?: number | string; time_tag?: string };
      const sp = Number(entry?.proton_speed);
      if (Number.isFinite(sp) && sp > 0) {
        solarWindSpeedKms = Math.round(sp);
        if (!observedAt && typeof entry.time_tag === 'string') observedAt = entry.time_tag;
      }
    }

    if (magRes.status === 'fulfilled' && Array.isArray(magRes.value.data) && magRes.value.data.length > 0) {
      const entry = magRes.value.data[0] as { bt?: number | string; bz_gsm?: number | string };
      const bt = Number(entry?.bt);
      const bz = Number(entry?.bz_gsm);
      if (Number.isFinite(bt)) imfBtNt = Number(bt.toFixed(1));
      if (Number.isFinite(bz)) imfBzNt = Number(bz.toFixed(1));
    }

    if (xrayRes.status === 'fulfilled' && Array.isArray(xrayRes.value.data) && xrayRes.value.data.length > 0) {
      const list = xrayRes.value.data as Array<{ energy?: string; flux?: number }>;
      for (let i = list.length - 1; i >= 0; i--) {
        const row = list[i];
        if (row.energy === '0.1-0.8nm' && typeof row.flux === 'number' && Number.isFinite(row.flux)) {
          xrayFlux = row.flux;
          break;
        }
      }
    }

    const now = Date.now();
    if (Number.isFinite(kpIndex) || solarWindSpeedKms !== null || xrayFlux !== null) {
      const safeKp = Number.isFinite(kpIndex) ? kpIndex : 0;
      const response: SpaceWeatherData = {
        meta: { status: 'live', source: 'NOAA SWPC Space Weather', updatedAt: now },
        kpIndex: safeKp,
        stormLevel: classifyKpStorm(safeKp),
        auroraVisible: safeKp >= 4.67,
        solarWindSpeedKms,
        imfBtNt,
        imfBzNt,
        xrayFlux,
        xrayClass: classifyXrayFlux(xrayFlux),
        observedAt,
      };
      caches.spaceWeather = { data: response, fetchedAt: now, ttlMs: 5 * 60_000 };
      return response;
    }

    if (caches.spaceWeather) {
      return {
        ...caches.spaceWeather.data,
        meta: { ...caches.spaceWeather.data.meta, status: 'cached' },
      };
    }

    return {
      meta: { status: 'unavailable', source: 'NOAA SWPC Space Weather', updatedAt: null },
      kpIndex: 0,
      stormLevel: 'Unknown',
      auroraVisible: false,
      solarWindSpeedKms: null,
      imfBtNt: null,
      imfBzNt: null,
      xrayFlux: null,
      xrayClass: '—',
      observedAt: null,
    };
  });
}

async function getAsteroids(): Promise<AsteroidsResponse> {
  if (isFresh(caches.asteroids)) return caches.asteroids.data;
  return runSingleFlight('asteroids', async () => {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const url = `https://ssd-api.jpl.nasa.gov/cad.api?dist-max=0.05&date-min=${today}&date-max=%2B14&sort=dist&limit=10`;
      const { status, data } = await fetchJson(url, 10000);
      if (status !== 200 || !data || typeof data !== 'object') throw new Error(`CAD HTTP ${status}`);
      const payload = data as { fields?: string[]; data?: string[][]; total?: number };
      const fields = payload.fields ?? [];
      const idx = (name: string) => fields.indexOf(name);
      const iDes = idx('des');
      const iCd = idx('cd');
      const iDist = idx('dist');
      const iVrel = idx('v_rel');
      const iH = idx('h');

      const objects: NearEarthAsteroid[] = [];
      for (const row of payload.data ?? []) {
        const distAu = Number(row[iDist]);
        if (!Number.isFinite(distAu)) continue;
        const distKm = Math.round(distAu * 149_597_870.7);
        const ld = Number((distKm / 384_400).toFixed(2));
        const velKmh = Math.round(Number(row[iVrel] ?? 0) * 3600);
        const hMag = Number(row[iH]);
        // Standard JPL approximate diameter from absolute magnitude H (albedo 0.14)
        const dMid = Number.isFinite(hMag) ? (1329 / Math.sqrt(0.14)) * Math.pow(10, -0.2 * hMag) * 1000 : null;
        const name = String(row[iDes] ?? 'NEO').trim();

        objects.push({
          id: `${name}-${row[iCd] ?? ''}`,
          name,
          approachTimeUtc: `${row[iCd] ?? today} UTC`,
          distanceKm: distKm,
          lunarDistances: ld,
          velocityKmh: velKmh,
          diameterMinM: dMid ? Math.max(1, Math.round(dMid * 0.6)) : null,
          diameterMaxM: dMid ? Math.max(2, Math.round(dMid * 1.4)) : null,
          hazardous: Number.isFinite(hMag) && hMag <= 22.0 && distAu <= 0.05,
          url: `https://ssd.jpl.nasa.gov/tools/sbdb_lookup.html#/?sstr=${encodeURIComponent(name)}`,
        });
      }

      const now = Date.now();
      const response: AsteroidsResponse = {
        meta: { status: 'live', source: 'NASA/JPL SBDB Close Approach', updatedAt: now },
        totalToday: typeof payload.total === 'number' ? payload.total : objects.length,
        closest: objects[0] ?? null,
        objects,
      };
      caches.asteroids = { data: response, fetchedAt: now, ttlMs: 3 * 60 * 60_000 };
      return response;
    } catch {
      if (caches.asteroids) {
        return { ...caches.asteroids.data, meta: { ...caches.asteroids.data.meta, status: 'cached' } };
      }
      return {
        meta: { status: 'unavailable', source: 'NASA/JPL SBDB Close Approach', updatedAt: null },
        totalToday: 0,
        closest: null,
        objects: [],
      };
    }
  });
}

async function getLaunches(): Promise<LaunchesResponse> {
  if (isFresh(caches.launches)) return caches.launches.data;
  return runSingleFlight('launches', async () => {
    try {
      const nowIso = new Date(Date.now() - 10 * 60_000).toISOString();
      const url = `https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=6&mode=detailed&net__gte=${encodeURIComponent(nowIso)}`;
      const { status, data } = await fetchJson(url, 10000);
      if (status !== 200 || !data || typeof data !== 'object') throw new Error(`LL2 HTTP ${status}`);
      const payload = data as {
        results?: Array<{
          id?: string;
          name?: string;
          net?: string;
          status?: { abbrev?: string; name?: string };
          launch_service_provider?: { name?: string };
          pad?: { name?: string; latitude?: string | number; longitude?: string | number; location?: { name?: string } };
          url?: string;
        }>;
      };
      const launches: RocketLaunch[] = [];
      for (const r of payload.results ?? []) {
        const lat = Number(r.pad?.latitude);
        const lon = Number(r.pad?.longitude);
        if (!r.net || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        launches.push({
          id: String(r.id ?? r.name),
          name: String(r.name ?? 'Upcoming Launch'),
          provider: String(r.launch_service_provider?.name ?? 'Space Agency'),
          status: String(r.status?.abbrev ?? r.status?.name ?? 'Scheduled'),
          net: String(r.net),
          padName: String(r.pad?.name ?? 'Launch Complex'),
          locationName: String(r.pad?.location?.name ?? 'Launch Site'),
          lat,
          lon,
          url: typeof r.url === 'string' && r.url.startsWith('https://') ? r.url : 'https://thespacedevs.com/',
        });
      }
      const now = Date.now();
      const response: LaunchesResponse = {
        meta: { status: launches.length > 0 ? 'live' : 'unavailable', source: 'Launch Library 2 (Space Devs)', updatedAt: now },
        nextLaunch: launches[0] ?? null,
        launches,
      };
      caches.launches = { data: response, fetchedAt: now, ttlMs: 30 * 60_000 };
      return response;
    } catch {
      if (caches.launches) {
        return { ...caches.launches.data, meta: { ...caches.launches.data.meta, status: 'cached' } };
      }
      return {
        meta: { status: 'unavailable', source: 'Launch Library 2 (Space Devs)', updatedAt: null },
        nextLaunch: null,
        launches: [],
      };
    }
  });
}

async function getCrewInSpace(): Promise<CrewInSpaceResponse> {
  if (isFresh(caches.crew)) return caches.crew.data;
  return runSingleFlight('crew', async () => {
    try {
      const { status, data } = await fetchJson(
        'https://ll.thespacedevs.com/2.2.0/astronaut/?in_space=true&limit=25&mode=list',
        10000
      );
      if (status !== 200 || !data || typeof data !== 'object') throw new Error(`LL2 crew HTTP ${status}`);
      const payload = data as {
        count?: number;
        results?: Array<{ id?: number | string; name?: string; agency?: string | { name?: string }; nationality?: string }>;
      };
      const crew: AstronautRecord[] = (payload.results ?? []).map((a) => ({
        id: String(a.id ?? a.name),
        name: String(a.name ?? 'Astronaut'),
        agency: typeof a.agency === 'string' ? a.agency : String(a.agency?.name ?? 'International Crew'),
        nationality: String(a.nationality ?? '—'),
      }));
      const total = typeof payload.count === 'number' && payload.count > 0 ? payload.count : crew.length;
      const now = Date.now();
      const response: CrewInSpaceResponse = {
        meta: { status: total > 0 ? 'live' : 'unavailable', source: 'Launch Library 2 Crew Roster', updatedAt: now },
        total,
        crew,
      };
      caches.crew = { data: response, fetchedAt: now, ttlMs: 6 * 60 * 60_000 };
      return response;
    } catch {
      if (caches.crew) {
        return { ...caches.crew.data, meta: { ...caches.crew.data.meta, status: 'cached' } };
      }
      return {
        meta: { status: 'unavailable', source: 'Launch Library 2 Crew Roster', updatedAt: null },
        total: 0,
        crew: [],
      };
    }
  });
}

  app.get('/api/overview', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const [
      earthquakes,
      flights,
      satellites,
      weather,
      naturalEvents,
      spaceWeather,
      asteroids,
      launches,
      crew,
    ] = await Promise.all([
      getEarthquakes(),
      getFlights(),
      getSatellites(),
      getWeather(),
      getNaturalEvents(),
      getSpaceWeather(),
      getAsteroids(),
      getLaunches(),
      getCrewInSpace(),
    ]);
    const payload: OverviewResponse = {
      serverTime: Date.now(),
      earthquakes,
      flights,
      satellites,
      weather,
      naturalEvents,
      maritime: getMaritimeStatus(),
      spaceWeather,
      asteroids,
      launches,
      crew,
    };
    res.json(payload);
  });

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use('/WorldTracker', express.static(distDir));
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`WORLDTRACK server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start WORLDTRACK server:', err);
  process.exit(1);
});
