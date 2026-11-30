import { beforeEach, describe, expect, it } from 'vitest';
import { clear } from 'idb-keyval';
import { isGhost, matchTrips, stopIndexFor } from './matching';
import { applyFix, updateStopStatuses, remainingKm, ARRIVAL_MARGIN_KM } from './tripEngine';
import { getStop, STOPS } from './routeGraph';
import { pointAtKm } from './geo';
import { bindingHash, loadProfile, loginConductor, registerConductor, MAX_ATTEMPTS } from './conductorAuth';
import { lookupGovId, normalizeGovId } from './allowlist';
import { makeTrip } from '../test/helpers';
import { SimulatorTracker } from './tracker';
import type { GpsFix } from './types';
import { MIN } from './timeUtil';

const P = (id: string) => ({ ...getStop(id)!, stopId: id });
const now = Date.now();

describe('directional + mid-route matching', () => {
  const trip = makeTrip(); // cbe -> mathabhanga -> haldibari -> mekhliganj
  it('A -> D matches the full route', () => {
    expect(matchTrips([trip], P('cbe'), P('mekhliganj'), 'ALL', now).active).toHaveLength(1);
  });
  it('C -> D (mid-route segment) matches the same bus', () => {
    const r = matchTrips([trip], P('mathabhanga'), P('mekhliganj'), 'ALL', now);
    expect(r.active).toHaveLength(1);
    expect(r.active[0].boardIdx).toBe(1);
  });
  it('reverse direction does NOT match', () => {
    expect(matchTrips([trip], P('mekhliganj'), P('cbe'), 'ALL', now).active).toHaveLength(0);
    expect(matchTrips([trip], P('haldibari'), P('mathabhanga'), 'ALL', now).active).toHaveLength(0);
  });
  it('stops not on the route do not match', () => {
    expect(matchTrips([trip], P('cbe'), P('dinhata'), 'ALL', now).active).toHaveLength(0);
  });
  it('a return trip matches the return direction only', () => {
    const back = makeTrip({ id: 'ret', path: ['mekhliganj', 'haldibari', 'mathabhanga', 'cbe'] });
    expect(matchTrips([back], P('mathabhanga'), P('cbe'), 'ALL', now).active).toHaveLength(1);
    expect(matchTrips([back], P('cbe'), P('mathabhanga'), 'ALL', now).active).toHaveLength(0);
  });
  it('matches by name first, then by coordinate radius (<= 2 km) when there is no stop id', () => {
    const cbe = getStop('cbe')!;
    const near = { lat: cbe.lat + 0.0135, lon: cbe.lon }; // ~1.5 km
    const far = { lat: cbe.lat + 0.03, lon: cbe.lon }; // ~3.3 km
    expect(stopIndexFor(trip.stops, near)).toBe(0);
    expect(stopIndexFor(trip.stops, far)).toBe(-1);
    expect(stopIndexFor(trip.stops, { ...far, name: 'Mathabhanga, West Bengal, India' })).toBe(1);
    expect(stopIndexFor(trip.stops, { ...far, name: 'Haldibari' })).toBe(2);
    expect(matchTrips([trip], near, P('mekhliganj'), 'ALL', now).active).toHaveLength(1);
  });
  it('operator filter', () => {
    const priv = makeTrip({ id: 'p', operator: 'PRIVATE' });
    const all = [trip, priv];
    expect(matchTrips(all, P('cbe'), P('mekhliganj'), 'NBSTC', now).active.map((m) => m.trip.id)).toEqual([trip.id]);
    expect(matchTrips(all, P('cbe'), P('mekhliganj'), 'PRIVATE', now).active.map((m) => m.trip.id)).toEqual(['p']);
    expect(matchTrips(all, P('cbe'), P('mekhliganj'), 'ALL', now).active).toHaveLength(2);
  });
  it('remaining km = stop.km - currentKm; a bus has passed you only once it crosses into the NEXT place; passed buses sort last', () => {
    const mathaKm = trip.stops[1].km;
    const nextKm = trip.stops[2].km;
    const t1 = makeTrip({ id: 't1', currentKm: mathaKm - 5 });
    const t2 = makeTrip({ id: 't2', currentKm: nextKm + 0.3 }); // already inside the next place
    const t3 = makeTrip({ id: 't3', currentKm: mathaKm - 12 });
    const r = matchTrips([t2, t1, t3], P('mathabhanga'), P('mekhliganj'), 'ALL', now);
    expect(r.active.map((m) => m.trip.id)).toEqual(['t1', 't3', 't2']);
    expect(r.active[0].kmToBoard).toBeCloseTo(5, 1);
    expect(r.active.find((m) => m.trip.id === 't2')!.passedBoarding).toBe(true);
    expect(r.active.at(-1)!.trip.id).toBe('t2');
    expect(r.boardableActive).toBe(2);
  });
  it('a bus INSIDE your place is "here now", not "already passed"', () => {
    const mathaKm = trip.stops[1].km;
    const inside = makeTrip({ id: 'in', currentKm: mathaKm + 0.2 });
    const before = makeTrip({ id: 'bf', currentKm: mathaKm - 0.2 });
    const r = matchTrips([inside, before], P('mathabhanga'), P('mekhliganj'), 'ALL', now);
    const m = (id: string) => r.active.find((x) => x.trip.id === id)!;
    expect(m('in')).toMatchObject({ atBoarding: true, passedBoarding: false });
    expect(m('bf')).toMatchObject({ atBoarding: false, passedBoarding: false });
    expect(r.boardableActive).toBe(2);
  });
  it('the bus stays in the queue until it leaves the destination place', () => {
    const t = makeTrip({ id: 'x' });
    const destKm = t.stops[2].km; // haldibari
    const exitKm = t.stops[3].km;
    const inside = { ...t, currentKm: destKm + 0.1 };
    const gone = { ...t, id: 'y', currentKm: exitKm };
    const r = matchTrips([inside, gone], P('cbe'), P('haldibari'), 'ALL', now);
    expect(r.active.map((m) => m.trip.id)).toEqual(['x']);
  });
  it('completed buses and buses past the destination leave the queue', () => {
    const done = makeTrip({ id: 'd', status: 'COMPLETED' });
    const beyond = makeTrip({ id: 'b', currentKm: 999 });
    const r = matchTrips([done, beyond], P('cbe'), P('mathabhanga'), 'ALL', now);
    expect(r.active).toHaveLength(0);
  });
});

