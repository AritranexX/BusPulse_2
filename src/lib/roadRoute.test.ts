import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakePlace, installFakeGoogle, REGIONS, ROUTE_POINTS, ROUTE_TOTAL_M, CBE, DINHATA, type FakeGoogle } from '../test/fakeGoogle';
import { assertMiddleChoice, buildRuns, buildStops, isMiddleStopId, joinPaths, middleRuns, MiddleStopError, pickPlaceName, planRoadRoute, pointAtM, sameRegion, samplePositions, SAMPLE_EVERY_M, MAX_SAMPLES, pickPlace, PLACE_TYPES, MAJOR_PLACE_TYPES, MAX_FALLBACK_LOOKUPS, isJunkName, titleCase, stripStopSuffix, isSamePlaceName, dedupeRuns, levenshtein, type PlaceEnd } from './roadRoute';
import { pickShortestMainRoad } from './google';
import { decodePolyline } from './polylineCodec';

const START: PlaceEnd = { placeId: 'pid-cbe', name: 'Cooch Behar Bus Stand', ...CBE };
const END: PlaceEnd = { placeId: 'pid-dh', name: 'Dinhata Bus Stand', ...DINHATA };
const MIDDLE: PlaceEnd = fakePlace('ghughumari');

describe('pure helpers', () => {
  it('pointAtM interpolates along the road', () => {
    const pts = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }];
    const mid = pointAtM(pts, [0, 100], 25);
    expect(mid.lon).toBeCloseTo(0.25, 6);
    expect(pointAtM(pts, [0, 100], -5)).toEqual(pts[0]);
    expect(pointAtM(pts, [0, 100], 500)).toEqual(pts[1]);
  });

  it('samplePositions: both ends plus one lookup every 500 m; spacing widens past the cap', () => {
    const p = samplePositions(10_000);
    expect(p[0]).toBe(0);
    expect(p[p.length - 1]).toBe(10_000);
    expect(SAMPLE_EVERY_M).toBe(500);
    expect(p.slice(1, -1)).toEqual(Array.from({ length: 19 }, (_, i) => 500 * (i + 1)));
    const long = samplePositions(400_000);
    expect(long.length).toBeLessThanOrEqual(MAX_SAMPLES + 3);
    expect(long[1]).toBeGreaterThan(SAMPLE_EVERY_M);
    expect(samplePositions(0)).toEqual([]);
  });

  describe('pickPlaceName', () => {
    const comp = (name: string, ...types: string[]) => ({ long_name: name, types });
    it('priority: locality, then sublocality 1, then sublocality 2, then neighborhood', () => {
      const all = [comp('Tiny Nook', 'neighborhood'), comp('Ward Two', 'sublocality_level_2'), comp('Ward One', 'sublocality_level_1'), comp('Pundibari', 'locality')];
      expect(pickPlaceName([{ types: ['street_address'], address_components: all }])).toBe('Pundibari');
      expect(pickPlaceName([{ types: [], address_components: all.slice(0, 3) }])).toBe('Ward One');
      expect(pickPlaceName([{ types: [], address_components: all.slice(0, 2) }])).toBe('Ward Two');
      expect(pickPlaceName([{ types: [], address_components: all.slice(0, 1) }])).toBe('Tiny Nook');
    });
    it('a town further down the result list still beats a micro-neighborhood in the first result', () => {
      expect(pickPlaceName([{ types: ['neighborhood'], address_components: [comp('Tiny Nook', 'neighborhood')] }, { types: ['locality'], address_components: [comp('Dhaluabari', 'locality')] }])).toBe('Dhaluabari');
    });
    it('NEVER uses the block (administrative_area_level_3), nor the district or state', () => {
      expect(pickPlaceName([{ types: ['administrative_area_level_3'], address_components: [comp('Dinhata', 'administrative_area_level_3')] }])).toBeNull();
      expect(pickPlaceName([{ types: [], address_components: [comp('Koch Bihar', 'administrative_area_level_2'), comp('West Bengal', 'administrative_area_level_1')] }])).toBeNull();
    });
    it('rejects a name that is the district (administrative_area_level_2), however it is tagged, and tries the next kind', () => {
      expect(pickPlaceName([{ types: [], address_components: [comp('Koch Bihar', 'locality'), comp('Koch Bihar', 'administrative_area_level_2')] }])).toBeNull();
      expect(pickPlaceName([{ types: [], address_components: [comp('Coochbehar', 'locality'), comp('Cooch Behar', 'administrative_area_level_2')] }])).toBeNull(); // spelling variant of the district
      expect(pickPlaceName([{ types: [], address_components: [comp('Koch Bihar', 'locality'), comp('Ward', 'sublocality_level_1'), comp('Pundi Hat', 'sublocality_level_2'), comp('Koch Bihar', 'administrative_area_level_2')] }])).toBe('Pundi Hat'); // 'Ward' is junk
    });
    it('rejects the origin / destination city through isRejected and falls to the next kind', () => {
      const r = [{ types: [], address_components: [comp('Dinhata', 'locality'), comp('Haldibari', 'sublocality_level_1')] }];
      expect(pickPlace(r, PLACE_TYPES, { isRejected: (n) => n === 'Dinhata' })?.name).toBe('Haldibari');
      expect(pickPlace(r)?.name).toBe('Dinhata');
    });
    it('junk labels are never names; names come back in Title Case', () => {
      expect(pickPlaceName([{ types: [], address_components: [comp('West', 'sublocality_level_1')] }])).toBeNull();
      expect(pickPlaceName([{ types: [], address_components: [comp('DHALUABARI', 'locality')] }])).toBe('Dhaluabari');
      expect(pickPlaceName([{ types: [], address_components: [comp('ghughumari hat', 'sublocality_level_1')] }])).toBe('Ghughumari Hat');
    });
    it('returns null for open road: only a route, district and state', () => {
      expect(pickPlaceName([{ types: ['route'], address_components: [comp('NH 12', 'route')] }, { types: ['administrative_area_level_2'], address_components: [comp('Koch Bihar', 'administrative_area_level_2')] }, { types: ['administrative_area_level_1'], address_components: [comp('West Bengal', 'administrative_area_level_1')] }])).toBeNull();
      expect(pickPlaceName([])).toBeNull();
    });
  });

  it('sameRegion matches whole words only', () => {
    expect(sameRegion('Cooch Behar', 'Cooch Behar Bus Stand')).toBe(true);
    expect(sameRegion('Dinhata', 'Dinhata II')).toBe(true);
    expect(sameRegion('Sitai', 'Sitaihat')).toBe(false);
    expect(sameRegion('Dewanhat', 'Dhaluabari')).toBe(false);
    expect(sameRegion('', 'x')).toBe(false);
  });

  it('buildRuns skips unnamed samples and merges repeats; middleRuns drops only the two end places', () => {
    const runs = buildRuns([
      { m: 0, name: 'Cooch Behar' },
      { m: 1500, name: 'Cooch Behar' },
      { m: 3000, name: 'Ghughumari' },
      { m: 4500, name: null },
      { m: 6000, name: 'Ghughumari' },
      { m: 7500, name: 'Dewanhat' },
      { m: 9000, name: 'Dinhata' },
      { m: 10000, name: 'Dinhata' },
    ]);
    expect(runs.map((r) => r.name)).toEqual(['Cooch Behar', 'Ghughumari', 'Dewanhat', 'Dinhata']);
    expect(runs[1]).toMatchObject({ firstM: 3000, lastM: 6000, prevLastM: 1500, prevName: 'Cooch Behar' });
    const mid = middleRuns(runs, START, END, 10000);
    expect(mid.map((r) => r.name)).toEqual(['Ghughumari', 'Dewanhat']);
    // a place the road reaches again later is kept
    const again = middleRuns(buildRuns([{ m: 0, name: 'A' }, { m: 1, name: 'B' }, { m: 2, name: 'A' }, { m: 3, name: 'C' }]), { name: 'A' }, { name: 'C' }, 3);
    expect(again.map((r) => r.name)).toEqual(['B', 'A']);
  });

  it('buildStops: start 0 km, places in order, destination = total; out-of-order entries are dropped', () => {
    const stops = buildStops(START, END, [{ name: 'X', entryM: 2000, lat: 1, lon: 1 }, { name: 'Y', entryM: 2001, lat: 1, lon: 1 }, { name: 'Z', entryM: 99999, lat: 1, lon: 1 }], 10000);
    expect(stops.map((s) => [s.name, s.km])).toEqual([['Cooch Behar Bus Stand', 0], ['X', 2], ['Dinhata Bus Stand', 10]]);
    expect(stops.every((s) => s.status === 'upcoming')).toBe(true);
  });

  describe('pickShortestMainRoad', () => {
    const r = (d: number, t: number | undefined) => ({ encodedPolyline: 'x', distanceMeters: d, durationS: t });
    it('chooses the fewest kilometres, not Google’s first route', () => {
      expect(pickShortestMainRoad([r(30000, 1300), r(27000, 1400)])?.distanceMeters).toBe(27000);
    });
    it('ignores a much slower back-lane even if it is shorter', () => {
      expect(pickShortestMainRoad([r(30000, 1300), r(24000, 3200), r(27000, 1400)])?.distanceMeters).toBe(27000);
    });
    it('copes with missing durations and empty input', () => {
      expect(pickShortestMainRoad([r(30000, undefined), r(27000, undefined)])?.distanceMeters).toBe(27000);
      expect(pickShortestMainRoad([])).toBeNull();
    });
  });
});

