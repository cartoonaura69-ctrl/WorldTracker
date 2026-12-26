export type FeedStatus = 'live' | 'cached' | 'rate_limited' | 'unavailable';

export interface FeedMeta {
  status: FeedStatus;
  source: string;
  updatedAt: number | null;
  message?: string;
}

export interface EarthquakeEvent {
  id: string;
  magnitude: number;
  place: string;
  lat: number;
  lon: number;
  depthKm: number;
  time: number;
  tsunami: boolean;
  url: string;
}

export interface EarthquakesResponse {
  meta: FeedMeta;
  total: number;
  strongest: EarthquakeEvent | null;
  recent: EarthquakeEvent[];
  events: EarthquakeEvent[];
}

export interface AircraftRecord {
  icao24: string;
  callsign: string;
  country: string;
  aircraftType?: string;
  lat: number;
  lon: number;
  altitudeM: number;
  velocityMs: number;
  headingDeg: number;
  verticalRateMs: number;
  lastContact: number;
}

export interface FlightsResponse {
  meta: FeedMeta;
  totalReported: number;
  displayedCount: number;
  aircraft: AircraftRecord[];
}

export type SatelliteCategory = 'station' | 'weather' | 'science' | 'visual';

export interface SatelliteTle {
  noradId: string;
  name: string;
  line1: string;
  line2: string;
  category: SatelliteCategory;
}

export interface SatelliteLivePosition {
  noradId: string;
  name: string;
  category: SatelliteCategory;
  lat: number;
  lon: number;
  altitudeKm: number;
  velocityKmh: number;
}

export interface SatellitesResponse {
  meta: FeedMeta;
  total: number;
  satellites: SatelliteTle[];
}

export interface WeatherStation {
  id: string;
  name: string;
  country: string;
  lat: number;
  lon: number;
  temperatureC: number;
  humidityPct: number;
  precipitationMm: number;
  cloudCoverPct: number;
  pressureHpa: number;
  windSpeedKmh: number;
  windDirectionDeg: number;
  weatherCode: number;
  condition: string;
  observedAt: string;
}

export interface WeatherResponse {
  meta: FeedMeta;
  stations: WeatherStation[];
}

export interface NaturalEvent {
  id: string;
  title: string;
  category: string;
  lat: number;
  lon: number;
  date: string;
  sourceUrl: string;
}

export interface NaturalEventsResponse {
  meta: FeedMeta;
  total: number;
  events: NaturalEvent[];
}

export interface SpaceWeatherData {
  meta: FeedMeta;
  kpIndex: number;
  stormLevel: string; // G0 Quiet, G1 Minor, ... G5 Extreme
  auroraVisible: boolean;
  solarWindSpeedKms: number | null;
  imfBtNt: number | null;
  imfBzNt: number | null;
  xrayFlux: number | null;
  xrayClass: string; // A/B/C/M/X
  observedAt: string | null;
}

export interface NearEarthAsteroid {
  id: string;
  name: string;
  approachTimeUtc: string;
  distanceKm: number;
  lunarDistances: number;
  velocityKmh: number;
  diameterMinM: number | null;
  diameterMaxM: number | null;
  hazardous: boolean;
  url: string;
}

export interface AsteroidsResponse {
  meta: FeedMeta;
  totalToday: number;
  closest: NearEarthAsteroid | null;
  objects: NearEarthAsteroid[];
}

export interface RocketLaunch {
  id: string;
  name: string;
  provider: string;
  status: string;
  net: string; // ISO UTC launch time
  padName: string;
  locationName: string;
  lat: number;
  lon: number;
  url: string;
}

export interface LaunchesResponse {
  meta: FeedMeta;
  nextLaunch: RocketLaunch | null;
  launches: RocketLaunch[];
}

export interface AstronautRecord {
  id: string;
  name: string;
  agency: string;
  nationality: string;
  craft?: string;
}

export interface CrewInSpaceResponse {
  meta: FeedMeta;
  total: number;
  crew: AstronautRecord[];
}

export interface LiveAlertBanner {
  id: string;
  severity: 'watch' | 'warning' | 'emergency';
  kind: 'earthquake' | 'solar' | 'asteroid' | 'launch' | 'event';
  title: string;
  subtitle: string;
  metric: string;
  source: string;
  timestamp: number;
  lat?: number;
  lon?: number;
  distance?: number;
}

export interface OverviewResponse {
  serverTime: number;
  earthquakes: EarthquakesResponse;
  flights: FlightsResponse;
  satellites: SatellitesResponse;
  weather: WeatherResponse;
  naturalEvents: NaturalEventsResponse;
  maritime: FeedMeta;
  spaceWeather?: SpaceWeatherData;
  asteroids?: AsteroidsResponse;
  launches?: LaunchesResponse;
  crew?: CrewInSpaceResponse;
}

export type LayerKey = 'flights' | 'satellites' | 'earthquakes' | 'weather';

export interface LayerVisibility {
  flights: boolean;
  satellites: boolean;
  earthquakes: boolean;
  weather: boolean;
  clouds: boolean;
  terminator: boolean;
  atmosphere: boolean;
  orbits: boolean;
}

export type ActiveFocusFilter = 'all' | LayerKey;

export type CameraPresetId =
  | 'global'
  | 'americas'
  | 'europe'
  | 'asia_pacific'
  | 'ring_of_fire'
  | 'iss';

export type SelectedEntity =
  | { kind: 'earthquake'; data: EarthquakeEvent }
  | { kind: 'flight'; data: AircraftRecord }
  | { kind: 'satellite'; data: SatelliteLivePosition }
  | { kind: 'weather'; data: WeatherStation }
  | { kind: 'event'; data: NaturalEvent }
  | { kind: 'launch'; data: RocketLaunch };

export interface TargetFocusMarker {
  lat: number;
  lon: number;
  color: string;
  radius?: number;
  label?: string;
  followIss?: boolean;
}

export interface BroadcastSpotlight {
  id: string;
  kind:
    | 'global'
    | 'earthquake'
    | 'satellite'
    | 'flight'
    | 'event'
    | 'weather'
    | 'solar'
    | 'asteroid'
    | 'launch';
  categoryLabel: string;
  title: string;
  subtitle: string;
  primaryMetricLabel: string;
  primaryMetricValue: string;
  stats: Array<{ label: string; value: string }>;
  source: string;
  lat: number;
  lon: number;
  distance: number;
  accentColor: string;
  followIss?: boolean;
  layerBias: ActiveFocusFilter;
}

export interface CinematicChapter {
  id: 'global' | 'satellites' | 'earthquakes' | 'flights' | 'weather';
  title: string;
  subtitle: string;
  metricLabel: string;
  metricValue: string;
  detail: string;
  source: string;
  targetLat?: number;
  targetLon?: number;
  distance?: number;
  followIss?: boolean;
  highlightLayer: ActiveFocusFilter;
}
