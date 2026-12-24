import * as THREE from 'three';

export const EARTH_RADIUS = 1.0;

/**
 * Converts geographic latitude/longitude (degrees) into Three.js right-handed
 * Cartesian coordinates matching standard SphereGeometry equirectangular UVs.
 *
 * In Three.js SphereGeometry(r, w, h):
 *   u = 0.0 -> lon = -180°, u = 0.5 -> lon = 0°, u = 1.0 -> lon = +180°
 *   phi = (90 - lat) * deg2rad
 *   theta = (lon + 180) * deg2rad
 *   x = -r * sin(phi) * cos(theta)
 *   y =  r * cos(phi)
 *   z =  r * sin(phi) * sin(theta)
 */
export function latLonToVector3(
  latDeg: number,
  lonDeg: number,
  radius = EARTH_RADIUS,
  out = new THREE.Vector3()
): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - latDeg);
  const theta = THREE.MathUtils.degToRad(lonDeg + 180);
  const sinPhi = Math.sin(phi);
  out.set(
    -radius * sinPhi * Math.cos(theta),
    radius * Math.cos(phi),
    radius * sinPhi * Math.sin(theta)
  );
  return out;
}

/**
 * Computes the real subsolar unit direction vector in Earth-fixed coordinates
 * for the given UTC timestamp (matches equirectangular UV orientation).
 */
export function getSunDirectionVector(date: Date, out = new THREE.Vector3()): THREE.Vector3 {
  const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 0);
  const diffMs = date.getTime() - startOfYear;
  const dayOfYear = diffMs / 86_400_000;

  // Approximate solar declination (radians)
  const declRad = THREE.MathUtils.degToRad(
    -23.44 * Math.cos(((2 * Math.PI) / 365) * (dayOfYear + 10))
  );
  const declDeg = THREE.MathUtils.radToDeg(declRad);

  // Subsolar longitude: 0° at 12:00 UTC, moving west at 15°/hour
  const utcHours =
    date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  let subsolarLon = (12 - utcHours) * 15;
  if (subsolarLon > 180) subsolarLon -= 360;
  if (subsolarLon < -180) subsolarLon += 360;

  return latLonToVector3(declDeg, subsolarLon, 1.0, out).normalize();
}

export function formatCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${ns} · ${Math.abs(lon).toFixed(2)}°${ew}`;
}

export function formatRelativeTime(timestampMs: number | null): string {
  if (!timestampMs) return 'No data';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

export function formatUtcClock(date: Date): string {
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss} UTC`;
}

export function formatUtcDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Computes a short destination point along a true bearing (degrees) and
 * angular distance (km) on a spherical Earth, used solely to draw short
 * forward velocity/heading vectors for live ADS-B aircraft.
 */
export function destinationPoint(
  latDeg: number,
  lonDeg: number,
  bearingDeg: number,
  distanceKm: number
): { lat: number; lon: number } {
  const R = 6371;
  const d = distanceKm / R;
  const brng = THREE.MathUtils.degToRad(bearingDeg);
  const lat1 = THREE.MathUtils.degToRad(latDeg);
  const lon1 = THREE.MathUtils.degToRad(lonDeg);

  const sinLat2 =
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng);
  const lat2 = Math.asin(THREE.MathUtils.clamp(sinLat2, -1, 1));
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2)
    );

  let lonResult = THREE.MathUtils.radToDeg(lon2);
  if (lonResult > 180) lonResult -= 360;
  if (lonResult < -180) lonResult += 360;

  return { lat: THREE.MathUtils.radToDeg(lat2), lon: lonResult };
}
