import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { firebaseWebConfig } from './firebase';
import { BusTrip, type StartTripOptions, type TripEndedEvent } from './native/busTrip';
import { cumulativeKm, pointAtKm, routeLine } from './geo';
import { DISTRICT_ID } from './routeGraph';
import type { GpsFix, Trip, TripStop } from './types';

export interface Tracker {
  /** `onEnded` fires when the tracker itself ended the trip (the native service reached the final stop). */
  start(onFix: (f: GpsFix) => void, onError: (msg: string) => void, onEnded?: (e: TripEndedEvent) => void): Promise<void>;
  /** End the trip's tracking for good (GPS off). */
  stop(): Promise<void>;
  /**
   * Stop listening but leave tracking running. Only the native service can keep going without the UI (that is its
   * point: it survives the app being closed). Trackers without it just stop.
   */
  detach?(): Promise<void>;
  readonly kind: 'native-service' | 'web' | 'simulator';
}

export const isNativeApp = () => Capacitor.isNativePlatform();

/** One-off position (a working-GPS check before going live). */
export function getCurrentFix(timeoutMs = 12000): Promise<GpsFix> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('GPS not available on this device'));
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          accuracy: p.coords.accuracy,
          speedKmh: p.coords.speed == null ? null : p.coords.speed * 3.6,
          ts: p.timestamp || Date.now(),
        }),
      (e) => reject(new Error(e.code === 1 ? 'Location permission denied. Allow location for this site in your browser or phone settings' : e.code === 3 ? 'GPS timed out. Move to open sky and try again' : 'Could not get a GPS fix')),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 5000 },
    );
  });
}

/** Browser/PWA tracker. Holds a screen wake-lock because browsers pause GPS when the screen locks. */
export class WebTracker implements Tracker {
  readonly kind = 'web' as const;
  private id: number | null = null;
  private lock: { release(): Promise<void> } | null = null;

  async start(onFix: (f: GpsFix) => void, onError: (m: string) => void) {
    if (!navigator.geolocation) return onError('GPS is not available on this device.');
    if (!window.isSecureContext) return onError('GPS is blocked because this page is not on HTTPS. Open the https:// link.');
    try {
      const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } };
      this.lock = (await nav.wakeLock?.request('screen')) ?? null;
    } catch {
      this.lock = null;
    }
    this.id = navigator.geolocation.watchPosition(
      (p) =>
        onFix({
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          accuracy: p.coords.accuracy,
          speedKmh: p.coords.speed == null ? null : p.coords.speed * 3.6,
          ts: p.timestamp || Date.now(),
        }),
      (e) => onError(e.code === 1 ? 'Location permission denied. Allow location for this site in your browser or phone settings, then press Start Journey again.' : 'GPS signal lost, retrying…'),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
    );
  }

  async stop() {
    if (this.id !== null) navigator.geolocation.clearWatch(this.id);
    this.id = null;
    await this.lock?.release().catch(() => undefined);
    this.lock = null;
  }
}

/** What the native service needs to run one trip (sent by Start Journey). */
export function nativeTripOptions(t: Trip): StartTripOptions {
  const last = t.stops[t.stops.length - 1];
  const fb = firebaseWebConfig();
  return {
    tripId: t.id,
    districtId: DISTRICT_ID,
    plate: t.plate,
    finalStopLat: last.lat,
    finalStopLng: last.lon,
    totalTripKm: last.km,
    route: t.route,
    startKm: t.currentKm,
    firebaseApiKey: fb?.apiKey,
    firebaseProjectId: fb?.projectId,
  };
}

/**
 * Android trip service (BusLocationService): a foreground location service that exists only while this trip is live,
 * keeps reading GPS after the app is swiped out of Recents, writes live positions to Firestore itself, and stops
 * itself (GPS off, notification gone) at the final stop. This class only starts it and listens to it.
 */
export class NativeServiceTracker implements Tracker {
  readonly kind = 'native-service' as const;
  private handles: PluginListenerHandle[] = [];

  constructor(private options: StartTripOptions) {}

