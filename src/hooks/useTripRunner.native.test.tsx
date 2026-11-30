import { Capacitor } from '@capacitor/core';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeBusTrip, type FakeBusTrip } from '../test/fakeBusTrip';
import { makeTrip } from '../test/helpers';

const h = vi.hoisted(() => ({ plugin: {} as Record<string, unknown> }));
vi.mock('../lib/native/busTrip', () => ({ BusTrip: new Proxy({}, { get: (_t, k: string) => h.plugin[k] }) }));

import { useTripRunner } from './useTripRunner';
import { TripStore } from '../lib/store';
import { SHOW_PERMISSIONS_EVENT } from '../lib/nativePermissions';
import { kvDel, kvGet, KV } from '../lib/kv';
import type { Trip } from '../lib/types';

let fake: FakeBusTrip;
let store: TripStore;
const opts = { demoMode: false, simulator: false, speedup: 1, cruiseKmh: 45 };
const ALL = { fineLocation: true, backgroundLocation: true, notifications: true, batteryOptimizationExempt: true };
const scheduled = (over: Partial<Trip> = {}) => makeTrip({ id: 'WB63A1234-lq2k3', status: 'SCHEDULED', ...over });

beforeEach(async () => {
  localStorage.clear();
  await kvDel(KV.activeTrip);
  fake = createFakeBusTrip(ALL);
  h.plugin = fake.mocks as unknown as Record<string, unknown>;
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
  store = new TripStore();
  store.clearLocalForTests();
});
afterEach(() => {
  store.clearLocalForTests();
  vi.restoreAllMocks();
});

const mount = (t: Trip) => renderHook(() => useTripRunner(t, store, opts));
/** A GPS fix as the native service reports it: on the road `km` of the way to the last stop (straight-line interpolation). */
const fixAt = (t: Trip, fraction: number) => {
  const a = t.stops[0];
  const b = t.stops[t.stops.length - 1];
  return { lat: a.lat + (b.lat - a.lat) * fraction, lon: a.lon + (b.lon - a.lon) * fraction, accuracy: 8, speedKmh: 40, ts: Date.now() };
};

describe('Start Journey in the Android app', () => {
  it('starts the native service once with the trip, final stop and total km; no web GPS involved', async () => {
    const t = scheduled();
    const { result } = mount(t);
    let ok = false;
    await act(async () => {
      ok = await result.current.activate();
    });
    expect(ok).toBe(true);
    expect(fake.mocks.startTrip).toHaveBeenCalledTimes(1);
    const last = t.stops[t.stops.length - 1];
    expect(fake.svc.startOptions[0]).toMatchObject({ tripId: t.id, districtId: 'coochbehar', plate: t.plate, finalStopLat: last.lat, finalStopLng: last.lon, totalTripKm: last.km });
    expect(result.current.trip?.status).toBe('ACTIVE');
    expect(result.current.trip?.stops[0].status).toBe('reached');
    expect(result.current.state.trackerKind).toBe('native-service');
    expect(result.current.state.message).toBeNull();
  });

  it('location switched off: asks for the permission screen and does NOT go live', async () => {
    fake.perms.fineLocation = false;
    const shown = vi.fn();
    window.addEventListener(SHOW_PERMISSIONS_EVENT, shown);
    const { result } = mount(scheduled());
    let ok = true;
    await act(async () => {
      ok = await result.current.activate();
    });
    window.removeEventListener(SHOW_PERMISSIONS_EVENT, shown);
    expect(ok).toBe(false);
    expect(shown).toHaveBeenCalled();
    expect(fake.mocks.startTrip).not.toHaveBeenCalled();
    expect(result.current.trip?.status).toBe('SCHEDULED');
    expect(result.current.state.message).toMatch(/Location is off/);
  });

  it('missing "all the time" / battery only warns; the trip still starts', async () => {
    fake.perms.backgroundLocation = false;
    const { result } = mount(scheduled());
    await act(async () => {
      await result.current.activate();
    });
    expect(result.current.trip?.status).toBe('ACTIVE');
    expect(result.current.state.message).toMatch(/Allow all the time/);
  });

  it('if the service cannot start the trip goes back to scheduled instead of staying "live" untracked', async () => {
    fake.svc.startError = new Error('Android would not allow it');
    const { result } = mount(scheduled());
    let ok = true;
    await act(async () => {
      ok = await result.current.activate();
    });
    expect(ok).toBe(false);
    expect(result.current.trip?.status).toBe('SCHEDULED');
    expect(result.current.state.message).toMatch(/Could not start the live-trip service: Android would not allow it/);
    expect(await kvGet(KV.activeTrip)).toBeUndefined();
  });
});

