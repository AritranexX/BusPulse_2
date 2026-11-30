import { useCallback, useEffect, useRef, useState } from 'react';
import { applyFix } from '../lib/tripEngine';
import { createTracker, getCurrentFix, isNativeApp, nativeTripOptions, type Tracker } from '../lib/tracker';
import { BusTrip, type TripEndedEvent } from '../lib/native/busTrip';
import { requestPermissionsModal } from '../lib/nativePermissions';
import { kvDel, kvSet, KV } from '../lib/kv';
import type { TripStore } from '../lib/store';
import type { Crowd, GpsFix, Trip } from '../lib/types';

export interface RunnerOptions {
  demoMode: boolean;
  simulator: boolean;
  speedup: number;
  cruiseKmh: number;
}

export interface RunnerState {
  trackerKind: Tracker['kind'] | null;
  lastFix: GpsFix | null;
  rejected: number;
  message: string | null;
  busy: boolean;
}

/**
 * Owns the live trip on the conductor's phone: the GPS tracker (Android trip service / browser / simulator), the pure
 * trip engine, and shutdown at the final stop. After activation no tapping is needed: everything is driven by GPS fixes.
 * In the Android app the native service owns the GPS and the Firestore updates, so the trip keeps running (and
 * stops itself at the final stop) even when the app is closed; this hook only mirrors it on screen while open.
 */
