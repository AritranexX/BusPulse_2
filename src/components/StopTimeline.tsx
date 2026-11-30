import { Flag, MapPin } from 'lucide-react';
import { useMemo, useState } from 'react';
import { buildTimeline, type TimelineGap, type TimelineStopItem } from '../lib/timeline';
import { isMiddleStopId } from '../lib/roadRoute';
import type { TripStop } from '../lib/types';
import GapPill from './GapPill';

interface Props {
  stops: TripStop[];
  testId?: string;
}

const shown = (km: number) => Math.round(km * 10) / 10;

/**
 * The stops of a route as a timeline with progressive disclosure.
 * Default: only the major stops (origin, regional hubs, the conductor's middle stop, destination) with cumulative km,
 * and between two of them a pill "••• 5 stops • +12.4 km". Clicking the pill shows the minor stops inside that
 * segment inline (smaller nodes, muted text, their own +km).
 */
export default function StopTimeline({ stops, testId = 'resolved-stops' }: Props) {
  const items = useMemo(() => buildTimeline(stops), [stops]);
  const gaps = items.filter((i): i is TimelineGap => i.type === 'gap');
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const allOpen = gaps.length > 0 && gaps.every((g) => open.has(g.id));
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const row = (it: TimelineStopItem, prevShown: boolean) => {
    const s = it.stop;
    const i = it.index;
    const isFirst = i === 0;
    const isLast = i === stops.length - 1;
    const minor = !it.major;
    const seg = isFirst ? 0 : Math.round((shown(s.km) - shown(stops[i - 1].km)) * 10) / 10;
    return (
      <li key={`${s.id}-${i}`} className={`relative flex items-center gap-3 ${minor ? 'py-1' : 'py-1.5'}`} data-testid={`stop-${i}`} data-tier={minor ? 'minor' : 'major'}>
        <span className="z-10 flex h-8 w-8 shrink-0 items-center justify-center">
          {minor ? (
            <span className="h-3 w-3 rounded-full border-2 border-ink-300 bg-white" aria-hidden />
          ) : (
            <span className={`flex h-8 w-8 items-center justify-center rounded-full border-2 ${isFirst ? 'border-route bg-route text-white' : isLast ? 'border-signal-dark bg-signal text-ink-900' : 'border-signal-dark bg-white text-signal-dark'}`}>
              {isLast ? <Flag className="h-4 w-4" aria-hidden /> : <MapPin className="h-4 w-4" aria-hidden />}
            </span>
          )}
        </span>
        <span className="min-w-0 flex-1 text-sm">
          <span className={minor ? 'text-xs text-ink-500' : isFirst || isLast ? 'font-semibold' : 'font-medium'}>{s.name}</span>
          {!minor && !isFirst && !isLast && (
            <span className="chip ml-2 bg-green-100 text-green-800" data-testid="major-badge">
              Major hub
            </span>
          )}
          {isMiddleStopId(s.id) && (
            <span className="chip ml-2 bg-route-light text-route-dark" data-testid="middle-chip">
              Your middle stop
            </span>
          )}
        </span>
        <span className="text-right text-sm tabular-nums">
          <span className={minor ? 'block text-xs text-ink-500' : 'block font-bold'} data-testid={`cum-${i}`}>
            {s.km.toFixed(1)} km
          </span>
          {!isFirst && prevShown && (
            <span className={`block text-xs ${minor ? 'text-ink-300' : 'text-ink-500'}`} data-testid={`seg-${i}`}>
              +{seg.toFixed(1)} km
            </span>
          )}
        </span>
      </li>
    );
  };

  return (
    <div>
      {gaps.length > 0 && (
        <div className="mb-1 flex justify-end">
          <button
            type="button"
            className="text-xs font-semibold text-route underline-offset-2 hover:underline"
            data-testid={`${testId}-toggle-all`}
            onClick={() => setOpen(allOpen ? new Set() : new Set(gaps.map((g) => g.id)))}
          >
            {allOpen ? 'Show major stops only' : `Show all ${stops.length} stops`}
          </button>
        </div>
      )}
      <ol className="relative" data-testid={testId}>
        <div className="strip-line" />
        {items.map((it, k) => {
          if (it.type === 'gap') {
            const isOpen = open.has(it.id);
            return (
              <li key={it.id} className="list-none" data-testid={`${testId}-gap`}>
                <GapPill gap={it} open={isOpen} onToggle={() => toggle(it.id)} />
                {isOpen && (
                  <ol data-testid={`${it.id}-stops`}>
                    {it.stops.map((m) => row(m, true))}
                  </ol>
                )}
              </li>
            );
          }
          // +km under a major stop only when the stop before it is on screen (no gap folded in between, or the gap is open)
          const before = items[k - 1];
          const prevShown = !before || before.type === 'stop' || open.has(before.id);
          return row(it, prevShown);
        })}
      </ol>
    </div>
  );
}
