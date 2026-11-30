import { ChevronDown } from 'lucide-react';
import type { TimelineGap } from '../lib/timeline';

interface Props {
  gap: TimelineGap;
  open: boolean;
  onToggle: () => void;
  testId?: string;
  /** The gap holds the bus / the passenger's stops, so it stays open. */
  locked?: boolean;
}

/** The pill sitting on the timeline line between two major stops: "••• 5 stops • +12.4 km". Click to show / hide the stops. */
export default function GapPill({ gap, open, onToggle, testId = `gap-${gap.id}`, locked = false }: Props) {
  const label = `${gap.count} ${gap.count === 1 ? 'stop' : 'stops'}`;
  return (
    <div className="relative flex items-center py-1.5" data-testid={`${testId}-row`}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        disabled={locked}
        title={locked ? 'Stays open: the bus or your stop is in this part' : undefined}
        aria-label={`${open ? 'Hide' : 'Show'} ${label} (+${gap.segmentKm.toFixed(1)} km)`}
        data-testid={testId}
        className="z-10 ml-0 inline-flex items-center gap-1.5 rounded-full border border-ink-300 bg-white px-3 py-1 text-xs font-semibold text-ink-700 shadow-sm hover:bg-ink-50 disabled:cursor-default disabled:hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-route"
      >
        <span aria-hidden>•••</span>
        <span>{label}</span>
        <span aria-hidden>•</span>
        <span className="tabular-nums">+{gap.segmentKm.toFixed(1)} km</span>
        <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
    </div>
  );
}
