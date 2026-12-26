import { useEffect, useMemo, useState } from 'react';
import { Plane, Thermometer, Wind } from 'lucide-react';
import type {
  ActiveFocusFilter,
  AircraftRecord,
  OverviewResponse,
  SelectedEntity,
} from '../types/worldtrack.ts';
import { formatUtcClock, formatUtcDate } from '../scene/geo.ts';
import { evaluateFeedHealth } from '../scene/feedHealth.ts';
import { computeAstronomicalSnapshot } from '../scene/ephemeris.ts';

interface LeftIntelRailProps {
  overview: OverviewResponse | null;
  liveSatCount: number;
  loading: boolean;
  focusFilter: ActiveFocusFilter;
  onSelectFocus: (filter: ActiveFocusFilter) => void;
  onInspect: (entity: SelectedEntity, lat: number, lon: number, distance?: number) => void;
}

export default function LeftIntelRail({
  overview,
  liveSatCount,
  loading,
  focusFilter,
  onSelectFocus,
  onInspect,
}: LeftIntelRailProps) {
  const [now, setNow] = useState(() => new Date());
  const [flightSlot, setFlightSlot] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const nowMs = now.getTime();

  // Rotate featured airborne flights every 7s for live broadcast feel
  const notableFlights = useMemo<AircraftRecord[]>(() => {
    const list = overview?.flights.aircraft ?? [];
    if (list.length === 0) return [];
    const sorted = [...list]
      .filter((a) => a.velocityMs > 120)
      .sort((a, b) => b.velocityMs - a.velocityMs);
    return sorted.slice(0, 8);
  }, [overview?.flights.aircraft]);

  useEffect(() => {
    if (notableFlights.length <= 1) return;
    const id = window.setInterval(() => {
      setFlightSlot((prev) => (prev + 1) % notableFlights.length);
    }, 7000);
    return () => window.clearInterval(id);
  }, [notableFlights.length]);

  const featuredFlight = notableFlights[flightSlot % Math.max(1, notableFlights.length)] ?? null;

  // Real global weather extremes from Open-Meteo stations
  const weatherExtremes = useMemo(() => {
    const stations = overview?.weather.stations ?? [];
    if (stations.length === 0) return null;
    const byTemp = [...stations].sort((a, b) => b.temperatureC - a.temperatureC);
    const byWind = [...stations].sort((a, b) => b.windSpeedKmh - a.windSpeedKmh);
    return {
      hottest: byTemp[0],
      coldest: byTemp[byTemp.length - 1],
      windiest: byWind[0],
    };
  }, [overview?.weather.stations]);

  const astro = useMemo(
    () => computeAstronomicalSnapshot(now),
    [now.getUTCMinutes(), now.getUTCHours(), now.getUTCDate()]
  );

  // Unified telemetry health across every live source
  const flightStaleMs = overview?.flights.meta.source?.includes('sync') ? 25 * 60_000 : 150_000;
  const flightHealth = evaluateFeedHealth(overview?.flights.meta, nowMs, flightStaleMs);
  const satHealth = evaluateFeedHealth(overview?.satellites.meta, nowMs, 6 * 60 * 60 * 1000 + 60_000);
  const eqHealth = evaluateFeedHealth(overview?.earthquakes.meta, nowMs, 180_000);
  const wxHealth = evaluateFeedHealth(overview?.weather.meta, nowMs, 15 * 60 * 1000);
  const evHealth = evaluateFeedHealth(overview?.naturalEvents.meta, nowMs, 10 * 60 * 1000);
  const swHealth = evaluateFeedHealth(overview?.spaceWeather?.meta, nowMs, 15 * 60 * 1000);
  const neoHealth = evaluateFeedHealth(overview?.asteroids?.meta, nowMs, 6 * 60 * 60 * 1000);
  const launchHealth = evaluateFeedHealth(overview?.launches?.meta, nowMs, 60 * 60 * 1000);
  const maritimeHealth = evaluateFeedHealth(overview?.maritime, nowMs);

  const healthRows = [
    { name: 'USGS Quakes', source: 'earthquake.usgs.gov', info: eqHealth },
    { name: 'Open ADS-B', source: overview?.flights.meta.source ?? 'adsb.lol / adsb.fi', info: flightHealth },
    { name: 'NORAD TLE', source: 'SGP4 Ephemeris', info: satHealth },
    { name: 'NOAA Space Wx', source: 'services.swpc.noaa.gov', info: swHealth },
    { name: 'NASA NEO / JPL', source: 'Close Approach Data', info: neoHealth },
    { name: 'Launch Lib 2', source: 'thespacedevs.com', info: launchHealth },
    { name: 'Open-Meteo', source: '25 global stations', info: wxHealth },
    { name: 'NASA EONET', source: 'eonet.gsfc.nasa.gov', info: evHealth },
    { name: 'Maritime AIS', source: 'No key connected', info: maritimeHealth },
  ];

  const flightTotal = overview?.flights.totalReported ?? 0;
  const satTotal = liveSatCount || overview?.satellites.total || 0;
  const eqTotal = overview?.earthquakes.total ?? 0;
  const evTotal = overview?.naturalEvents.total ?? 0;

  return (
    <aside
      aria-label="Global live telemetry"
      className="pointer-events-auto fixed left-5 top-[72px] bottom-[96px] z-10 hidden lg:flex w-[286px] flex-col gap-2.5 overflow-hidden"
    >
      {/* 1. Live UTC Reference Clock */}
      <div className="wt-panel rounded-xl px-3.5 py-2.5 shrink-0">
        <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
          <span>Global Broadcast Time</span>
          <span className="text-slate-300">{formatUtcDate(now)}</span>
        </div>
        <div className="mt-0.5 font-mono text-[24px] font-semibold tracking-tight text-white tabular-nums leading-none">
          {formatUtcClock(now)}
        </div>
        <div className="mt-1.5 pt-1.5 border-t border-white/8 flex items-center justify-between gap-2 text-[10px] text-slate-300">
          <span className="truncate">
            {astro.lunarPhaseEmoji} {astro.lunarPhaseName} · {astro.lunarIlluminationPct}%
          </span>
          <span className="font-mono text-slate-400 tabular-nums shrink-0">
            JD {astro.julianDate.toFixed(1)}
          </span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2 text-[9px] text-slate-400">
          <span>
            ☉ {astro.sunZodiacTropical} · ☽ {astro.moonZodiacTropical}
          </span>
          <span className="font-mono tabular-nums">
            Noon {astro.subsolarLat.toFixed(0)}°, {astro.subsolarLon.toFixed(0)}°
          </span>
        </div>
      </div>

      {/* 2. Compact 2×2 Global Numbers with exact health labels */}
      <div className="wt-panel rounded-xl grid grid-cols-2 divide-x divide-y divide-white/8 overflow-hidden shrink-0">
        <button
          type="button"
          onClick={() => onSelectFocus('flights')}
          className={`px-3 py-2 text-left transition-colors cursor-pointer ${
            focusFilter === 'flights' ? 'bg-amber-400/10' : 'hover:bg-white/[0.04]'
          }`}
        >
          <div className="flex items-baseline justify-between gap-1">
            <span className="text-[11px] text-slate-300">Aircraft</span>
            <span className={`text-[10px] font-medium ${flightHealth.colorClass}`}>
              {flightHealth.glyph} {flightHealth.state === 'connected' ? 'Live' : flightHealth.label.split(' ')[0]}
            </span>
          </div>
          <div className="mt-0.5 font-display text-[23px] font-semibold text-amber-300 tabular-nums leading-none">
            {loading && !overview ? '—' : flightTotal > 0 ? flightTotal.toLocaleString() : '—'}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400 truncate">
            12 corridors · not global
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSelectFocus('satellites')}
          className={`px-3 py-2 text-left transition-colors cursor-pointer ${
            focusFilter === 'satellites' ? 'bg-sky-400/10' : 'hover:bg-white/[0.04]'
          }`}
        >
          <div className="flex items-baseline justify-between gap-1">
            <span className="text-[11px] text-slate-300">Satellites</span>
            <span className={`text-[10px] font-medium ${satHealth.colorClass}`}>
              {satHealth.glyph} {satHealth.state === 'connected' ? 'Live' : satHealth.label.split(' ')[0]}
            </span>
          </div>
          <div className="mt-0.5 font-display text-[23px] font-semibold text-sky-300 tabular-nums leading-none">
            {loading && !overview ? '—' : satTotal > 0 ? satTotal.toLocaleString() : '—'}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400 truncate">NORAD TLE (SGP4)</div>
        </button>

        <button
          type="button"
          onClick={() => onSelectFocus('earthquakes')}
          className={`px-3 py-2 text-left transition-colors cursor-pointer ${
            focusFilter === 'earthquakes' ? 'bg-rose-400/10' : 'hover:bg-white/[0.04]'
          }`}
        >
          <div className="flex items-baseline justify-between gap-1">
            <span className="text-[11px] text-slate-300">Quakes 24h</span>
            <span className={`text-[10px] font-medium ${eqHealth.colorClass}`}>
              {eqHealth.glyph} {eqHealth.state === 'connected' ? 'Live' : eqHealth.label.split(' ')[0]}
            </span>
          </div>
          <div className="mt-0.5 font-display text-[23px] font-semibold text-rose-300 tabular-nums leading-none">
            {loading && !overview ? '—' : eqTotal > 0 ? eqTotal.toLocaleString() : '—'}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400 truncate">
            USGS · {overview?.earthquakes.strongest ? `Peak M ${overview.earthquakes.strongest.magnitude.toFixed(1)}` : '24h feed'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSelectFocus('weather')}
          className={`px-3 py-2 text-left transition-colors cursor-pointer ${
            focusFilter === 'weather' ? 'bg-emerald-400/10' : 'hover:bg-white/[0.04]'
          }`}
        >
          <div className="flex items-baseline justify-between gap-1">
            <span className="text-[11px] text-slate-300">Earth Events</span>
            <span className={`text-[10px] font-medium ${evHealth.colorClass}`}>
              {evHealth.glyph} {evHealth.state === 'connected' ? 'Live' : evHealth.label.split(' ')[0]}
            </span>
          </div>
          <div className="mt-0.5 font-display text-[23px] font-semibold text-emerald-300 tabular-nums leading-none">
            {loading && !overview ? '—' : evTotal > 0 ? evTotal.toLocaleString() : '—'}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400 truncate">NASA EONET</div>
        </button>
      </div>

      {/* 3. Live Flight Radar Card with Explicit Coverage Disclaimer & Freshness */}
      <button
        type="button"
        onClick={() => {
          if (!featuredFlight) return;
          onInspect(
            { kind: 'flight', data: featuredFlight },
            featuredFlight.lat,
            featuredFlight.lon,
            2.55
          );
        }}
        className="wt-panel rounded-xl px-3.5 py-2.5 text-left hover:border-amber-400/40 transition-colors cursor-pointer shrink-0"
      >
        <div className="flex items-center justify-between text-[11px]">
          <span className="flex items-center gap-1.5 font-medium text-amber-300">
            <Plane className="h-3.5 w-3.5" />
            <span>Flight Radar</span>
          </span>
          <span className={`text-[10px] font-medium ${flightHealth.colorClass}`}>
            {flightHealth.glyph} {flightHealth.label}
          </span>
        </div>

        {featuredFlight ? (
          <>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="font-display text-xl font-semibold text-white tracking-tight leading-none">
                {featuredFlight.callsign}
              </span>
              <span className="font-mono text-xs text-amber-200 tabular-nums">
                {Math.round(featuredFlight.velocityMs * 3.6)} km/h
              </span>
            </div>
            <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-slate-300">
              <span className="truncate">{featuredFlight.country}</span>
              <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                {(featuredFlight.altitudeM * 3.28084).toFixed(0)} ft · {Math.round(featuredFlight.headingDeg)}°
              </span>
            </div>
          </>
        ) : (
          <div className="mt-1 text-xs text-slate-400">
            {flightHealth.state === 'disconnected'
              ? 'Aircraft API currently disconnected.'
              : 'Waiting for corridor telemetry...'}
          </div>
        )}

        <div className="mt-1.5 pt-1.5 border-t border-white/8 space-y-0.5 text-[10px] leading-snug text-slate-400">
          <div>Coverage: 12 major global corridors (250 nm each), not all worldwide flights.</div>
          <div className="font-mono tabular-nums text-slate-500 truncate">
            Updated: {flightHealth.updatedUtc} · {overview?.flights.meta.source ?? 'ADSB.lol / adsb.fi'}
          </div>
        </div>
      </button>

      {/* 4. Global Live Weather Extremes */}
      {weatherExtremes && (
        <div className="wt-panel rounded-xl px-3.5 py-2.5 shrink-0">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-300">
            <span className="flex items-center gap-1.5">
              <Thermometer className="h-3.5 w-3.5 text-emerald-300" />
              <span>Weather Extremes</span>
            </span>
            <span className={`text-[10px] ${wxHealth.colorClass}`}>
              {wxHealth.glyph} {wxHealth.label}
            </span>
          </div>

          <div className="mt-1.5 grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() =>
                onInspect(
                  { kind: 'weather', data: weatherExtremes.hottest },
                  weatherExtremes.hottest.lat,
                  weatherExtremes.hottest.lon,
                  2.6
                )
              }
              className="rounded-lg bg-white/[0.04] px-2 py-1.5 text-left hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <div className="text-[9px] text-orange-300">Warmest</div>
              <div className="font-display text-base font-semibold text-white tabular-nums leading-tight">
                {weatherExtremes.hottest.temperatureC.toFixed(0)}°C
              </div>
              <div className="truncate text-[9px] text-slate-400">
                {weatherExtremes.hottest.name}
              </div>
            </button>

            <button
              type="button"
              onClick={() =>
                onInspect(
                  { kind: 'weather', data: weatherExtremes.coldest },
                  weatherExtremes.coldest.lat,
                  weatherExtremes.coldest.lon,
                  2.6
                )
              }
              className="rounded-lg bg-white/[0.04] px-2 py-1.5 text-left hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <div className="text-[9px] text-sky-300">Coldest</div>
              <div className="font-display text-base font-semibold text-white tabular-nums leading-tight">
                {weatherExtremes.coldest.temperatureC.toFixed(0)}°C
              </div>
              <div className="truncate text-[9px] text-slate-400">
                {weatherExtremes.coldest.name}
              </div>
            </button>

            <button
              type="button"
              onClick={() =>
                onInspect(
                  { kind: 'weather', data: weatherExtremes.windiest },
                  weatherExtremes.windiest.lat,
                  weatherExtremes.windiest.lon,
                  2.6
                )
              }
              className="rounded-lg bg-white/[0.04] px-2 py-1.5 text-left hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-0.5 text-[9px] text-emerald-300">
                <Wind className="h-2.5 w-2.5" />
                <span>Wind</span>
              </div>
              <div className="font-display text-base font-semibold text-white tabular-nums leading-tight">
                {weatherExtremes.windiest.windSpeedKmh}
              </div>
              <div className="truncate text-[9px] text-slate-400">
                {weatherExtremes.windiest.name}
              </div>
            </button>
          </div>

          <div className="mt-1.5 font-mono text-[10px] text-slate-500 tabular-nums truncate">
            Updated: {wxHealth.updatedUtc} · Open-Meteo
          </div>
        </div>
      )}

      {/* 5. Telemetry Health Monitor */}
      <div className="wt-panel rounded-xl px-3.5 py-2.5 flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between text-[11px] font-medium text-slate-200 shrink-0">
          <span>Telemetry Health Monitor</span>
          <span className="text-[10px] text-slate-400 tabular-nums">
            {healthRows.filter((r) => r.info.state === 'connected').length}/{healthRows.length} active
          </span>
        </div>

        <div className="wt-scroll mt-1.5 flex-1 overflow-y-auto divide-y divide-white/6">
          {healthRows.map((row) => (
            <div key={row.name} className="flex items-center justify-between gap-2 py-1.5">
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-slate-200 truncate">
                  {row.name}
                </div>
                <div className="font-mono text-[9px] text-slate-500 tabular-nums truncate">
                  {row.info.updatedUtc !== '—' ? `Updated: ${row.info.updatedUtc}` : row.source}
                </div>
              </div>
              <span className={`text-[10px] font-medium whitespace-nowrap shrink-0 ${row.info.colorClass}`}>
                {row.info.glyph} {row.info.label}
              </span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
