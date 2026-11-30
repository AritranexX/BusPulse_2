import { describe, expect, it } from 'vitest';
import { applyTiers, classifyTiers, poiPoints, scaleScore } from './stopScore';
import type { TripStop } from './types';

const poi = (types: string[], userRatingCount = 0) => ({ types, userRatingCount });

describe('scaleScore: how big a stop is, from what is within 800 m', () => {
  it('+15 when Google calls it a locality, nothing otherwise', () => {
    expect(scaleScore('locality', [])).toBe(15);
    expect(scaleScore('sublocality_level_1', [])).toBe(0);
    expect(scaleScore(null, [])).toBe(0);
  });
  it('+20 bus/train station, +10 police/hospital, +5 bank/post office, +2 anything else', () => {
    expect(poiPoints(poi(['bus_station']))).toBe(20);
    expect(poiPoints(poi(['train_station']))).toBe(20);
    expect(poiPoints(poi(['police']))).toBe(10);
    expect(poiPoints(poi(['hospital']))).toBe(10);
    expect(poiPoints(poi(['bank']))).toBe(5);
    expect(poiPoints(poi(['post_office']))).toBe(5);
    expect(poiPoints(poi(['supermarket']))).toBe(2);
    expect(poiPoints(poi(['school']))).toBe(2);
    expect(poiPoints(poi(['transit_station']))).toBe(2);
  });
  it('a place with several kinds counts once, as its biggest kind', () => {
    expect(poiPoints(poi(['transit_station', 'bus_station']))).toBe(20);
    expect(poiPoints(poi(['bank', 'hospital']))).toBe(10);
  });
  it('+min(ratings / 10, 15) per place', () => {
    expect(poiPoints(poi(['bank'], 40))).toBe(5 + 4);
    expect(poiPoints(poi(['bank'], 5000))).toBe(5 + 15);
    expect(poiPoints(poi(['bank'], -3))).toBe(5);
  });
  it('adds up: locality + stations + services', () => {
    expect(scaleScore('locality', [poi(['bus_station'], 200), poi(['police'], 20), poi(['bank'], 0)])).toBe(15 + (20 + 15) + (10 + 2) + 5);
  });
});

describe('classifyTiers: only a few real hubs are major', () => {
  const stop = (km: number, score: number, fixed = false, end = false) => ({ km, score, fixed, end });
  const ends = (mid: number[] = [], last = 100) => [stop(0, 0, true, true), ...mid.map((km) => stop(km, 0, true)), stop(last, 0, true, true)];

  it('fixed stops (origin, destination, middle) are always major; the rest default to minor', () => {
    expect(classifyTiers([stop(0, 0, true, true), stop(5, 0), stop(10, 0, true)])).toEqual(['major', 'minor', 'major']);
  });
  it('a score below 40 is never major, even the best one on the route', () => {
    expect(classifyTiers([...ends().slice(0, 1), stop(10, 39), stop(20, 12), ...ends().slice(1)])).toEqual(['major', 'minor', 'minor', 'major']);
  });
  it('a score of 40 or more is major', () => {
    expect(classifyTiers([...ends().slice(0, 1), stop(10, 40), ...ends().slice(1)])).toEqual(['major', 'major', 'major']);
  });
  it('at most 3 major hubs in between: only the 3 highest scores, the rest are demoted', () => {
    const t = classifyTiers([stop(0, 0, true, true), stop(10, 50), stop(20, 90), stop(30, 60), stop(40, 70), stop(50, 45), stop(100, 0, true, true)]);
    expect(t.filter((x) => x === 'major')).toHaveLength(2 + 3);
    expect(t[2]).toBe('major'); // 90
    expect(t[4]).toBe('major'); // 70
    expect(t[3]).toBe('major'); // 60
    expect(t[1]).toBe('minor'); // 50
    expect(t[5]).toBe('minor'); // 45
  });
  it('the conductor\'s middle stop counts as one of the 3', () => {
    const t = classifyTiers([stop(0, 0, true, true), stop(10, 0, true), stop(20, 90), stop(30, 80), stop(40, 70), stop(100, 0, true, true)]);
    expect(t).toEqual(['major', 'major', 'major', 'major', 'minor', 'major']);
  });
  it('two hubs less than 5 km apart: only the higher score stays major', () => {
    expect(classifyTiers([stop(0, 0, true, true), stop(10, 45), stop(14.9, 60), stop(100, 0, true, true)])).toEqual(['major', 'minor', 'major', 'major']);
  });
  it('exactly 5 km apart is allowed', () => {
    expect(classifyTiers([stop(0, 0, true, true), stop(10, 45), stop(15, 60), stop(100, 0, true, true)])).toEqual(['major', 'major', 'major', 'major']);
  });
  it('a hub within 5 km of the origin, the destination or the middle stop stays minor (they cannot be demoted)', () => {
    const t = classifyTiers([stop(0, 0, true, true), stop(4.5, 95), stop(30, 0, true), stop(34, 95), stop(60, 0, true, true), stop(57, 95)]);
    expect(t[1]).toBe('minor');
    expect(t[3]).toBe('minor');
    expect(t[5]).toBe('minor');
  });
  it('a demoted hub does not take a slot: the next best far-away hub can still be major', () => {
    const t = classifyTiers([stop(0, 0, true, true), stop(10, 90), stop(12, 85), stop(30, 60), stop(50, 50), stop(60, 41), stop(100, 0, true, true)]);
    expect(t.slice(1, 6)).toEqual(['major', 'minor', 'major', 'major', 'minor']);
  });
  it('a stop that is not eligible (a bare neighborhood) is never major, and does not take a slot', () => {
    const t = classifyTiers([
      { km: 0, score: 0, fixed: true, end: true },
      { km: 10, score: 95, fixed: false, eligible: false },
      { km: 20, score: 60, fixed: false, eligible: true },
      { km: 100, score: 0, fixed: true, end: true },
    ]);
    expect(t).toEqual(['major', 'minor', 'major', 'major']);
  });
  it('applyTiers asks canBeMajor for every stop', () => {
    const mk = (id: string, km: number, scaleScore?: number): TripStop => ({ id, name: id, bn: id, lat: 0, lon: 0, km, scaleScore });
    const out = applyTiers([mk('a', 0), mk('n', 20, 90), mk('t', 40, 50), mk('z', 90)], () => false, (s) => s.id !== 'n');
    expect(out.map((s) => s.tier)).toEqual(['major', 'minor', 'major', 'major']);
  });
  it('applyTiers sets tier on each stop; first, last and the middle stop are major even when scored 0', () => {
    const mk = (id: string, km: number, scaleScore?: number): TripStop => ({ id, name: id, bn: id, lat: 0, lon: 0, km, scaleScore });
    const out = applyTiers([mk('a', 0), mk('m-x', 5, 0), mk('v', 20, 10), mk('b', 30, 45), mk('c', 60)], (s) => s.id.startsWith('m-'));
    expect(out.map((s) => s.tier)).toEqual(['major', 'major', 'minor', 'major', 'major']);
  });
});
