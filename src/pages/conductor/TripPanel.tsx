import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Crosshair, LogOut, Radio, Square, TestTube2 } from 'lucide-react';
import ConductorTimeline from '../../components/ConductorTimeline';
import SyncNotice from '../../components/SyncNotice';
import { useTripRunner } from '../../hooks/useTripRunner';
import { getStore } from '../../lib/store';
import { isNativeApp } from '../../lib/tracker';
import { formatClock } from '../../lib/timeUtil';
import type { ConductorSession } from '../../lib/conductorAuth';
import type { Crowd, Trip } from '../../lib/types';

interface Props {
  initial: Trip;
  session: ConductorSession;
  demoMode: boolean;
  onDemoMode: (v: boolean) => void;
  onDone: () => void;
  onLogout: () => void;
}

/** Demo speed-ups: the bus always reports 45 km/h, time is compressed so a long route fits a presentation. */
const SPEEDUPS = [1, 5, 10, 30];

export default function TripPanel({ initial, session, demoMode, onDemoMode, onDone, onLogout }: Props) {
  const [speedup, setSpeedup] = useState(10);
  const runner = useTripRunner(initial, getStore(), { demoMode, simulator: demoMode, speedup, cruiseKmh: 45 });
  const { trip, state } = runner;
  const insecure = typeof window !== 'undefined' && !window.isSecureContext && !isNativeApp();

  // Resume a trip that was ACTIVE when the app was restarted (runs once per mount).
  useEffect(() => {
    if (initial.status === 'ACTIVE') void runner.startTracker(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!trip) return null;
  const total = trip.stops[trip.stops.length - 1].km;
  const pct = Math.min(100, Math.round((trip.currentKm / total) * 100));
  const native = isNativeApp();

  return (
    <section className="card space-y-4 p-5" aria-label="Live trip" data-testid="trip-panel" data-status={trip.status}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-mono text-lg font-bold">{trip.plate}</p>
          <p className="text-sm text-ink-500">{session.name} · {trip.operator === 'NBSTC' ? 'NBSTC' : 'Private'}</p>
        </div>
        <span
          data-testid="trip-status"
          className={`chip ${trip.status === 'ACTIVE' ? 'bg-route text-white' : trip.status === 'SCHEDULED' ? 'bg-signal text-ink-900' : 'bg-ink-100 text-ink-700'}`}
        >
          {trip.status === 'ACTIVE' && <Radio className="h-3 w-3" aria-hidden />} {trip.status}
        </span>
      </div>

      <p className="rounded-xl bg-signal-light p-3 text-sm font-semibold text-signal-dark" data-testid="published-banner">{trip.banner}</p>

      {insecure && trip.status !== 'COMPLETED' && (
        <p role="alert" data-testid="https-alert" className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm font-medium text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          This page is not on HTTPS, so the phone will block GPS. Open the https:// link instead (see the guide), or use Demo Simulation Mode.
        </p>
      )}

      {trip.status === 'SCHEDULED' && (
        <>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-dashed border-signal-dark bg-signal-light p-3">
            <input type="checkbox" className="mt-1 h-5 w-5 accent-amber-600" checked={demoMode} onChange={(e) => onDemoMode(e.target.checked)} data-testid="demo-mode-panel" />
            <span className="text-sm">
              <span className="flex items-center gap-1 font-semibold text-signal-dark"><TestTube2 className="h-4 w-4" aria-hidden /> Demo Simulation Mode</span>
              <span className="text-xs text-ink-700">Simulates the bus moving along the route at 45 km/h. No GPS needed.</span>
            </span>
          </label>
          {demoMode && (
            <div role="radiogroup" aria-label="Simulation speed-up" className="grid grid-cols-4 gap-1 rounded-xl bg-ink-100 p-1">
              {SPEEDUPS.map((s) => (
                <button type="button" key={s} role="radio" aria-checked={speedup === s} onClick={() => setSpeedup(s)} className={`rounded-lg py-2 text-sm font-semibold ${speedup === s ? 'bg-white text-route-dark shadow' : 'text-ink-500'}`}>
                  {s}×
                </button>
              ))}
            </div>
          )}
          <button className="btn-primary w-full" onClick={() => void runner.activate()} disabled={state.busy} data-testid="go-live">
            <Crosshair className="h-5 w-5" aria-hidden /> {state.busy ? 'Checking GPS…' : 'Start Journey'}
          </button>
          <p className="text-xs text-ink-500">
            Scheduled {formatClock(trip.startTime)}. Once started, no Google calls are made: the phone GPS does everything.
            {demoMode ? ' (Demo mode: no GPS needed.)' : ' The phone GPS must be switched on.'}
          </p>
          <button className="btn-ghost w-full" onClick={() => void runner.cancel().then(onDone)}>Cancel this trip</button>
        </>
      )}

      {trip.status === 'ACTIVE' && (
        <>
          <div>
            <div className="mb-1 flex justify-between text-sm">
              <span className="font-semibold">{trip.currentKm.toFixed(1)} / {total.toFixed(1)} km</span>
              <span className="text-ink-500">{pct}%</span>
            </div>
            <div className="h-3 overflow-hidden rounded-full bg-ink-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Trip progress">
              <div className="h-full rounded-full bg-route transition-all" style={{ width: `${pct}%` }} />
            </div>
          </div>

          <SyncNotice />
          <ConductorTimeline stops={trip.stops} currentKm={trip.currentKm} speedKmh={trip.speedKmh} />

          <dl className="grid grid-cols-2 gap-2 rounded-xl bg-ink-100 p-3 text-xs">
            <div><dt className="text-ink-500">GPS source</dt><dd className="font-semibold" data-testid="tracker-kind">{state.trackerKind === 'native-service' ? 'Trip service (works with the app closed)' : state.trackerKind === 'simulator' ? 'Demo simulation (45 km/h)' : state.trackerKind === 'web' ? 'Phone GPS (browser)' : '–'}</dd></div>
            <div><dt className="text-ink-500">Accuracy</dt><dd className="font-semibold">{state.lastFix ? `${Math.round(state.lastFix.accuracy)} m` : '–'}</dd></div>
            <div><dt className="text-ink-500">Weak fixes ignored (&gt;35 m)</dt><dd className="font-semibold">{state.rejected}</dd></div>
            <div><dt className="text-ink-500">Auto-stop</dt><dd className="font-semibold">at the end of the road, {trip.stops[trip.stops.length - 1].name}</dd></div>
          </dl>
          {!native && state.trackerKind === 'web' && (
            <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">Browsers pause GPS when the screen locks. Keep this screen on, or install the Android app for hands-free tracking.</p>
          )}

          <fieldset>
            <legend className="label">Crowd (optional, no tapping needed)</legend>
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-ink-100 p-1">
              {(['SEATS', 'STANDING', 'PACKED'] as Crowd[]).map((c) => (
                <button key={c} type="button" onClick={() => runner.setCrowd(c)} aria-pressed={trip.crowd === c} className={`rounded-lg py-2 text-xs font-semibold ${trip.crowd === c ? 'bg-white text-route-dark shadow' : 'text-ink-500'}`}>
                  {c === 'SEATS' ? 'Seats' : c === 'STANDING' ? 'Standing' : 'Packed'}
                </button>
              ))}
            </div>
          </fieldset>
          <button className="btn-danger w-full" onClick={() => { if (confirm('End this trip now? It is marked completed, GPS tracking stops, and the bus disappears from commuter screens.')) void runner.endTrip().then(onDone); }}>
            <Square className="h-4 w-4" aria-hidden /> End trip early
          </button>
        </>
      )}

      {trip.status === 'COMPLETED' && (
        <div className="space-y-3 text-center" data-testid="completed">
          <CheckCircle2 className="mx-auto h-10 w-10 text-route" aria-hidden />
          <p className="font-semibold">Trip completed. GPS tracking has stopped.</p>
          <p className="text-sm text-ink-500">The bus has been removed from commuter queues.</p>
          <button className="btn-primary w-full" onClick={() => void runner.dismiss().then(onDone)}>Set up another trip</button>
        </div>
      )}

      {trip.status === 'CANCELLED' && (
        <button className="btn-primary w-full" onClick={() => void runner.dismiss().then(onDone)}>Set up another trip</button>
      )}

      {state.message && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-ink-100 p-3 text-sm" data-testid="runner-message">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-signal-dark" aria-hidden /> {state.message}
        </p>
      )}
      <button className="flex w-full items-center justify-center gap-1 text-xs font-semibold text-ink-500 underline" onClick={onLogout}><LogOut className="h-3.5 w-3.5" aria-hidden /> End shift / log out</button>
    </section>
  );
}
