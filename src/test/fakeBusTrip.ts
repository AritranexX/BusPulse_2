import { vi } from 'vitest';
import type { BusTripPlugin, TripEndedEvent, TripPermissionState } from '../lib/native/busTrip';

/**
 * A scriptable stand-in for the Android "BusTrip" plugin. Permission requests succeed or fail according to `grant`,
 * `emit()` plays events from the native service, and `calls` records the order things happened in.
 */
export function createFakeBusTrip(initial: Partial<TripPermissionState> = {}) {
  const perms: TripPermissionState = { fineLocation: false, backgroundLocation: false, notifications: false, batteryOptimizationExempt: false, sdk: 34, ...initial };
  const grant = { location: true, background: true, notifications: true, battery: true };
  const calls: string[] = [];
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const svc = { running: null as string | null, lastEnded: undefined as TripEndedEvent | undefined, startError: null as Error | null, startOptions: [] as unknown[] };
  const snap = () => ({ ...perms });

  const plugin = {
    checkTripPermissions: vi.fn(async () => snap()),
    requestLocationPermission: vi.fn(async () => {
      calls.push('requestLocation');
      if (grant.location) perms.fineLocation = true;
      return snap();
    }),
    requestBackgroundLocationPermission: vi.fn(async () => {
      calls.push('requestBackground');
      if (grant.background && perms.fineLocation) perms.backgroundLocation = true;
      return snap();
    }),
    requestNotificationPermission: vi.fn(async () => {
      calls.push('requestNotifications');
      if (grant.notifications) perms.notifications = true;
      return snap();
    }),
    requestBatteryExemption: vi.fn(async () => {
      calls.push('requestBattery');
      if (grant.battery) perms.batteryOptimizationExempt = true;
      return snap();
    }),
    openAppSettings: vi.fn(async () => {
      calls.push('openSettings');
      return snap();
    }),
    startTrip: vi.fn(async (o: { tripId: string }) => {
      calls.push('startTrip');
      svc.startOptions.push(o);
      if (svc.startError) throw svc.startError;
      const already = svc.running === o.tripId;
      svc.running = o.tripId;
      return { running: true, alreadyRunning: already };
    }),
    stopTrip: vi.fn(async () => {
      calls.push('stopTrip');
      const was = svc.running !== null;
      svc.running = null;
      return { wasRunning: was };
    }),
    getTripState: vi.fn(async () => ({ running: svc.running !== null, tripId: svc.running ?? undefined, lastEnded: svc.lastEnded })),
    acknowledgeEnded: vi.fn(async () => {
      calls.push('acknowledgeEnded');
      svc.lastEnded = undefined;
    }),
    flushPending: vi.fn(async () => {
      calls.push('flushPending');
      return { done: true };
    }),
    addListener: vi.fn(async (event: string, cb: (e: unknown) => void) => {
      calls.push(`listen:${event}`);
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(cb);
      return { remove: async () => void listeners.get(event)?.delete(cb) };
    }),
  };

  return {
    plugin: plugin as unknown as BusTripPlugin,
    mocks: plugin,
    perms,
    grant,
    calls,
    svc,
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
    emit: (event: string, payload: unknown) => listeners.get(event)?.forEach((cb) => cb(payload)),
  };
}

export type FakeBusTrip = ReturnType<typeof createFakeBusTrip>;
