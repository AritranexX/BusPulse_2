import type { NearbyPoi } from './google';
import type { TripStop } from './types';

/**
 * How big a stop is, from what Google says is within 800 m of it, and which stops are the MAJOR hubs.
 * Nothing here knows any place name: only the kinds of places around a point and how many people rated them.
 */

const TRANSPORT = new Set(['bus_station', 'train_station']);
const SERVICES_HIGH = new Set(['police', 'hospital']);
const SERVICES_LOW = new Set(['bank', 'post_office']);

/** Points one nearby place adds: its kind, plus its popularity (rating count / 10, at most 15). */
export function poiPoints(p: NearbyPoi): number {
  const t = p.types ?? [];
  const kind = t.some((x) => TRANSPORT.has(x)) ? 20 : t.some((x) => SERVICES_HIGH.has(x)) ? 10 : t.some((x) => SERVICES_LOW.has(x)) ? 5 : 2;
  const popularity = Math.min((Number.isFinite(p.userRatingCount) ? Math.max(0, p.userRatingCount) : 0) / 10, 15);
  return kind + popularity;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * scaleScore: +15 when Google calls the place a `locality`, plus every nearby place:
 * +20 bus/train station, +10 police/hospital, +5 bank/post office, +2 anything else civic or commercial,
 * and +min(ratings / 10, 15) for each.
 */
export function scaleScore(geoType: string | null | undefined, pois: NearbyPoi[]): number {
  return round1((geoType === 'locality' ? 15 : 0) + pois.reduce((sum, p) => sum + poiPoints(p), 0));
}

/** A regional hub must score at least this. */
export const MAJOR_SCORE = 40;
/** At most this many major stops between the origin and the destination (the conductor's middle stop counts as one). */
export const MAX_MAJOR_HUBS = 3;
/** Two major stops are at least this many road km apart. */
export const MAJOR_MIN_SPACING_KM = 5;

export interface TierInput {
  km: number;
  score: number;
  /** Origin, destination and the conductor's middle stop are always major. */
  fixed: boolean;
  /** The origin or the destination (they do not count towards MAX_MAJOR_HUBS). */
  end?: boolean;
  /** false = never major (a micro-neighborhood with no bus / train station). Default true. */
  eligible?: boolean;
}

/**
 * major / minor for every stop, in the same order.
 *  1. fixed stops (origin, destination, the conductor's middle stop) are major;
 *  2. of the others only a town / ward (or a place with a bus / train station), never a bare neighborhood, and only the
 *     highest-scoring hubs with scaleScore >= 40 can be major, so that there are never more than
 *     3 major stops between the origin and the destination (the middle stop is one of them);
 *  3. a hub less than 5 km (road) from a stop that is already major stays minor.
 * Every other stop is minor.
 */
export function classifyTiers(stops: TierInput[]): Array<'major' | 'minor'> {
  const out: Array<'major' | 'minor'> = stops.map((s) => (s.fixed ? 'major' : 'minor'));
  const accepted = stops.filter((s) => s.fixed).map((s) => s.km);
  let slots = MAX_MAJOR_HUBS - stops.filter((s) => s.fixed && !s.end).length;
  const candidates = stops
    .map((s, i) => ({ ...s, i }))
    .filter((s) => !s.fixed && s.eligible !== false && s.score >= MAJOR_SCORE)
    .sort((a, b) => b.score - a.score || a.km - b.km);
  for (const c of candidates) {
    if (slots <= 0) break;
    if (accepted.every((km) => Math.abs(km - c.km) >= MAJOR_MIN_SPACING_KM)) {
      out[c.i] = 'major';
      accepted.push(c.km);
      slots--;
    }
  }
  return out;
}

/** The stops with `tier` set. The first, the last and `isFixed` stops are major. */
export function applyTiers(stops: TripStop[], isFixed: (s: TripStop) => boolean = () => false, canBeMajor: (s: TripStop) => boolean = () => true): TripStop[] {
  const last = stops.length - 1;
  const tiers = classifyTiers(stops.map((s, i) => ({ km: s.km, score: s.scaleScore ?? 0, fixed: i === 0 || i === last || isFixed(s), end: i === 0 || i === last, eligible: canBeMajor(s) })));
  return stops.map((s, i) => ({ ...s, tier: tiers[i] }));
}
