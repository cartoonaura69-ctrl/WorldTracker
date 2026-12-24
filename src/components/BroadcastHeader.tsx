import {
  EyeOff,
  Maximize2,
  Minimize2,
  Radio,
  RefreshCw,
} from 'lucide-react';
import type { ActiveFocusFilter } from '../types/worldtrack.ts';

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
}: BroadcastHeaderProps) {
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

      {/* Zone 3: Broadcast Controls */}
      <div className="pointer-events-auto flex items-center gap-2 shrink-0">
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
