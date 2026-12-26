import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import EarthGlobe, { type CameraTargetRequest } from './scene/EarthGlobe.tsx';
import BroadcastHeader from './components/BroadcastHeader.tsx';
import LeftIntelRail from './components/LeftIntelRail.tsx';
import RightIntelRail from './components/RightIntelRail.tsx';
import SpotlightBanner from './components/SpotlightBanner.tsx';
import AlertBanner from './components/AlertBanner.tsx';
import type {
  ActiveFocusFilter,
  BroadcastSpotlight,
  LayerVisibility,
  LiveAlertBanner,
  OverviewResponse,
  SatelliteLivePosition,
  SelectedEntity,
  TargetFocusMarker,
} from './types/worldtrack.ts';
import { formatRelativeTime } from './scene/geo.ts';
import { formatUpdatedUtc } from './scene/feedHealth.ts';
import { fetchDirectOverview } from './services/directTelemetry.ts';
import { soundEngine, type AudioSettings } from './audio/soundEngine.ts';
import { describeEarthLocation } from './scene/geoLookup.ts';

const SPOTLIGHT_DURATION_MS = 11_000;
const IDLE_RESUME_MS = 18_000;
const POLL_INTERVAL_MS = 45_000;

export default function App() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [focusFilter, setFocusFilter] = useState<ActiveFocusFilter>('all');
  const [layers, setLayers] = useState<LayerVisibility>({
    flights: true,
    satellites: true,
    earthquakes: true,
    weather: true,
    clouds: true,
    terminator: true,
    atmosphere: true,
    orbits: true,
  });

  // 24/7 fully automatic YouTube live broadcast mode ON by default
  const [autoTour, setAutoTour] = useState(true);
  const [tourPaused, setTourPaused] = useState(false);
  const [cleanUi, setCleanUi] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [spotlightIndex, setSpotlightIndex] = useState(0);
  const [spotlightProgress, setSpotlightProgress] = useState(0);

  const [cameraRequest, setCameraRequest] = useState<CameraTargetRequest | null>(null);
  const camReqCounter = useRef(1);
  const idleResumeTimer = useRef<number | null>(null);

  const [selectedEntity, setSelectedEntity] = useState<SelectedEntity | null>(null);
  const [liveIss, setLiveIss] = useState<SatelliteLivePosition | null>(null);
  const [liveSatCount, setLiveSatCount] = useState(0);
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() =>
    soundEngine.getSettings()
  );
  const [activeAlert, setActiveAlert] = useState<LiveAlertBanner | null>(null);
  const seenQuakeIds = useRef<Set<string>>(new Set());
  const seenAlertIds = useRef<Set<string>>(new Set());
  const firstLoadDone = useRef(false);

  useEffect(() => {
    const unsub = soundEngine.subscribe(setAudioSettings);
    const unlock = () => soundEngine.unlockIfEnabled();
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      unsub();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const flyTo = useCallback(
    (lat: number, lon: number, distance = 3.25, followIss = false) => {
      camReqCounter.current += 1;
      setCameraRequest({ id: camReqCounter.current, lat, lon, distance, followIss });
    },
    []
  );

  const triggerAlert = useCallback(
    (alert: LiveAlertBanner, autoFocus = true) => {
      if (seenAlertIds.current.has(alert.id)) return;
      seenAlertIds.current.add(alert.id);
      setActiveAlert(alert);
      soundEngine.playEmergencySiren(alert.severity);
      if (autoFocus && typeof alert.lat === 'number' && typeof alert.lon === 'number') {
        flyTo(alert.lat, alert.lon, alert.distance ?? 2.8, false);
      }
    },
    [flyTo]
  );

  const applyOverview = useCallback(
    (data: OverviewResponse) => {
      const eqList = data.earthquakes.events ?? [];
      if (firstLoadDone.current) {
        const freshMajor = eqList.find(
          (q) => q.magnitude >= 5.0 && !seenQuakeIds.current.has(q.id)
        );
        if (freshMajor) {
          triggerAlert({
            id: `eq-alert-${freshMajor.id}`,
            severity: freshMajor.magnitude >= 6.0 ? 'emergency' : 'warning',
            kind: 'earthquake',
            title: freshMajor.place,
            subtitle: freshMajor.tsunami
              ? 'Tsunami watch issued · Immediate seismic alert'
              : `Depth ${freshMajor.depthKm.toFixed(1)} km · New USGS seismic report`,
            metric: `M ${freshMajor.magnitude.toFixed(1)}`,
            source: 'USGS Earthquake Hazards Program',
            timestamp: Date.now(),
            lat: freshMajor.lat,
            lon: freshMajor.lon,
            distance: 2.7,
          });
        } else {
          const freshModerate = eqList.find(
            (q) => q.magnitude >= 4.0 && !seenQuakeIds.current.has(q.id)
          );
          if (freshModerate) {
            soundEngine.playEarthquakeAlert(freshModerate.magnitude);
          }
        }
      }
      for (const q of eqList) seenQuakeIds.current.add(q.id);

      // Check real NOAA Solar Storm / Aurora / Flare alerts
      const sw = data.spaceWeather;
      if (sw && sw.meta.status === 'live') {
        if (sw.kpIndex >= 5.0) {
          const bucket = sw.observedAt ?? new Date().toISOString().slice(0, 13);
          triggerAlert(
            {
              id: `solar-kp-${bucket}`,
              severity: sw.kpIndex >= 7.0 ? 'emergency' : 'warning',
              kind: 'solar',
              title: `${sw.stormLevel} Geomagnetic Storm`,
              subtitle: `Aurora ovals active · Solar wind ${sw.solarWindSpeedKms ?? '—'} km/s`,
              metric: `Kp ${sw.kpIndex.toFixed(1)}`,
              source: 'NOAA SWPC',
              timestamp: Date.now(),
              lat: 68,
              lon: -18,
              distance: 3.3,
            },
            firstLoadDone.current
          );
        } else if (sw.xrayClass.startsWith('M') || sw.xrayClass.startsWith('X')) {
          const bucket = sw.observedAt ?? new Date().toISOString().slice(0, 13);
          triggerAlert(
            {
              id: `solar-flare-${sw.xrayClass}-${bucket}`,
              severity: sw.xrayClass.startsWith('X') ? 'emergency' : 'warning',
              kind: 'solar',
              title: `Class ${sw.xrayClass} Solar Flare Detected`,
              subtitle: 'Elevated X-ray flux monitored by GOES-18',
              metric: sw.xrayClass,
              source: 'NOAA SWPC / GOES',
              timestamp: Date.now(),
            },
            false
          );
        }
      }

      // Check real potentially hazardous asteroid within 5 Lunar Distances
      const neo = data.asteroids?.closest;
      if (neo && neo.hazardous && neo.lunarDistances <= 5.0) {
        triggerAlert(
          {
            id: `neo-${neo.id}`,
            severity: 'warning',
            kind: 'asteroid',
            title: `Close Asteroid Approach: ${neo.name}`,
            subtitle: `Passing at ${neo.velocityKmh.toLocaleString()} km/h (${neo.approachTimeUtc})`,
            metric: `${neo.lunarDistances.toFixed(2)} LD`,
            source: data.asteroids?.meta.source ?? 'NASA/JPL',
            timestamp: Date.now(),
          },
          false
        );
      }

      // Check imminent rocket launch (< 10 minutes to T-0)
      const nextL = data.launches?.nextLaunch;
      if (nextL?.net) {
        const msLeft = Date.parse(nextL.net) - Date.now();
        if (msLeft > 0 && msLeft <= 10 * 60_000) {
          triggerAlert(
            {
              id: `launch-soon-${nextL.id}`,
              severity: 'watch',
              kind: 'launch',
              title: `Imminent Launch: ${nextL.name}`,
              subtitle: `${nextL.provider} · ${nextL.locationName}`,
              metric: `T-${Math.max(1, Math.round(msLeft / 60_000))}m`,
              source: 'Launch Library 2',
              timestamp: Date.now(),
              lat: nextL.lat,
              lon: nextL.lon,
              distance: 2.65,
            },
            firstLoadDone.current
          );
        }
      }

      firstLoadDone.current = true;
      setOverview(data);
    },
    [triggerAlert]
  );

  // Self-healing live polling suitable for unattended 24/7 streaming.
  // Uses /api/overview when backed by server.ts; falls back to direct real
  // public HTTPS APIs on static hosts (e.g., GitHub Pages).
  const fetchAll = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const res = await fetch('/api/overview', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') ?? '';
      if (res.ok && contentType.includes('application/json')) {
        const data = (await res.json()) as OverviewResponse;
        applyOverview(data);
        return;
      }
      const directData = await fetchDirectOverview();
      applyOverview(directData);
    } catch {
      try {
        const directData = await fetchDirectOverview();
        applyOverview(directData);
      } catch {
        // Keep last verified live state silently during brief network blips
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [applyOverview]);

  useEffect(() => {
    fetchAll(false);
    const id = window.setInterval(() => fetchAll(false), POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [fetchAll]);

  // Keep fullscreen status synchronized
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore if iframe disallows fullscreen
    }
  }, []);

  // Build real, dynamically updated 24/7 broadcast spotlight playlist
  const spotlights = useMemo<BroadcastSpotlight[]>(() => {
    const items: BroadcastSpotlight[] = [];
    const eqTotal = overview?.earthquakes.total ?? 0;
    const flightTotal = overview?.flights.totalReported ?? 0;
    const satTotal = liveSatCount || overview?.satellites.total || 0;
    const evTotal = overview?.naturalEvents.total ?? 0;

    // 1. Wide Global Overview
    items.push({
      id: 'global',
      kind: 'global',
      categoryLabel: 'Global Overview',
      title: 'Planet Earth Live Monitor',
      subtitle: 'All live telemetry layers active',
      primaryMetricLabel: 'Live Feeds',
      primaryMetricValue: `${[
        overview?.earthquakes.meta.status === 'live',
        overview?.flights.meta.status === 'live',
        overview?.satellites.meta.status === 'live',
        overview?.weather.meta.status === 'live',
        overview?.naturalEvents.meta.status === 'live',
      ].filter(Boolean).length} / 5`,
      stats: [
        { label: 'Aircraft', value: flightTotal > 0 ? flightTotal.toLocaleString() : '—' },
        { label: 'Satellites', value: satTotal > 0 ? `${satTotal}` : '—' },
        { label: 'Quakes 24h', value: eqTotal > 0 ? `${eqTotal}` : '—' },
        { label: 'Last Updated', value: formatUpdatedUtc(overview?.serverTime) },
      ],
      source: 'USGS · ADSB.lol · adsb.fi · NORAD · Open-Meteo · NASA EONET',
      lat: 20,
      lon: -15,
      distance: 4.18,
      accentColor: '#38bdf8',
      layerBias: 'all',
    });

    // 2. Live International Space Station Track with Real Country/Ocean Overflight
    if (liveIss) {
      const issOver = describeEarthLocation(liveIss.lat, liveIss.lon);
      items.push({
        id: 'iss',
        kind: 'satellite',
        categoryLabel: `ISS Live Overflight · Over ${issOver}`,
        title: `ISS Flying Over ${issOver}`,
        subtitle: `NORAD 25544 · ${overview?.crew?.total ? `${overview.crew.total} astronauts in space` : 'Real-time SGP4 propagation'}`,
        primaryMetricLabel: 'Altitude',
        primaryMetricValue: `${liveIss.altitudeKm.toFixed(1)} km`,
        stats: [
          { label: 'Velocity', value: `${liveIss.velocityKmh.toLocaleString()} km/h` },
          { label: 'Crew', value: overview?.crew?.total ? `${overview.crew.total}` : '—' },
          { label: 'TLE Updated', value: formatUpdatedUtc(overview?.satellites.meta.updatedAt) },
        ],
        source: overview?.satellites.meta.source ?? 'NORAD TLE Catalog',
        lat: liveIss.lat,
        lon: liveIss.lon,
        distance: 2.95,
        accentColor: '#38bdf8',
        followIss: true,
        layerBias: 'all',
      });
    }

    // 2b. Live NOAA Solar Storm & Polar Aurora Monitor
    const sw = overview?.spaceWeather;
    if (sw && sw.meta.status === 'live') {
      items.push({
        id: 'solar',
        kind: 'solar',
        categoryLabel: 'Space Weather & Polar Aurora Monitor',
        title: sw.auroraVisible
          ? `Aurora Active · ${sw.stormLevel} Geomagnetic Storm`
          : `Magnetosphere Status · ${sw.stormLevel}`,
        subtitle: `Solar wind ${sw.solarWindSpeedKms ?? '—'} km/s · X-ray flux class ${sw.xrayClass}`,
        primaryMetricLabel: 'Kp Index',
        primaryMetricValue: sw.kpIndex.toFixed(1),
        stats: [
          { label: 'Wind', value: sw.solarWindSpeedKms ? `${sw.solarWindSpeedKms} km/s` : '—' },
          { label: 'Bz IMF', value: sw.imfBzNt !== null ? `${sw.imfBzNt} nT` : '—' },
          { label: 'Flare', value: sw.xrayClass },
        ],
        source: sw.meta.source,
        lat: 68,
        lon: -20,
        distance: 3.35,
        accentColor: sw.auroraVisible ? '#34d399' : '#60a5fa',
        layerBias: 'all',
      });
    }

    // 2c. Closest Near-Earth Asteroid Passing Earth
    const neo = overview?.asteroids?.closest;
    if (neo) {
      items.push({
        id: 'asteroid',
        kind: 'asteroid',
        categoryLabel: neo.hazardous
          ? 'Potentially Hazardous Near-Earth Asteroid'
          : 'Near-Earth Asteroid Flyby',
        title: `Asteroid ${neo.name}`,
        subtitle: `Closest approach ${neo.approachTimeUtc} · ${neo.distanceKm.toLocaleString()} km`,
        primaryMetricLabel: 'Miss Distance',
        primaryMetricValue: `${neo.lunarDistances.toFixed(2)} LD`,
        stats: [
          { label: 'Speed', value: `${neo.velocityKmh.toLocaleString()} km/h` },
          {
            label: 'Size',
            value:
              neo.diameterMinM && neo.diameterMaxM
                ? `${neo.diameterMinM}–${neo.diameterMaxM} m`
                : '—',
          },
          { label: 'Tracked', value: `${overview?.asteroids?.totalToday ?? 0}` },
        ],
        source: overview?.asteroids?.meta.source ?? 'NASA/JPL',
        lat: 15,
        lon: -40,
        distance: 4.35,
        accentColor: neo.hazardous ? '#fb7185' : '#fbbf24',
        layerBias: 'all',
      });
    }

    // 2d. Next Upcoming Rocket Launch
    const launch = overview?.launches?.nextLaunch;
    if (launch) {
      items.push({
        id: `launch-${launch.id}`,
        kind: 'launch',
        categoryLabel: `Next Rocket Launch · ${launch.status}`,
        title: launch.name,
        subtitle: `${launch.provider} · ${launch.locationName}`,
        primaryMetricLabel: 'Launch Window',
        primaryMetricValue: new Date(launch.net).toISOString().slice(11, 16) + ' UTC',
        stats: [
          { label: 'Pad', value: launch.padName },
          { label: 'Date', value: new Date(launch.net).toISOString().slice(0, 10) },
        ],
        source: 'Launch Library 2 (Space Devs)',
        lat: launch.lat,
        lon: launch.lon,
        distance: 2.8,
        accentColor: '#fb923c',
        layerBias: 'all',
      });
    }

    // 3. Strongest Real Earthquake in the past 24h
    const strongestEq = overview?.earthquakes.strongest;
    if (strongestEq) {
      items.push({
        id: `eq-${strongestEq.id}`,
        kind: 'earthquake',
        categoryLabel: 'Peak Seismic Activity (24h)',
        title: strongestEq.place,
        subtitle: strongestEq.tsunami ? 'Tsunami watch issued' : 'Strongest verified event',
        primaryMetricLabel: 'Magnitude',
        primaryMetricValue: `M ${strongestEq.magnitude.toFixed(1)}`,
        stats: [
          { label: 'Depth', value: `${strongestEq.depthKm.toFixed(1)} km` },
          { label: 'Last Updated', value: formatUpdatedUtc(overview?.earthquakes.meta.updatedAt) },
          { label: '24h Total', value: `${eqTotal}` },
        ],
        source: 'USGS Earthquake Hazards Program',
        lat: strongestEq.lat,
        lon: strongestEq.lon,
        distance: 2.85,
        accentColor: '#fb7185',
        layerBias: 'all',
      });
    }

    // 4. Up to 2 Real NASA EONET Natural Events (Cyclones, Volcanoes, Wildfires)
    for (const ev of (overview?.naturalEvents.events ?? []).slice(0, 2)) {
      const cat = ev.category.toLowerCase();
      const accent = cat.includes('volcan')
        ? '#f43f5e'
        : cat.includes('storm')
        ? '#2dd4bf'
        : '#fb923c';
      items.push({
        id: `ev-${ev.id}`,
        kind: 'event',
        categoryLabel: `Active Natural Event · ${ev.category}`,
        title: ev.title,
        subtitle: 'Ongoing observation tracked from orbit',
        primaryMetricLabel: 'Status',
        primaryMetricValue: cat.includes('storm')
          ? 'Active Storm'
          : cat.includes('volcan')
          ? 'Volcanic'
          : 'Active',
        stats: [
          { label: 'Open Events', value: `${evTotal}` },
          { label: 'Last Updated', value: formatUpdatedUtc(overview?.naturalEvents.meta.updatedAt) },
        ],
        source: 'NASA EONET Earth Observatory',
        lat: ev.lat,
        lon: ev.lon,
        distance: 2.95,
        accentColor: accent,
        layerBias: 'all',
      });
    }

    // 5. Real Fastest Live Airborne Flight (with explicit 12-corridor coverage note)
    const fastestFlight = [...(overview?.flights.aircraft ?? [])]
      .filter((a) => a.velocityMs > 120)
      .sort((a, b) => b.velocityMs - a.velocityMs)[0];

    if (fastestFlight) {
      items.push({
        id: `fl-${fastestFlight.icao24}`,
        kind: 'flight',
        categoryLabel: 'Flight Radar · 12 Global Corridors',
        title: `${fastestFlight.callsign} — ${fastestFlight.country}`,
        subtitle: '12 major corridors (250 nm each), not all worldwide flights',
        primaryMetricLabel: 'Ground Speed',
        primaryMetricValue: `${Math.round(fastestFlight.velocityMs * 3.6)} km/h`,
        stats: [
          { label: 'Altitude', value: `${(fastestFlight.altitudeM * 3.28084).toFixed(0)} ft` },
          { label: 'Corridor Count', value: flightTotal.toLocaleString() },
          { label: 'Last Updated', value: formatUpdatedUtc(overview?.flights.meta.updatedAt) },
        ],
        source: overview?.flights.meta.source ?? 'ADSB.lol & adsb.fi',
        lat: fastestFlight.lat,
        lon: fastestFlight.lon,
        distance: 2.85,
        accentColor: '#fbbf24',
        layerBias: 'all',
      });
    }

    // 6. Newest Recent USGS Earthquake (if distinct from strongest)
    const newestEq = overview?.earthquakes.recent?.find(
      (q) => !strongestEq || q.id !== strongestEq.id
    );
    if (newestEq) {
      items.push({
        id: `eq-${newestEq.id}`,
        kind: 'earthquake',
        categoryLabel: 'Latest Recorded Earthquake',
        title: newestEq.place,
        subtitle: 'Most recent verified seismic report',
        primaryMetricLabel: 'Magnitude',
        primaryMetricValue: `M ${newestEq.magnitude.toFixed(1)}`,
        stats: [
          { label: 'Depth', value: `${newestEq.depthKm.toFixed(1)} km` },
          { label: 'Recorded', value: formatRelativeTime(newestEq.time) },
          { label: 'Last Updated', value: formatUpdatedUtc(overview?.earthquakes.meta.updatedAt) },
        ],
        source: 'USGS Earthquake Hazards Program',
        lat: newestEq.lat,
        lon: newestEq.lon,
        distance: 2.9,
        accentColor: '#fb7185',
        layerBias: 'all',
      });
    }

    // 7. Windiest / Extreme Live Open-Meteo Weather Station
    const stations = overview?.weather.stations ?? [];
    if (stations.length > 0) {
      const windiest = [...stations].sort((a, b) => b.windSpeedKmh - a.windSpeedKmh)[0];
      items.push({
        id: `wx-${windiest.id}`,
        kind: 'weather',
        categoryLabel: 'Global Weather Extreme · Highest Wind',
        title: `${windiest.name}, ${windiest.country}`,
        subtitle: windiest.condition,
        primaryMetricLabel: 'Wind Speed',
        primaryMetricValue: `${windiest.windSpeedKmh} km/h`,
        stats: [
          { label: 'Temp', value: `${windiest.temperatureC.toFixed(1)}°C` },
          { label: 'Pressure', value: `${windiest.pressureHpa} hPa` },
          { label: 'Last Updated', value: formatUpdatedUtc(overview?.weather.meta.updatedAt) },
        ],
        source: 'Open-Meteo Global Observations',
        lat: windiest.lat,
        lon: windiest.lon,
        distance: 2.95,
        accentColor: '#34d399',
        layerBias: 'all',
      });
    }

    return items;
  }, [overview, liveIss, liveSatCount]);

  const safeIndex = spotlightIndex % Math.max(1, spotlights.length);
  const activeSpotlight = spotlights[safeIndex];

  // Camera smoothly glides & plays contextual SFX whenever spotlight advances while autoTour is running
  useEffect(() => {
    if (!autoTour || tourPaused || !activeSpotlight) return;
    flyTo(
      activeSpotlight.lat,
      activeSpotlight.lon,
      activeSpotlight.distance,
      Boolean(activeSpotlight.followIss)
    );
    soundEngine.playForKind(activeSpotlight.kind);
  }, [safeIndex, autoTour, tourPaused]); // fire cleanly on chapter advance

  // Automatic 24/7 spotlight progression loop
  useEffect(() => {
    if (!autoTour || tourPaused || spotlights.length <= 1) return;
    let start = performance.now();
    const id = window.setInterval(() => {
      const pct = (performance.now() - start) / SPOTLIGHT_DURATION_MS;
      if (pct >= 1) {
        start = performance.now();
        setSpotlightProgress(0);
        setSpotlightIndex((prev) => (prev + 1) % spotlights.length);
      } else {
        setSpotlightProgress(pct);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [autoTour, tourPaused, spotlights.length]);

  // Pause gently on manual drag/zoom and automatically resume after 18s idle (ideal for 24/7 live!)
  const handleUserInteract = useCallback(() => {
    if (!autoTour) return;
    setTourPaused(true);
    if (idleResumeTimer.current) window.clearTimeout(idleResumeTimer.current);
    idleResumeTimer.current = window.setTimeout(() => {
      setTourPaused(false);
    }, IDLE_RESUME_MS);
  }, [autoTour]);

  useEffect(() => {
    return () => {
      if (idleResumeTimer.current) window.clearTimeout(idleResumeTimer.current);
    };
  }, []);

  const handleSelectFocus = useCallback((filter: ActiveFocusFilter) => {
    soundEngine.playUiClick();
    setFocusFilter(filter);
    setSelectedEntity(null);
    setLayers((prev) => ({
      ...prev,
      flights: filter === 'all' || filter === 'flights',
      satellites: filter === 'all' || filter === 'satellites',
      earthquakes: filter === 'all' || filter === 'earthquakes',
      weather: filter === 'all' || filter === 'weather',
    }));
  }, []);

  const handleToggleLayer = useCallback((key: keyof LayerVisibility) => {
    soundEngine.playUiClick();
    setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleInspect = useCallback(
    (
      entity: SelectedEntity,
      lat: number,
      lon: number,
      distance = 2.7,
      followIss = false
    ) => {
      setSelectedEntity(entity);
      flyTo(lat, lon, distance, followIss);
      soundEngine.playForKind(
        entity.kind,
        entity.kind === 'earthquake' ? entity.data.magnitude : undefined
      );
      handleUserInteract();
    },
    [flyTo, handleUserInteract]
  );

  const handleJumpToSpotlight = useCallback(
    (id: string) => {
      const idx = spotlights.findIndex((s) => s.id === id);
      if (idx >= 0) {
        setSpotlightProgress(0);
        setSpotlightIndex(idx);
        const s = spotlights[idx];
        flyTo(s.lat, s.lon, s.distance, Boolean(s.followIss));
        soundEngine.playForKind(s.kind);
      }
    },
    [spotlights, flyTo]
  );

  // Target-lock beacon on 3D globe follows either user-selected item or active spotlight
  const targetFocus = useMemo<TargetFocusMarker | null>(() => {
    if (selectedEntity) {
      if (selectedEntity.kind === 'earthquake') {
        return { lat: selectedEntity.data.lat, lon: selectedEntity.data.lon, color: '#fb7185' };
      }
      if (selectedEntity.kind === 'flight') {
        return { lat: selectedEntity.data.lat, lon: selectedEntity.data.lon, color: '#fbbf24' };
      }
      if (selectedEntity.kind === 'satellite') {
        return {
          lat: selectedEntity.data.lat,
          lon: selectedEntity.data.lon,
          color: '#38bdf8',
          followIss: selectedEntity.data.noradId === '25544',
        };
      }
      if (selectedEntity.kind === 'weather') {
        return { lat: selectedEntity.data.lat, lon: selectedEntity.data.lon, color: '#34d399' };
      }
      if (selectedEntity.kind === 'launch') {
        return { lat: selectedEntity.data.lat, lon: selectedEntity.data.lon, color: '#fb923c' };
      }
      return { lat: selectedEntity.data.lat, lon: selectedEntity.data.lon, color: '#2dd4bf' };
    }

    if (!activeSpotlight || activeSpotlight.kind === 'global') return null;
    return {
      lat: activeSpotlight.lat,
      lon: activeSpotlight.lon,
      color: activeSpotlight.accentColor,
      followIss: activeSpotlight.followIss,
    };
  }, [selectedEntity, activeSpotlight]);

  // Keyboard shortcuts for creators & streamers
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if (e.code === 'KeyF') {
        toggleFullscreen();
      } else if (e.code === 'KeyH') {
        setCleanUi((prev) => !prev);
      } else if (e.code === 'Space') {
        e.preventDefault();
        setTourPaused((prev) => !prev);
      } else if (e.code === 'ArrowRight') {
        setSpotlightProgress(0);
        setSpotlightIndex((prev) => (prev + 1) % spotlights.length);
      } else if (e.code === 'ArrowLeft') {
        setSpotlightProgress(0);
        setSpotlightIndex((prev) => (prev - 1 + spotlights.length) % spotlights.length);
      } else if (e.code === 'KeyR') {
        setSpotlightProgress(0);
        setSpotlightIndex(0);
        setSelectedEntity(null);
        flyTo(20, -15, 4.18, false);
      } else if (e.code === 'KeyM') {
        soundEngine.toggleEnabled();
      } else if (e.code === 'Escape') {
        if (selectedEntity) setSelectedEntity(null);
        else if (cleanUi) setCleanUi(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cleanUi, flyTo, selectedEntity, spotlights.length, toggleFullscreen]);

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#010205] select-none">
      {/* Full-Viewport Cinematic 3D Earth */}
      <EarthGlobe
        earthquakes={overview?.earthquakes.events ?? []}
        aircraft={overview?.flights.aircraft ?? []}
        satellites={overview?.satellites.satellites ?? []}
        weatherStations={overview?.weather.stations ?? []}
        naturalEvents={overview?.naturalEvents.events ?? []}
        layers={layers}
        focusFilter={focusFilter}
        autoRotate={!tourPaused || !autoTour}
        cinematicMode={autoTour}
        cameraRequest={cameraRequest}
        targetFocus={targetFocus}
        onSelectEntity={(ent) => {
          setSelectedEntity(ent);
          if (ent) handleUserInteract();
        }}
        onUserInteract={handleUserInteract}
        onIssUpdate={setLiveIss}
        onSatCountUpdate={setLiveSatCount}
        kpIndex={overview?.spaceWeather?.kpIndex ?? 0}
        nextLaunch={overview?.launches?.nextLaunch ?? null}
      />

      {/* Subtle cinematic vignette */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-[5]"
        style={{
          background:
            'radial-gradient(circle at 50% 48%, rgba(3,5,10,0) 54%, rgba(3,5,10,0.52) 100%)',
        }}
      />

      {/* Live Breaking Alert Takeover Banner */}
      {activeAlert && !cleanUi && (
        <AlertBanner
          alert={activeAlert}
          onFocus={(al) => {
            if (typeof al.lat === 'number' && typeof al.lon === 'number') {
              flyTo(al.lat, al.lon, al.distance ?? 2.7, false);
            }
          }}
          onDismiss={() => setActiveAlert(null)}
        />
      )}

      {/* Full 24/7 Broadcast Intelligence Interface */}
      {!cleanUi && (
        <>
          <BroadcastHeader
            focusFilter={focusFilter}
            onSelectFocus={handleSelectFocus}
            autoTour={autoTour}
            onToggleAutoTour={() => {
              setAutoTour((prev) => {
                const next = !prev;
                if (next) setTourPaused(false);
                return next;
              });
            }}
            isFullscreen={isFullscreen}
            onToggleFullscreen={toggleFullscreen}
            onHideUi={() => setCleanUi(true)}
            refreshing={refreshing}
            onRefresh={() => fetchAll(true)}
            audioSettings={audioSettings}
            onToggleAudio={() => soundEngine.toggleEnabled()}
            onUpdateAudio={(partial) => soundEngine.updateSettings(partial)}
          />

          <LeftIntelRail
            overview={overview}
            liveSatCount={liveSatCount}
            loading={loading}
            focusFilter={focusFilter}
            onSelectFocus={handleSelectFocus}
            onInspect={handleInspect}
          />

          <RightIntelRail
            overview={overview}
            iss={liveIss}
            activeSpotlightId={activeSpotlight?.id ?? null}
            selected={selectedEntity}
            onClearSelection={() => setSelectedEntity(null)}
            onJumpToSpotlight={handleJumpToSpotlight}
            onInspect={handleInspect}
          />

          {activeSpotlight && (
            <SpotlightBanner
              spotlight={activeSpotlight}
              index={safeIndex}
              total={spotlights.length}
              progress={spotlightProgress}
              paused={!autoTour || tourPaused}
              onTogglePause={() => {
                if (!autoTour) {
                  setAutoTour(true);
                  setTourPaused(false);
                } else {
                  setTourPaused((prev) => !prev);
                }
              }}
              onPrev={() => {
                setSpotlightProgress(0);
                setSpotlightIndex((prev) => (prev - 1 + spotlights.length) % spotlights.length);
              }}
              onNext={() => {
                setSpotlightProgress(0);
                setSpotlightIndex((prev) => (prev + 1) % spotlights.length);
              }}
              layers={layers}
              onToggleLayer={handleToggleLayer}
            />
          )}
        </>
      )}

      {/* Clean UI Restore Control */}
      {cleanUi && (
        <button
          type="button"
          onClick={() => setCleanUi(false)}
          title="Restore interface (H)"
          className="fixed right-6 top-6 z-30 wt-panel flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium text-slate-200 hover:text-white transition-colors cursor-pointer"
        >
          <Eye className="h-3.5 w-3.5" />
          <span>Show UI</span>
        </button>
      )}
    </main>
  );
}