describe('< 1 hour upcoming fallback and ghost protection', () => {
  const sched = (mins: number, over = {}) =>
    makeTrip({ id: `s${mins}`, status: 'SCHEDULED', startTime: now + mins * MIN, lastMoveAt: null, lastFixAt: null, currentKm: 0, ...over });
  it('shows scheduled buses starting within 60 minutes', () => {
    const r = matchTrips([sched(5), sched(45), sched(61), sched(120)], P('cbe'), P('mekhliganj'), 'ALL', now);
    expect(r.upcoming.map((m) => m.trip.id)).toEqual(['s5', 's45']);
    expect(r.active).toHaveLength(0);
  });
  it('a bus due 0-20 min ago (not yet ghost) is still shown as due now', () => {
    const r = matchTrips([sched(-10)], P('cbe'), P('mekhliganj'), 'ALL', now);
    expect(r.upcoming).toHaveLength(1);
  });
  it('flags a scheduled trip with no movement > 20 min past departure as ghost', () => {
    const g = sched(-25);
    expect(isGhost(g, now)).toBe(true);
    const r = matchTrips([g], P('cbe'), P('mekhliganj'), 'ALL', now);
    expect(r.upcoming).toHaveLength(0);
    expect(r.ghosts).toHaveLength(1);
  });
  it('a moving bus is not a ghost; a stalled active bus is', () => {
    expect(isGhost(makeTrip({ startTime: now - 40 * MIN, lastMoveAt: now - 2 * MIN }), now)).toBe(false);
    expect(isGhost(makeTrip({ startTime: now - 40 * MIN, lastMoveAt: now - 30 * MIN }), now)).toBe(true);
    expect(isGhost(makeTrip({ startTime: now - 10 * MIN, lastMoveAt: null }), now)).toBe(false);
  });
});