describe('planRoadRoute: the places the road passes through, in order', () => {
  let fake: FakeGoogle;
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
    fake = installFakeGoogle();
  });
  afterEach(() => {
    fake.remove();
    vi.unstubAllEnvs();
  });

  it('lists every village on the way, in order, between the two autocomplete places; no bus stops', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.stops.map((s) => s.name)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    expect(plan.places).toBe(3);
    expect(plan.stops[0].km).toBe(0);
    expect(plan.stops[plan.stops.length - 1].km).toBeCloseTo(ROUTE_TOTAL_M / 1000, 1);
    for (let i = 1; i < plan.stops.length; i++) expect(plan.stops[i].km).toBeGreaterThan(plan.stops[i - 1].km);
    // nothing but Routes + Geocoder was used: no nearby search, no unexpected network
    expect(fake.calls.other).toBe(0);
    expect(fake.calls.routes).toBe(2); // Start -> Middle and Middle -> Last stop
  });

  it('pins each place to where the road ENTERS it (within ~250 m of the truth)', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    const entry = (name: string) => plan.stops.find((s) => s.name === name)!.km * 1000;
    const truth = (name: string) => REGIONS.find((r) => r.name === name)!.fromM;
    for (const n of ['Ghughumari', 'Dhaluabari', 'Dewanhat']) expect(Math.abs(entry(n) - truth(n))).toBeLessThan(250);
  });

  it('an unnamed stretch of road does not invent or split a stop', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.stops.filter((s) => s.name === 'Ghughumari')).toHaveLength(1);
    expect(plan.stops.some((s) => /NH 12|Koch Bihar|West Bengal/.test(s.name))).toBe(false);
  });

  it('the stop positions are on the road and the stored route is one encoded string that decodes', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(typeof plan.route).toBe('string');
    const line = decodePolyline(plan.route);
    expect(line.length).toBeGreaterThan(10);
    expect(line.length).toBeLessThanOrEqual(400);
    for (const s of plan.stops.slice(1, -1)) {
      const near = Math.min(...ROUTE_POINTS.map((p) => Math.hypot(p.lat - s.lat, p.lon - s.lon)));
      expect(near).toBeLessThan(0.002); // ~200 m
    }
  });

  it('names come from Google for whatever road is routed (nothing hard-coded)', async () => {
    const saved = REGIONS.map((r) => ({ ...r }));
    try {
      REGIONS.splice(0, REGIONS.length,
        { name: 'Start Town', type: 'locality', fromM: 0 },
        { name: 'Alpha Pur', type: 'sublocality_level_1', fromM: 4000 },
        { name: 'Beta Hat', type: 'sublocality_level_2', fromM: 9000 },
        { name: 'End City', type: 'locality', fromM: ROUTE_TOTAL_M - 3000 });
      const plan = await planRoadRoute({ ...START, name: 'Start Town Stand' }, { ...END, name: 'End City Stand' }, MIDDLE);
      // the middle stop (Ghughumari) is always in the list, even though the geocoder calls that stretch "Start Town"
      expect(plan.stops.map((s) => s.name)).toEqual(['Start Town Stand', 'Ghughumari', 'Alpha Pur', 'Beta Hat', 'End City Stand']);
    } finally {
      REGIONS.splice(0, REGIONS.length, ...saved);
    }
  });

  it('driving only: one request per leg (Start -> Middle, Middle -> Last stop), DRIVE + field mask + alternatives; each leg takes its shorter main road', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(fake.routeRequests).toHaveLength(2);
    const legs = fake.routeRequests.map((r) => [(r.body.origin as { placeId: string }).placeId, (r.body.destination as { placeId: string }).placeId]);
    expect(legs).toContainEqual(['pid-cbe', 'pid-ghug']);
    expect(legs).toContainEqual(['pid-ghug', 'pid-dh']);
    for (const req of fake.routeRequests) {
      expect(req.body).toMatchObject({ travelMode: 'DRIVE', computeAlternativeRoutes: true, routingPreference: 'TRAFFIC_UNAWARE' });
      expect(req.headers['X-Goog-FieldMask']).toBe('routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline');
      expect(JSON.stringify(req.body)).not.toMatch(/TWO_WHEELER|TRANSIT|BUS/i);
    }
    expect(plan.totalKm).toBeCloseTo(ROUTE_TOTAL_M / 1000, 0); // the shorter road on both legs, not Google's longer default
  });

  it('a shorter but much slower back-lane is not chosen', async () => {
    fake.alt = 'shortcut';
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.totalKm).toBeCloseTo(ROUTE_TOTAL_M / 1000, 1);
  });

  it('asks again without alternatives if Google refuses them', async () => {
    fake.rejectAlternatives = true;
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(fake.calls.routes).toBe(4); // each of the two legs is asked again
    expect(fake.routeRequests.filter((r) => r.body.computeAlternativeRoutes === false)).toHaveLength(2);
    expect(plan.places).toBe(3);
  });

  it('lookups are bounded: one per 1.5 km plus a few boundary refinements, from a concurrency-limited pool', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    const samples = Math.ceil(ROUTE_TOTAL_M / SAMPLE_EVERY_M) + 1;
    expect(plan.lookups).toBe(fake.calls.geocode);
    expect(fake.calls.geocode).toBeGreaterThanOrEqual(samples);
    expect(fake.calls.geocode).toBeLessThanOrEqual(samples + 5 * 4 + 1); // +1: the middle stop's own place name
  });

  it('retries a burst of OVER_QUERY_LIMIT instead of failing', async () => {
    fake.geocodeThrottle = 4;
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.places).toBe(3);
  });

  it('a denied Geocoder explains that the Geocoding API must be enabled', async () => {
    fake.fail.geocode = 'REQUEST_DENIED';
    await expect(planRoadRoute(START, END, MIDDLE)).rejects.toMatchObject({ code: 'REQUEST_DENIED', message: expect.stringMatching(/API key|enabled|Geocoding/i) });
  });

  it('no driving route -> a clear plain-words error', async () => {
    fake.drive = 'none';
    await expect(planRoadRoute(START, END, MIDDLE)).rejects.toMatchObject({ code: 'MIDDLE_NO_ROAD', message: expect.stringMatching(/could not find a road/i) });
    fake.drive = 'http404';
    await expect(planRoadRoute(START, END, MIDDLE)).rejects.toMatchObject({ code: 'MIDDLE_NO_ROAD' });
  });

  it('Routes quota / disabled API are explained', async () => {
    fake.fail.routes = 429;
    await expect(planRoadRoute(START, END, MIDDLE)).rejects.toMatchObject({ code: 'OVER_QUERY_LIMIT' });
    fake.fail.routes = 403;
    await expect(planRoadRoute(START, END, MIDDLE)).rejects.toMatchObject({ code: 'REQUEST_DENIED' });
  });
});


