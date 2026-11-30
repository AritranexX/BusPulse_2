import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CBE, DINHATA, fakePlace, installFakeGoogle, type FakeGoogle } from '../test/fakeGoogle';
import { planRoadRoute } from './roadRoute';
import { applyFix, remainingKm } from './tripEngine';
import { SimulatorTracker } from './tracker';
import type { GpsFix, Trip } from './types';

describe('a whole journey over a planned route: region by region', () => {
  let fake: FakeGoogle;
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
    fake = installFakeGoogle();
  });
  afterEach(() => {
    fake.remove();
    vi.unstubAllEnvs();
  });

  it('crosses Ghughumari, Dhaluabari, Dewanhat in order; "approaching" always names the next place with a shrinking road distance; ends at the destination', async () => {
    const plan = await planRoadRoute({ placeId: 'pid-cbe', name: 'Cooch Behar Bus Stand', ...CBE }, { placeId: 'pid-dh', name: 'Dinhata Bus Stand', ...DINHATA }, fakePlace('ghughumari'));
    const now = Date.now();
    let trip: Trip = {
      id: 'T1', plate: 'WB 63 A 1234', operator: 'NBSTC', status: 'ACTIVE', startStopId: plan.stops[0].id, endStopId: plan.stops.at(-1)!.id,
      startTime: now, banner: 'b', stops: plan.stops.map((s, i) => (i === 0 ? { ...s, status: 'reached' as const } : s)), route: plan.route,
      currentKm: 0, speedKmh: 0, lat: plan.stops[0].lat, lon: plan.stops[0].lon, crowd: 'SEATS', lastMoveAt: now, lastFixAt: now, createdAt: now, updatedAt: now, demo: true,
    };

    const crossings: Array<{ name: string; atKm: number }> = [];
    const approaching: Array<{ next: string; left: number }> = [];
    const sim = new SimulatorTracker({ stops: trip.stops, route: trip.route, cruiseKmh: 45, speedup: 900, tickMs: 4 });
    let prev: GpsFix | null = null;
    await new Promise<void>((resolve) => {
      void sim.start((f) => {
        const before = trip;
        const r = applyFix(trip, f, prev);
        prev = f;
        if (!r.accepted) return;
        trip = { ...trip, ...r.patch } as Trip;
        trip.stops.forEach((s, i) => {
          if (s.status === 'reached' && before.stops[i].status !== 'reached') crossings.push({ name: s.name, atKm: trip.currentKm });
        });
        const nextIdx = trip.stops.findIndex((s) => s.status !== 'reached');
        if (nextIdx >= 0) approaching.push({ next: trip.stops[nextIdx].name, left: remainingKm(trip.stops[nextIdx], trip.currentKm) });
        if (r.completed) {
          void sim.stop();
          resolve();
        }
      });
      setTimeout(resolve, 15000);
    });

    expect(trip.status).toBe('COMPLETED');
    // every place after the start was crossed exactly once, in road order
    expect(crossings.map((c) => c.name)).toEqual(['Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    // a place is marked only once progress has reached its position (never early), and promptly (within one fix step)
    for (const c of crossings.slice(0, 3)) {
      const stop = plan.stops.find((s) => s.name === c.name)!;
      expect(c.atKm).toBeGreaterThanOrEqual(stop.km);
      expect(c.atKm - stop.km).toBeLessThan(0.6);
    }
    // "approaching" names places in order and the distance to the next one only ever shrinks within a leg
    const order = ['Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand'];
    let leg = 0;
    let last = Infinity;
    for (const a of approaching) {
      const idx = order.indexOf(a.next);
      expect(idx).toBeGreaterThanOrEqual(leg);
      if (idx > leg) {
        leg = idx;
        last = Infinity;
      }
      expect(a.left).toBeLessThanOrEqual(last + 0.001);
      last = a.left;
    }
    expect(new Set(approaching.map((a) => a.next))).toEqual(new Set(order));
  }, 25000);
});
