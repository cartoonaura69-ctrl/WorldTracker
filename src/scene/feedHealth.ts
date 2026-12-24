import type { FeedMeta } from '../types/worldtrack.ts';

export type HealthState = 'connected' | 'stale' | 'disconnected';

export interface FeedHealthInfo {
  state: HealthState;
  label: string;
  glyph: string;
  colorClass: string;
  updatedUtc: string;
}

/**
 * Classifies a backend feed into three unambiguous telemetry health states:
 *   - connected: fresh successful response within `staleAfterMs`
 *   - stale: cached fallback, rate-limited snapshot, or older than `staleAfterMs`
 *   - disconnected: unavailable or no verified timestamp
 */
export function evaluateFeedHealth(
  meta: FeedMeta | undefined,
  nowMs: number,
  staleAfterMs = 180_000
): FeedHealthInfo {
  if (!meta || meta.status === 'unavailable' || !meta.updatedAt) {
    return {
      state: 'disconnected',
      label: 'Disconnected',
      glyph: '✕',
      colorClass: 'text-rose-400',
      updatedUtc: '—',
    };
  }

  const updatedUtc = formatUpdatedUtc(meta.updatedAt);
  const ageMs = nowMs - meta.updatedAt;

  if (
    meta.status === 'cached' ||
    meta.status === 'rate_limited' ||
    ageMs > staleAfterMs
  ) {
    return {
      state: 'stale',
      label: meta.status === 'rate_limited' ? 'Stale (Rate Limit)' : 'Stale',
      glyph: '▲',
      colorClass: 'text-amber-300',
      updatedUtc,
    };
  }

  return {
    state: 'connected',
    label: 'Connected',
    glyph: '●',
    colorClass: 'text-emerald-400',
    updatedUtc,
  };
}

export function formatUpdatedUtc(timestampMs: number | null | undefined): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '—';
  const d = new Date(timestampMs);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss} UTC`;
}
