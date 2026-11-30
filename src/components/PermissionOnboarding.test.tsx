import { Capacitor } from '@capacitor/core';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeBusTrip, type FakeBusTrip } from '../test/fakeBusTrip';

const h = vi.hoisted(() => ({ plugin: {} as Record<string, unknown> }));
vi.mock('../lib/native/busTrip', () => ({ BusTrip: new Proxy({}, { get: (_t, k: string) => h.plugin[k] }) }));

import PermissionOnboarding from './PermissionOnboarding';
import { PERMS_FLAG_KEY, requestPermissionsModal } from '../lib/nativePermissions';

let fake: FakeBusTrip;
beforeEach(() => {
  localStorage.clear();
  fake = createFakeBusTrip();
  h.plugin = fake.mocks as unknown as Record<string, unknown>;
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

const modal = () => screen.queryByTestId('perm-modal');
const flag = () => localStorage.getItem(PERMS_FLAG_KEY);

describe('PermissionOnboarding (Android first launch)', () => {
  it('renders nothing in the browser/PWA', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    render(<PermissionOnboarding />);
    await act(async () => undefined);
    expect(modal()).toBeNull();
    expect(fake.mocks.checkTripPermissions).not.toHaveBeenCalled();
  });

  it('everything already granted: no modal, flag saved silently', async () => {
    Object.assign(fake.perms, { fineLocation: true, backgroundLocation: true, notifications: true, batteryOptimizationExempt: true });
    render(<PermissionOnboarding />);
    await waitFor(() => expect(flag()).toBe('done'));
    expect(modal()).toBeNull();
  });

  it('explains each of the three permissions and keeps Continue locked until all are allowed', async () => {
    render(<PermissionOnboarding />);
    expect(await screen.findByTestId('perm-modal')).toBeInTheDocument();
    expect(screen.getByTestId('perm-row-location')).toHaveTextContent(/Allow all the time/);
    expect(screen.getByTestId('perm-row-location')).toHaveTextContent(/screen is off or the app is closed/);
    expect(screen.getByTestId('perm-row-notifications')).toHaveTextContent(/Trip Live/);
    expect(screen.getByTestId('perm-row-battery')).toHaveTextContent(/budget phones/);
    expect(screen.getByTestId('perm-continue')).toBeDisabled();
    expect(flag()).toBeNull();
  });

  it('walks through location -> all the time, notifications, battery; then saves the flag and closes for good', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<PermissionOnboarding />);
    await screen.findByTestId('perm-modal');

    await user.click(screen.getByTestId('perm-allow-location'));
    await waitFor(() => expect(screen.getByTestId('perm-row-location')).toHaveAttribute('data-granted', 'true'));
    expect(fake.calls.filter((c) => c.startsWith('request'))).toEqual(['requestLocation', 'requestBackground']); // foreground first, then all-the-time

    await user.click(screen.getByTestId('perm-allow-notifications'));
    await waitFor(() => expect(screen.getByTestId('perm-row-notifications')).toHaveAttribute('data-granted', 'true'));
    expect(screen.getByTestId('perm-continue')).toBeDisabled();

    await user.click(screen.getByTestId('perm-allow-battery'));
    await waitFor(() => expect(screen.getByTestId('perm-continue')).toBeEnabled());
    expect(flag()).toBe('done'); // saved as soon as all three are granted

    await user.click(screen.getByTestId('perm-continue'));
    expect(modal()).toBeNull();

    // next launch: nothing
    unmount();
    fake.mocks.checkTripPermissions.mockClear();
    render(<PermissionOnboarding />);
    await act(async () => undefined);
    expect(modal()).toBeNull();
    expect(fake.mocks.checkTripPermissions).not.toHaveBeenCalled();
  });

  it('Android 11+: if "all the time" is not granted in the dialog it explains and offers the settings page', async () => {
    fake.grant.background = false;
    const user = userEvent.setup();
    render(<PermissionOnboarding />);
    await screen.findByTestId('perm-modal');
    await user.click(screen.getByTestId('perm-allow-location'));
    const hint = await screen.findByTestId('perm-hint');
    expect(hint).toHaveTextContent(/Allow all the time/);
    expect(screen.getByTestId('perm-row-location')).toHaveAttribute('data-granted', 'false');
    await user.click(within(hint).getByTestId('perm-open-settings'));
    expect(fake.mocks.openAppSettings).toHaveBeenCalled();
  });

  it('a denied location prompt says so and can be retried', async () => {
    fake.grant.location = false;
    const user = userEvent.setup();
    render(<PermissionOnboarding />);
    await screen.findByTestId('perm-modal');
    await user.click(screen.getByTestId('perm-allow-location'));
    expect(await screen.findByTestId('perm-hint')).toHaveTextContent(/Location was not allowed/);
    expect(fake.calls).not.toContain('requestBackground'); // never asks for "all the time" without location
    fake.grant.location = true;
    await user.click(screen.getByTestId('perm-allow-location'));
    await waitFor(() => expect(screen.getByTestId('perm-row-location')).toHaveAttribute('data-granted', 'true'));
  });

  it('battery refused: tells the person what to pick in the list', async () => {
    fake.grant.battery = false;
    const user = userEvent.setup();
    render(<PermissionOnboarding />);
    await screen.findByTestId('perm-modal');
    await user.click(screen.getByTestId('perm-allow-battery'));
    expect(await screen.findByTestId('perm-hint')).toHaveTextContent(/Unrestricted/);
  });

  it('"Not now" saves the flag so later launches never ask, but Start Journey can still open it on demand', async () => {
    const user = userEvent.setup();
    const first = render(<PermissionOnboarding />);
    await screen.findByTestId('perm-modal');
    await user.click(screen.getByTestId('perm-skip'));
    expect(modal()).toBeNull();
    expect(flag()).toBe('skipped');

    first.unmount();
    render(<PermissionOnboarding />);
    await act(async () => undefined);
    expect(modal()).toBeNull(); // launch: no nagging

    act(() => requestPermissionsModal()); // conductor taps Start Journey with location off
    expect(await screen.findByTestId('perm-modal')).toBeInTheDocument();
  });

  it('re-reads the real state when the person comes back from an Android settings screen', async () => {
    render(<PermissionOnboarding />);
    await screen.findByTestId('perm-modal');
    expect(screen.getByTestId('perm-row-notifications')).toHaveAttribute('data-granted', 'false');
    fake.perms.notifications = true; // changed in system settings
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(screen.getByTestId('perm-row-notifications')).toHaveAttribute('data-granted', 'true'));
  });
});
