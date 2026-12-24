import {
  degreesLat,
  degreesLong,
  eciToGeodetic,
  gstime,
  propagate,
  twoline2satrec,
  type SatRec,
} from 'satellite.js';
import type { SatelliteLivePosition, SatelliteTle } from '../types/worldtrack.ts';

export interface CompiledSatellite {
  tle: SatelliteTle;
  satrec: SatRec;
}

export function compileSatellites(tles: SatelliteTle[]): CompiledSatellite[] {
  const compiled: CompiledSatellite[] = [];
  for (const tle of tles) {
    try {
      const satrec = twoline2satrec(tle.line1, tle.line2);
      if (satrec && satrec.error === 0) {
        compiled.push({ tle, satrec });
      }
    } catch {
      // Skip malformed TLE entries
    }
  }
  return compiled;
}

export function propagateSatellite(
  entry: CompiledSatellite,
  date: Date
): SatelliteLivePosition | null {
  try {
    const pv = propagate(entry.satrec, date);
    if (!pv || typeof pv.position !== 'object' || pv.position === null) return null;
    if (typeof pv.velocity !== 'object' || pv.velocity === null) return null;

    const pos = pv.position;
    const vel = pv.velocity;
    const gmst = gstime(date);
    const geo = eciToGeodetic(pos, gmst);
    const lat = degreesLat(geo.latitude);
    const lon = degreesLong(geo.longitude);
    const altitudeKm = geo.height;
    const speedKmS = Math.sqrt(vel.x * vel.x + vel.y * vel.y + vel.z * vel.z);

    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(altitudeKm)) {
      return null;
    }

    return {
      noradId: entry.tle.noradId,
      name: entry.tle.name,
      category: entry.tle.category,
      lat,
      lon,
      altitudeKm: Number(altitudeKm.toFixed(1)),
      velocityKmh: Math.round(speedKmS * 3600),
    };
  } catch {
    return null;
  }
}

/**
 * Generates real SGP4 orbital track points centered around `date`.
 * `durationMinutes` defaults to 96 min (one typical LEO revolution).
 */
export function computeOrbitTrack(
  entry: CompiledSatellite,
  date: Date,
  durationMinutes = 96,
  samples = 128
): Array<{ lat: number; lon: number; altitudeKm: number }> {
  const points: Array<{ lat: number; lon: number; altitudeKm: number }> = [];
  const startMs = date.getTime() - (durationMinutes * 60_000) / 3;
  const stepMs = (durationMinutes * 60_000) / samples;

  for (let i = 0; i <= samples; i++) {
    const sampleDate = new Date(startMs + i * stepMs);
    const pos = propagateSatellite(entry, sampleDate);
    if (pos) {
      points.push({ lat: pos.lat, lon: pos.lon, altitudeKm: pos.altitudeKm });
    }
  }
  return points;
}

/**
 * Converts a satellite's physical orbital altitude (km) to a visually readable
 * radius above the unit Earth sphere without overlapping the cloud shell or
 * placing LEO satellites unrealistically distant.
 */
export function satelliteAltToSceneRadius(altitudeKm: number): number {
  const clamped = Math.max(250, Math.min(altitudeKm, 36000));
  // Subtle non-linear visual scaling: LEO (400km) -> ~1.10, MEO (2000km) -> ~1.18, GEO (35786km) -> ~1.42
  return 1.04 + Math.log10(1 + clamped / 250) * 0.175;
}