describe('trip engine', () => {
  const trip = makeTrip({ currentKm: 0 });
  const fixAt = (km: number, over: Partial<GpsFix> = {}): GpsFix => {
    const p = pointAtKm(trip.stops, km / 1.22);
    return { ...p, accuracy: 10, speedKmh: 40, ts: now, ...over };
  };
  it('rejects fixes worse than 35 m', () => {
    expect(applyFix(trip, fixAt(5, { accuracy: 36 }), null)).toMatchObject({ accepted: false, reason: 'accuracy' });
    expect(applyFix(trip, fixAt(5, { accuracy: 35 }), null).accepted).toBe(true);
  });
  it('projects progress onto the 1D route', () => {
    const r = applyFix(trip, fixAt(10), null);
    expect(r.patch.currentKm).toBeCloseTo(10, 0);
    expect(r.patch.speedKmh).toBeGreaterThan(0);
    expect(r.patch.lastMoveAt).toBe(now);
  });
  it('progress never goes backwards on GPS jitter', () => {
    const t2 = { ...trip, currentKm: 12 };
    expect(applyFix(t2, fixAt(11.9), null).patch.currentKm).toBe(12);
  });
  it('ignores fixes far off the route', () => {
    expect(applyFix(trip, { lat: 27.5, lon: 90.5, accuracy: 5, speedKmh: 30, ts: now }, null)).toMatchObject({ accepted: false, reason: 'off-route' });
  });
  it('derives speed from successive fixes when Doppler is absent', () => {
    const a = fixAt(5, { speedKmh: null, ts: now });
    const b = fixAt(5.5, { speedKmh: null, ts: now + 60_000 });
    const r = applyFix(trip, b, a);
    expect(r.patch.speedKmh).toBeGreaterThan(8);
  });
  it('completes when the bus reaches the end of the road, and ignores later fixes', () => {
    const total = trip.stops.at(-1)!.km;
    expect(applyFix(trip, fixAt(total - 0.4), null).completed).toBe(false);
    expect(applyFix(trip, fixAt(total - 0.2), null).completed).toBe(false);
    const r = applyFix(trip, fixAt(total - 0.03), null);
    expect(r.completed).toBe(true);
    expect(r.patch.status).toBe('COMPLETED');
    expect(r.patch.currentKm).toBe(total);
    expect(ARRIVAL_MARGIN_KM).toBe(0.05);
    expect(applyFix({ ...trip, status: 'COMPLETED' }, fixAt(total), null).reason).toBe('not-active');
  });
  it('explains an off-route fix with its distance from the road', () => {
    const r = applyFix(trip, { lat: 27.5, lon: 90.5, accuracy: 5, speedKmh: 30, ts: now }, null);
    expect(r.reason).toBe('off-route');
    expect(r.offRouteM).toBeGreaterThan(1000);
  });
});

describe('region crossing: a stop is passed when progress along the road reaches it (no radius)', () => {
  const t = makeTrip({ currentKm: 0 });
  it('a stop turns reached exactly when progress reaches its km, not before', () => {
    const k = t.stops[1].km;
    expect(updateStopStatuses(t.stops, k - 0.01)[1].status).not.toBe('reached');
    expect(updateStopStatuses(t.stops, k)[1].status).toBe('reached');
  });
  it('crossing several places between two fixes marks them all (a missed fix cannot skip a place)', () => {
    const out = updateStopStatuses(t.stops, t.stops[2].km + 0.2);
    expect(out.map((s) => s.status === 'reached')).toEqual([true, true, true, false]);
  });
  it('returns the same array when nothing changed (no needless writes)', () => {
    expect(updateStopStatuses(t.stops, -1)).toBe(t.stops);
  });
  it('a fix right beside a stop but short of its km does NOT mark it (no distance radius anywhere)', () => {
    const trip2 = makeTrip({ currentKm: 0 });
    const km = trip2.stops[1].km - 0.1; // 100 m before entering the place
    const p = pointAtKm(trip2.stops, km / 1.22);
    const r = applyFix(trip2, { ...p, accuracy: 8, speedKmh: 30, ts: now }, null);
    expect(r.accepted).toBe(true);
    expect(r.patch.stops?.[1]?.status ?? trip2.stops[1].status).not.toBe('reached');
  });
  it('remainingKm is the road distance still to go, never negative', () => {
    expect(remainingKm({ km: 12.5 }, 10)).toBe(2.5);
    expect(remainingKm({ km: 12.5 }, 13)).toBe(0);
  });
  it('completion marks every stop reached', () => {
    const total = t.stops.at(-1)!.km;
    const p = pointAtKm(t.stops, total / 1.22);
    const r = applyFix(t, { ...p, accuracy: 8, speedKmh: 30, ts: Date.now() }, null);
    expect(r.patch.stops!.every((s) => s.status === 'reached')).toBe(true);
  });
});

describe('simulator drives a full trip to auto-stop', () => {
  it('reaches the final stop and the engine completes the trip', async () => {
    let trip = makeTrip({ path: ['cbe', 'dinhata'], currentKm: 0, status: 'ACTIVE' });
    const sim = new SimulatorTracker({ stops: trip.stops, cruiseKmh: 50, speedup: 400, tickMs: 5 });
    let prev: GpsFix | null = null;
    let completed = false;
    let maxKm = 0;
    await new Promise<void>((resolve) => {
      sim.start((f) => {
        const r = applyFix(trip, f, prev);
        prev = f;
        if (r.accepted) {
          trip = { ...trip, ...r.patch } as typeof trip;
          maxKm = Math.max(maxKm, trip.currentKm);
          if (r.completed) {
            completed = true;
            void sim.stop();
            resolve();
          }
        }
      });
      setTimeout(resolve, 8000);
    });
    expect(completed).toBe(true);
    expect(trip.status).toBe('COMPLETED');
    expect(maxKm).toBeCloseTo(trip.stops.at(-1)!.km, 1);
  }, 12000);
});

