import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CBE, DINHATA, fakePlace, installFakeGoogle, ROUTE_CUM_FOR_TESTS, ROUTE_POINTS, type FakeGoogle } from '../test/fakeGoogle';
import { findCityStops, planRoadRoute, type PlaceEnd } from './roadRoute';
import { CITY_STOP_SETS, cityStopsFor, nearestOnPath } from './cityStops';
import { resetGoogleFallbacks } from './google';

let fake: FakeGoogle;
beforeEach(() => {
  fake = installFakeGoogle();
  resetGoogleFallbacks();
  vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
});
afterEach(() => {
  fake.remove();
  vi.unstubAllEnvs();
});

const START: PlaceEnd = { placeId: 'pid-cbe', name: 'Cooch Behar Bus Stand', ...CBE };
const END: PlaceEnd = { placeId: 'pid-dh', name: 'Dinhata Bus Stand', ...DINHATA };
const MIDDLE = fakePlace('ghughumari');

/** A point ON the fake road, `m` road metres from Cooch Behar. */
const onRoad = (m: number) => {
  const i = Math.max(1, ROUTE_CUM_FOR_TESTS.findIndex((c) => c >= m));
  return { lat: ROUTE_POINTS[i].lat, lon: ROUTE_POINTS[i].lon };
};

describe('the built-in stop lists', () => {
  it('hold names only, for the three cities', () => {
    expect(CITY_STOP_SETS.map((s) => s.city)).toEqual(['Cooch Behar', 'Alipurduar', 'Mathabhanga']);
    expect(CITY_STOP_SETS.map((s) => s.stops.length)).toEqual([10, 7, 5]);
    const all = CITY_STOP_SETS.flatMap((s) => s.stops).join(' ');
    expect(all).not.toMatch(/https?:|www\.|google\.com|\[|\]|\(/); // no links, no descriptions
  });

  it('the start decides: the town named at the start first, then the start place name', () => {
    expect(cityStopsFor({ name: 'Cooch Behar Bus Stand' })?.city).toBe('Cooch Behar');
    expect(cityStopsFor({ name: 'Koch Bihar NBSTC' })?.city).toBe('Cooch Behar');
    expect(cityStopsFor({ name: 'Alipurduar Junction' })?.city).toBe('Alipurduar');
    expect(cityStopsFor({ name: 'Mathabanga Bus Stand' })?.city).toBe('Mathabhanga');
    // a stand named after another city, but standing in Mathabhanga
    expect(cityStopsFor({ name: 'Cooch Behar & Dinhata Route Bus Stop' }, 'Mathabhanga')?.city).toBe('Mathabhanga');
    expect(cityStopsFor({ name: 'Dinhata Bus Stand' }, 'Dinhata')).toBeNull();
    expect(cityStopsFor({ name: 'Siliguri Junction' })).toBeNull();
  });
});

describe('nearestOnPath', () => {
  it('gives the road metres of the closest point and the distance from the road', () => {
    const p = onRoad(3000);
    const hit = nearestOnPath(ROUTE_POINTS, ROUTE_CUM_FOR_TESTS, p)!;
    expect(Math.abs(hit.m - 3000)).toBeLessThan(250);
    expect(hit.offM).toBeLessThan(5);
    expect(nearestOnPath(ROUTE_POINTS, ROUTE_CUM_FOR_TESTS, { lat: p.lat + 0.05, lon: p.lon })!.offM).toBeGreaterThan(500);
  });
});

describe('a route that starts in Cooch Behar', () => {
  const place = () => {
    fake.textPlaces = {
      'NBSTC Bus Terminus': onRoad(700),
      'Cooch Behar Mini Bus Stand': onRoad(1500),
      'Kachari More': onRoad(2200),
      'Chakir More': onRoad(4000),
      'Station Chowpathi': { lat: CBE.lat + 0.05, lon: CBE.lon - 0.05 }, // in town, but not on this bus's road
    };
  };

  it('carries the built-in stops that lie on its road, in road order, with km, as ordinary stops', async () => {
    place();
    const plan = await planRoadRoute(START, END, MIDDLE);
    const names = plan.stops.map((s) => s.name);
    for (const n of ['NBSTC Bus Terminus', 'Cooch Behar Mini Bus Stand', 'Kachari More', 'Chakir More']) expect(names).toContain(n);
    expect(names).not.toContain('Station Chowpathi'); // not on the road
    const kms = plan.stops.map((s) => s.km);
    expect(kms).toEqual([...kms].sort((a, b) => a - b));
    expect(new Set(kms).size).toBe(kms.length);
    const nb = plan.stops.find((s) => s.name === 'NBSTC Bus Terminus')!;
    expect(nb.km).toBeGreaterThan(0.4);
    expect(nb.km).toBeLessThan(1.1);
    expect(nb.tier).toMatch(/major|minor/);
    expect(nb.stepKm).toBeGreaterThan(0);
    expect(plan.stops[0].km).toBe(0);
    expect(plan.stops[plan.stops.length - 1].km).toBe(plan.totalKm);
    expect(plan.cityStops).toEqual({ city: 'Cooch Behar', stops: ['NBSTC Bus Terminus', 'Cooch Behar Mini Bus Stand', 'Kachari More', 'Chakir More'] });
    expect(plan.warnings.join(' ')).toMatch(/Station Chowpathi/); // said in plain words, not silently dropped
  });

  it('looks the stops up by name only, near the start city', async () => {
    place();
    await planRoadRoute(START, END, MIDDLE);
    expect(fake.textQueries).toContain('Kachari More, Cooch Behar, West Bengal');
    expect(fake.textQueries.every((q) => !/https?:/.test(q))).toBe(true);
    expect(fake.textQueries.length).toBe(10);
  });

  it('keeps the middle stop and the other places Google finds, exactly as before', async () => {
    place();
    const plan = await planRoadRoute(START, END, MIDDLE);
    const names = plan.stops.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['Ghughumari', 'Dhaluabari', 'Dewanhat']));
    expect(plan.middle.name).toBe('Ghughumari');
    expect(plan.stops.find((s) => s.id.startsWith('m-'))?.tier).toBe('major');
  });

  it('a built-in stop that Google also discovered by itself is listed once', async () => {
    fake.textPlaces = { 'Dhaluabari': onRoad(7000) };
    fake.textPlaces['Kachari More'] = onRoad(2200);
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.stops.filter((s) => s.name === 'Kachari More')).toHaveLength(1);
    expect(plan.stops.filter((s) => s.name === 'Dhaluabari')).toHaveLength(1);
  });

  it('never repeats the start place or the last stop, and ignores matches far from the city', async () => {
    fake.textPlaces = { 'NBSTC Bus Terminus': { lat: CBE.lat, lon: CBE.lon }, 'Kachari More': { lat: 22.5, lon: 88.3 }, 'Chakir More': onRoad(4000) };
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.stops.filter((s) => s.name === 'NBSTC Bus Terminus')).toHaveLength(0);
    expect(plan.stops.some((s) => s.name === 'Kachari More')).toBe(false);
    expect(plan.stops.some((s) => s.name === 'Chakir More')).toBe(true);
  });

  it('the stops are saved on the trip route: coordinates on the map are the real places', async () => {
    place();
    const plan = await planRoadRoute(START, END, MIDDLE);
    const k = plan.stops.find((s) => s.name === 'Kachari More')!;
    expect(k.lat).toBeCloseTo(fake.textPlaces['Kachari More'].lat, 3);
    expect(k.lon).toBeCloseTo(fake.textPlaces['Kachari More'].lon, 3);
  });

  it('if Places refuses the lookup, the route still builds and says why', async () => {
    fake.fail.text = 'PERMISSION_DENIED';
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.cityStops).toEqual({ city: 'Cooch Behar', stops: [] });
    expect(plan.stops.length).toBeGreaterThan(3);
    expect(plan.warnings.join(' ')).toMatch(/Could not look up 10 of the Cooch Behar stops/);
  });
});

