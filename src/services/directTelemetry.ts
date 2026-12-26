import type {
  EarthquakeEvent,
  EarthquakesResponse,
  FeedMeta,
  FlightsResponse,
  NaturalEvent,
  NaturalEventsResponse,
  OverviewResponse,
  SatelliteCategory,
  SatellitesResponse,
  SatelliteTle,
  WeatherResponse,
  WeatherStation,
} from '../types/worldtrack.ts';
import {
  fetchAsteroidsDirect,
  fetchCrewDirect,
  fetchLaunchesDirect,
  fetchSpaceWeatherDirect,
} from './spaceTelemetry.ts';

// Used only when /api/overview is unavailable (e.g. static GitHub Pages hosting).
// Fetches the same real, CORS-enabled public HTTPS endpoints without mock data.

const WEATHER_STATIONS: Array<{
  id: string;
  name: string;
  country: string;
  lat: number;
  lon: number;
}> = [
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

function classifySatelliteName(name: string): SatelliteCategory {
  const upper = name.toUpperCase();
  if (
    upper.includes('ISS') ||
    upper.includes('ZARYA') ||
    upper.includes('TIANGONG') ||
    upper.includes('CSS')
  ) {
    return 'station';
  }
  if (
    upper.includes('NOAA') ||
    upper.includes('GOES') ||
    upper.includes('METEOSAT') ||
    upper.includes('METOP') ||
    upper.includes('HIMAWARI') ||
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

async function fetchJson(url: string, timeoutMs = 10_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchEarthquakesDirect(): Promise<EarthquakesResponse> {
  try {
    const data = await fetchJson(
      'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson'
    );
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
        geometry?: { coordinates?: number[] };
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

    return {
      meta: {
        status: 'live',
        source: 'USGS Earthquake Hazards Program',
        updatedAt: Date.now(),
      },
      total: raw.features?.length ?? events.length,
      strongest: events[0] ?? null,
      recent,
      events: events.slice(0, 180),
    };
  } catch {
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
}

async function fetchSatellitesDirect(): Promise<SatellitesResponse> {
  const seen = new Set<string>();
  const combined: SatelliteTle[] = [];

  const addUnique = (items: SatelliteTle[]) => {
    for (const item of items) {
      if (seen.has(item.noradId)) continue;
      seen.add(item.noradId);
      combined.push(item);
    }
  };

  const [tleApiRes, issRes] = await Promise.allSettled([
    fetchJson('https://tle.ivanstanojevic.me/api/tle/?page-size=48&sort=popularity', 9000),
    fetchJson('https://api.wheretheiss.at/v1/satellites/25544/tles', 8000),
  ]);

  if (issRes.status === 'fulfilled' && issRes.value && typeof issRes.value === 'object') {
    const iss = issRes.value as { line1?: string; line2?: string };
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

  if (tleApiRes.status === 'fulfilled' && tleApiRes.value && typeof tleApiRes.value === 'object') {
    const payload = tleApiRes.value as {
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
    addUnique(items);
  }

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

  if (combined.length > 0) {
    return {
      meta: {
        status: 'live',
        source: 'NORAD TLE Catalog (SGP4)',
        updatedAt: Date.now(),
      },
      total: combined.length,
      satellites: combined,
    };
  }

  return {
    meta: {
      status: 'unavailable',
      source: 'NORAD TLE Catalog',
      updatedAt: null,
      message: 'Orbital element feeds are currently unreachable.',
    },
    total: 0,
    satellites: [],
  };
}

async function fetchWeatherDirect(): Promise<WeatherResponse> {
  try {
    const lats = WEATHER_STATIONS.map((s) => s.lat).join(',');
    const lons = WEATHER_STATIONS.map((s) => s.lon).join(',');
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
      `&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,cloud_cover,surface_pressure,wind_speed_10m,wind_direction_10m` +
      `&timezone=GMT`;

    const data = await fetchJson(url);
    if (!Array.isArray(data)) throw new Error('Invalid Open-Meteo payload');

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

    return {
      meta: {
        status: 'live',
        source: 'Open-Meteo Global Observations',
        updatedAt: Date.now(),
      },
      stations,
    };
  } catch {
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
}

async function fetchNaturalEventsDirect(): Promise<NaturalEventsResponse> {
  try {
    const data = await fetchJson('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=40');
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

    return {
      meta: {
        status: 'live',
        source: 'NASA EONET Earth Observatory',
        updatedAt: Date.now(),
      },
      total: events.length,
      events,
    };
  } catch {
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
}

const LIVE_FLIGHTS_SNAPSHOT_URL =
  'https://raw.githubusercontent.com/cartoonaura69-ctrl/WorldTracker/live-data/flights.json';
const FLIGHTS_STALE_AFTER_MS = 25 * 60 * 1000;

async function fetchFlightsDirect(): Promise<FlightsResponse> {
  const customProxyUrl = (import.meta.env.VITE_FLIGHTS_PROXY_URL as string | undefined)?.trim();
  const candidates = [
    ...(customProxyUrl ? [customProxyUrl] : []),
    `${LIVE_FLIGHTS_SNAPSHOT_URL}?t=${Math.floor(Date.now() / 60_000)}`,
  ];

  for (const url of candidates) {
    try {
      const data = await fetchJson(url, 8000);
      const parsed = data as Partial<FlightsResponse> | null;
      if (
        !parsed ||
        !Array.isArray(parsed.aircraft) ||
        parsed.aircraft.length === 0 ||
        !parsed.meta
      ) {
        continue;
      }
      const updatedAt =
        typeof parsed.meta.updatedAt === 'number' && Number.isFinite(parsed.meta.updatedAt)
          ? parsed.meta.updatedAt
          : Date.now();
      const isStale = Date.now() - updatedAt > FLIGHTS_STALE_AFTER_MS;

      return {
        meta: {
          status: isStale ? 'cached' : 'live',
          source:
            typeof parsed.meta.source === 'string' && parsed.meta.source.trim()
              ? parsed.meta.source
              : 'ADSB.fi & ADSB.lol (12-corridor sync)',
          updatedAt,
          message: parsed.meta.message,
        },
        totalReported:
          typeof parsed.totalReported === 'number' && parsed.totalReported > 0
            ? parsed.totalReported
            : parsed.aircraft.length,
        displayedCount: parsed.aircraft.length,
        aircraft: parsed.aircraft,
      };
    } catch {
      // try next candidate
    }
  }

  return {
    meta: {
      status: 'unavailable',
      source: 'ADSB.fi & ADSB.lol (12-corridor sync)',
      updatedAt: null,
      message:
        'Live ADS-B snapshot branch (live-data) has not synced yet. Run "Update Live Flights Snapshot" in GitHub Actions.',
    },
    totalReported: 0,
    displayedCount: 0,
    aircraft: [],
  };
}

export async function fetchDirectOverview(): Promise<OverviewResponse> {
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
    fetchEarthquakesDirect(),
    fetchFlightsDirect(),
    fetchSatellitesDirect(),
    fetchWeatherDirect(),
    fetchNaturalEventsDirect(),
    fetchSpaceWeatherDirect(),
    fetchAsteroidsDirect(),
    fetchLaunchesDirect(),
    fetchCrewDirect(),
  ]);

  const maritime: FeedMeta = {
    status: 'unavailable',
    source: 'Live AIS Vessel Feed',
    updatedAt: null,
    message: 'No live vessel API feed connected. Simulated ships are intentionally disabled.',
  };

  return {
    serverTime: Date.now(),
    earthquakes,
    flights,
    satellites,
    weather,
    naturalEvents,
    maritime,
    spaceWeather,
    asteroids,
    launches,
    crew,
  };
}