  async start(onFix: (f: GpsFix) => void, onError: (m: string) => void, onEnded?: (e: TripEndedEvent) => void) {
    const id = this.options.tripId;
    // The service may have finished this trip while the app was closed (arrived, or the phone was offline): report that
    // instead of starting a second service for a trip that is over.
    const state = await BusTrip.getTripState();
    if (state.lastEnded && state.lastEnded.tripId === id) {
      await BusTrip.acknowledgeEnded();
      if (!state.lastEnded.delivered) void BusTrip.flushPending().catch(() => undefined);
      onEnded?.(state.lastEnded);
      return;
    }
    // Listeners first, so not even the first fix is missed.
    this.handles = [
      await BusTrip.addListener('fix', (f) => onFix({ lat: f.lat, lon: f.lon, accuracy: f.accuracy, speedKmh: f.speedKmh, ts: f.ts })),
      await BusTrip.addListener('serviceError', (e) => onError(e.message)),
      await BusTrip.addListener('tripEnded', (e) => {
        if (e.tripId !== id) return;
        void BusTrip.acknowledgeEnded().catch(() => undefined);
        onEnded?.(e);
      }),
    ];
    try {
      await BusTrip.startTrip(this.options); // idempotent: a service already running for this trip just carries on
    } catch (e) {
      await this.detach();
      throw e;
    }
  }

  async detach() {
    const hs = this.handles;
    this.handles = [];
    await Promise.all(hs.map((h) => h.remove().catch(() => undefined)));
  }

  async stop() {
    await this.detach();
    await BusTrip.stopTrip().catch(() => undefined); // the service writes COMPLETED, stops GPS and removes its notification
  }
}

export interface SimOptions {
  stops: TripStop[];
  /** Road geometry of the trip (preferred over straight lines between stops). */
  route?: string;
  /** Real cruising speed of the simulated bus, km/h. */
  cruiseKmh: number;
  /** Time compression: 1 = real time, 30 = 30x faster (stage demo). */
  speedup: number;
  tickMs?: number;
  /** Resume point (road km) when restarting after an app restart. */
  startAtKm?: number;
}

/**
 * Live Highway GPS Simulator for indoor demos. Drives a virtual bus along the route at a steady
 * cruise speed (45 km/h) with small speed and GPS jitter, and feeds the exact same fix pipeline as real GPS.
 */
export class SimulatorTracker implements Tracker {
  readonly kind = 'simulator' as const;
  private timer: ReturnType<typeof setInterval> | null = null;
  private straightKm = 0;
  private scale = 1;
  private simTime: number;

  constructor(private opts: SimOptions, startAtMs = Date.now()) {
    this.simTime = startAtMs;
    this.scale = routeLine({ stops: opts.stops, route: opts.route }).scale;
    this.straightKm = (opts.startAtKm ?? 0) / this.scale;
  }

  async start(onFix: (f: GpsFix) => void) {
    const { stops, cruiseKmh, speedup } = this.opts;
    const tick = this.opts.tickMs ?? 1000;
    const { line } = routeLine({ stops, route: this.opts.route });
    const totalStraight = cumulativeKm(line).at(-1) as number;
    let phase = 0;
    const step = () => {
      const dtHours = (tick * speedup) / 3600000;
      this.simTime += tick * speedup;
      let v = 0;
      phase += 0.3;
      v = cruiseKmh + Math.sin(phase) * 1.5; // steady ~45 km/h
      this.straightKm = Math.min(totalStraight, this.straightKm + (v / this.scale) * dtHours);
      const base = pointAtKm(line, this.straightKm);
      const jitter = 0.00003; // ~3 m
      onFix({
        lat: base.lat + (Math.random() - 0.5) * jitter,
        lon: base.lon + (Math.random() - 0.5) * jitter,
        accuracy: 6 + Math.random() * 6,
        speedKmh: v,
        ts: this.simTime,
      });
    };
    step();
    this.timer = setInterval(step, tick);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export function createTracker(opts: { simulator: false; native?: StartTripOptions } | { simulator: true; sim: SimOptions }): Tracker {
  if (opts.simulator) return new SimulatorTracker(opts.sim);
  return isNativeApp() && opts.native ? new NativeServiceTracker(opts.native) : new WebTracker();
}