describe('routes that do not start in one of the cities', () => {
  it('get no built-in stops and make no name lookups', async () => {
    fake.textPlaces = { 'Kachari More': onRoad(2200) };
    const plan = await planRoadRoute({ placeId: 'pid-dh', name: 'Dinhata Bus Stand', ...DINHATA }, START, fakePlace('ghughumari'));
    expect(plan.cityStops).toBeNull();
    expect(fake.textQueries).toEqual([]);
  });
});

describe('findCityStops', () => {
  const path = { points: ROUTE_POINTS, cumM: ROUTE_CUM_FOR_TESTS, totalM: ROUTE_CUM_FOR_TESTS[ROUTE_CUM_FOR_TESTS.length - 1] };
  const set = { city: 'Alipurduar', aliases: ['alipurduar'], stops: ['A One', 'B Two', 'C Three', 'D Four'] };

  it('keeps strict road order when two stops sit on the same spot, and sorts by km', async () => {
    const at = { 'A One': onRoad(3000), 'B Two': onRoad(3000), 'C Three': onRoad(1000), 'D Four': onRoad(9000) };
    const res = await findCityStops(set, START, END, path, async (q) => {
      const name = Object.keys(at).find((n) => q.startsWith(n))!;
      return { name, ...at[name as keyof typeof at] };
    });
    const ms = res.found.map((f) => f.entryM);
    expect(res.found.map((f) => f.name)[0]).toBe('C Three');
    expect(ms).toEqual([...ms].sort((a, b) => a - b));
    expect(new Set(ms).size).toBe(ms.length);
    expect(res.offRoad).toEqual([]);
  });

  it('separates not found, off the road, and failed lookups', async () => {
    const res = await findCityStops(set, START, END, path, async (q) => {
      if (q.startsWith('A One')) return null;
      if (q.startsWith('B Two')) return { name: 'B Two', lat: CBE.lat + 0.04, lon: CBE.lon };
      if (q.startsWith('C Three')) throw new Error('boom');
      return { name: 'D Four', ...onRoad(2000) };
    });
    expect(res.missing).toEqual(['A One']);
    expect(res.offRoad).toEqual(['B Two']);
    expect(res.failed).toBe(1);
    expect(res.found.map((f) => f.name)).toEqual(['D Four']);
  });
});
