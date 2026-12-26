// Pure-client, zero-API, zero-rate-limit country & ocean lookup using locally bundled
// Natural Earth 110m country boundaries (`world-atlas`) + ocean basin fallback.
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import countriesAtlas from 'world-atlas/countries-110m.json';

interface CountryRing {
  name: string;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  rings: number[][][];
}

let cachedCountries: CountryRing[] | null = null;

function getCountries(): CountryRing[] {
  if (cachedCountries) return cachedCountries;
  const topo = countriesAtlas as unknown as Topology<{
    countries: GeometryCollection<{ name?: string }>;
  }>;
  const geo = feature(topo, topo.objects.countries);
  const items: CountryRing[] = [];

  for (const f of geo.features) {
    const name = String(f.properties?.name ?? '').trim();
    if (!name || !f.geometry) continue;
    const polys: number[][][][] =
      f.geometry.type === 'Polygon'
        ? [f.geometry.coordinates]
        : f.geometry.type === 'MultiPolygon'
        ? f.geometry.coordinates
        : [];

    for (const poly of polys) {
      const outer = poly[0];
      if (!outer || outer.length < 3) continue;
      let minLon = Infinity;
      let maxLon = -Infinity;
      let minLat = Infinity;
      let maxLat = -Infinity;
      for (const pt of outer) {
        if (pt[0] < minLon) minLon = pt[0];
        if (pt[0] > maxLon) maxLon = pt[0];
        if (pt[1] < minLat) minLat = pt[1];
        if (pt[1] > maxLat) maxLat = pt[1];
      }
      items.push({ name, minLon, maxLon, minLat, maxLat, rings: poly });
    }
  }

  cachedCountries = items;
  return items;
}

function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function inferOcean(lat: number, lon: number): string {
  if (lat >= 66) return 'Arctic Ocean';
  if (lat <= -56) return 'Southern Ocean';
  if (lat >= 30 && lat <= 46 && lon >= -6 && lon <= 37) return 'Mediterranean Sea';
  if (lat >= 12 && lat <= 30 && lon >= 32 && lon <= 44) return 'Red Sea';
  if (lat >= 10 && lat <= 28 && lon >= 55 && lon <= 78) return 'Arabian Sea';
  if (lat >= 5 && lat <= 23 && lon >= 80 && lon <= 99) return 'Bay of Bengal';
  if (lat >= 8 && lat <= 24 && lon >= 108 && lon <= 122) return 'South China Sea';
  if (lat >= 15 && lat <= 30 && lon >= -98 && lon <= -80) return 'Gulf of Mexico';
  if (lat >= 9 && lat <= 23 && lon >= -85 && lon <= -59) return 'Caribbean Sea';

  // Major ocean basins
  if (lon >= 20 && lon <= 120 && lat <= 30) return 'Indian Ocean';
  if (lon >= -72 && lon <= 20) return lat >= 0 ? 'North Atlantic Ocean' : 'South Atlantic Ocean';
  return lat >= 0 ? 'North Pacific Ocean' : 'South Pacific Ocean';
}

export function describeEarthLocation(lat: number, lon: number): string {
  const normLon = ((((lon + 180) % 360) + 360) % 360) - 180;
  const countries = getCountries();
  for (const c of countries) {
    if (normLon < c.minLon || normLon > c.maxLon || lat < c.minLat || lat > c.maxLat) {
      continue;
    }
    const [outer, ...holes] = c.rings;
    if (pointInRing(normLon, lat, outer)) {
      let inHole = false;
      for (const h of holes) {
        if (pointInRing(normLon, lat, h)) {
          inHole = true;
          break;
        }
      }
      if (!inHole) return c.name;
    }
  }
  return inferOcean(lat, normLon);
}
