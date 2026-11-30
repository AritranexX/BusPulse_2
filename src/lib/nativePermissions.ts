import { Capacitor } from '@capacitor/core';
import { BusTrip, type TripPermissionState } from './native/busTrip';

/**
 * One-time first-launch permission flow for the Android app.
 *
 * Three things keep a live trip alive on budget phones: (1) location "Allow all the time", (2) notifications (the
 * persistent "Trip Live" notice), (3) the battery-optimisation exemption. They are asked ONCE:
 *  - first launch, all three already granted  -> flag saved, nothing shown
 *  - first launch, something missing          -> onboarding modal; flag saved when all three are granted
 *  - "Not now"                                -> flag saved too, so later launches never ask again
 * After the flag exists the app never opens the permission screens on its own. The only later exception is the
 * conductor tapping Start Journey while location itself is off (the trip cannot run without it).
 */
export const PERMS_FLAG_KEY = 'bp.nativePerms.v1';
export type PermsFlag = 'done' | 'skipped';

export const SHOW_PERMISSIONS_EVENT = 'bp:show-permissions';

export const allGranted = (s: TripPermissionState): boolean => s.fineLocation && s.backgroundLocation && s.notifications && s.batteryOptimizationExempt;

export function readPermsFlag(): PermsFlag | null {
  try {
    const v = localStorage.getItem(PERMS_FLAG_KEY);
    return v === 'done' || v === 'skipped' ? v : null;
  } catch {
    return null;
  }
}

export function writePermsFlag(v: PermsFlag): void {
  try {
    localStorage.setItem(PERMS_FLAG_KEY, v);
  } catch {
    /* private mode: the worst case is one extra check next launch */
  }
}

export interface LaunchDecision {
  /** Open the onboarding modal. */
  show: boolean;
  state: TripPermissionState | null;
}

/** Runs once per app launch. Never prompts by itself. */
export async function evaluateOnLaunch(): Promise<LaunchDecision> {
  if (!Capacitor.isNativePlatform()) return { show: false, state: null };
  if (readPermsFlag()) return { show: false, state: null }; // done or skipped: never nag
  let state: TripPermissionState;
  try {
    state = await BusTrip.checkTripPermissions();
  } catch {
    return { show: false, state: null }; // plugin unavailable: do not trap the user behind a modal
  }
  if (allGranted(state)) {
    writePermsFlag('done');
    return { show: false, state };
  }
  return { show: true, state };
}

/** Ask the (already mounted) onboarding modal to open, e.g. when Start Journey finds location switched off. */
export function requestPermissionsModal(): void {
  window.dispatchEvent(new CustomEvent(SHOW_PERMISSIONS_EVENT));
}
