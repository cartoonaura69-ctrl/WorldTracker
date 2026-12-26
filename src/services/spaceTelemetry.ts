import type {
  AsteroidsResponse,
  AstronautRecord,
  CrewInSpaceResponse,
  LaunchesResponse,
  NearEarthAsteroid,
  RocketLaunch,
  SpaceWeatherData,
} from '../types/worldtrack.ts';

// Shared CORS-enabled real public Space & Astronomy fetchers (NOAA SWPC, NASA NeoWs, Launch Library 2).
// Used by directTelemetry.ts on static GitHub Pages with safe localStorage caching.

const KM_PER_LUNAR_DISTANCE = 384_400;
const NEO_CACHE_KEY = 'worldtrack_neows_cache_v1';
const NEO_CACHE_TTL_MS = 3 * 60 * 60 * 1000;
const LAUNCH_CACHE_KEY = 'worldtrack_launches_cache_v1';
const LAUNCH_CACHE_TTL_MS = 30 * 60 * 1000;
const CREW_CACHE_KEY = 'worldtrack_crew_cache_v1';
const CREW_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function readLocalCache<T>(key: string, maxAgeMs: number): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt: number; data: T };
    if (!parsed || Date.now() - parsed.savedAt > maxAgeMs) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeLocalCache<T>(key: string, data: T): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // ignore storage quota errors
  }
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 10_000): Promise<unknown> {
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

export function classifyKpStorm(kp: number): string {
  if (kp >= 8.67) return 'G5 Extreme';
  if (kp >= 7.67) return 'G4 Severe';
  if (kp >= 6.67) return 'G3 Strong';
  if (kp >= 5.67) return 'G2 Moderate';
  if (kp >= 4.67) return 'G1 Minor';
  if (kp >= 3.67) return 'Active';
  return 'G0 Quiet';
}

export function classifyXrayFlux(flux: number | null): string {
  if (!flux || !Number.isFinite(flux) || flux <= 0) return '—';
  if (flux >= 1e-4) return `X${(flux / 1e-4).toFixed(1)}`;
  if (flux >= 1e-5) return `M${(flux / 1e-5).toFixed(1)}`;
  if (flux >= 1e-6) return `C${(flux / 1e-6).toFixed(1)}`;
  if (flux >= 1e-7) return `B${(flux / 1e-7).toFixed(1)}`;
  return `A${(flux / 1e-8).toFixed(1)}`;
}

export async function fetchSpaceWeatherDirect(): Promise<SpaceWeatherData> {
  const [kpRes, windRes, magRes, xrayRes] = await Promise.allSettled([
    fetchJsonWithTimeout('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json'),
    fetchJsonWithTimeout('https://services.swpc.noaa.gov/products/summary/solar-wind-speed.json'),
    fetchJsonWithTimeout('https://services.swpc.noaa.gov/products/summary/solar-wind-mag-field.json'),
    fetchJsonWithTimeout('https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json'),
  ]);

  let kpIndex = NaN;
  let observedAt: string | null = null;
  let solarWindSpeedKms: number | null = null;
  let imfBtNt: number | null = null;
  let imfBzNt: number | null = null;
  let xrayFlux: number | null = null;

  if (kpRes.status === 'fulfilled' && Array.isArray(kpRes.value) && kpRes.value.length > 0) {
    const last = kpRes.value[kpRes.value.length - 1] as { Kp?: number | string; time_tag?: string };
    const val = Number(last?.Kp);
    if (Number.isFinite(val)) {
      kpIndex = Number(val.toFixed(2));
      if (typeof last.time_tag === 'string') observedAt = last.time_tag;
    }
  }

  if (windRes.status === 'fulfilled' && Array.isArray(windRes.value) && windRes.value.length > 0) {
    const entry = windRes.value[0] as { proton_speed?: number | string; time_tag?: string };
    const sp = Number(entry?.proton_speed);
    if (Number.isFinite(sp) && sp > 0) {
      solarWindSpeedKms = Math.round(sp);
      if (!observedAt && typeof entry.time_tag === 'string') observedAt = entry.time_tag;
    }
  }

  if (magRes.status === 'fulfilled' && Array.isArray(magRes.value) && magRes.value.length > 0) {
    const entry = magRes.value[0] as { bt?: number | string; bz_gsm?: number | string };
    const bt = Number(entry?.bt);
    const bz = Number(entry?.bz_gsm);
    if (Number.isFinite(bt)) imfBtNt = Number(bt.toFixed(1));
    if (Number.isFinite(bz)) imfBzNt = Number(bz.toFixed(1));
  }

  if (xrayRes.status === 'fulfilled' && Array.isArray(xrayRes.value) && xrayRes.value.length > 0) {
    const list = xrayRes.value as Array<{ energy?: string; flux?: number }>;
    for (let i = list.length - 1; i >= 0; i--) {
      const row = list[i];
      if (row.energy === '0.1-0.8nm' && typeof row.flux === 'number' && Number.isFinite(row.flux)) {
        xrayFlux = row.flux;
        break;
      }
    }
  }

  if (Number.isFinite(kpIndex) || solarWindSpeedKms !== null || xrayFlux !== null) {
    const safeKp = Number.isFinite(kpIndex) ? kpIndex : 0;
    return {
      meta: {
        status: 'live',
        source: 'NOAA SWPC Space Weather',
        updatedAt: Date.now(),
      },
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
  }

  return {
    meta: {
      status: 'unavailable',
      source: 'NOAA SWPC Space Weather',
      updatedAt: null,
      message: 'NOAA Space Weather feed is currently unreachable.',
    },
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
}

export async function fetchAsteroidsDirect(): Promise<AsteroidsResponse> {
  const cached = readLocalCache<AsteroidsResponse>(NEO_CACHE_KEY, NEO_CACHE_TTL_MS);
  if (cached && cached.objects.length > 0) {
    return cached;
  }

  try {
    const today = new Date().toISOString().slice(0, 10);
    const url = `https://api.nasa.gov/neo/rest/v1/feed?start_date=${today}&end_date=${today}&api_key=DEMO_KEY`;
    const data = (await fetchJsonWithTimeout(url, 10_000)) as {
      near_earth_objects?: Record<
        string,
        Array<{
          id?: string;
          name?: string;
          nasa_jpl_url?: string;
          is_potentially_hazardous_asteroid?: boolean;
          estimated_diameter?: {
            meters?: { estimated_diameter_min?: number; estimated_diameter_max?: number };
          };
          close_approach_data?: Array<{
            close_approach_date_full?: string;
            close_approach_date?: string;
            relative_velocity?: { kilometers_per_hour?: string };
            miss_distance?: { kilometers?: string; lunar?: string };
          }>;
        }>
      >;
    };

    const rawList = data?.near_earth_objects?.[today] ?? [];
    const objects: NearEarthAsteroid[] = [];

    for (const item of rawList) {
      const ca = item.close_approach_data?.[0];
      if (!ca) continue;
      const distKm = Number(ca.miss_distance?.kilometers ?? NaN);
      const lunar = Number(
        ca.miss_distance?.lunar ?? (Number.isFinite(distKm) ? distKm / KM_PER_LUNAR_DISTANCE : NaN)
      );
      const velKmh = Number(ca.relative_velocity?.kilometers_per_hour ?? 0);
      if (!Number.isFinite(distKm) || !Number.isFinite(lunar)) continue;

      const dMin = item.estimated_diameter?.meters?.estimated_diameter_min;
      const dMax = item.estimated_diameter?.meters?.estimated_diameter_max;
      const safeUrl =
        typeof item.nasa_jpl_url === 'string' && item.nasa_jpl_url.startsWith('http')
          ? item.nasa_jpl_url.replace(/^http:\/\//, 'https://')
          : 'https://cneos.jpl.nasa.gov/ca/';

      objects.push({
        id: String(item.id ?? item.name ?? distKm),
        name: String(item.name ?? 'NEO').replace(/[()]/g, '').trim(),
        approachTimeUtc: String(ca.close_approach_date_full ?? ca.close_approach_date ?? today),
        distanceKm: Math.round(distKm),
        lunarDistances: Number(lunar.toFixed(2)),
        velocityKmh: Math.round(velKmh),
        diameterMinM: typeof dMin === 'number' ? Math.round(dMin) : null,
        diameterMaxM: typeof dMax === 'number' ? Math.round(dMax) : null,
        hazardous: Boolean(item.is_potentially_hazardous_asteroid),
        url: safeUrl,
      });
    }

    objects.sort((a, b) => a.distanceKm - b.distanceKm);
    const response: AsteroidsResponse = {
      meta: {
        status: 'live',
        source: 'NASA CNEOS / NeoWs',
        updatedAt: Date.now(),
      },
      totalToday: objects.length,
      closest: objects[0] ?? null,
      objects: objects.slice(0, 8),
    };
    writeLocalCache(NEO_CACHE_KEY, response);
    return response;
  } catch {
    return {
      meta: {
        status: 'unavailable',
        source: 'NASA CNEOS / NeoWs',
        updatedAt: null,
        message: 'NASA Near-Earth Object feed rate-limited or unreachable.',
      },
      totalToday: 0,
      closest: null,
      objects: [],
    };
  }
}

export async function fetchLaunchesDirect(): Promise<LaunchesResponse> {
  const cached = readLocalCache<LaunchesResponse>(LAUNCH_CACHE_KEY, LAUNCH_CACHE_TTL_MS);
  if (cached && cached.launches.length > 0) {
    return cached;
  }

  try {
    const nowIso = new Date(Date.now() - 10 * 60_000).toISOString();
    const url = `https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=6&mode=detailed&net__gte=${encodeURIComponent(
      nowIso
    )}`;
    const data = (await fetchJsonWithTimeout(url, 10_000)) as {
      results?: Array<{
        id?: string;
        name?: string;
        net?: string;
        status?: { abbrev?: string; name?: string };
        launch_service_provider?: { name?: string };
        pad?: {
          name?: string;
          latitude?: string | number;
          longitude?: string | number;
          location?: { name?: string };
        };
        url?: string;
      }>;
    };

    const launches: RocketLaunch[] = [];
    for (const r of data?.results ?? []) {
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
        url:
          typeof r.url === 'string' && r.url.startsWith('https://')
            ? r.url
            : 'https://thespacedevs.com/',
      });
    }

    const response: LaunchesResponse = {
      meta: {
        status: launches.length > 0 ? 'live' : 'unavailable',
        source: 'Launch Library 2 (Space Devs)',
        updatedAt: Date.now(),
      },
      nextLaunch: launches[0] ?? null,
      launches,
    };
    if (launches.length > 0) writeLocalCache(LAUNCH_CACHE_KEY, response);
    return response;
  } catch {
    return {
      meta: {
        status: 'unavailable',
        source: 'Launch Library 2 (Space Devs)',
        updatedAt: null,
        message: 'Upcoming launch feed is currently unreachable.',
      },
      nextLaunch: null,
      launches: [],
    };
  }
}

export async function fetchCrewDirect(): Promise<CrewInSpaceResponse> {
  const cached = readLocalCache<CrewInSpaceResponse>(CREW_CACHE_KEY, CREW_CACHE_TTL_MS);
  if (cached && cached.total > 0) {
    return cached;
  }

  try {
    const url = 'https://ll.thespacedevs.com/2.2.0/astronaut/?in_space=true&limit=25&mode=list';
    const data = (await fetchJsonWithTimeout(url, 10_000)) as {
      count?: number;
      results?: Array<{
        id?: number | string;
        name?: string;
        agency?: string | { name?: string };
        nationality?: string;
      }>;
    };

    const crew: AstronautRecord[] = (data?.results ?? []).map((a) => ({
      id: String(a.id ?? a.name),
      name: String(a.name ?? 'Astronaut'),
      agency:
        typeof a.agency === 'string'
          ? a.agency
          : String(a.agency?.name ?? 'International Crew'),
      nationality: String(a.nationality ?? '—'),
    }));

    const total = typeof data?.count === 'number' && data.count > 0 ? data.count : crew.length;
    const response: CrewInSpaceResponse = {
      meta: {
        status: total > 0 ? 'live' : 'unavailable',
        source: 'Launch Library 2 Crew Roster',
        updatedAt: Date.now(),
      },
      total,
      crew,
    };
    if (total > 0) writeLocalCache(CREW_CACHE_KEY, response);
    return response;
  } catch {
    return {
      meta: {
        status: 'unavailable',
        source: 'Launch Library 2 Crew Roster',
        updatedAt: null,
        message: 'Astronaut roster feed is currently unreachable.',
      },
      total: 0,
      crew: [],
    };
  }
}
