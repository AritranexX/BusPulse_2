import { useCallback, useEffect, useState } from 'react';
import { BatteryCharging, Bell, Check, MapPin, Settings } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { BusTrip, type TripPermissionState } from '../lib/native/busTrip';
import { allGranted, evaluateOnLaunch, SHOW_PERMISSIONS_EVENT, writePermsFlag } from '../lib/nativePermissions';

type Row = 'location' | 'notifications' | 'battery';

/**
 * One-time Android onboarding: explains and asks for the three things that keep a live trip alive on budget phones
 * (location "Allow all the time", notifications, battery-optimisation exemption). Shown only on the first launch
 * (and only if something is missing); the flag is saved when all three are granted or when the person taps "Not now",
 * and after that the app never opens these prompts by itself. Renders nothing in the browser/PWA.
 */
export default function PermissionOnboarding() {
  const native = Capacitor.isNativePlatform();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<TripPermissionState | null>(null);
  const [busy, setBusy] = useState<Row | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const s = await BusTrip.checkTripPermissions();
    setState(s);
    return s;
  }, []);

  // First launch: decide once whether to show (never prompts by itself).
  useEffect(() => {
    if (!native) return;
    let live = true;
    void evaluateOnLaunch().then((d) => {
      if (!live) return;
      if (d.state) setState(d.state);
      setOpen(d.show);
    });
    return () => {
      live = false;
    };
  }, [native]);

  // Start Journey found location switched off: open the same screen on demand.
  useEffect(() => {
    if (!native) return;
    const show = () => void refresh().then(() => setOpen(true)).catch(() => setOpen(true));
    window.addEventListener(SHOW_PERMISSIONS_EVENT, show);
    return () => window.removeEventListener(SHOW_PERMISSIONS_EVENT, show);
  }, [native, refresh]);

  // Coming back from an Android settings screen: re-read the real state.
  useEffect(() => {
    if (!native || !open) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [native, open, refresh]);

  // All three granted: remember it, so this is never asked again.
  useEffect(() => {
    if (open && state && allGranted(state)) writePermsFlag('done');
  }, [open, state]);

  const run = async (row: Row) => {
    setBusy(row);
    setHint(null);
    try {
      if (row === 'location') {
        let s = await BusTrip.requestLocationPermission();
        if (s.fineLocation) s = await BusTrip.requestBackgroundLocationPermission();
        setState(s);
        if (!s.fineLocation) setHint('Location was not allowed. Tap Allow again, or open the phone settings for BusPulse and allow it there.');
        else if (!s.backgroundLocation) setHint('Open Location in the phone settings for BusPulse and choose “Allow all the time”.');
      } else if (row === 'notifications') {
        const s = await BusTrip.requestNotificationPermission();
        setState(s);
        if (!s.notifications) setHint('Notifications are still off. Allow them for BusPulse in the phone settings.');
      } else {
        const s = await BusTrip.requestBatteryExemption();
        setState(s);
        if (!s.batteryOptimizationExempt) setHint('Battery is still restricted. In the list, find BusPulse and choose “Don’t optimise” / “Unrestricted”.');
      }
    } catch (e) {
      setHint((e as Error).message || 'That did not work. Try again.');
      await refresh().catch(() => undefined);
    } finally {
      setBusy(null);
    }
  };

  if (!native || !open) return null;
  const done = state ? allGranted(state) : false;
  const rows: Array<{ id: Row; icon: typeof MapPin; title: string; why: string; ok: boolean }> = [
    {
      id: 'location',
      icon: MapPin,
      title: 'Location: Allow all the time',
      why: 'Lets BusPulse keep following the bus when the screen is off or the app is closed. On the next screen choose “Allow all the time”.',
      ok: Boolean(state?.fineLocation && state?.backgroundLocation),
    },
    {
      id: 'notifications',
      icon: Bell,
      title: 'Notifications',
      why: 'Android requires a small “Trip Live” notice while a bus is being tracked. It disappears by itself when the trip ends.',
      ok: Boolean(state?.notifications),
    },
    {
      id: 'battery',
      icon: BatteryCharging,
      title: 'Battery: don’t restrict BusPulse',
      why: 'Many budget phones close background apps to save battery, which would stop the live trip. This keeps it running.',
      ok: Boolean(state?.batteryOptimizationExempt),
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-900/60 p-3 sm:items-center" data-testid="perm-modal">
      <div role="dialog" aria-modal="true" aria-labelledby="perm-title" className="card max-h-[92vh] w-full max-w-md space-y-4 overflow-y-auto p-5">
        <div>
          <h2 id="perm-title" className="text-lg font-bold">Keep live trips running</h2>
          <p className="mt-1 text-sm text-ink-700">
            BusPulse follows the bus even with the screen off, so commuters see it moving. Phones only allow that after these 3 steps. You do this once.
          </p>
        </div>

        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r.id} data-testid={`perm-row-${r.id}`} data-granted={r.ok} className="flex items-start gap-3 rounded-xl border border-ink-100 p-3">
              <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${r.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-signal-light text-signal-dark'}`}>
                <r.icon className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold">{r.title}</p>
                <p className="text-xs text-ink-700">{r.why}</p>
                {r.ok ? (
                  <p className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <Check className="h-4 w-4" aria-hidden /> Allowed
                  </p>
                ) : (
                  <button className="btn-primary mt-2 !px-3 !py-2" disabled={busy !== null} onClick={() => void run(r.id)} data-testid={`perm-allow-${r.id}`}>
                    {busy === r.id ? 'Waiting…' : 'Allow'}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>

        {hint && (
          <p role="status" data-testid="perm-hint" className="rounded-xl bg-amber-50 p-3 text-xs font-medium text-amber-900">
            {hint}{' '}
            <button className="inline-flex items-center gap-1 font-bold underline" onClick={() => void BusTrip.openAppSettings().catch(() => undefined)} data-testid="perm-open-settings">
              <Settings className="h-3.5 w-3.5" aria-hidden /> Open settings
            </button>
          </p>
        )}

        <div className="flex gap-2">
          <button className="btn-ghost flex-1" onClick={() => { writePermsFlag('skipped'); setOpen(false); }} data-testid="perm-skip">
            {done ? 'Close' : 'Not now'}
          </button>
          <button className="btn-signal flex-1" disabled={!done} onClick={() => { writePermsFlag('done'); setOpen(false); }} data-testid="perm-continue">
            {done ? 'Continue' : 'Allow all 3 first'}
          </button>
        </div>
        {!done && <p className="text-center text-[11px] text-ink-500">“Not now” is fine: you will not be asked again on launch. Starting a trip will still ask for location if it is off.</p>}
      </div>
    </div>
  );
}
