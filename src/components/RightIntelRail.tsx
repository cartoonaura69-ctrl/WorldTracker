import { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Orbit, Rocket, Sparkles, Users, X } from 'lucide-react';
import type {
  OverviewResponse,
  SatelliteLivePosition,
  SelectedEntity,
} from '../types/worldtrack.ts';
import { formatCoord, formatRelativeTime } from '../scene/geo.ts';
import { evaluateFeedHealth } from '../scene/feedHealth.ts';
import { describeEarthLocation } from '../scene/geoLookup.ts';

interface RightIntelRailProps {
  overview: OverviewResponse | null;
  iss: SatelliteLivePosition | null;
  activeSpotlightId: string | null;
  selected: SelectedEntity | null;
  onClearSelection: () => void;
  onJumpToSpotlight: (id: string) => void;
  onInspect: (
    entity: SelectedEntity,
    lat: number,
    lon: number,
    distance?: number,
    followIss?: boolean
  ) => void;
}

interface FeedRow {
  id: string;
  spotlightId?: string;
  badge: string;
  badgeColor: string;
  title: string;
  meta: string;
  metric: string;
  metricColor: string;
  onClick: () => void;
}

export default function RightIntelRail({
  overview,
  iss,
  activeSpotlightId,
  selected,
  onClearSelection,
  onJumpToSpotlight,
  onInspect,
}: RightIntelRailProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const issRegion = useMemo(
    () => (iss ? describeEarthLocation(iss.lat, iss.lon) : null),
    [iss?.lat.toFixed(1), iss?.lon.toFixed(1)]
  );

  const nextLaunch = overview?.launches?.nextLaunch ?? null;
  const launchCountdown = useMemo(() => {
    if (!nextLaunch?.net) return null;
    const target = Date.parse(nextLaunch.net);
    if (!Number.isFinite(target)) return null;
    const diffSec = Math.round((target - nowMs) / 1000);
    const abs = Math.abs(diffSec);
    const days = Math.floor(abs / 86400);
    const hrs = Math.floor((abs % 86400) / 3600);
    const mins = Math.floor((abs % 3600) / 60);
    const secs = abs % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    const prefix = diffSec >= 0 ? 'T-' : 'T+';
    return days > 0 ? `${prefix}${days}d ${pad(hrs)}:${pad(mins)}` : `${prefix}${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }, [nextLaunch?.net, nowMs]);

  const sw = overview?.spaceWeather;
  const neo = overview?.asteroids?.closest;
  const crewTotal = overview?.crew?.total ?? 0;

  const satHealth = evaluateFeedHealth(
    overview?.satellites.meta,
    nowMs,
    6 * 60 * 60 * 1000 + 60_000
  );
  const eqHealth = evaluateFeedHealth(overview?.earthquakes.meta, nowMs, 180_000);
  const evHealth = evaluateFeedHealth(overview?.naturalEvents.meta, nowMs, 10 * 60 * 1000);

  const worldFeedRows = useMemo<FeedRow[]>(() => {
    const rows: FeedRow[] = [];

    // Newest earthquakes happening right now
    const recentQuakes = overview?.earthquakes.recent?.length
      ? overview.earthquakes.recent
      : overview?.earthquakes.events ?? [];

    for (const eq of recentQuakes.slice(0, 6)) {
      rows.push({
        id: `eq-${eq.id}`,
        spotlightId: `eq-${eq.id}`,
        badge: eq.magnitude >= 4.5 ? 'Major Quake' : 'Earthquake',
        badgeColor: eq.magnitude >= 4.5 ? 'text-rose-300' : 'text-amber-300',
        title: eq.place,
        meta: `USGS · Depth ${eq.depthKm.toFixed(0)} km · ${formatRelativeTime(eq.time)}`,
        metric: `M ${eq.magnitude.toFixed(1)}`,
        metricColor: eq.magnitude >= 4.5 ? 'text-rose-300' : 'text-amber-200',
        onClick: () =>
          onInspect({ kind: 'earthquake', data: eq }, eq.lat, eq.lon, 2.55),
      });
    }

    // Active NASA EONET natural events (storms, volcanoes, wildfires)
    for (const ev of (overview?.naturalEvents.events ?? []).slice(0, 6)) {
      const cat = ev.category.toLowerCase();
      const isVolc = cat.includes('volcan');
      const isStorm = cat.includes('storm');
      rows.push({
        id: `ev-${ev.id}`,
        spotlightId: `ev-${ev.id}`,
        badge: ev.category,
        badgeColor: isVolc
          ? 'text-rose-300'
          : isStorm
          ? 'text-teal-300'
          : 'text-orange-300',
        title: ev.title,
        meta: `NASA EONET · ${formatCoord(ev.lat, ev.lon)}`,
        metric: isStorm ? 'Storm' : isVolc ? 'Volcano' : 'Active',
        metricColor: isVolc
          ? 'text-rose-300'
          : isStorm
          ? 'text-teal-200'
          : 'text-orange-200',
        onClick: () => onInspect({ kind: 'event', data: ev }, ev.lat, ev.lon, 2.65),
      });
    }

    // Strongest 24h earthquake if not already in top 6 recent
    const strongest = overview?.earthquakes.strongest;
    if (strongest && !rows.some((r) => r.id === `eq-${strongest.id}`)) {
      rows.unshift({
        id: `eq-${strongest.id}`,
        spotlightId: `eq-${strongest.id}`,
        badge: 'Peak 24h Quake',
        badgeColor: 'text-rose-300',
        title: strongest.place,
        meta: `USGS · Depth ${strongest.depthKm.toFixed(0)} km · ${formatRelativeTime(strongest.time)}`,
        metric: `M ${strongest.magnitude.toFixed(1)}`,
        metricColor: 'text-rose-300',
        onClick: () =>
          onInspect(
            { kind: 'earthquake', data: strongest },
            strongest.lat,
            strongest.lon,
            2.55
          ),
      });
    }

    return rows;
  }, [overview, onInspect]);

  const activityLatestUtc =
    overview?.earthquakes.meta.updatedAt && overview?.naturalEvents.meta.updatedAt
      ? eqHealth.updatedUtc
      : overview?.earthquakes.meta.updatedAt
      ? eqHealth.updatedUtc
      : evHealth.updatedUtc;

  return (
    <aside
      aria-label="Live global activity"
      className="pointer-events-auto fixed right-5 top-[72px] bottom-[96px] z-10 hidden lg:flex w-[286px] flex-col gap-2.5 overflow-hidden"
    >
      {/* 1. Live ISS Orbit Tracker with Freshness & Status */}
      <button
        type="button"
        onClick={() => {
          if (!iss) return;
          onInspect({ kind: 'satellite', data: iss }, iss.lat, iss.lon, 2.68, true);
        }}
        className={`wt-panel rounded-xl px-3.5 py-2.5 text-left transition-colors cursor-pointer shrink-0 ${
          activeSpotlightId === 'iss'
            ? 'border-sky-400/60 bg-sky-500/10'
            : 'hover:border-sky-400/40'
        }`}
      >
        <div className="flex items-center justify-between text-[11px]">
          <span className="flex items-center gap-1.5 font-medium text-sky-300">
            <Orbit className="h-3.5 w-3.5" />
            <span>ISS Live Orbit</span>
          </span>
          <span className={`text-[10px] font-medium ${satHealth.colorClass}`}>
            {satHealth.glyph} {satHealth.label}
          </span>
        </div>
        {iss ? (
          <>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-1.5">
                <span className="font-display text-2xl font-semibold text-white tabular-nums leading-none">
                  {iss.altitudeKm.toFixed(1)}
                </span>
                <span className="text-xs text-slate-400">km</span>
              </div>
              <span className="font-mono text-xs text-sky-200 tabular-nums">
                {iss.velocityKmh.toLocaleString()} km/h
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
              <span className="truncate font-medium text-emerald-300">
                Over: {issRegion ?? 'Computing...'}
              </span>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums shrink-0">
                {formatCoord(iss.lat, iss.lon)}
              </span>
            </div>
          </>
        ) : (
          <div className="mt-1.5 text-xs text-slate-400">
            {satHealth.state === 'disconnected'
              ? 'Orbital element feed disconnected.'
              : 'Acquiring SGP4 orbital elements...'}
          </div>
        )}
        <div className="mt-1.5 pt-1.5 border-t border-white/8 flex items-center justify-between gap-2 font-mono text-[10px] text-slate-500 tabular-nums">
          <span className="truncate">Updated: {satHealth.updatedUtc}</span>
          {crewTotal > 0 && (
            <span className="flex items-center gap-1 text-sky-300 shrink-0">
              <Users className="h-3 w-3" />
              {crewTotal} in space
            </span>
          )}
        </div>
      </button>

      {/* 1b. Space Weather, Aurora, Asteroid & Next Rocket Launch Compact Intel */}
      <div className="wt-panel rounded-xl px-3.5 py-2 space-y-2 shrink-0">
        {/* Solar Storm / Aurora */}
        <button
          type="button"
          onClick={() => onJumpToSpotlight('solar')}
          className="w-full text-left hover:opacity-90 transition-opacity cursor-pointer"
        >
          <div className="flex items-center justify-between text-[10px]">
            <span className="flex items-center gap-1 font-medium text-emerald-300">
              <Sparkles className="h-3 w-3" />
              <span>Solar &amp; Aurora · NOAA</span>
            </span>
            <span
              className={`font-medium ${
                sw?.auroraVisible
                  ? 'text-emerald-300'
                  : (sw?.kpIndex ?? 0) >= 3.67
                  ? 'text-amber-300'
                  : 'text-slate-400'
              }`}
            >
              {sw ? sw.stormLevel : 'Loading...'}
            </span>
          </div>
          <div className="mt-0.5 flex items-baseline justify-between gap-2 font-mono text-[11px] tabular-nums">
            <span className="text-white font-semibold">
              Kp {sw ? sw.kpIndex.toFixed(1) : '—'}
            </span>
            <span className="text-slate-300">
              Wind {sw?.solarWindSpeedKms ? `${sw.solarWindSpeedKms} km/s` : '—'}
            </span>
            <span className="text-amber-200">
              Flare {sw?.xrayClass ?? '—'}
            </span>
          </div>
        </button>

        {/* Nearest Asteroid Today */}
        <div className="pt-1.5 border-t border-white/8">
          <button
            type="button"
            onClick={() => onJumpToSpotlight('asteroid')}
            className="w-full text-left hover:opacity-90 transition-opacity cursor-pointer"
          >
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-amber-300 font-medium">Closest Asteroid</span>
              <span
                className={`font-mono tabular-nums ${
                  neo?.hazardous ? 'text-rose-300 font-semibold' : 'text-slate-300'
                }`}
              >
                {neo ? `${neo.lunarDistances.toFixed(2)} LD` : '—'}
              </span>
            </div>
            <div className="mt-0.5 flex items-baseline justify-between gap-2 text-[11px]">
              <span className="text-white font-medium truncate">
                {neo ? neo.name : 'Querying NASA / JPL...'}
              </span>
              {neo && (
                <span className="font-mono text-[10px] text-slate-400 tabular-nums shrink-0">
                  {Math.round(neo.velocityKmh / 1000)}k km/h
                </span>
              )}
            </div>
          </button>
        </div>

        {/* Next Rocket Launch Countdown */}
        {nextLaunch && (
          <div className="pt-1.5 border-t border-white/8">
            <button
              type="button"
              onClick={() => {
                onJumpToSpotlight(`launch-${nextLaunch.id}`);
                onInspect(
                  { kind: 'launch', data: nextLaunch },
                  nextLaunch.lat,
                  nextLaunch.lon,
                  2.6
                );
              }}
              className="w-full text-left hover:opacity-90 transition-opacity cursor-pointer"
            >
              <div className="flex items-center justify-between text-[10px]">
                <span className="flex items-center gap-1 text-orange-300 font-medium">
                  <Rocket className="h-3 w-3" />
                  <span>Next Launch · {nextLaunch.status}</span>
                </span>
                <span className="font-mono font-semibold text-orange-200 tabular-nums">
                  {launchCountdown ?? '—'}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-white font-medium truncate">
                {nextLaunch.name}
              </div>
            </button>
          </div>
        )}
      </div>

      {/* 2. Optional User-Selected Marker Inspector */}
      {selected && (
        <div className="wt-panel rounded-xl px-3.5 py-2.5 border-sky-400/40 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-sky-300">
              {selected.kind === 'earthquake' && 'USGS Earthquake'}
              {selected.kind === 'flight' && 'Open ADS-B Aircraft'}
              {selected.kind === 'satellite' && 'NORAD Satellite'}
              {selected.kind === 'weather' && 'Open-Meteo Station'}
              {selected.kind === 'event' && 'NASA EONET Event'}
              {selected.kind === 'launch' && 'Upcoming Rocket Launch'}
            </span>
            <button
              type="button"
              onClick={onClearSelection}
              aria-label="Clear selection"
              className="rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {selected.kind === 'earthquake' && (
            <div className="mt-1">
              <div className="text-sm font-semibold text-white leading-snug">
                M {selected.data.magnitude.toFixed(1)} · {selected.data.place}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-400 font-mono tabular-nums">
                Depth {selected.data.depthKm.toFixed(1)} km · {formatRelativeTime(selected.data.time)}
              </div>
            </div>
          )}
          {selected.kind === 'flight' && (
            <div className="mt-1">
              <div className="text-sm font-semibold text-amber-200 leading-snug">
                {selected.data.callsign} · {Math.round(selected.data.velocityMs * 3.6)} km/h
              </div>
              <div className="mt-0.5 text-[10px] text-slate-400 truncate">
                {selected.data.country} · {selected.data.altitudeM.toLocaleString()} m
              </div>
              <div className="mt-0.5 text-[9px] text-slate-500">
                12 global corridor feeds (not all worldwide flights)
              </div>
            </div>
          )}
          {selected.kind === 'satellite' && (
            <div className="mt-1">
              <div className="text-sm font-semibold text-sky-200 leading-snug">
                {selected.data.name}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-400 font-mono tabular-nums">
                {selected.data.altitudeKm.toFixed(1)} km · {selected.data.velocityKmh.toLocaleString()} km/h
              </div>
            </div>
          )}
          {selected.kind === 'weather' && (
            <div className="mt-1">
              <div className="text-sm font-semibold text-emerald-200 leading-snug">
                {selected.data.name} · {selected.data.temperatureC.toFixed(1)}°C
              </div>
              <div className="mt-0.5 text-[10px] text-slate-400">
                {selected.data.condition} · Wind {selected.data.windSpeedKmh} km/h
              </div>
            </div>
          )}
          {selected.kind === 'event' && (
            <div className="mt-1">
              <div className="text-sm font-semibold text-white leading-snug">
                {selected.data.title}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-400">
                {selected.data.category} · NASA EONET
              </div>
            </div>
          )}
          {selected.kind === 'launch' && (
            <div className="mt-1">
              <div className="text-sm font-semibold text-orange-200 leading-snug">
                {selected.data.name}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-400 truncate">
                {selected.data.provider} · {selected.data.locationName}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-orange-300 tabular-nums">
                {launchCountdown ?? selected.data.net}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3. Live World Activity Stream with Freshness Footer */}
      <div className="wt-panel rounded-xl flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-3.5 py-2 border-b border-white/8 shrink-0">
          <span className="flex items-center gap-1.5 text-xs font-medium text-white">
            <Activity className="h-3.5 w-3.5 text-rose-300" />
            <span>Live World Activity</span>
          </span>
          <span className={`text-[10px] font-medium ${eqHealth.colorClass}`}>
            {eqHealth.glyph} {eqHealth.label}
          </span>
        </div>

        <div className="wt-scroll flex-1 overflow-y-auto divide-y divide-white/6">
          {worldFeedRows.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-4 text-center text-xs text-slate-400">
              <AlertTriangle className="mb-2 h-4 w-4 text-slate-500" />
              <span>
                {eqHealth.state === 'disconnected' && evHealth.state === 'disconnected'
                  ? 'World activity APIs currently disconnected.'
                  : 'Loading real-time global feeds...'}
              </span>
            </div>
          ) : (
            worldFeedRows.map((row) => {
              const isActive = Boolean(
                row.spotlightId && activeSpotlightId === row.spotlightId
              );
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => {
                    if (row.spotlightId) onJumpToSpotlight(row.spotlightId);
                    row.onClick();
                  }}
                  className={`w-full px-3.5 py-2 text-left transition-colors cursor-pointer ${
                    isActive ? 'bg-sky-500/14' : 'hover:bg-white/[0.045]'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={`text-[10px] font-medium ${row.badgeColor}`}>
                      {isActive ? `On Air · ${row.badge}` : row.badge}
                    </span>
                    <span
                      className={`font-mono text-xs font-semibold tabular-nums shrink-0 ${row.metricColor}`}
                    >
                      {row.metric}
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs font-medium text-slate-100 leading-snug line-clamp-2">
                    {row.title}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400 truncate">
                    {row.meta}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-3.5 py-1.5 border-t border-white/8 font-mono text-[10px] text-slate-500 tabular-nums truncate shrink-0">
          Last Updated: {activityLatestUtc} · USGS / NASA EONET
        </div>
      </div>
    </aside>
  );
}
