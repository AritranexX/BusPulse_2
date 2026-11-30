import { Capacitor } from '@capacitor/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeBusTrip, type FakeBusTrip } from '../test/fakeBusTrip';
import { makeTrip } from '../test/helpers';

const h = vi.hoisted(() => ({ plugin: {} as Record<string, unknown> }));
vi.mock('./native/busTrip', () => ({ BusTrip: new Proxy({}, { get: (_t, k: string) => h.plugin[k] }) }));

import { createTracker, nativeTripOptions, NativeServiceTracker, WebTracker } from './tracker';
import type { TripEndedEvent } from './native/busTrip';

let fake: FakeBusTrip;
beforeEach(() => {
  fake = createFakeBusTrip({ fineLocation: true });
  h.plugin = fake.mocks as unknown as Record<string, unknown>;
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

const trip = makeTrip({ id: 'WB63A1234-lq2k3', status: 'SCHEDULED', route: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', currentKm: 0 });
const ended = (over: Partial<TripEndedEvent> = {}): TripEndedEvent => ({ tripId: trip.id, reason: 'arrived', currentKm: 21.4, ts: 1_766_000_000_000, delivered: true, ...over });

describe('nativeTripOptions: what Start Journey hands to the service', () => {
  it('trip id, district, plate, FINAL stop position, total km, route and resume km', () => {
    const o = nativeTripOptions({ ...trip, currentKm: 3.5 });
    const last = trip.stops[trip.stops.length - 1];
    expect(o).toMatchObject({
      tripId: 'WB63A1234-lq2k3',
      districtId: 'coochbehar',
      plate: 'WB 63 A 1234',
      finalStopLat: last.lat,
      finalStopLng: last.lon,
      totalTripKm: last.km,
      route: trip.route,
      startKm: 3.5,
    });
  });
});

describe('createTracker', () => {
  it('uses the native service only inside the Android app with trip options', () => {
    expect(createTracker({ simulator: false, native: nativeTripOptions(trip) })).toBeInstanceOf(NativeServiceTracker);
    expect(createTracker({ simulator: false })).toBeInstanceOf(WebTracker);
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    expect(createTracker({ simulator: false, native: nativeTripOptions(trip) })).toBeInstanceOf(WebTracker);
  });
});

describe('NativeServiceTracker', () => {
  const make = () => new NativeServiceTracker(nativeTripOptions(trip));

  it('listens first, then starts the service (so not even the first fix is missed)', async () => {
    await make().start(vi.fn(), vi.fn(), vi.fn());
    expect(fake.calls).toEqual(['listen:fix', 'listen:serviceError', 'listen:tripEnded', 'startTrip']);
    expect(fake.svc.running).toBe(trip.id);
  });

  it('forwards native fixes and service errors', async () => {
    const onFix = vi.fn();
    const onError = vi.fn();
    await make().start(onFix, onError);
    fake.emit('fix', { lat: 26.3, lon: 89.4, accuracy: 9, speedKmh: 37, ts: 123 });
    expect(onFix).toHaveBeenCalledWith({ lat: 26.3, lon: 89.4, accuracy: 9, speedKmh: 37, ts: 123 });
    fake.emit('serviceError', { message: 'GPS signal lost', fatal: false });
    expect(onError).toHaveBeenCalledWith('GPS signal lost');
  });

  it('reports the end of THIS trip (and acknowledges it), but ignores another trip', async () => {
    const onEnded = vi.fn();
    await make().start(vi.fn(), vi.fn(), onEnded);
    fake.emit('tripEnded', ended({ tripId: 'someone-else' }));
    expect(onEnded).not.toHaveBeenCalled();
    fake.emit('tripEnded', ended());
    expect(onEnded).toHaveBeenCalledWith(expect.objectContaining({ reason: 'arrived' }));
    expect(fake.mocks.acknowledgeEnded).toHaveBeenCalled();
  });

  it('a trip the service already finished while the app was closed is reported, not restarted', async () => {
    fake.svc.lastEnded = ended({ delivered: false });
    const onEnded = vi.fn();
    await make().start(vi.fn(), vi.fn(), onEnded);
    expect(onEnded).toHaveBeenCalledWith(expect.objectContaining({ tripId: trip.id }));
    expect(fake.mocks.startTrip).not.toHaveBeenCalled();
    expect(fake.mocks.acknowledgeEnded).toHaveBeenCalled();
    expect(fake.mocks.flushPending).toHaveBeenCalled(); // the COMPLETED write could not be sent offline: retry it
  });

  it('another trip\'s ended record does not stop this trip from starting', async () => {
    fake.svc.lastEnded = ended({ tripId: 'old-trip' });
    await make().start(vi.fn(), vi.fn(), vi.fn());
    expect(fake.mocks.startTrip).toHaveBeenCalled();
  });

  it('detach() stops listening but NEVER ends the trip; stop() ends it', async () => {
    const t = make();
    await t.start(vi.fn(), vi.fn());
    await t.detach();
    expect(fake.listenerCount('fix') + fake.listenerCount('serviceError') + fake.listenerCount('tripEnded')).toBe(0);
    expect(fake.mocks.stopTrip).not.toHaveBeenCalled();
    expect(fake.svc.running).toBe(trip.id); // still running natively

    const t2 = make();
    await t2.start(vi.fn(), vi.fn());
    await t2.stop();
    expect(fake.mocks.stopTrip).toHaveBeenCalledTimes(1);
    expect(fake.svc.running).toBeNull();
  });

  it('starting again for the same trip is idempotent (service already running carries on)', async () => {
    await make().start(vi.fn(), vi.fn());
    await make().start(vi.fn(), vi.fn());
    expect(fake.mocks.startTrip).toHaveBeenCalledTimes(2);
    expect(fake.svc.running).toBe(trip.id);
    expect(fake.mocks.stopTrip).not.toHaveBeenCalled();
  });

  it('if the service cannot start, listeners are removed and the error is thrown', async () => {
    fake.svc.startError = new Error('LOCATION_PERMISSION');
    await expect(make().start(vi.fn(), vi.fn())).rejects.toThrow('LOCATION_PERMISSION');
    expect(fake.listenerCount('fix')).toBe(0);
  });
});