describe('MIDDLE STOP: the route is made only through the stop the conductor chose', () => {
  let fake: FakeGoogle;
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
    fake = installFakeGoogle();
  });
  afterEach(() => {
    fake.remove();
    vi.unstubAllEnvs();
  });

  const minDistM = (path: Array<{ lat: number; lon: number }>, p: { lat: number; lon: number }) => Math.min(...path.map((q) => metresBetween(q, p)));
  const metresBetween = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => Math.hypot((a.lat - b.lat) * 111_000, (a.lon - b.lon) * 111_000 * Math.cos((a.lat * Math.PI) / 180));
  const plain = (m: string) => expect(m).not.toMatch(/api|http|google|undefined|null|[A-Z]{3,}_[A-Z_]{3,}|\bid\b/i);

  it('the middle stop is one of the stops, marked, in road order between Start and Last stop', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.stops.map((s) => s.name)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    expect(plan.stops.filter((s) => isMiddleStopId(s.id)).map((s) => s.name)).toEqual(['Ghughumari']);
    expect(plan.middle).toEqual({ name: 'Ghughumari', km: plan.stops[1].km });
    for (let i = 1; i < plan.stops.length; i++) expect(plan.stops[i].km).toBeGreaterThan(plan.stops[i - 1].km);
  });

  it('works for any middle (nothing hard-coded): a different middle gives a list that has that one in it', async () => {
    const plan = await planRoadRoute(START, END, fakePlace('dewanhat'));
    expect(plan.stops.filter((s) => isMiddleStopId(s.id)).map((s) => s.name)).toEqual(['Dewanhat']);
    expect(plan.stops.map((s) => s.name)).toContain('Ghughumari');
  });

  it('there is never a Start -> Last stop request: only Start -> Middle and Middle -> Last stop', async () => {
    await planRoadRoute(START, END, MIDDLE);
    const direct = fake.routeRequests.filter((r) => (r.body.origin as { placeId: string }).placeId === 'pid-cbe' && (r.body.destination as { placeId: string }).placeId === 'pid-dh');
    expect(direct).toHaveLength(0);
  });

  it('goes through the middle even when that road is NOT the shortest one', async () => {
    const shortest = await planRoadRoute(START, END, MIDDLE);
    const hill = fakePlace('hillpur'); // lies on a longer, winding road
    const plan = await planRoadRoute(START, END, hill);
    expect(plan.totalKm).not.toBeCloseTo(shortest.totalKm, 1); // a different road, and it is the one shown
    expect(minDistM(plan.path, hill)).toBeLessThan(150); // the drawn road really passes the middle stop
    expect(minDistM(shortest.path, hill)).toBeGreaterThan(1500); // the shortest road does not: that is why it is not used
    expect(plan.stops.some((s) => isMiddleStopId(s.id))).toBe(true);
  });

  it('a middle stop is mandatory: refused before any Google call is spent', async () => {
    for (const none of [null, undefined, { ...MIDDLE, placeId: '' }]) {
      await expect(planRoadRoute(START, END, none as never)).rejects.toMatchObject({ code: 'MIDDLE_MISSING', message: expect.stringMatching(/choose a middle stop/i) });
    }
    expect(fake.calls.routes + fake.calls.geocode).toBe(0);
  });

  it('a middle stop that is the start, the last stop or right next to them is refused in plain words', async () => {
    for (const bad of [START, END, fakePlace('annex')]) {
      const err = await planRoadRoute(START, END, bad).catch((e) => e);
      expect(err).toBeInstanceOf(MiddleStopError);
      expect(err.code).toBe('MIDDLE_TOO_CLOSE');
      plain(err.message);
    }
    expect(fake.calls.routes).toBe(0);
  });

  it('a nonsense middle far from the way (another part of the country) is refused in plain words, with no Google spend', async () => {
    const err = await planRoadRoute(START, END, fakePlace('nowhere')).catch((e) => e);
    expect(err).toMatchObject({ code: 'MIDDLE_TOO_FAR' });
    expect(err.message).toMatch(/Nowhere Junction/);
    expect(err.message).toMatch(/real town or village/);
    plain(err.message);
    expect(fake.calls.routes).toBe(0);
  });

  it('a middle that is not on any road (Google would only snap it to a far-away road) is refused in plain words', async () => {
    const err = await planRoadRoute(START, END, fakePlace('fieldside')).catch((e) => e);
    expect(err).toMatchObject({ code: 'MIDDLE_OFF_ROAD' });
    plain(err.message);
  });

  it('a middle on the road where no village or town can be named (wrong stops) is refused in plain words', async () => {
    const err = await planRoadRoute(START, END, fakePlace('openroad')).catch((e) => e);
    expect(err).toMatchObject({ code: 'MIDDLE_UNKNOWN_PLACE' });
    expect(err.message).toMatch(/could not recognise/i);
    plain(err.message);
  });

  it('a middle that Google cannot reach by road from one of the ends says which road is missing', async () => {
    fake.drive = 'none';
    const err = await planRoadRoute(START, END, MIDDLE).catch((e) => e);
    expect(err).toMatchObject({ code: 'MIDDLE_NO_ROAD' });
    expect(err.message).toMatch(/Cooch Behar Bus Stand|Ghughumari/);
    plain(err.message);
  });

  it('assertMiddleChoice: a middle slightly off the straight line is fine, a huge detour is not', () => {
    const o = { placeId: 'o', name: 'O', lat: 26, lon: 89 };
    const d = { placeId: 'd', name: 'D', lat: 26, lon: 90 };
    expect(() => assertMiddleChoice(o, d, { placeId: 'm', name: 'M', lat: 26.2, lon: 89.5 })).not.toThrow();
    expect(() => assertMiddleChoice(o, d, { placeId: 'm', name: 'M', lat: 28, lon: 89.5 })).toThrow(MiddleStopError);
  });

  it('joinPaths: two legs become one path with continuous road metres, middle at the join', () => {
    const a = { points: [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.01 }], cumM: [0, 1000], totalM: 1000 };
    const b = { points: [{ lat: 0, lon: 0.01 }, { lat: 0, lon: 0.02 }], cumM: [0, 1000], totalM: 1000 };
    const j = joinPaths(a, b);
    expect(j.points).toHaveLength(3); // the shared point is not repeated
    expect(j.cumM).toEqual([0, 1000, 2000]);
    expect(j.joinM).toBe(1000);
    expect(j.totalM).toBe(2000);
  });
});


