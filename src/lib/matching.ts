import { haversineM } from './geo';
import { normalize } from './routeGraph';
import { MIN } from './timeUtil';
import type { LatLng, OperatorFilter, Trip, TripStop } from './types';

/**
 * Intermediate stops are villages sampled every ~3.5 km along the road, so a commuter's place
 * can sit a little off the sample point: match by name first, then within 2 km (nearest wins).
 */
export const MATCH_RADIUS_M = 2000;
export const GHOST_AFTER_MIN = 20;
export const UPCOMING_WINDOW_MIN = 60;

const firstPart = (name: string) => normalize(name.split(',')[0] ?? name);

/** Index of the trip stop that corresponds to a place: exact id, then same name, then nearest within radius; else -1. */
export function stopIndexFor(
  stops: TripStop[],
  place: LatLng & { stopId?: string; name?: string },
  radiusM = MATCH_RADIUS_M,
): number {
  if (place.stopId) {
    const i = stops.findIndex((s) => s.id === place.stopId);
    if (i >= 0) return i;
  }
  if (place.name) {
    const pn = firstPart(place.name);
    if (pn.length >= 4) {
      const i = stops.findIndex((s) => {
        const sn = normalize(s.name);
        return sn === pn || sn.startsWith(pn) || pn.startsWith(sn);
      });
      if (i >= 0) return i;
    }
  }
  let best = -1;
  let bestD = Infinity;
  stops.forEach((s, i) => {
    const d = haversineM(s, place);
    if (d <= radiusM && d < bestD) ((best = i), (bestD = d));
  });
  return best;
}

/** "Ghost bus": past departure by > 20 min with zero GPS movement in the last 20 min. */
export function isGhost(trip: Trip, now: number): boolean {
  if (trip.status !== 'SCHEDULED' && trip.status !== 'ACTIVE') return false;
  if (now - trip.startTime <= GHOST_AFTER_MIN * MIN) return false;
  return trip.lastMoveAt === null || now - trip.lastMoveAt > GHOST_AFTER_MIN * MIN;
}

export interface Match {
  trip: Trip;
  boardIdx: number;
  destIdx: number;
  boardStop: TripStop;
  destStop: TripStop;
  /** Road km from the bus's current position to the boarding stop (negative = already passed). */
  kmToBoard: number;
  kmToDest: number;
  /** The bus has crossed out of the boarding place (into the next one). */
  passedBoarding: boolean;
  /** The bus is inside the boarding place right now (entered it, not yet left). */
  atBoarding: boolean;
  ghost: boolean;
  /** Minutes until scheduled departure (can be <= 0 when due). */
  minsUntilStart: number;
}

export interface MatchResult {
  active: Match[];
  upcoming: Match[];
  ghosts: Match[];
  /** Active buses that have not yet passed the boarding stop. */
  boardableActive: number;
}

export function matchTrips(
  trips: Trip[],
  board: LatLng & { stopId?: string; name?: string },
  dest: LatLng & { stopId?: string; name?: string },
  filter: OperatorFilter,
  now: number,
): MatchResult {
  const active: Match[] = [];
  const upcoming: Match[] = [];
  const ghosts: Match[] = [];

  for (const trip of trips) {
    if (trip.status !== 'ACTIVE' && trip.status !== 'SCHEDULED') continue;
    if (filter !== 'ALL' && trip.operator !== filter) continue;
    const boardIdx = stopIndexFor(trip.stops, board);
    const destIdx = stopIndexFor(trip.stops, dest);
    // Directional: boarding must come strictly before destination in travel order.
    if (boardIdx < 0 || destIdx < 0 || boardIdx >= destIdx) continue;

    const boardStop = trip.stops[boardIdx];
    const destStop = trip.stops[destIdx];
    const ghost = isGhost(trip, now);
    const active_ = trip.status === 'ACTIVE';
    // A stop is the point where the road ENTERS a place. The bus has passed a boarding place once it enters the next one.
    const leftBoarding = active_ && trip.currentKm >= trip.stops[boardIdx + 1].km;
    const m: Match = {
      trip,
      boardIdx,
      destIdx,
      boardStop,
      destStop,
      kmToBoard: round2(boardStop.km - trip.currentKm),
      kmToDest: round2(destStop.km - trip.currentKm),
      passedBoarding: leftBoarding,
      atBoarding: active_ && !leftBoarding && trip.currentKm >= boardStop.km,
      ghost,
      minsUntilStart: Math.ceil((trip.startTime - now) / MIN),
    };

    if (trip.status === 'ACTIVE') {
      // still relevant until the bus leaves the destination place (the final stop ends the trip itself)
      const destExitKm = destIdx < trip.stops.length - 1 ? trip.stops[destIdx + 1].km : Infinity;
      if (trip.currentKm < destExitKm) active.push(m);
      continue;
    }
    // SCHEDULED
    if (ghost) {
      ghosts.push(m);
      continue;
    }
    const untilStart = trip.startTime - now;
    if (untilStart <= UPCOMING_WINDOW_MIN * MIN && untilStart >= -GHOST_AFTER_MIN * MIN) upcoming.push(m);
  }

  active.sort((a, b) => Number(a.passedBoarding) - Number(b.passedBoarding) || a.kmToBoard - b.kmToBoard);
  upcoming.sort((a, b) => a.trip.startTime - b.trip.startTime);
  ghosts.sort((a, b) => a.trip.startTime - b.trip.startTime);
  return { active, upcoming, ghosts, boardableActive: active.filter((m) => !m.passedBoarding).length };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