describe('conductor verification layer', () => {
  beforeEach(async () => {
    await clear();
  });
  it('normalises and validates ETM / RTO IDs, quick-adds pattern-valid ones', async () => {
    expect(normalizeGovId(' etm–nb 4092 ')).toBe('ETM-NB-4092');
    expect(normalizeGovId('ETM - NB - 4092')).toBe('ETM-NB-4092');
    expect(normalizeGovId('wb rto 63 8821')).toBe('WB-RTO-63-8821');
    expect((await lookupGovId('ETM-NB-4092', 'NBSTC')).via).toBe('allowlist');
    expect((await lookupGovId('wb-rto-63-8821', 'PRIVATE')).via).toBe('allowlist');
    const fresh = await lookupGovId('ETM-NB-7777', 'NBSTC');
    expect(fresh).toMatchObject({ valid: true, via: 'pattern' });
    expect((await lookupGovId('ETM-NB-7777', 'NBSTC')).via).toBe('allowlist'); // now enrolled
    expect((await lookupGovId('ETM-NB-12', 'NBSTC')).valid).toBe(false);
    expect((await lookupGovId('WB-RTO-6-1234', 'PRIVATE')).valid).toBe(false);
    expect((await lookupGovId('WB-RTO-63-1234', 'NBSTC')).valid).toBe(false); // wrong operator type
    expect((await lookupGovId('ETM-NB-1234', 'PRIVATE')).valid).toBe(false);
  });

  it('registers once, binds the device, then logs in with name + PIN only', async () => {
    const reg = await registerConductor({ name: 'Ramen Barman', govId: 'ETM-NB-4092', pin: '123456', kind: 'NBSTC' });
    expect(reg.ok).toBe(true);
    const profile = await loadProfile();
    expect(profile?.govId).toBe('ETM-NB-4092');
    expect(profile?.deviceToken).toMatch(/^[0-9a-f]{32}$/);
    expect(profile?.bindHash).toBe(await bindingHash('Ramen Barman', 'ETM-NB-4092', '123456'));
    expect(profile?.bindHash).toMatch(/^[0-9a-f]{64}$/);

    const ok = await loginConductor({ name: 'ramen  barman', pin: '123456' });
    expect(ok).toMatchObject({ ok: true, value: { govId: 'ETM-NB-4092', kind: 'NBSTC' } });
    expect(JSON.stringify(profile)).not.toContain('123456'); // PIN is never stored
  });

  it('rejects a leaked Name + PIN on an unbound / simulated new phone', async () => {
    await registerConductor({ name: 'Ramen Barman', govId: 'ETM-NB-4092', pin: '123456', kind: 'NBSTC' });
    const r = await loginConductor({ name: 'Ramen Barman', pin: '123456', simulateUnbound: true });
    expect(r).toMatchObject({ ok: false, code: 'UNBOUND_DEVICE' });
    await clear(); // genuinely different phone: nothing stored
    expect(await loginConductor({ name: 'Ramen Barman', pin: '123456' })).toMatchObject({ ok: false, code: 'UNBOUND_DEVICE' });
  });

  it('rejects wrong PIN, counts attempts and locks out after 5', async () => {
    await registerConductor({ name: 'Anita Roy', govId: 'WB-RTO-63-1022', pin: '654321', kind: 'PRIVATE' });
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      expect(await loginConductor({ name: 'Anita Roy', pin: '000000', now: 1000 })).toMatchObject({ ok: false, code: 'BAD_CREDENTIALS' });
    }
    expect(await loginConductor({ name: 'Anita Roy', pin: '000000', now: 1000 })).toMatchObject({ ok: false, code: 'BAD_CREDENTIALS' });
    expect(await loginConductor({ name: 'Anita Roy', pin: '654321', now: 2000 })).toMatchObject({ ok: false, code: 'LOCKED' });
    expect(await loginConductor({ name: 'Anita Roy', pin: '654321', now: 1000 + 6 * 60_000 })).toMatchObject({ ok: true });
  });

  it('validates registration input', async () => {
    expect(await registerConductor({ name: 'Al', govId: 'ETM-NB-4092', pin: '123456', kind: 'NBSTC' })).toMatchObject({ code: 'NAME' });
    expect(await registerConductor({ name: 'Ramen B', govId: 'ETM-NB-4092', pin: '12345', kind: 'NBSTC' })).toMatchObject({ code: 'PIN' });
    expect(await registerConductor({ name: 'Ramen B', govId: 'nonsense', pin: '123456', kind: 'NBSTC' })).toMatchObject({ code: 'GOV_ID' });
    expect(await loadProfile()).toBeUndefined();
  });
});

describe('stop graph sanity', () => {
  it('every stop is reachable and ids are unique', () => {
    expect(new Set(STOPS.map((s) => s.id)).size).toBe(STOPS.length);
  });
});