describe('stop extraction: place kinds, hub scoring and major / minor tiers', () => {
  let fake: FakeGoogle;
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
    fake = installFakeGoogle();
  });
  afterEach(() => {
    fake.remove();
    vi.unstubAllEnvs();
  });

  it('names come from locality, sublocality_level_1, sublocality_level_2, neighborhood, in that order, and never the block', () => {
    expect(PLACE_TYPES).toEqual(['locality', 'sublocality_level_1', 'sublocality_level_2', 'neighborhood']);
    expect(PLACE_TYPES).not.toContain('administrative_area_level_3');
    expect(MAJOR_PLACE_TYPES).toEqual(['locality', 'sublocality_level_1']);
  });

  it('the road is sampled every 500 m, ends included', async () => {
    await planRoadRoute(START, END, MIDDLE);
    const total = ROUTE_TOTAL_M;
    const samples = Math.ceil(total / 500) + 1; // each 500 m + the end
    // geocodes = samples + boundary refinements + the middle's own place
    expect(fake.calls.geocode).toBeGreaterThanOrEqual(samples);
    expect(SAMPLE_EVERY_M).toBe(500);
  });

  it('every stop has its step km, and they add up to the cumulative km', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.stops[0].stepKm).toBe(0);
    for (let i = 1; i < plan.stops.length; i++) expect(plan.stops[i].stepKm).toBeCloseTo(plan.stops[i].km - plan.stops[i - 1].km, 2);
  });

  it('asks Nearby Search (New) within 800 m for the nine hub kinds, with a field mask, once per place', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    const hubRequests = fake.nearbyRequests.filter((r) => !r.fields?.includes('displayName')); // (the name fallback is another request)
    expect(hubRequests).toHaveLength(plan.places);
    for (const r of hubRequests) {
      expect(r.radius).toBe(800);
      expect(r.includedTypes).toEqual(['bus_station', 'transit_station', 'train_station', 'police', 'post_office', 'bank', 'hospital', 'supermarket', 'school']);
      expect(r.fields?.length).toBeGreaterThan(0);
    }
    expect(fake.calls.other).toBe(0);
  });

  it('scores every place and tiers them: the middle stop and the big hub are major, the small village is minor, ends are major', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    const by = Object.fromEntries(plan.stops.map((s) => [s.name, s]));
    expect(by['Cooch Behar Bus Stand'].tier).toBe('major');
    expect(by['Dinhata Bus Stand'].tier).toBe('major');
    expect(by['Ghughumari'].tier).toBe('major'); // the conductor's middle stop
    expect(by['Dewanhat'].tier).toBe('major'); // bus station + police nearby
    expect(by['Dhaluabari'].tier).toBe('minor');
    // a village (sublocality): no locality bonus; bank (5+6) + post office (5+3)
    expect(by['Ghughumari'].scaleScore).toBe(19);
    expect(by['Dewanhat'].scaleScore).toBe(20 + 15 + 10 + 2); // bus station (200 ratings -> capped 15) + police
    expect(by['Dhaluabari'].scaleScore).toBe(3);
    expect(plan.majors).toBe(2);
    expect(plan.minors).toBe(1);
  });

  it('major hubs are at least 5 km apart (and from the middle stop): a strong hub next to the middle stop stays minor', async () => {
    fake.hubs = { ...fake.hubs, Dhaluabari: [{ types: ['bus_station'], userRatingCount: 0 }, { types: ['train_station'], userRatingCount: 0 }, { types: ['police'], userRatingCount: 0 }] }; // 50
    const plan = await planRoadRoute(START, END, MIDDLE);
    const by = Object.fromEntries(plan.stops.map((s) => [s.name, s]));
    expect(by['Dhaluabari'].km - by['Ghughumari'].km).toBeLessThan(5); // too close to the middle stop
    expect(by['Dhaluabari'].tier).toBe('minor');
    expect(by['Dewanhat'].tier).toBe('major');
    const majors = plan.stops.filter((s) => s.tier === 'major');
    for (const hub of majors.filter((m) => m.id.startsWith('p-'))) for (const other of majors.filter((m) => m !== hub)) expect(Math.abs(hub.km - other.km)).toBeGreaterThanOrEqual(5);
  });

  it('never more than 3 major stops between the origin and the destination, and none below a score of 40', async () => {
    const plan = await planRoadRoute(START, END, MIDDLE);
    const inner = plan.stops.slice(1, -1);
    expect(inner.filter((s) => s.tier === 'major').length).toBeLessThanOrEqual(3);
    for (const s of inner.filter((x) => x.tier === 'major' && !isMiddleStopId(x.id))) expect(s.scaleScore).toBeGreaterThanOrEqual(40);
  });

  it('a hub scoring under 40 is minor however big it is compared with the others', async () => {
    fake.hubs = { Dewanhat: [{ types: ['bank'], userRatingCount: 0 }, { types: ['hospital'], userRatingCount: 0 }] }; // 15
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.stops.find((s) => s.name === 'Dewanhat')?.tier).toBe('minor');
    expect(plan.majors).toBe(1); // only the middle stop
  });

  it('when Nearby Search is unavailable the route still works, with a plain warning; only the middle stop is major', async () => {
    fake.fail.nearby = 'Places API (New) has not been used in project 1 before or it is disabled.';
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.stops.map((s) => s.name)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    expect(plan.warnings.join(' ')).toMatch(/hubs near/i);
    expect(plan.stops.filter((s, i) => s.tier === 'major' && i > 0 && i < 4).map((s) => s.name)).toEqual(['Ghughumari']);
    expect(plan.stops.map((s) => s.tier)).toEqual(['major', 'major', 'minor', 'minor', 'major']);
    expect(plan.stops.filter((s) => s.tier === 'major')).toHaveLength(3);
  });

  it('Nearby Search falls back to the HTTPS endpoint when the SDK call is missing', async () => {
    fake.sdkNearby = false;
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(fake.nearbyRequests.every((r) => r.via === 'https')).toBe(true);
    expect(plan.stops.find((s) => s.name === 'Dewanhat')?.tier).toBe('major');
  });
});


