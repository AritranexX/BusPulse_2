import type { TripStop } from './types';

/**
 * Progressive disclosure for a long list of stops: the major stops are always shown, and every run of minor stops
 * between two major stops is folded into ONE collapsible gap.
 */

export interface TimelineStopItem {
  type: 'stop';
  stop: TripStop;
  /** Position in the full stop list (stable, used for test ids and state). */
  index: number;
  /** Road km from the previous stop in the FULL list. */
  stepKm: number;
  major: boolean;
}

export interface TimelineGap {
  type: 'gap';
  /** Stable id of the gap (the id of its first stop). */
  id: string;
  count: number;
  stops: TimelineStopItem[];
  /** Road km between the major stop before the gap and the one after it. */
  segmentKm: number;
}

export type TimelineItem = TimelineStopItem | TimelineGap;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** A stop is major when it is the first or last stop, or its tier is not 'minor' (older trips have no tier: all major). */
export const isMajorStop = (s: TripStop, index: number, count: number) => index === 0 || index === count - 1 || s.tier !== 'minor';

export function buildTimeline(stops: TripStop[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let pending: TimelineStopItem[] = [];
  let lastMajorKm = 0;
  stops.forEach((stop, index) => {
    const item: TimelineStopItem = {
      type: 'stop',
      stop,
      index,
      stepKm: index === 0 ? 0 : r2(stop.km - stops[index - 1].km),
      major: isMajorStop(stop, index, stops.length),
    };
    if (!item.major) {
      pending.push(item);
      return;
    }
    if (pending.length) {
      items.push({ type: 'gap', id: `gap-${pending[0].stop.id}`, count: pending.length, stops: pending, segmentKm: r2(stop.km - lastMajorKm) });
      pending = [];
    }
    items.push(item);
    lastMajorKm = stop.km;
  });
  return items;
}

export const gapHas = (gap: TimelineGap, ...indexes: number[]) => gap.stops.some((x) => indexes.includes(x.index));
