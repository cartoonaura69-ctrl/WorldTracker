import { useEffect, useRef, useState } from 'react';
import {
  EyeOff,
  Maximize2,
  Minimize2,
  Radio,
  RefreshCw,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ActiveFocusFilter } from '../types/worldtrack.ts';
import { soundEngine, type AudioSettings } from '../audio/soundEngine.ts';

interface BroadcastHeaderProps {
  focusFilter: ActiveFocusFilter;
  onSelectFocus: (filter: ActiveFocusFilter) => void;
  autoTour: boolean;
  onToggleAutoTour: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onHideUi: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  audioSettings: AudioSettings;
  onToggleAudio: () => void;
  onUpdateAudio: (partial: Partial<AudioSettings>) => void;
}

const NAV_ITEMS: Array<{ id: ActiveFocusFilter; label: string }> = [
  { id: 'all', label: 'All Layers' },
  { id: 'flights', label: 'Flights' },
  { id: 'satellites', label: 'Satellites' },
  { id: 'earthquakes', label: 'Earthquakes' },
  { id: 'weather', label: 'Weather' },
];

export default function BroadcastHeader({
  focusFilter,
  onSelectFocus,
  autoTour,
  onToggleAutoTour,
  isFullscreen,
  onToggleFullscreen,
  onHideUi,
  refreshing,
  onRefresh,
  audioSettings,
  onToggleAudio,
  onUpdateAudio,
}: BroadcastHeaderProps) {
  const [mixerOpen, setMixerOpen] = useState(false);
  const mixerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!mixerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (mixerRef.current && !mixerRef.current.contains(e.target as Node)) {
        setMixerOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [mixerOpen]);

  return (
    <header className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-center justify-between gap-6 px-5 py-3.5 lg:px-7">
      {/* Zone 1: Brand Wordmark */}
      <a
        href="#top"
        onClick={(e) => {
          e.preventDefault();
          onSelectFocus('all');
        }}
        className="pointer-events-auto font-display text-xl font-semibold tracking-[0.16em] text-white whitespace-nowrap shrink-0 wt-text-shadow"
      >
        WORLDTRACK
      </a>

      {/* Zone 2: Clean Single-Line Layer Tabs */}
      <nav
        aria-label="Tracking layers"
        className="pointer-events-auto hidden md:flex items-center gap-6 wt-panel-subtle rounded-lg px-4 py-1.5"
      >
        {NAV_ITEMS.map((item) => {
          const active = focusFilter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectFocus(item.id)}
              className={`relative py-1 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active ? 'text-white' : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {item.label}
              {active && (
                <span className="absolute inset-x-0 -bottom-1 h-[2px] bg-sky-400 rounded-full" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Broadcast & Audio Controls */}
      <div className="pointer-events-auto flex items-center gap-2 shrink-0">
        {/* Audio Toggle + Compact Mixer Popover */}
        <div ref={mixerRef} className="relative flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleAudio}
            title={audioSettings.enabled ? 'Mute broadcast audio (M)' : 'Enable real SFX & orbital audio (M)'}
            aria-label={audioSettings.enabled ? 'Mute audio' : 'Enable audio'}
            className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              audioSettings.enabled
                ? 'bg-sky-500/20 border border-sky-400/40 text-sky-300 hover:bg-sky-500/30'
                : 'wt-panel-subtle text-slate-300 hover:text-white'
            }`}
          >
            {audioSettings.enabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => setMixerOpen((prev) => !prev)}
            title="Audio mixer & SFX preview"
            aria-label="Open audio mixer"
            className={`flex h-9 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              mixerOpen
                ? 'bg-white/[0.14] text-white'
                : 'wt-panel-subtle text-slate-300 hover:text-white'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>

          {mixerOpen && (
            <div className="wt-panel absolute right-0 top-11 z-40 w-[256px] rounded-xl p-3.5 text-xs shadow-2xl">
              <div className="flex items-center justify-between pb-2 border-b border-white/10">
                <span className="font-medium text-white">Broadcast Audio</span>
                <button
                  type="button"
                  onClick={onToggleAudio}
                  className={`text-[11px] font-medium cursor-pointer ${
                    audioSettings.enabled ? 'text-sky-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {audioSettings.enabled ? 'ON' : 'MUTED'}
                </button>
              </div>

              <div className="mt-2.5 space-y-2.5">
                <label className="block">
                  <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                    <span>Master Volume</span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {Math.round(audioSettings.masterVolume * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(audioSettings.masterVolume * 100)}
                    onChange={(e) => onUpdateAudio({ masterVolume: Number(e.target.value) / 100 })}
                    className="w-full accent-sky-400 cursor-pointer h-1"
                  />
                </label>

                <label className="block">
                  <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                    <span>Orbital Ambience</span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {Math.round(audioSettings.ambienceLevel * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(audioSettings.ambienceLevel * 100)}
                    onChange={(e) => onUpdateAudio({ ambienceLevel: Number(e.target.value) / 100 })}
                    className="w-full accent-sky-400 cursor-pointer h-1"
                  />
                </label>

                <label className="block">
                  <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                    <span>Telemetry SFX</span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {Math.round(audioSettings.sfxLevel * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(audioSettings.sfxLevel * 100)}
                    onChange={(e) => onUpdateAudio({ sfxLevel: Number(e.target.value) / 100 })}
                    className="w-full accent-sky-400 cursor-pointer h-1"
                  />
                </label>
              </div>

              <div className="mt-3 pt-2.5 border-t border-white/10">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] text-slate-300">Emergency Siren</span>
                  <button
                    type="button"
                    onClick={() => onUpdateAudio({ sirenEnabled: !audioSettings.sirenEnabled })}
                    className={`rounded px-2 py-0.5 text-[10px] font-medium cursor-pointer transition-colors ${
                      audioSettings.sirenEnabled
                        ? 'bg-rose-500/20 text-rose-300 border border-rose-400/40'
                        : 'bg-white/[0.06] text-slate-400'
                    }`}
                  >
                    {audioSettings.sirenEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>
                <div className="text-[10px] text-slate-400 mb-1.5">Test Live SFX</div>
                <div className="grid grid-cols-5 gap-1">
                  <button
                    type="button"
                    onClick={() => soundEngine.playEarthquakeAlert(5.4, true)}
                    className="rounded-md bg-white/[0.06] py-1 text-[10px] text-rose-300 hover:bg-white/[0.14] transition-colors cursor-pointer"
                  >
                    Quake
                  </button>
                  <button
                    type="button"
                    onClick={() => soundEngine.playSatellitePing(true)}
                    className="rounded-md bg-white/[0.06] py-1 text-[10px] text-sky-300 hover:bg-white/[0.14] transition-colors cursor-pointer"
                  >
                    ISS
                  </button>
                  <button
                    type="button"
                    onClick={() => soundEngine.playFlightPing(true)}
                    className="rounded-md bg-white/[0.06] py-1 text-[10px] text-amber-300 hover:bg-white/[0.14] transition-colors cursor-pointer"
                  >
                    Radar
                  </button>
                  <button
                    type="button"
                    onClick={() => soundEngine.playStormAlert(true)}
                    className="rounded-md bg-white/[0.06] py-1 text-[10px] text-teal-300 hover:bg-white/[0.14] transition-colors cursor-pointer"
                  >
                    Storm
                  </button>
                  <button
                    type="button"
                    onClick={() => soundEngine.playEmergencySiren('warning', true)}
                    className="rounded-md bg-rose-500/20 py-1 text-[10px] text-rose-200 hover:bg-rose-500/35 transition-colors cursor-pointer"
                  >
                    Siren
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          title="Refresh live data"
          aria-label="Refresh live data"
          className="wt-panel-subtle flex h-9 w-9 items-center justify-center rounded-lg text-slate-300 hover:text-white transition-colors disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          onClick={onHideUi}
          title="Clean UI (H)"
          aria-label="Hide interface"
          className="wt-panel-subtle flex h-9 w-9 items-center justify-center rounded-lg text-slate-300 hover:text-white transition-colors cursor-pointer"
        >
          <EyeOff className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onToggleFullscreen}
          title={isFullscreen ? 'Exit fullscreen (F)' : 'Enter fullscreen (F)'}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          className="wt-panel-subtle flex h-9 w-9 items-center justify-center rounded-lg text-slate-300 hover:text-white transition-colors cursor-pointer"
        >
          {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={onToggleAutoTour}
          className={`flex h-9 items-center gap-2 rounded-lg px-3.5 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            autoTour
              ? 'bg-sky-500 text-slate-950 hover:bg-sky-400'
              : 'wt-panel text-slate-200 hover:text-white'
          }`}
        >
          <Radio className="h-4 w-4" />
          <span>{autoTour ? 'Auto Live ON' : 'Auto Live OFF'}</span>
        </button>
      </div>
    </header>
  );
}
