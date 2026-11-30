import { Capacitor } from '@capacitor/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeBusTrip, type FakeBusTrip } from '../test/fakeBusTrip';

const h = vi.hoisted(() => ({ plugin: {} as Record<string, unknown> }));
vi.mock('./native/busTrip', () => ({ BusTrip: new Proxy({}, { get: (_t, k: string) => h.plugin[k] }) }));

import { allGranted, evaluateOnLaunch, PERMS_FLAG_KEY, readPermsFlag, writePermsFlag } from './nativePermissions';

let fake: FakeBusTrip;
beforeEach(() => {
  localStorage.clear();
  fake = createFakeBusTrip();
  h.plugin = fake.mocks as unknown as Record<string, unknown>;
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

const ALL = { fineLocation: true, backgroundLocation: true, notifications: true, batteryOptimizationExempt: true };

describe('one-time first-launch permission flow', () => {
  it('allGranted needs all three things (location + all the time, notifications, battery)', () => {
    expect(allGranted({ ...ALL, sdk: 34 })).toBe(true);
    for (const k of Object.keys(ALL) as Array<keyof typeof ALL>) expect(allGranted({ ...ALL, [k]: false, sdk: 34 })).toBe(false);
  });

  it('the browser/PWA never checks or shows anything', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    expect(await evaluateOnLaunch()).toEqual({ show: false, state: null });
    expect(fake.mocks.checkTripPermissions).not.toHaveBeenCalled();
  });

  it('first launch with everything already granted: no modal, flag saved', async () => {
    Object.assign(fake.perms, ALL);
    const d = await evaluateOnLaunch();
    expect(d.show).toBe(false);
    expect(readPermsFlag()).toBe('done');
  });

  it('first launch with something missing: shows the onboarding, flag not saved yet', async () => {
    Object.assign(fake.perms, ALL, { batteryOptimizationExempt: false });
    const d = await evaluateOnLaunch();
    expect(d.show).toBe(true);
    expect(d.state?.batteryOptimizationExempt).toBe(false);
    expect(readPermsFlag()).toBeNull();
  });

  it('after the flag exists the app never checks or prompts again, even if permissions are later removed', async () => {
    writePermsFlag('done');
    expect((await evaluateOnLaunch()).show).toBe(false);
    expect(fake.mocks.checkTripPermissions).not.toHaveBeenCalled(); // not even a silent check on later launches
    // and again on a third launch
    expect((await evaluateOnLaunch()).show).toBe(false);
  });

  it('"Not now" is remembered too: never nags on launch', async () => {
    writePermsFlag('skipped');
    expect((await evaluateOnLaunch()).show).toBe(false);
    expect(fake.mocks.checkTripPermissions).not.toHaveBeenCalled();
  });

  it('a broken plugin never traps the user behind a modal', async () => {
    fake.mocks.checkTripPermissions.mockRejectedValueOnce(new Error('plugin not implemented'));
    expect((await evaluateOnLaunch()).show).toBe(false);
  });

  it('ignores a corrupted flag value', () => {
    localStorage.setItem(PERMS_FLAG_KEY, 'maybe');
    expect(readPermsFlag()).toBeNull();
  });
});
