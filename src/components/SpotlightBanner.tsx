import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  Orbit,
  Pause,
  Play,
  SunMoon,
} from 'lucide-react';
import type { BroadcastSpotlight, LayerVisibility } from '../types/worldtrack.ts';
import { formatCoord } from '../scene/geo.ts';

interface SpotlightBannerProps {
  spotlight: BroadcastSpotlight;
  index: number;
  total: number;
  progress: number;
  paused: boolean;
  onTogglePause: () => void;
  onPrev: () => void;
  onNext: () => void;
  layers: LayerVisibility;
  onToggleLayer: (key: keyof LayerVisibility) => void;
}

export default function SpotlightBanner({
  spotlight,
  index,
  total,
  progress,
  paused,
  onTogglePause,
  onPrev,
  onNext,
  layers,
  onToggleLayer,
}: SpotlightBannerProps) {
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-3.5 z-20 flex justify-center lg:inset-x-5">
      <div className="pointer-events-auto wt-panel relative flex w-full max-w-[1360px] flex-col md:flex-row md:items-center justify-between gap-3 rounded-xl px-5 py-3 overflow-hidden">
        {/* Left: Live Story Headline & Verified Details */}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]">
            <span
              className="font-medium tracking-wide"
              style={{ color: spotlight.accentColor }}
            >
              {spotlight.categoryLabel}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-slate-400 tabular-nums">
              Spotlight {index + 1}/{total}
            </span>
            <span className="text-slate-600 hidden sm:inline" aria-hidden="true">·</span>
            <span className="font-mono text-slate-400 tabular-nums hidden sm:inline">
              {formatCoord(spotlight.lat, spotlight.lon)}
            </span>
          </div>

          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h2 className="font-display text-lg lg:text-xl font-semibold tracking-tight text-white truncate max-w-xl">
              {spotlight.title}
            </h2>
            <span className="text-xs text-slate-300 truncate hidden xl:inline">
              {spotlight.subtitle}
            </span>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[11px] text-slate-400">
            {spotlight.stats.map((s) => (
              <span key={s.label} className="whitespace-nowrap">
                <span className="text-slate-500">{s.label}: </span>
                <span className="font-mono text-slate-200 tabular-nums">{s.value}</span>
              </span>
            ))}
            <span className="hidden md:inline text-slate-600" aria-hidden="true">·</span>
            <span className="hidden md:inline text-slate-400 truncate">{spotlight.source}</span>
          </div>
        </div>

        {/* Right: Hero Big Metric + Compact Broadcast Controls */}
        <div className="flex items-center justify-between md:justify-end gap-4 shrink-0">
          <div className="text-left md:text-right">
            <div className="text-[10px] font-medium text-slate-400 whitespace-nowrap">
              {spotlight.primaryMetricLabel}
            </div>
            <div
              className="font-display text-2xl lg:text-[28px] font-semibold tracking-tight tabular-nums leading-none"
              style={{ color: spotlight.accentColor }}
            >
              {spotlight.primaryMetricValue}
            </div>
          </div>

          <div className="h-8 w-px bg-white/10 hidden sm:block" />

          {/* Visual toggles */}
          <div className="hidden xl:flex items-center gap-1">
            <button
              type="button"
              onClick={() => onToggleLayer('terminator')}
              title="Toggle Day/Night lighting"
              aria-label="Toggle Day/Night lighting"
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                layers.terminator
                  ? 'bg-white/[0.12] text-white'
                  : 'text-slate-400 hover:bg-white/[0.06]'
              }`}
            >
              <SunMoon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onToggleLayer('clouds')}
              title="Toggle Cloud layer"
              aria-label="Toggle Cloud layer"
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                layers.clouds
                  ? 'bg-white/[0.12] text-white'
                  : 'text-slate-400 hover:bg-white/[0.06]'
              }`}
            >
              <Cloud className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onToggleLayer('orbits')}
              title="Toggle Satellite Orbits"
              aria-label="Toggle Satellite Orbits"
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors cursor-pointer ${
                layers.orbits
                  ? 'bg-white/[0.12] text-white'
                  : 'text-slate-400 hover:bg-white/[0.06]'
              }`}
            >
              <Orbit className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Tour Step Controls */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onPrev}
              aria-label="Previous spotlight"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/[0.06] text-slate-200 hover:bg-white/[0.14] hover:text-white transition-colors cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onTogglePause}
              aria-label={paused ? 'Resume auto tour' : 'Pause auto tour'}
              title="Pause/Resume (Space)"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/[0.08] text-white hover:bg-white/[0.16] transition-colors cursor-pointer"
            >
              {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={onNext}
              aria-label="Next spotlight"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/[0.06] text-slate-200 hover:bg-white/[0.14] hover:text-white transition-colors cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Hairline Auto-Advance Progress Line */}
        <div className="absolute inset-x-0 bottom-0 h-[2px] bg-white/8">
          <div
            className="h-full transition-[width] duration-150 ease-linear"
            style={{
              width: `${Math.min(100, Math.max(0, progress * 100))}%`,
              backgroundColor: spotlight.accentColor,
            }}
          />
        </div>
      </div>
    </div>
  );
}