describe('while the native service runs', () => {
  it('mirrors its fixes on screen and keeps routine updates local (the service writes them to Firestore)', async () => {
    const t = scheduled();
    const put = vi.spyOn(store, 'put');
    const { result } = mount(t);
    await act(async () => {
      await result.current.activate();
    });
    put.mockClear();
    act(() => fake.emit('fix', fixAt(t, 0.5)));
    await waitFor(() => expect(result.current.trip!.currentKm).toBeGreaterThan(0));
    const calls = put.mock.calls.filter(([tr]) => tr.currentKm > 0);
    expect(calls.length).toBeGreaterThan(0);
    for (const [, o] of calls) expect(o).toMatchObject({ force: false, remote: false });
  });

  it('the service reaching the final stop completes the trip: all stops reached, COMPLETED, listeners released', async () => {
    const t = scheduled();
    const { result } = mount(t);
    await act(async () => {
      await result.current.activate();
    });
    act(() => fake.emit('tripEnded', { tripId: t.id, reason: 'arrived', currentKm: 0, ts: Date.now(), delivered: true }));
    await waitFor(() => expect(result.current.trip?.status).toBe('COMPLETED'));
    const total = t.stops[t.stops.length - 1].km;
    expect(result.current.trip?.currentKm).toBe(total);
    expect(result.current.trip?.stops.every((s) => s.status === 'reached')).toBe(true);
    expect(result.current.state.message).toMatch(/Arrived/);
    expect(await kvGet(KV.activeTrip)).toBeUndefined();
    expect(fake.mocks.stopTrip).not.toHaveBeenCalled(); // it had already stopped itself
    expect(fake.listenerCount('fix')).toBe(0);
  });

  it('End Trip stops the service and marks the trip COMPLETED', async () => {
    const t = scheduled();
    const { result } = mount(t);
    await act(async () => {
      await result.current.activate();
    });
    act(() => fake.emit('fix', fixAt(t, 0.3)));
    await act(async () => {
      await result.current.endTrip();
    });
    expect(fake.mocks.stopTrip).toHaveBeenCalledTimes(1);
    expect(result.current.trip?.status).toBe('COMPLETED');
    expect(result.current.trip?.speedKmh).toBe(0);
    expect(await kvGet(KV.activeTrip)).toBeUndefined();
  });

  it('leaving the screen (unmount) NEVER ends the trip: the service keeps running', async () => {
    const t = scheduled();
    const { result, unmount } = mount(t);
    await act(async () => {
      await result.current.activate();
    });
    unmount();
    await act(async () => undefined);
    expect(fake.mocks.stopTrip).not.toHaveBeenCalled();
    expect(fake.svc.running).toBe(t.id);
    expect(fake.listenerCount('fix')).toBe(0);
  });

  it('restarting the tracker (hot reload / StrictMode double-mount) never ends the trip either', async () => {
    const t = scheduled();
    const { result } = mount(t);
    await act(async () => {
      await result.current.activate();
    });
    await act(async () => {
      await result.current.startTracker(result.current.trip!);
      await result.current.startTracker(result.current.trip!);
    });
    expect(fake.mocks.stopTrip).not.toHaveBeenCalled();
    expect(fake.svc.running).toBe(t.id);
    expect(fake.listenerCount('fix')).toBe(1); // exactly one live listener, not a pile
  });
});

describe('reopening the app', () => {
  it('trip still running natively: reconnects without starting a second service', async () => {
    const t = makeTrip({ id: 'WB63A1234-lq2k3', status: 'ACTIVE', currentKm: 7 });
    fake.svc.running = t.id;
    const { result } = mount(t);
    await act(async () => {
      await result.current.startTracker(t);
    });
    expect(fake.mocks.startTrip).toHaveBeenCalledTimes(1);
    expect(fake.svc.running).toBe(t.id);
    expect(result.current.state.trackerKind).toBe('native-service');
    act(() => fake.emit('fix', fixAt(t, 0.8)));
    await waitFor(() => expect(result.current.trip!.currentKm).toBeGreaterThan(7));
  });

  it('the service finished the trip while the app was closed: shows it completed, does not restart GPS', async () => {
    const t = makeTrip({ id: 'WB63A1234-lq2k3', status: 'ACTIVE', currentKm: 12 });
    fake.svc.lastEnded = { tripId: t.id, reason: 'arrived', currentKm: 21.4, ts: Date.now(), delivered: false };
    const { result } = mount(t);
    await act(async () => {
      await result.current.startTracker(t);
    });
    await waitFor(() => expect(result.current.trip?.status).toBe('COMPLETED'));
    expect(fake.mocks.startTrip).not.toHaveBeenCalled();
    expect(fake.mocks.flushPending).toHaveBeenCalled();
    expect(result.current.trip?.currentKm).toBe(t.stops[t.stops.length - 1].km);
  });
});
