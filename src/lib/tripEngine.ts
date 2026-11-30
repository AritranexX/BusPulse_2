import { haversineM, projectOnPolyline, routeLine } from './geo';
import type { GpsFix, Trip, TripStop } from './types';

export const ACCURACY_LIMIT_M = 35;
/** Without stored road geometry a fix this far from the straight stop-to-stop line is a detour, not progress. */
export const OFF_ROUTE_M = 3000;
/** With the stored road geometry a fix this far from the road is not on this route (wrong trip / far from the road). */
export const OFF_ROUTE_ROAD_M = 400;
const MOVE_EPS_KM = 0.015;

/**
 * Trip ends when the bus has driven to the end of the road. The stored road ends at the last stop's access point,
 * and a parked bus is a few metres either side of it, so the last 50 m are treated as "at the end". This is GPS noise
 * allowance for the end of the line only; no stop anywhere uses a distance radius.
 */
export const ARRIVAL_MARGIN_KM = 0.05;

/**
 * Region crossing. Stop k is the point where the road ENTERS place k (km = distance from the start along the road).
 * The moment the bus's progress along the road reaches that km, the bus has crossed into the place: stop k is
 * 'reached' and the next stop becomes "approaching". Progress is a position along the road, so there is no radius
 * around any stop and a missed GPS fix cannot skip a place. Returns the same array when nothing changed.
 */
export function updateStopStatuses(stops: TripStop[], currentKm: number): TripStop[] {
  let changed = false;
  const next = stops.map((s) => {
    if (s.status === 'reached' || currentKm < s.km) return s;
    changed = true;
    return { ...s, status: 'reached' as const };
  });
  return changed ? next : stops;
}

/** Road km still to go to a stop: the stop's position on the road minus the bus's progress along it. Never negative. */
export function remainingKm(stop: Pick<TripStop, 'km'>, currentKm: number): number {
  return Math.max(0, Math.round((stop.km - currentKm) * 100) / 100);
}

export interface FixResult {
  accepted: boolean;
  reason?: 'accuracy' | 'off-route' | 'not-active';
  /** Distance of an off-route fix from the road, metres (for the on-screen explanation). */
  offRouteM?: number;
  patch: Partial<Trip>;
  completed: boolean;
}

/**
 * Apply one GPS fix to an ACTIVE trip. Pure: returns the Firestore/local patch.
 * - rejects fixes worse than 35 m accuracy
 * - projects the fix onto the road (1D) and keeps progress monotonic
 * - marks every place the bus has crossed into, and ends the trip at the end of the road
 */
export function applyFix(trip: Trip, fix: GpsFix, prev: GpsFix | null): FixResult {
  if (trip.status !== 'ACTIVE') return { accepted: false, reason: 'not-active', patch: {}, completed: false };
  if (!(fix.accuracy <= ACCURACY_LIMIT_M)) return { accepted: false, reason: 'accuracy', patch: {}, completed: false };

  const total = trip.stops[trip.stops.length - 1].km;
  const { line, scale } = routeLine(trip);
  const proj = projectOnPolyline(line, fix);
  if (proj.offM > (trip.route ? OFF_ROUTE_ROAD_M : OFF_ROUTE_M)) {
    return { accepted: false, reason: 'off-route', offRouteM: proj.offM, patch: {}, completed: false };
  }
  const km = Math.min(total, proj.alongKm * scale);
  // Monotonic: GPS jitter must never walk the bus backwards.
  const currentKm = Math.max(trip.currentKm, round2(km));

  if (total - currentKm <= ARRIVAL_MARGIN_KM) {
    return {
      accepted: true,
      completed: true,
      patch: {
        status: 'COMPLETED',
        stops: trip.stops.map((s) => ({ ...s, status: 'reached' as const })),
        currentKm: total,
        speedKmh: 0,
        lat: fix.lat,
        lon: fix.lon,
        lastFixAt: fix.ts,
        completedAt: fix.ts,
        updatedAt: fix.ts,
      },
    };
  }

  let speed = fix.speedKmh;
  if (speed === null && prev) {
    const dt = (fix.ts - prev.ts) / 3600000;
    speed = dt > 0.0003 ? haversineM(prev, fix) / 1000 / dt : trip.speedKmh;
  }
  speed = Math.max(0, Math.min(120, speed ?? 0));
  if (speed < 2) speed = 0;
  // Light smoothing; the first reading (or a restart from a stop) is shown as measured, not ramped up from 0.
  const speedKmh = Math.round((trip.speedKmh < 1 ? speed : trip.speedKmh * 0.3 + speed * 0.7) * 10) / 10;

  const moved = currentKm - trip.currentKm >= MOVE_EPS_KM || speed >= 5;
  const stops = updateStopStatuses(trip.stops, currentKm);
  return {
    accepted: true,
    completed: false,
    patch: {
      ...(stops !== trip.stops ? { stops } : {}),
      currentKm,
      speedKmh,
      lat: fix.lat,
      lon: fix.lon,
      lastFixAt: fix.ts,
      lastMoveAt: moved ? fix.ts : trip.lastMoveAt,
      updatedAt: fix.ts,
    },
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
