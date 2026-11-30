import { Bus, CheckCircle2, Flag, MapPin } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Match } from '../lib/matching';
import { buildTimeline, gapHas } from '../lib/timeline';
import GapPill from './GapPill';

interface Props {
  match: Match;
  /** Kalman-smoothed ETA in minutes for a stop, or null when not applicable. */
  etaFor: (stopId: string, remainingKm: number) => number | null;
}

/**
 * "Where is My Train"-style vertical strip: every stop in travel order with the exact
 * remaining km (stop.km - bus.currentKm) and a smoothed ETA, and the bus drawn between stops.
 */
export default function LiveStrip({ match, etaFor }: Props) {
  const { trip, boardIdx, destIdx } = match;
  const isActive = trip.status === 'ACTIVE';
  const stops = trip.stops;
  // index of the first stop the bus has not reached yet
  const nextIdx = isActive ? stops.findIndex((s) => s.km > trip.currentKm) : 0;
  const busAfter = isActive ? (nextIdx === -1 ? stops.length - 1 : nextIdx - 1) : -1;
  const items = useMemo(() => buildTimeline(stops), [stops]);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) => setOpen((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const row = (s: (typeof stops)[number], i: number, minor: boolean) => {
        const remaining = Math.round((s.km - trip.currentKm) * 10) / 10;
        const passed = isActive && i <= busAfter && s.km <= trip.currentKm;
        const isBoard = i === boardIdx;
        const isDest = i === destIdx;
        const eta = isActive && !passed ? etaFor(s.id, s.km - trip.currentKm) : null;
        return (
          <li key={s.id}>
            <div className={`relative flex items-start gap-3 py-2 pl-0 ${passed ? 'opacity-55' : ''}`}>
              <span
                className={`z-10 mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 ${
                  isBoard
                    ? 'border-route bg-route text-white'
                    : isDest
                      ? 'border-signal-dark bg-signal text-ink-900'
                      : passed
                        ? 'border-route bg-route-light text-route'
                        : 'border-ink-300 bg-white text-ink-500'
                }`}
              >
                {passed ? <CheckCircle2 className="h-4 w-4" aria-label="Passed" /> : isDest ? <Flag className="h-4 w-4" /> : <MapPin className="h-4 w-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className={minor ? 'text-sm leading-tight text-ink-500' : 'font-semibold leading-tight'}>{s.name}</span>
                  {isBoard && <span className="chip bg-route text-white">Your stop</span>}
                  {isDest && <span className="chip bg-signal text-ink-900">Destination</span>}
                </div>
                <div className="text-xs text-ink-500">{s.bn}</div>
              </div>
              <div className="text-right text-sm tabular-nums">
                {isActive ? (
                  passed ? (
                    <span className="text-xs text-ink-500">Passed</span>
                  ) : (
                    <>
                      <div className="font-bold" data-testid={`km-${trip.id}-${s.id}`}>
                        {remaining.toFixed(1)} km
                      </div>
                      {eta !== null && <div className="text-xs text-ink-500">{Math.max(0, Math.round(eta))} min</div>}
                    </>
                  )
                ) : (
                  <span className="text-xs text-ink-500">{s.km.toFixed(1)} km from start</span>
                )}
              </div>
            </div>
            {i === busAfter && i < stops.length - 1 && (
              <div className="relative flex items-center gap-3 py-1">
                <span className="bus-pulse z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-signal text-ink-900 ring-4 ring-white">
                  <Bus className="h-4 w-4" aria-hidden />
                </span>
                <span className="text-xs font-semibold text-signal-dark">
                  Bus is here · {Math.round(trip.speedKmh)} km/h
                </span>
              </div>
            )}
          </li>
        );
  };

  return (
    <ol className="relative mt-3" aria-label={`Route of ${trip.plate}`}>
      <div className="strip-line" />
      {items.map((it) => {
        if (it.type === 'stop') return row(it.stop, it.index, false);
        // the bus, the passenger's boarding stop and destination are never hidden
        const locked = gapHas(it, nextIdx, busAfter, boardIdx, destIdx);
        const isOpen = locked || open.has(it.id);
        return (
          <li key={it.id} className="list-none" data-testid={`strip-gap-${it.id}`}>
            <GapPill gap={it} open={isOpen} locked={locked} onToggle={() => toggle(it.id)} />
            {isOpen && <ol>{it.stops.map((m) => row(m.stop, m.index, true))}</ol>}
          </li>
        );
      })}
    </ol>
  );
}