export function useTripRunner(initial: Trip | null, store: TripStore, opts: RunnerOptions) {
  const [trip, setTrip] = useState<Trip | null>(initial);
  const [state, setState] = useState<RunnerState>({ trackerKind: null, lastFix: null, rejected: 0, message: null, busy: false });
  const tripRef = useRef<Trip | null>(initial);
  const prevFix = useRef<GpsFix | null>(null);
  const tracker = useRef<Tracker | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  /** `remote: false` = routine position updates stay local because the native service is writing them to Firestore. */
  const commit = useCallback(
    (t: Trip, force = false, remote = true) => {
      tripRef.current = t;
      setTrip(t);
      void store.put(t, { force, remote });
    },
    [store],
  );

  /** End tracking for good (trip finished or ended): GPS off. */
  const stopTracker = useCallback(async () => {
    const tr = tracker.current;
    tracker.current = null;
    await tr?.stop();
    setState((s) => ({ ...s, trackerKind: null }));
  }, []);

  /** Let go of the tracker WITHOUT ending the trip (screen change, hot reload, restart of the listener). */
  const releaseTracker = useCallback(async () => {
    const tr = tracker.current;
    tracker.current = null;
    await (tr?.detach ? tr.detach() : tr?.stop());
  }, []);

  /** The native service finished the trip (within 200 m of the final stop, or while the app was closed). */
  const finishFromNative = useCallback(
    (e: TripEndedEvent) => {
      const cur = tripRef.current;
      if (!cur || cur.status !== 'ACTIVE' || cur.id !== e.tripId) return;
      const last = cur.stops[cur.stops.length - 1];
      const done: Trip = {
        ...cur,
        status: 'COMPLETED',
        stops: cur.stops.map((x) => ({ ...x, status: 'reached' as const })),
        currentKm: e.reason === 'arrived' ? last.km : Math.max(cur.currentKm, e.currentKm),
        speedKmh: 0,
        lastFixAt: Math.max(cur.lastFixAt ?? 0, e.ts),
        completedAt: e.ts,
        updatedAt: Math.max(Date.now(), e.ts),
      };
      commit(done, true);
      void kvDel(KV.activeTrip);
      void releaseTracker(); // the service has already stopped itself; just stop listening
      setState((s) => ({
        ...s,
        trackerKind: null,
        message: e.reason === 'arrived' ? 'Arrived at the final stop. Trip completed and GPS tracking stopped.' : 'Trip ended and GPS tracking stopped.',
      }));
    },
    [commit, releaseTracker],
  );

  const startTracker = useCallback(
    async (t: Trip) => {
      await releaseTracker(); // a restart must never end a running native trip
      prevFix.current = null;
      const o = optsRef.current;
      const tr = createTracker(
        o.simulator
          ? { simulator: true, sim: { stops: t.stops, route: t.route, cruiseKmh: o.cruiseKmh, speedup: o.speedup, startAtKm: t.currentKm } }
          : { simulator: false, native: isNativeApp() ? nativeTripOptions(t) : undefined },
      );
      tracker.current = tr;
      const viaService = tr.kind === 'native-service';
      setState((s) => ({ ...s, trackerKind: tr.kind, message: null }));
      await tr.start(
        (fix) => {
          const cur = tripRef.current;
          if (!cur || cur.status !== 'ACTIVE') return;
          const res = applyFix(cur, fix, prevFix.current);
          prevFix.current = fix;
          setState((s) => ({
            ...s,
            lastFix: fix,
            rejected: res.accepted ? s.rejected : s.rejected + (res.reason === 'accuracy' ? 1 : 0),
            message: res.reason === 'off-route'
              ? `Your GPS is ${Math.round(res.offRouteM ?? 0)} m away from the route road, so progress is paused. Drive onto the route, or use Demo Simulation Mode to test away from the road.`
              : res.accepted && s.message?.startsWith('Your GPS is') ? null : s.message,
          }));
          if (!res.accepted) return;
          const next = { ...cur, ...res.patch } as Trip;
          commit(next, res.completed, !viaService);
          if (res.completed) {
            void kvDel(KV.activeTrip);
            void stopTracker(); // Auto-stop: GPS off, bus leaves commuter queues
            setState((s) => ({ ...s, message: 'Arrived. Trip completed and GPS tracking stopped.' }));
          }
        },
        (msg) => setState((s) => ({ ...s, message: msg })),
        finishFromNative,
      );
    },
    [commit, stopTracker, releaseTracker, finishFromNative],
  );

  /** Go live. Needs a working GPS (unless Demo Simulation Mode is on); there is no distance check against the start stand. */
  const activate = useCallback(async (): Promise<boolean> => {
    const t = tripRef.current;
    if (!t || t.status !== 'SCHEDULED') return false;
    setState((s) => ({ ...s, busy: true, message: null }));
    try {
      const start = t.stops[0]; // the start stand from Google Places
      if (!start) throw new Error('Start stand missing');
      const o = optsRef.current;
      let fix: GpsFix | null = null;
      let softWarning: string | null = null;
      if (isNativeApp() && !o.simulator) {
        // Android app: the trip service reads the GPS. It needs location itself; the rest only affects screen-off reliability.
        try {
          const p = await BusTrip.checkTripPermissions();
          if (!p.fineLocation) {
            requestPermissionsModal();
            setState((s) => ({ ...s, busy: false, message: 'Location is off for BusPulse. Allow it in the permission screen, then tap Start Journey again.' }));
            return false;
          }
          if (!p.backgroundLocation || !p.batteryOptimizationExempt) {
            softWarning = 'Trip started. For tracking that survives a locked screen, set Location to “Allow all the time” and turn off battery optimisation for BusPulse in Android settings.';
          }
        } catch (e) {
          setState((s) => ({ ...s, busy: false, message: `Could not check permissions: ${(e as Error).message}` }));
          return false;
        }
      } else if (!o.demoMode) {
        try {
          fix = await getCurrentFix();
        } catch (e) {
          setState((s) => ({ ...s, busy: false, message: `${(e as Error).message}. Turn on Demo Simulation Mode to test without GPS.` }));
          return false;
        }
      }
      const now = Date.now();
      const live: Trip = {
        ...t,
        status: 'ACTIVE',
        currentKm: 0,
        speedKmh: 0,
        lat: fix?.lat ?? start.lat,
        lon: fix?.lon ?? start.lon,
        // the journey begins at the start stand: that place is already behind the bus
        stops: t.stops.map((x, i) => (i === 0 ? { ...x, status: 'reached' as const } : x)),
        lastMoveAt: null,
        lastFixAt: now,
        updatedAt: now,
        demo: o.simulator,
      };
      commit(live, true);
      await kvSet(KV.activeTrip, live.id);
      try {
        await startTracker(live);
      } catch (e) {
        // the live service could not start: the trip must not be left "live" with nothing tracking it
        await releaseTracker();
        commit({ ...t, updatedAt: Math.max(Date.now(), live.updatedAt + 1) }, true);
        await kvDel(KV.activeTrip);
        setState((s) => ({ ...s, busy: false, trackerKind: null, message: `Could not start the live-trip service: ${(e as Error).message}` }));
        return false;
      }
      setState((s) => ({ ...s, busy: false, message: softWarning ?? s.message }));
      return true;
    } catch (e) {
      setState((s) => ({ ...s, busy: false, message: (e as Error).message }));
      return false;
    }
  }, [commit, startTracker, releaseTracker]);

  const cancel = useCallback(async () => {
    const t = tripRef.current;
    await stopTracker();
    if (t && (t.status === 'ACTIVE' || t.status === 'SCHEDULED')) {
      commit({ ...t, status: 'CANCELLED', updatedAt: Date.now() }, true);
    }
    await kvDel(KV.activeTrip);
  }, [commit, stopTracker]);

  /** The conductor ends a live trip: the native service writes COMPLETED to Firestore, stops GPS and removes its notification. */
  const endTrip = useCallback(async () => {
    const t = tripRef.current;
    await stopTracker();
    if (t && t.status === 'ACTIVE') {
      const now = Date.now();
      commit({ ...t, status: 'COMPLETED', speedKmh: 0, completedAt: now, updatedAt: now }, true);
    }
    await kvDel(KV.activeTrip);
  }, [commit, stopTracker]);

  const setCrowd = useCallback(
    (c: Crowd) => {
      const t = tripRef.current;
      if (t) commit({ ...t, crowd: c, updatedAt: Math.max(Date.now(), t.updatedAt) }, true);
    },
    [commit],
  );

  const dismiss = useCallback(async () => {
    await kvDel(KV.activeTrip);
    tripRef.current = null;
    setTrip(null);
    setState({ trackerKind: null, lastFix: null, rejected: 0, message: null, busy: false });
  }, []);

  // Leaving the screen never ends a trip: the native service keeps going; browser/simulator trackers just stop.
  useEffect(() => () => void releaseTracker(), [releaseTracker]);

  return { trip, setTrip: (t: Trip | null) => ((tripRef.current = t), setTrip(t)), state, activate, cancel, endTrip, setCrowd, dismiss, startTracker, commit };
}
