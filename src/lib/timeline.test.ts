import { describe, expect, it } from 'vitest';
import { buildTimeline, gapHas } from './timeline';
import type { TripStop } from './types';

const mk = (id: string, km: number, tier?: 'major' | 'minor'): TripStop => ({ id, name: id, bn: id, lat: 0, lon: 0, km, tier });

describe('buildTimeline: major stops always, minor runs folded into gaps', () => {
  const stops = [mk('A', 0, 'major'), mk('a1', 2, 'minor'), mk('a2', 4.5, 'minor'), mk('H', 8, 'major'), mk('b1', 9, 'minor'), mk('Z', 15.25, 'major')];
  const items = buildTimeline(stops);

  it('gap objects carry the count, the stops and the km between the two major stops', () => {
    expect(items.map((i) => i.type)).toEqual(['stop', 'gap', 'stop', 'gap', 'stop']);
    const g1 = items[1];
    expect(g1).toMatchObject({ type: 'gap', count: 2, segmentKm: 8 });
    if (g1.type !== 'gap') throw new Error('gap');
    expect(g1.stops.map((s) => [s.stop.id, s.index, s.stepKm])).toEqual([['a1', 1, 2], ['a2', 2, 2.5]]);
    expect(items[3]).toMatchObject({ type: 'gap', count: 1, segmentKm: 7.25 });
  });
  it('step km of a major stop is from the previous stop in the full list', () => {
    expect(items[2]).toMatchObject({ type: 'stop', index: 3, stepKm: 3.5 });
  });
  it('consecutive major stops have no gap between them', () => {
    expect(buildTimeline([mk('A', 0, 'major'), mk('B', 3, 'major'), mk('C', 9, 'major')]).map((i) => i.type)).toEqual(['stop', 'stop', 'stop']);
  });
  it('the first and last stop are shown even if tagged minor; a trip without tiers shows every stop (older trips)', () => {
    expect(buildTimeline([mk('A', 0, 'minor'), mk('b', 1, 'minor'), mk('C', 2, 'minor')]).map((i) => i.type)).toEqual(['stop', 'gap', 'stop']);
    expect(buildTimeline([mk('A', 0), mk('b', 1), mk('C', 2)]).map((i) => i.type)).toEqual(['stop', 'stop', 'stop']);
  });
  it('gapHas finds a stop index inside a gap', () => {
    const g = items[1];
    if (g.type !== 'gap') throw new Error('gap');
    expect(gapHas(g, 2)).toBe(true);
    expect(gapHas(g, 3, 5)).toBe(false);
  });
});
