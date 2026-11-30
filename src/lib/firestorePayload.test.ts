import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firestoreProblems, normalizeTrip, toFirestoreData, tripToFirestore, isCompleteTrip } from './firestorePayload';
import { decodePolyline, encodePolyline } from './polylineCodec';
import { planRoadRoute } from './roadRoute';
import { applyFix } from './tripEngine';
import { routeLine } from './geo';
import { SimulatorTracker } from './tracker';
import { CBE, DINHATA, fakePlace, installFakeGoogle, type FakeGoogle } from '../test/fakeGoogle';
import { makeTrip } from '../test/helpers';
import type { GpsFix, Trip } from './types';

describe('encoded polyline codec', () => {
  it("matches Google's reference example both ways", () => {
    const pts = [{ lat: 38.5, lon: -120.2 }, { lat: 40.7, lon: -120.95 }, { lat: 43.252, lon: -126.453 }];
    expect(encodePolyline(pts)).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual(pts);
  });
  it('round-trips a long route to 5 decimals and survives truncated input', () => {
    const pts = Array.from({ length: 300 }, (_, i) => ({ lat: 26.3 - i * 0.0007, lon: 89.44 + Math.sin(i / 20) * 0.01 }));
    const back = decodePolyline(encodePolyline(pts));
    expect(back).toHaveLength(300);
    back.forEach((p, i) => {
      expect(p.lat).toBeCloseTo(pts[i].lat, 5);
      expect(p.lon).toBeCloseTo(pts[i].lon, 5);
    });
    expect(() => decodePolyline(encodePolyline(pts).slice(0, 41))).not.toThrow();
  });
});

describe('the bug: what Firestore refuses', () => {
  it('flags nested arrays, undefined, class instances and reserved field names', () => {
    expect(firestoreProblems({ route: [[26.3, 89.4], [26.2, 89.5]] })).toEqual(['doc.route[0]: nested array', 'doc.route[1]: nested array']);
    expect(firestoreProblems({ demo: undefined })).toEqual(['doc.demo: undefined']);
    class LatLng {}
    expect(firestoreProblems({ p: new LatLng() })[0]).toMatch(/class instance/);
    expect(firestoreProblems({ __bad__: 1 })[0]).toMatch(/reserved/);
    expect(firestoreProblems({ ok: [{ lat: 1, lng: 2 }], s: 'x', n: null })).toEqual([]);
  });
  it('the OLD trip shape (route as array of pairs) is rejected before it ever reaches setDoc', () => {
    const old = { ...makeTrip(), route: [[26.3, 89.4], [26.2, 89.5]] } as unknown as Trip;
    expect(() => tripToFirestore(old)).toThrow(/Nested arrays are not supported/);
  });
});

describe('toFirestoreData sanitising', () => {
  it('drops undefined keys, unwraps google LatLng objects, maps NaN to null', () => {
    const out = toFirestoreData({ a: 1, b: undefined, ll: { lat: () => 26.1, lng: () => 89.2 }, n: NaN, arr: [{ x: undefined, y: 2 }] });
    expect(out).toEqual({ a: 1, ll: { lat: 26.1, lng: 89.2 }, n: null, arr: [{ y: 2 }] });
    expect(firestoreProblems(out)).toEqual([]);
  });
});

describe('legacy data on the receiving side', () => {
  it('normalizeTrip converts an old [[lat, lon]] route into the encoded string and leaves new data alone', () => {
    const t = makeTrip();
    const legacy = { ...t, route: [[26.3, 89.4], [26.25, 89.42], [26.2, 89.45]] } as unknown as Trip;
    const fixed = normalizeTrip(legacy);
    expect(typeof fixed.route).toBe('string');
    expect(decodePolyline(fixed.route!)[1].lat).toBeCloseTo(26.25, 5);
    const modern = { ...t, route: encodePolyline([{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }]) };
    expect(normalizeTrip(modern)).toBe(modern);
    expect(normalizeTrip(t)).toBe(t); // no route at all
  });
  it('a received trip with an encoded route drives the live engine: road geometry decodes and projects', () => {
    const base = makeTrip({ path: ['cbe', 'dinhata'], currentKm: 0 });
    const route = encodePolyline([base.stops[0], base.stops[1]]);
    const trip: Trip = { ...base, route };
    const { line, scale } = routeLine(trip);
    expect(line).toHaveLength(2);
    expect(scale).toBeGreaterThan(1);
    const mid = { lat: (base.stops[0].lat + base.stops[1].lat) / 2, lon: (base.stops[0].lon + base.stops[1].lon) / 2, accuracy: 8, speedKmh: 40, ts: Date.now() };
    const r = applyFix(trip, mid, null);
    expect(r.accepted).toBe(true);
    expect(r.patch.currentKm).toBeGreaterThan(5);
  });
});

