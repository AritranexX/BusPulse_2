import { Bus, CheckCircle2, Flag, MapPin } from 'lucide-react';
import { useMemo, useState } from 'react';
import { remainingKm } from '../lib/tripEngine';
import { buildTimeline, gapHas } from '../lib/timeline';
import GapPill from './GapPill';
import type { TripStop } from '../lib/types';

export function formatDistance(km: number): string {
  return km < 1 ? `${Math.max(0, Math.round((km * 1000) / 10) * 10)} m` : `${km.toFixed(1)} km`;
}

interface Props {
  stops: TripStop[];
  /** Road km the bus has covered from the start (progress along the route). */
  currentKm: number;
  speedKmh: number;
}

/**
 * Conductor timeline: every place on the road in order. A place turns "Passed" the moment the bus crosses into it,
 * the next one is "Approaching", and each place shows the ROAD distance still to go (its position on the road minus
 * the bus's progress along the road). Pure maths, no Google calls, no radius.
 */
export default function ConductorTimeline({ stops, currentKm, speedKmh }: Props) {
  const nextIdx = stops.findIndex((s) => s.status !== 'reached');
  const lastReached = nextIdx === -1 ? stops.length - 1 : nextIdx - 1;
  const items = useMemo(() => buildTimeline(stops), [stops]);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) => setOpen((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const row = (s: (typeof stops)[number], i: number, minor: boolean) => {
          const reached = s.status === 'reached';
          const isNext = i === nextIdx;
          const isLast = i === stops.length - 1;
          return (
            <li key={s.id} data-testid={`tl-${i}`} data-state={reached ? 'reached' : isNext ? 'next' : 'upcoming'}>
              <div className={`relative flex items-center gap-3 rounded-xl py-2 pr-2 ${isNext ? 'bg-signal-light' : ''} ${reached ? 'opacity-60' : ''}`}>
                <span
                  className={`z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 ${
                    reached ? 'border-route bg-route-light text-route' : isNext ? 'border-signal-dark bg-signal text-ink-900' : 'border-ink-300 bg-white text-ink-500'
                  }`}
                >
                  {reached ? <CheckCircle2 className="h-4 w-4" aria-label="Passed" /> : isLast ? <Flag className="h-4 w-4" /> : <MapPin className="h-4 w-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className={minor ? 'text-sm leading-tight text-ink-500' : 'font-semibold leading-tight'}>{s.name}</div>
                  {isNext && <div className="text-xs font-semibold text-signal-dark">Approaching · {formatDistance(remainingKm(s, currentKm))} to go</div>}
                </div>
                <div className="text-right text-sm tabular-nums" data-testid={`tl-dist-${i}`}>
                  {reached ? (
                    <span className="text-xs text-ink-500">{isLast ? 'Arrived' : 'Passed'}</span>
                  ) : (
                    <span className="font-bold">{formatDistance(remainingKm(s, currentKm))}</span>
                  )}
                </div>
              </div>
              {i === lastReached && !isLast && (
                <div className="relative flex items-center gap-3 py-1">
                  <span className="bus-pulse z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-signal text-ink-900 ring-4 ring-white">
                    <Bus className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="text-xs font-semibold text-signal-dark">Bus is here</span>
                </div>
              )}
            </li>
          );
  };
  return (
    <div data-testid="timeline">
      <div className="mb-2 flex items-baseline justify-between rounded-xl bg-route px-4 py-3 text-white">
        <span className="text-xs font-semibold uppercase tracking-wider text-route-light">Live bus speed</span>
        <span className="text-3xl font-bold tabular-nums" data-testid="live-speed">
          {Math.round(speedKmh)} <span className="text-sm font-semibold">km/h</span>
        </span>
      </div>
      <ol className="relative">
        <div className="strip-line" />
        {items.map((it) => {
          if (it.type === 'stop') return row(it.stop, it.index, false);
          const locked = gapHas(it, nextIdx, lastReached);
          const isOpen = locked || open.has(it.id);
          return (
            <li key={it.id} className="list-none" data-testid={`tl-gap-${it.id}`}>
              <GapPill gap={it} open={isOpen} locked={locked} onToggle={() => toggle(it.id)} />
              {isOpen && <ol>{it.stops.map((m) => row(m.stop, m.index, true))}</ol>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