describe('BUG FIXES: no parent city / district mid-route, no duplicate or respelled stops', () => {
  let fake: FakeGoogle;
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
    fake = installFakeGoogle();
  });
  afterEach(() => {
    fake.remove();
    vi.unstubAllEnvs();
  });
  const names = (p: { stops: Array<{ name: string }> }) => p.stops.map((s) => s.name);
  const R = (...r: Array<[string | null, string | undefined, number]>) => r.map(([name, type, fromM]) => ({ name, type, fromM })) as typeof REGIONS;
  const END_TOWN: [string, string, number] = ['Dinhata', 'locality', ROUTE_TOTAL_M - 4500];

  it('the origin city (and the district) never shows up between villages, whichever way Google tags it', async () => {
    fake.regions = R(
      ['Cooch Behar', 'locality', 0],
      ['Ghughumari', 'sublocality_level_1', 2300],
      ['Cooch Behar', 'locality', 5600], // the parent town, only as a locality
      ['Dhaluabari', 'sublocality_level_1', 6400],
      ['Cooch Behar', 'sublocality_level_1', 9000], // the origin city even tagged as a sublocality
      ['Koch Bihar', 'sublocality_level_1', 10000], // the district tagged as a sublocality
      ['Dewanhat', 'sublocality_level_2', 11800],
      END_TOWN,
    );
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
  });

  it('a block (administrative_area_level_3) is never a stop; a town (locality) now is', async () => {
    fake.regions = R(
      ['Cooch Behar', 'locality', 0],
      ['Ghughumari', 'sublocality_level_1', 2300],
      ['Hat Block', 'administrative_area_level_3', 5600],
      ['Pundi Town', 'locality', 8000],
      ['Dewanhat', 'sublocality_level_2', 11800],
      END_TOWN,
    );
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Pundi Town', 'Dewanhat', 'Dinhata Bus Stand']);
  });

  it('spelling variants merge into the first occurrence, also when they are not next to each other', async () => {
    fake.regions = R(
      ['Cooch Behar', 'locality', 0],
      ['Ghughumari', 'sublocality_level_1', 2300],
      ['Ghugumari', 'sublocality_level_1', 4000], // right after: same village, other spelling
      ['Dhaluabari', 'sublocality_level_1', 6400],
      ['Dewanhat', 'sublocality_level_2', 11800],
      ['Dhaliabari', 'sublocality_level_1', 15000], // the same village again, later, other spelling
      ['Ghughumari', 'sublocality_level_1', 17000], // and the first one again
      END_TOWN,
    );
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    expect(plan.stops.map((s) => s.km)).toEqual([...plan.stops.map((s) => s.km)].sort((a, b) => a - b));
  });

  it('the conductor\'s middle stop is still accepted when Google tags that village only as a locality', async () => {
    fake.regions = R(
      ['Cooch Behar', 'locality', 0],
      ['Ghughumari', 'locality', 2300],
      ['Dhaluabari', 'sublocality_level_1', 6400],
      ['Dewanhat', 'sublocality_level_2', 11800],
      END_TOWN,
    );
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    expect(plan.stops[1].id).toBe('m-pid-ghug');
    expect(plan.stops[1].tier).toBe('major');
  });

  it('a middle stop that is a place inside the origin city is labelled with what the conductor chose, not the city name', async () => {
    fake.regions = R(['Cooch Behar', 'locality', 0], ['Dhaluabari', 'sublocality_level_1', 6400], ['Dewanhat', 'sublocality_level_2', 11800], END_TOWN);
    const plan = await planRoadRoute(START, END, MIDDLE);
    expect(plan.stops[1].name).toBe('Ghughumari');
    expect(names(plan)).not.toContain('Cooch Behar');
  });

  describe('isSamePlaceName', () => {
    it('merges respellings', () => {
      for (const [a, b] of [['Ghughumari', 'Ghugumari'], ['Dhaliabari', 'Dhaluabari'], ['Dhaluabari', 'Dhaluabari '], ['Chowdhuri Hat', 'Chowdhury Hat'], ['Pundi bari', 'Pundibari'], ['Hazara', 'Hazrahat'], ['Hazra', 'Hazrahat']]) expect(isSamePlaceName(a, b), `${a} / ${b}`).toBe(true);
    });
    it('keeps different places apart, and short names exact', () => {
      for (const [a, b] of [['Dewanhat', 'Dhaluabari'], ['Bara', 'Bari'], ['Mathabhanga', 'Mekhliganj'], ['Haldibari', 'Dinhata'], ['Ghughumari', 'Dewanhat'], ['Dewanhat', 'Dewanganj']]) expect(isSamePlaceName(a, b), `${a} / ${b}`).toBe(false);
    });
    it('levenshtein', () => {
      expect(levenshtein('kitten', 'sitting')).toBe(3);
      expect(levenshtein('', 'abc')).toBe(3);
      expect(levenshtein('same', 'same')).toBe(0);
    });
  });

  it('dedupeRuns keeps the first of each place, in order', () => {
    const run = (name: string, m: number) => ({ name, firstM: m, lastM: m + 100, prevLastM: 0, prevName: null });
    expect(dedupeRuns([run('Ghughumari', 1), run('Dhaluabari', 2), run('Ghugumari', 3), run('Dhaliabari', 4), run('Dewanhat', 5)]).map((r) => [r.name, r.firstM])).toEqual([['Ghughumari', 1], ['Dhaluabari', 2], ['Dewanhat', 5]]);
  });
});

