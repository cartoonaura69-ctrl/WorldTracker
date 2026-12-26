import { AlertTriangle, Crosshair, X } from 'lucide-react';
import type { LiveAlertBanner } from '../types/worldtrack.ts';

interface AlertBannerProps {
  alert: LiveAlertBanner;
  onFocus: (alert: LiveAlertBanner) => void;
  onDismiss: () => void;
}

export default function AlertBanner({ alert, onFocus, onDismiss }: AlertBannerProps) {
  const isEmergency = alert.severity === 'emergency';
  const isWarning = alert.severity === 'warning';

  const borderClass = isEmergency
    ? 'border-rose-400/80 bg-[#1a050a]/92'
    : isWarning
    ? 'border-amber-400/70 bg-[#171004]/92'
    : 'border-sky-400/60 bg-[#05121d]/92';

  const labelClass = isEmergency
    ? 'text-rose-300'
    : isWarning
    ? 'text-amber-300'
    : 'text-sky-300';

  const metricClass = isEmergency
    ? 'text-rose-200'
    : isWarning
    ? 'text-amber-200'
    : 'text-sky-200';

  return (
    <div
      role="alert"
      className="pointer-events-none fixed inset-x-4 top-[66px] z-30 flex justify-center"
    >
      <div
        className={`pointer-events-auto flex w-full max-w-[660px] items-center justify-between gap-3 rounded-xl border px-4 py-2.5 shadow-2xl ${borderClass}`}
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${labelClass}`} />
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em]">
              <span className={labelClass}>
                {isEmergency
                  ? 'Emergency Alert'
                  : isWarning
                  ? 'Live Warning'
                  : 'Telemetry Watch'}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-400 normal-case tracking-normal truncate">
                {alert.source}
              </span>
            </div>
            <div className="mt-0.5 text-sm font-semibold text-white truncate">
              {alert.title}
            </div>
            <div className="text-[11px] text-slate-300 truncate">{alert.subtitle}</div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className={`font-display text-lg font-semibold tabular-nums ${metricClass}`}>
            {alert.metric}
          </span>
          {typeof alert.lat === 'number' && typeof alert.lon === 'number' && (
            <button
              type="button"
              onClick={() => onFocus(alert)}
              title="Focus globe on alert location"
              className="flex h-7 items-center gap-1 rounded-lg bg-white/10 px-2.5 text-[11px] font-medium text-white hover:bg-white/20 transition-colors cursor-pointer"
            >
              <Crosshair className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Focus</span>
            </button>
          )}
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss alert"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