describe('every payload a trip can produce is Firestore-safe, end to end', () => {
  let fake: FakeGoogle;
  beforeEach(() => {
    fake = installFakeGoogle();
    vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
  });
  afterEach(() => {
    fake.remove();
    vi.unstubAllEnvs();
  });

  it('published -> activated -> pinged -> stop reached -> completed: all setDoc payloads pass the checker', async () => {
    const plan = await planRoadRoute({ placeId: 'pid-cbe', name: 'Cooch Behar Bus Stand', ...CBE }, { placeId: 'pid-dh', name: 'Dinhata Bus Stand', ...DINHATA }, fakePlace('ghughumari'));
    const now = Date.now();
    let trip: Trip = {
      id: 'WB63A1234-x', plate: 'WB 63 A 1234', operator: 'NBSTC', status: 'SCHEDULED', startStopId: plan.stops[0].id, endStopId: plan.stops.at(-1)!.id,
      startTime: now + 600000, banner: 'b', stops: plan.stops, route: plan.route, currentKm: 0, speedKmh: 0, lat: null, lon: null, crowd: 'SEATS',
      lastMoveAt: null, lastFixAt: null, createdAt: now, updatedAt: now,
    };
    const payloads: Trip[] = [trip];
    // activation exactly as useTripRunner builds it (demo flag is a boolean, never undefined)
    trip = { ...trip, status: 'ACTIVE', lat: plan.stops[0].lat, lon: plan.stops[0].lon, lastFixAt: now, demo: true };
    payloads.push(trip);
    // simulator pings along the stored route until completion
    const sim = new SimulatorTracker({ stops: trip.stops, route: trip.route, cruiseKmh: 45, speedup: 600, tickMs: 5 });
    let prev: GpsFix | null = null;
    await new Promise<void>((resolve) => {
      void sim.start((f) => {
        const r = applyFix(trip, f, prev);
        prev = f;
        if (!r.accepted) return;
        trip = { ...trip, ...r.patch } as Trip;
        payloads.push(trip);
        if (r.completed) {
          void sim.stop();
          resolve();
        }
      });
      setTimeout(resolve, 9000);
    });
    expect(trip.status).toBe('COMPLETED');
    expect(payloads.length).toBeGreaterThan(5);
    for (const p of payloads) {
      const data = tripToFirestore(p); // throws if not safe
      expect(firestoreProblems(data)).toEqual([]);
      expect(typeof data.route).toBe('string');
      expect(JSON.stringify(data)).not.toContain('undefined');
    }
    // the document that goes up is {trips: {id: trip}}: also clean
    expect(firestoreProblems({ trips: { [trip.id]: tripToFirestore(trip) } })).toEqual([]);
    // and a typical write is small (route string, not a big array)
    expect(JSON.stringify(tripToFirestore(payloads[1])).length).toBeLessThan(6000);
  }, 20000);
});

describe('live updates written by the Android trip service', () => {
  it('a native update has no updatedAt: the time of its GPS fix is the version, so it wins over an older copy', () => {
    const base = makeTrip({ updatedAt: 1000, lastFixAt: 1000 });
    const nativeWrite = { ...base, currentKm: 9.5, lastFixAt: 5000 } as Trip; // service patched currentKm + lastFixAt only
    expect(normalizeTrip(nativeWrite).updatedAt).toBe(5000);
  });
  it('leaves a normal trip untouched (same object) when updatedAt is already the latest', () => {
    const t = makeTrip({ updatedAt: 9000, lastFixAt: 8000 });
    expect(normalizeTrip(t)).toBe(t);
  });
  it('a COMPLETED write carries its own updatedAt', () => {
    const t = makeTrip({ status: 'COMPLETED', updatedAt: 7000, lastFixAt: 3000 });
    expect(normalizeTrip(t).updatedAt).toBe(7000);
  });
  it('isCompleteTrip rejects a record that only holds live fields (no published trip behind it)', () => {
    expect(isCompleteTrip(makeTrip())).toBe(true);
    expect(isCompleteTrip({ currentKm: 3, speedKmh: 40, lat: 26.3, lon: 89.4, lastFixAt: 1 })).toBe(false);
    expect(isCompleteTrip({ id: 'x', plate: 'WB', stops: [] })).toBe(false);
    expect(isCompleteTrip(null)).toBe(false);
  });
});