describe('NAMES: English only, towns first, junk filtered, nearby fallback, strict majors', () => {
  let fake: FakeGoogle;
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
    fake = installFakeGoogle();
  });
  afterEach(() => {
    fake.remove();
    vi.unstubAllEnvs();
  });
  const names = (p: { stops: Array<{ name: string }> }) => p.stops.map((s) => s.name);
  type Reg = { name: string | null; type?: string; fromM: number; also?: Array<{ name: string; type: string }> };
  const R = (...r: Reg[]) => r as typeof REGIONS;
  const CITY: Reg = { name: 'Cooch Behar', type: 'locality', fromM: 0 };
  const END_TOWN: Reg = { name: 'Dinhata', type: 'locality', fromM: ROUTE_TOTAL_M - 4500 };
  const named = (name: string, type: string, fromM: number, also?: Reg['also']): Reg => ({ name, type, fromM, also });

  describe('1. English everywhere', () => {
    it('every reverse-geocode request asks for language en', async () => {
      await planRoadRoute(START, END, MIDDLE);
      expect(fake.geocodeLanguages.length).toBe(fake.calls.geocode);
      expect(fake.geocodeLanguages.every((l) => l === 'en')).toBe(true);
    });
    it('every Nearby Search request (hub scoring AND name fallback, SDK and HTTPS) asks for language en', async () => {
      fake.nearbyNames = { none: [{ displayName: 'Hazra Bus Stand', types: ['bus_station'] }] };
      await planRoadRoute(START, END, MIDDLE);
      expect(fake.nearbyRequests.some((r) => r.fields?.includes('displayName'))).toBe(true);
      expect(fake.nearbyRequests.every((r) => r.language === 'en')).toBe(true);
      fake.nearbyRequests.length = 0;
      fake.sdkNearby = false;
      await planRoadRoute(START, END, MIDDLE);
      expect(fake.nearbyRequests.length).toBeGreaterThan(0);
      expect(fake.nearbyRequests.every((r) => r.via === 'https' && r.language === 'en')).toBe(true);
    });
  });

  describe('2. tag priority and the fallback', () => {
    it('a point tagged locality + ward + neighborhood is named by the locality; micro-neighborhoods do not override the town', async () => {
      fake.regions = R(CITY, named('Ghughumari', 'sublocality_level_1', 2300), named('Tiny Nook', 'neighborhood', 6400, [{ name: 'Ward Two', type: 'sublocality_level_2' }, { name: 'Dhaluabari', type: 'locality' }]), named('Dewanhat', 'sublocality_level_2', 11800), END_TOWN);
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    });
    it('the block ("Dinhata - I") is never a name', async () => {
      fake.regions = R(CITY, named('Ghughumari', 'sublocality_level_1', 2300), named('Dinhata - I', 'administrative_area_level_3', 6400), named('Dewanhat', 'sublocality_level_2', 11800), END_TOWN);
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan).join('|')).not.toMatch(/Dinhata - I/i);
    });
    it('the destination city never appears mid-route, even as a locality', async () => {
      fake.regions = R(CITY, named('Ghughumari', 'sublocality_level_1', 2300), named('Dinhata', 'locality', 6400), named('Dewanhat', 'sublocality_level_2', 11800), END_TOWN);
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dewanhat', 'Dinhata Bus Stand']);
    });
    it('geocoder names nothing -> Nearby Search (600 m, en, locality/sublocality/stations), "Bus Stand" stripped', async () => {
      fake.nearbyNames = { none: [{ displayName: 'Hazra Bus Stand', types: ['bus_station', 'transit_station'] }] };
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Hazra', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
      const fb = fake.nearbyRequests.filter((r) => r.fields?.includes('displayName'));
      expect(fb.length).toBeGreaterThan(0);
      for (const r of fb) {
        expect(r.radius).toBe(600);
        expect(r.language).toBe('en');
        expect(r.includedTypes).toEqual(['locality', 'sublocality', 'bus_station', 'train_station']);
      }
    });
    it('geocoder returns only the parent city / district -> the fallback names the place ("Railway Station" stripped)', async () => {
      fake.regions = R(CITY, named('Ghughumari', 'sublocality_level_1', 2300), named('Cooch Behar', 'locality', 5600), named('Dewanhat', 'sublocality_level_2', 11800), END_TOWN);
      fake.nearbyNames = { 'Cooch Behar': [{ displayName: 'Dhaluabari Railway Station', types: ['train_station'] }] };
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toContain('Dhaluabari');
      expect(names(plan).join('|')).not.toMatch(/Railway|Station/);
      expect(names(plan).slice(1, -1).filter((n) => /cooch behar/i.test(n))).toHaveLength(0);
    });
    it('fallback results go through the same filters (the cities, junk labels)', async () => {
      fake.nearbyNames = { none: [{ displayName: 'Dinhata Bus Stand', types: ['bus_station'] }, { displayName: 'West', types: ['sublocality'] }, { displayName: 'New Colony', types: ['sublocality'] }, { displayName: 'Hazra Bus Stand', types: ['bus_station'] }] };
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toContain('Hazra');
      expect(names(plan)).not.toContain('West');
      expect(names(plan).filter((n) => /new colon/i.test(n))).toHaveLength(0);
    });
    it('if Google refuses locality / sublocality as search types, it asks again for the stations only and still names the place', async () => {
      fake.refuseTownTypes = true;
      fake.nearbyNames = { none: [{ displayName: 'Hazra Railway Station', types: ['train_station'] }] };
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toContain('Hazra');
      const fb = fake.nearbyRequests.filter((r) => r.fields?.includes('displayName'));
      expect(fb[0].includedTypes).toEqual(['locality', 'sublocality', 'bus_station', 'train_station']); // tried as asked first
      expect(fb.some((r) => r.includedTypes.join() === 'bus_station,train_station')).toBe(true); // then the stations only
      // remembered for the next route: never asked again with the refused types
      fake.nearbyRequests.length = 0;
      await planRoadRoute(START, END, MIDDLE);
      const again = fake.nearbyRequests.filter((r) => r.fields?.includes('displayName'));
      expect(again.length).toBeGreaterThan(0);
      expect(again.every((r) => r.includedTypes.join() === 'bus_station,train_station')).toBe(true);
    });
    it('when Nearby Search is down the route is still made, with a plain warning', async () => {
      fake.fail.nearby = 'Places API (New) has not been used in project 1 before or it is disabled.';
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
      expect(plan.warnings.join(' ')).toMatch(/nearby-places search/i);
    });
    it('the fallback is capped per route', () => {
      expect(MAX_FALLBACK_LOOKUPS).toBeGreaterThan(0);
      expect(MAX_FALLBACK_LOOKUPS).toBeLessThanOrEqual(100);
    });
  });

  describe('3. junk and generic labels', () => {
    it('isJunkName: compass directions, generic labels, blocks', () => {
      for (const j of ['West', 'east', 'NORTH', 'South', 'New Coloni', 'New Colony', 'Line Par', 'Ward', 'Dinhata - I', 'Dinhata - II', 'Mekhliganj - III', 'Sitai - IV', 'Dinhata-I', 'Haldibari Block', 'BLOCK 5', '']) expect(isJunkName(j), j).toBe(true);
      for (const ok of ['West Bengal Hat', 'Eastpur', 'Northgate', 'Dhaluabari', 'New Dewanhat', 'Ward Hat', 'Blockhat', 'Dinhata Iron']) expect(isJunkName(ok), ok).toBe(false);
    });
    it('junk labels never become stops, whatever the tag', async () => {
      fake.regions = R(
        CITY,
        named('Ghughumari', 'sublocality_level_1', 2300),
        named('West', 'sublocality_level_1', 4000),
        named('New Coloni', 'locality', 5000),
        named('Line Par', 'sublocality_level_2', 6000),
        named('Ward', 'neighborhood', 7000),
        named('Mekhliganj Block', 'sublocality_level_1', 8000),
        named('Dhaluabari - II', 'locality', 9000),
        named('Dewanhat', 'sublocality_level_2', 11800),
        END_TOWN,
      );
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dewanhat', 'Dinhata Bus Stand']);
    });
    it('titleCase / stripStopSuffix', () => {
      expect(titleCase('DHALUABARI')).toBe('Dhaluabari');
      expect(titleCase('ghughumari  hat')).toBe('Ghughumari Hat');
      expect(titleCase("o'brien-pur")).toBe("O'Brien-Pur");
      expect(stripStopSuffix('Dinhata Bus Stand')).toBe('Dinhata');
      expect(stripStopSuffix('Hazra Railway Station')).toBe('Hazra');
      expect(stripStopSuffix('Bus Stand Road')).toBe('Bus Stand Road');
    });
    it('names are Title Case in the result', async () => {
      fake.regions = R(CITY, named('GHUGHUMARI', 'sublocality_level_1', 2300), named('dhaluabari', 'locality', 6400), named('DEWANHAT', 'sublocality_level_2', 11800), END_TOWN);
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    });
  });

  describe('4. global de-duplication and fuzzy merge', () => {
    it('Hazara / Hazrahat, Ghughumari / Ghugumari and repeats merge into the first occurrence', async () => {
      fake.regions = R(
        CITY,
        named('Ghughumari', 'sublocality_level_1', 2300),
        named('Hazara', 'locality', 4500),
        named('Ghugumari', 'locality', 6000),
        named('Dhaluabari', 'sublocality_level_1', 7000),
        named('Hazrahat', 'locality', 9500),
        named('Dewanhat', 'sublocality_level_2', 11800),
        named('Dhaliabari', 'locality', 15000),
        END_TOWN,
      );
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(names(plan)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Hazara', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    });
  });

  describe('5. strict major hubs', () => {
    const big = [{ types: ['bank'], userRatingCount: 5000 }, { types: ['hospital'], userRatingCount: 5000 }, { types: ['post_office'], userRatingCount: 5000 }]; // 20+25+20 = 65, no station
    it('a neighborhood is never major, however high it scores (no station)', async () => {
      fake.regions = R(CITY, named('Ghughumari', 'sublocality_level_1', 2300), named('Dewanhat', 'neighborhood', 11800), END_TOWN);
      fake.hubs = { Dewanhat: big };
      const plan = await planRoadRoute(START, END, MIDDLE);
      const hub = plan.stops.find((s) => s.name === 'Dewanhat')!;
      expect(hub.scaleScore).toBe(65);
      expect(hub.tier).toBe('minor');
    });
    it('a ward (sublocality 2) with no station is not major either', async () => {
      fake.regions = R(CITY, named('Ghughumari', 'sublocality_level_1', 2300), named('Dewanhat', 'sublocality_level_2', 11800), END_TOWN);
      fake.hubs = { Dewanhat: big };
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(plan.stops.find((s) => s.name === 'Dewanhat')?.tier).toBe('minor');
    });
    it('a neighborhood WITH a bus or train station can be major', async () => {
      fake.regions = R(CITY, named('Ghughumari', 'sublocality_level_1', 2300), named('Dewanhat', 'neighborhood', 11800), END_TOWN);
      fake.hubs = { Dewanhat: [...big, { types: ['train_station'], userRatingCount: 0 }] };
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(plan.stops.find((s) => s.name === 'Dewanhat')?.tier).toBe('major');
    });
    it('a town (locality) or sublocality_level_1 scoring 40+ is major', async () => {
      fake.regions = R(CITY, named('Ghughumari', 'sublocality_level_1', 2300), named('Dewanhat', 'locality', 11800), END_TOWN);
      fake.hubs = { Dewanhat: big };
      const plan = await planRoadRoute(START, END, MIDDLE);
      expect(plan.stops.find((s) => s.name === 'Dewanhat')?.tier).toBe('major');
      fake.regions = R(CITY, named('Ghughumari', 'sublocality_level_1', 2300), named('Dewanhat', 'sublocality_level_1', 11800), END_TOWN);
      const again = await planRoadRoute(START, END, MIDDLE);
      expect(again.stops.find((s) => s.name === 'Dewanhat')?.tier).toBe('major');
    });
    it('at most 3 majors between the ends (middle stop included), 5 km apart', async () => {
      fake.regions = R(
        CITY,
        named('Ghughumari', 'sublocality_level_1', 2300),
        named('Alpha', 'locality', 7500),
        named('Beta', 'locality', 10500),
        named('Gamma', 'locality', 14000),
        named('Delta', 'locality', 17000),
        END_TOWN,
      );
      fake.hubs = { Alpha: big, Beta: big, Gamma: big, Delta: big };
      const plan = await planRoadRoute(START, END, MIDDLE);
      const inner = plan.stops.slice(1, -1);
      const majors = inner.filter((s) => s.tier === 'major');
      expect(majors.length).toBeLessThanOrEqual(3);
      expect(majors.some((s) => s.id.startsWith('m-'))).toBe(true);
      for (const a of majors) for (const b of majors) if (a !== b && !a.id.startsWith('m-') && !b.id.startsWith('m-')) expect(Math.abs(a.km - b.km)).toBeGreaterThanOrEqual(5);
      for (const hub of majors.filter((m) => !m.id.startsWith('m-'))) expect(hub.scaleScore).toBeGreaterThanOrEqual(40);
    });
  });
});
