import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/**
 * The Android-only "BusTrip" plugin (android/app/src/main/java/com/buspulse/trip/BusTripPlugin.kt).
 * It does not exist in the browser/PWA: callers must check isNativeApp() first.
 */
export interface TripPermissionState {
  /** ACCESS_FINE_LOCATION */
  fineLocation: boolean;
  /** "Allow all the time" (ACCESS_BACKGROUND_LOCATION on Android 10+; implied below that) */
  backgroundLocation: boolean;
  /** POST_NOTIFICATIONS (Android 13+) and notifications not switched off */
  notifications: boolean;
  /** PowerManager.isIgnoringBatteryOptimizations() */
  batteryOptimizationExempt: boolean;
  sdk: number;
}

export interface StartTripOptions {
  tripId: string;
  districtId: string;
  plate: string;
  finalStopLat: number;
  finalStopLng: number;
  totalTripKm: number;
  /** Encoded road polyline (Trip.route): lets the service measure progress along the road. */
  route?: string;
  /** Road km already covered (resuming a trip). */
  startKm?: number;
  /** Firebase web config: the service writes to Firestore itself, so it needs the public key + project id. */
  firebaseApiKey?: string;
  firebaseProjectId?: string;
  arrivalRadiusM?: number;
}

export interface NativeFix {
  lat: number;
  lon: number;
  accuracy: number;
  speedKmh: number;
  ts: number;
}

export interface TripEndedEvent {
  tripId: string;
  /** 'arrived' = inside the 200 m radius of the final stop; 'manual' = the conductor ended it. */
  reason: 'arrived' | 'manual';
  currentKm: number;
  ts: number;
  /** false = the COMPLETED write could not be sent yet (no internet); it is retried by flushPending(). */
  delivered: boolean;
}

export interface ServiceErrorEvent {
  message: string;
  fatal: boolean;
}

export interface BusTripPlugin {
  checkTripPermissions(): Promise<TripPermissionState>;
  requestLocationPermission(): Promise<TripPermissionState>;
  requestBackgroundLocationPermission(): Promise<TripPermissionState>;
  requestNotificationPermission(): Promise<TripPermissionState>;
  requestBatteryExemption(): Promise<TripPermissionState>;
  openAppSettings(): Promise<TripPermissionState>;
  startTrip(options: StartTripOptions): Promise<{ running: boolean; alreadyRunning: boolean }>;
  stopTrip(): Promise<{ wasRunning: boolean }>;
  getTripState(): Promise<{ running: boolean; tripId?: string; lastEnded?: TripEndedEvent }>;
  acknowledgeEnded(): Promise<void>;
  flushPending(): Promise<{ done: boolean }>;
  addListener(event: 'fix', cb: (f: NativeFix) => void): Promise<PluginListenerHandle>;
  addListener(event: 'tripEnded', cb: (e: TripEndedEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: 'serviceError', cb: (e: ServiceErrorEvent) => void): Promise<PluginListenerHandle>;
}

export const BusTrip = registerPlugin<BusTripPlugin>('BusTrip');
