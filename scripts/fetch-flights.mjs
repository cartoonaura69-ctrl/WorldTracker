import fs from 'node:fs';
import path from 'node:path';

// Exact same 12 global aviation corridors (250nm radius each) used in server.ts.
// Runs server-side in GitHub Actions (no browser CORS restrictions) to publish
// genuine live ADS-B telemetry to the isolated `live-data` branch.
const ADSB_CORRIDORS = [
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

const MAX_DISPLAYED = 360;
const OUT_FILE = process.argv[2] || 'flights.json';

function inferCountryFromHex(hex) {
  const h = hex.toLowerCase();
  if (h >= 'a00000' && h <= 'adf7c7') return 'United States';
  if (h >= '400000' && h <= '43ffff') return 'United Kingdom';
  if (h >= '3c0000' && h <= '3fffff') return 'Germany';
  if (h >= '380000' && h <= '3bffff') return 'France';
  if (h >= '300000' && h <= '33ffff') return 'Italy';
  if (h >= '340000' && h <= '37ffff') return 'Spain';
  if (h >= '480000' && h <= '487fff') return 'Netherlands';
  if (h >= '4b0000' && h <= '4b7fff') return 'Switzerland';
  if (h >= '4ba000' && h <= '4bffff') return 'Turkey';
  if (h >= '896000' && h <= '896fff') return 'UAE';
  if (h >= '800000' && h <= '83ffff') return 'India';
  if (h >= '760000' && h <= '767fff') return 'Pakistan';
  if (h >= '768000' && h <= '76ffff') return 'Singapore';
  if (h >= '780000' && h <= '7bffff') return 'China';
  if (h >= '840000' && h <= '87ffff') return 'Japan';
  if (h >= '718000' && h <= '71ffff') return 'South Korea';
  if (h >= '7c0000' && h <= '7fffff') return 'Australia';
  if (h >= 'e40000' && h <= 'e7ffff') return 'Brazil';
  if (h >= 'c00000' && h <= 'c3ffff') return 'Canada';
  return 'Global';
}

function sampleGloballyBalanced(items, maxCount) {
  if (items.length <= maxCount) return items;
  const buckets = new Map();
  for (const item of items) {
    const latBin = Math.floor((item.lat + 90) / 18);
    const lonBin = Math.floor((item.lon + 180) / 18);
    const key = `${latBin}:${lonBin}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  const result = [];
  const lists = Array.from(buckets.values());
  let round = 0;
  while (result.length < maxCount) {
    let added = false;
    for (const arr of lists) {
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

async function fetchJson(url, timeoutMs = 9000) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'WORLDTRACK-GlobalMonitor/1.0',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchCorridor(corridor) {
  const primary = `https://opendata.adsb.fi/api/v2/lat/${corridor.lat}/lon/${corridor.lon}/dist/250`;
  const fallback = `https://api.adsb.lol/v2/point/${corridor.lat}/${corridor.lon}/250`;
  try {
    const data = await fetchJson(primary);
    const list = Array.isArray(data?.aircraft) ? data.aircraft : [];
    if (list.length > 0) return { source: 'opendata.adsb.fi', list };
  } catch {
    // try fallback mirror
  }
  try {
    const data = await fetchJson(fallback);
    const list = Array.isArray(data?.ac) ? data.ac : [];
    if (list.length > 0) return { source: 'api.adsb.lol', list };
  } catch {
    // corridor unavailable
  }
  return { source: null, list: [] };
}

function normalizeAircraft(raw, nowSec) {
  const hex = typeof raw?.hex === 'string' ? raw.hex.trim() : '';
  const lat = Number(raw?.lat);
  const lon = Number(raw?.lon);
  if (!hex || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (raw?.alt_baro === 'ground') return null;

  const altFt = Number.isFinite(Number(raw?.alt_baro))
    ? Number(raw.alt_baro)
    : Number(raw?.alt_geom ?? 0);
  const gsKt = Number(raw?.gs ?? 0);
  const headingDeg = Number(raw?.track ?? 0);
  const baroRateFpm = Number(raw?.baro_rate ?? 0);
  const callsign = String(raw?.flight || raw?.r || hex).trim().toUpperCase();
  const aircraftType =
    typeof raw?.desc === 'string' && raw.desc.trim()
      ? raw.desc.trim()
      : typeof raw?.t === 'string' && raw.t.trim()
      ? raw.t.trim()
      : undefined;

  return {
    icao24: hex.toLowerCase(),
    callsign: callsign || hex.toUpperCase(),
    country: inferCountryFromHex(hex),
    ...(aircraftType ? { aircraftType } : {}),
    lat: Number(lat.toFixed(4)),
    lon: Number(lon.toFixed(4)),
    altitudeM: Math.max(0, Math.round(altFt * 0.3048)),
    velocityMs: Math.max(0, Number((gsKt * 0.514444).toFixed(1))),
    headingDeg: Number.isFinite(headingDeg) ? Number(((headingDeg % 360) + 360) % 360) : 0,
    verticalRateMs: Number((baroRateFpm * 0.00508).toFixed(2)),
    lastContact: Math.round(nowSec - Number(raw?.seen_pos ?? raw?.seen ?? 0)),
  };
}

async function main() {
  const nowMs = Date.now();
  const nowSec = nowMs / 1000;
  const deduped = new Map();
  const sourcesUsed = new Set();
  let okCorridors = 0;

  // Query corridors in small gentle batches to respect rate limits
  for (let i = 0; i < ADSB_CORRIDORS.length; i += 3) {
    const batch = ADSB_CORRIDORS.slice(i, i + 3);
    const settled = await Promise.all(batch.map((c) => fetchCorridor(c)));
    for (const r of settled) {
      if (r.list.length > 0) {
        okCorridors += 1;
        if (r.source) sourcesUsed.add(r.source);
      }
      for (const raw of r.list) {
        const rec = normalizeAircraft(raw, nowSec);
        if (!rec) continue;
        if (!deduped.has(rec.icao24)) deduped.set(rec.icao24, rec);
      }
    }
    if (i + 3 < ADSB_CORRIDORS.length) {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    }
  }

  const allAircraft = Array.from(deduped.values());
  if (allAircraft.length === 0) {
    throw new Error('No live ADS-B aircraft returned from any corridor.');
  }

  const sampled = sampleGloballyBalanced(allAircraft, MAX_DISPLAYED);
  const payload = {
    meta: {
      status: 'live',
      source: `${Array.from(sourcesUsed).join(' & ') || 'ADSB.fi & ADSB.lol'} (12-corridor sync)`,
      updatedAt: nowMs,
      message: `${okCorridors}/12 corridors reporting real ADS-B traffic via GitHub Actions.`,
    },
    totalReported: allAircraft.length,
    displayedCount: sampled.length,
    aircraft: sampled,
  };

  fs.mkdirSync(path.dirname(path.resolve(OUT_FILE)), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(payload), 'utf8');
  console.log(
    `Saved ${sampled.length}/${allAircraft.length} real aircraft from ${okCorridors}/12 corridors to ${OUT_FILE}`
  );
}

main().catch((err) => {
  console.error('Flight sync failed:', err.message);
  process.exit(1);
});
