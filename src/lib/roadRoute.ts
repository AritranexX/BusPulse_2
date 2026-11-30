import { computeDrivingRoute, decodeRoutePath, GoogleApiError, reverseGeocode, searchNearbyNames, searchNearbyPois, searchPlaceByText, type TextHit, type DecodedPath, type GeoResultLike, type RawRoute } from './google';
import { haversineM } from './geo';
import { CITY_STOP_MAX_FROM_START_M, CITY_STOP_MAX_OFF_ROAD_M, cityStopsFor, cityStopType, nearestOnPath, type CityStopSet } from './cityStops';
import { applyTiers, scaleScore } from './stopScore';
import { normalize } from './routeGraph';
import { simplifyTo } from './polyline';
import { encodePolyline } from './polylineCodec';
import type { LatLng, TripStop } from './types';

/**
 * Origin + MIDDLE STOP + destination -> the driving road that goes through the middle stop, and EVERY named place
 * that road passes through.
 *
 *   0. The conductor must choose a middle stop. The route is built ONLY through it: Start -> Middle, then
 *      Middle -> Last stop, each leg being the shortest main road of that leg. A shorter road that skips the middle
 *      stop is never considered. A middle that is nonsense (not a place on the way) is refused with a plain message.
 *   1. Routes API computeRoutes (twice, one per leg), DRIVE only; the shortest main road among Google's proposals
 *   2. join the two legs, decode the polyline and accumulate road metres
 *   3. reverse-geocode a point of the road every 1.5 km (and both ends) to learn which village / town / locality
 *      the road is in at that point
 *   4. each change of place along the road is a new stop. Its position is where the road ENTERS that place,
 *      refined by bisection to a few hundred metres.
 *
 * The list is [Start, ...every place on the way in road order, Last stop], each with cumulative road km.
 * The names come from Google for whatever road was routed. The one exception: a route that STARTS in Cooch Behar, Alipurduar
 * or Mathabhanga also carries that city's built-in stops (cityStops.ts) that lie on the road, as ordinary intermediate stops.
 */

/** One place-name lookup every 500 m of road. */
export const SAMPLE_EVERY_M = 500;
/** Safety cap on interior lookups for very long routes (spacing widens beyond this). */
export const MAX_SAMPLES = 400;
/** Most bisection steps used to pin down where the road enters a place; stops once within REFINE_TO_M. */
export const REFINE_STEPS = 5;
export const REFINE_TO_M = 150;
const CONCURRENCY = 6;

export interface PlaceEnd extends LatLng {
  placeId: string;
  name: string;
}

/* ------------------------------------------------------------------------------------------------ middle stop */

/** Stop ids of the middle stop start with this, so the screens (and tests) can tell it apart from the other places. */
export const MIDDLE_ID_PREFIX = 'm-';
export const isMiddleStopId = (id: string) => id.startsWith(MIDDLE_ID_PREFIX);
/** The three chosen places must be at least this far apart (same rule as Start / Last stop). */
export const MIDDLE_MIN_GAP_M = 1000;
/** Each half of the journey (Start -> Middle, Middle -> Last stop) must be at least this long on the road. */
export const MIDDLE_MIN_LEG_M = 500;
/** Google snaps a place to the nearest road; if the place is further than this from that road it is not on it. */
export const MIDDLE_MAX_OFF_ROAD_M = 3000;
/** (Start->Middle + Middle->Last) in a straight line may be at most this many times Start->Last: beyond it the middle is nowhere near the way. */
export const MIDDLE_MAX_DETOUR = 2.5;

export type MiddleErrorCode = 'MIDDLE_MISSING' | 'MIDDLE_TOO_CLOSE' | 'MIDDLE_NO_ROAD' | 'MIDDLE_OFF_ROAD' | 'MIDDLE_TOO_FAR' | 'MIDDLE_UNKNOWN_PLACE';

/** A refused middle stop. The message is written for a bus conductor: plain words, no codes, no API names. */
export class MiddleStopError extends Error {
  constructor(
    public code: MiddleErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MiddleStopError';
  }
}

const q = (n: string) => `“${n}”`;

/**
 * Checks that need no Google call: the middle is chosen, is a different place from both ends, and is not wildly
 * away from the way between them. Throws MiddleStopError (plain words) otherwise.
 */
export function assertMiddleChoice(origin: PlaceEnd, destination: PlaceEnd, middle: PlaceEnd | null | undefined): asserts middle is PlaceEnd {
  if (!middle?.placeId) throw new MiddleStopError('MIDDLE_MISSING', 'Please choose a middle stop first. The route is made only through the middle stop you choose.');
  const sm = haversineM(origin, middle);
  const me = haversineM(middle, destination);
  if (middle.placeId === origin.placeId || middle.placeId === destination.placeId || sm < MIDDLE_MIN_GAP_M || me < MIDDLE_MIN_GAP_M) {
    throw new MiddleStopError('MIDDLE_TOO_CLOSE', `The middle stop ${q(middle.name)} is too close to the start or the last stop. Choose a town or village that is somewhere in between.`);
  }
  const se = haversineM(origin, destination);
  if (se > 0 && (sm + me) / se > MIDDLE_MAX_DETOUR) {
    throw new MiddleStopError('MIDDLE_TOO_FAR', `${q(middle.name)} does not look like a place on the way from ${origin.name} to ${destination.name}. Please choose a real town or village that the bus passes through.`);
  }
}

export interface JoinedPath extends DecodedPath {
  /** Road metres at which the first leg ends and the second begins: where the middle stop is on the road. */
  joinM: number;
}

/** Glue Start->Middle and Middle->Last stop into one path with continuous cumulative metres. */
export function joinPaths(a: DecodedPath, b: DecodedPath): JoinedPath {
  const lastA = a.points[a.points.length - 1];
  const hop = haversineM(lastA, b.points[0]);
  const skip = hop < 5 ? 1 : 0; // the second leg starts where the first ended: do not repeat the point
  const points = a.points.slice();
  const cumM = a.cumM.slice();
  const base = a.totalM + hop;
  for (let j = skip; j < b.points.length; j++) {
    points.push(b.points[j]);
    cumM.push(base + b.cumM[j]);
  }
  return { points, cumM, totalM: cumM[cumM.length - 1], joinM: a.totalM };
}

/* ------------------------------------------------------------------------------------------------ geometry */

/** The point `m` road metres along a path whose cumulative distances are `cumM` (linear between vertices). */
export function pointAtM(points: LatLng[], cumM: number[], m: number): LatLng {
  const total = cumM[cumM.length - 1] ?? 0;
  if (m <= 0) return points[0];
  if (m >= total) return points[points.length - 1];
  let lo = 0;
  let hi = cumM.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cumM[mid] <= m) lo = mid;
    else hi = mid;
  }
  const span = cumM[hi] - cumM[lo];
  const t = span > 0 ? (m - cumM[lo]) / span : 0;
  return { lat: points[lo].lat + (points[hi].lat - points[lo].lat) * t, lon: points[lo].lon + (points[hi].lon - points[lo].lon) * t };
}

/** Road-metre positions to look up: the start (0), a point every `intervalM`, and the end (total). Spacing widens past `max`. */
export function samplePositions(totalM: number, intervalM = SAMPLE_EVERY_M, max = MAX_SAMPLES): number[] {
  if (!(totalM > 0)) return [];
  const step = Math.max(intervalM, totalM / max);
  const out = [0];
  for (let m = step; m < totalM - 1 && out.length <= max; m += step) out.push(Math.round(m));
  out.push(Math.round(totalM));
  return out;
}

/* ------------------------------------------------------------------------------------------------ names */

/**
 * The kinds of area that count as "a place on the way", in priority order: the town / village (`locality`) first, then
 * the ward (sublocality 1, 2) and last the micro-neighborhood. Never the block (`administrative_area_level_3`, "Dinhata - I").
 * (District and state levels are never used; they are far too big to be a stop.)
 */
export const PLACE_TYPES = ['locality', 'sublocality_level_1', 'sublocality_level_2', 'neighborhood'] as const;
/** Only a place of one of these kinds (or one with a bus / train station near it) can be a major hub; never a neighborhood. */
export const MAJOR_PLACE_TYPES = ['locality', 'sublocality_level_1'] as const;
/** At most this many name lookups by Nearby Search per route, so one odd road can not run up a bill. */
export const MAX_FALLBACK_LOOKUPS = 80;

/** Names that are not a place: bare compass directions and generic labels. */
const GENERIC_NAMES = new Set(['west', 'east', 'north', 'south', 'new coloni', 'new colony', 'line par', 'ward']);
/** Administrative block names like "Dinhata - I", "Mekhliganj Block". */
const BLOCK_PATTERNS = [/\s*-\s*(I|II|III|IV)\b/i, /\bblock\b/i];

/** Not a usable stop name: empty, a bare direction, a generic label or an administrative block. */
export function isJunkName(name: string): boolean {
  const n = name.trim();
  if (!n) return true;
  if (GENERIC_NAMES.has(n.toLowerCase().replace(/\s+/g, ' '))) return true;
  return BLOCK_PATTERNS.some((re) => re.test(n));
}

/** "DHALUABARI" -> "Dhaluabari", "ghughumari hat" -> "Ghughumari Hat". */
export function titleCase(name: string): string {
  return name
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|[\s\-'’(/.])(\p{L})/gu, (_m, pre: string, c: string) => pre + c.toUpperCase());
}

/** "Dinhata Bus Stand" -> "Dinhata", "Hazra Railway Station" -> "Hazra". */
export function stripStopSuffix(name: string): string {
  let n = name.trim();
  for (let i = 0; i < 3; i++) {
    const next = n.replace(/\s+(bus\s*stand|bus\s*station|bus\s*stop|railway\s*station|train\s*station)$/i, '').trim();
    if (next === n) break;
    n = next;
  }
  return n;
}

const componentName = (r: GeoResultLike, type: string): string | null => {
  const c = r.address_components?.find((x) => x.types.includes(type));
  return c?.long_name?.trim() || null;
};

/** The village / town / locality a reverse-geocode answer says the point is in, or null (open country, only a road). */
export interface PickOptions {
  /** The district's own name is fine (recognising a place that is already known, never inventing a stop). */
  allowDistrictName?: boolean;
  /** Names to refuse: the origin's and destination's city. */
  isRejected?: (name: string) => boolean;
}
export function pickPlace(results: GeoResultLike[], types: readonly string[] = PLACE_TYPES, opts: PickOptions = {}): { name: string; type: string } | null {
  // the district (administrative_area_level_2) is far too broad to be a stop, whatever level Google tags the name with
  const districts = opts.allowDistrictName ? [] : results.map((r) => componentName(r, 'administrative_area_level_2')).filter((n): n is string => Boolean(n));
  for (const type of types) {
    for (const r of results) {
      const raw = componentName(r, type);
      if (!raw || isJunkName(raw)) continue;
      const name = titleCase(raw);
      if (districts.some((d) => samePlace(name, d)) || opts.isRejected?.(name)) continue; // try the next result / the next kind
      return { name, type };
    }
  }
  return null;
}
export function pickPlaceName(results: GeoResultLike[]): string | null {
  return pickPlace(results)?.name ?? null;
}

/**
 * Same place? Exact after normalising, or every WORD of the shorter name appears in the longer one
 * ("Cooch Behar" vs "Cooch Behar Bus Stand", "Dinhata" vs "Dinhata II"). Whole words only: "Sitai" and "Sitaihat"
 * are different villages and must stay different stops.
 */
export function sameRegion(a: string, b: string): boolean {
  const x = normalize(a);
  const y = normalize(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 4) return false;
  const words = new Set(long.split(' '));
  return short.split(' ').every((w) => words.has(w));
}

/** Edit distance between two short strings. */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

const skeleton = (n: string) => normalize(n).replace(/[aeiou\s]/g, '');

/**
 * Two spellings of the same village: "Ghughumari" / "Ghugumari", "Dhaliabari" / "Dhaluabari".
 * Lower-cased, spaces removed: within 2 edits (names of 6+ letters), or the same consonants (vowels removed) within 1 edit.
 * Short names must match exactly, so "Bara" and "Bari" stay two places.
 */
export function isSamePlaceName(a: string, b: string): boolean {
  const x = normalize(a).replace(/ /g, '');
  const y = normalize(b).replace(/ /g, '');
  if (!x || !y) return false;
  if (x === y) return true;
  const d = levenshtein(x, y);
  if (d <= 2 && Math.min(x.length, y.length) >= 6) return true;
  const kx = skeleton(a);
  const ky = skeleton(b);
  if (Math.min(kx.length, ky.length) >= 3 && levenshtein(kx, ky) <= 1 && d <= 3) return true;
  // "Hazara" / "Hazrahat": the same consonants, one name being the other plus a common place suffix (-hat, -bari, -para ...)
  const [shortK, longK, shortN, longN] = kx.length <= ky.length ? [kx, ky, x, y] : [ky, kx, y, x];
  return shortK.length >= 3 && shortN.length >= 5 && longK.startsWith(shortK) && shortK.length / longK.length >= 0.6 && PLACE_SUFFIX.test(longN);
}
const PLACE_SUFFIX = /(hat|haat|bari|para|pur|ganj|nagar|gram|danga|mari|tola|colony|chowk)$/;

/** The same place: one is inside the other's name, or they are spelling variants. */
export const samePlace = (a: string, b: string) => sameRegion(a, b) || isSamePlaceName(a, b);

/** The whole route has ONE entry per place: a later run of the same place (or a spelling variant) merges into the first. */
export function dedupeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) if (!out.some((o) => samePlace(o.name, r.name))) out.push(r);
  return out;
}

/* ------------------------------------------------------------------------------------------------ regions */

export interface Sample {
  /** Road metres from the start. */
  m: number;
  /** The place the road is in at that point, null if Google named none / the lookup failed. */
  name: string | null;
  /** Which kind of area the name is (see PLACE_TYPES). */
  type?: string | null;
}

export interface Run {
  name: string;
  /** Road metres of the first and last sample inside this place. */
  firstM: number;
  lastM: number;
  /** Road metres of the last sample of the PREVIOUS place (0 if none): the boundary lies between this and firstM. */
  prevLastM: number;
  prevName: string | null;
  /** `locality` if any sample in this place was one (a town rather than a ward), else the first sample's kind. */
  type?: string | null;
}

/**
 * Collapse samples into consecutive runs of the same place. Unnamed samples are skipped (the road is still in the
 * place before them), so a gap with no name never invents or splits a stop.
 */
const TYPE_RANK: Record<string, number> = { locality: 4, sublocality_level_1: 3, station: 3, sublocality_level_2: 2, neighborhood: 1 };
const typeRank = (t: string | null | undefined) => (t ? (TYPE_RANK[t] ?? 0) : 0);

export function buildRuns(samples: Sample[]): Run[] {
  const runs: Run[] = [];
  for (const s of samples) {
    if (!s.name) continue;
    const prev = runs[runs.length - 1];
    if (prev && samePlace(prev.name, s.name)) {
      prev.lastM = s.m;
      if (typeRank(s.type) > typeRank(prev.type)) prev.type = s.type;
      continue;
    }
    runs.push({ name: s.name, type: s.type ?? null, firstM: s.m, lastM: s.m, prevLastM: prev ? prev.lastM : 0, prevName: prev ? prev.name : null });
  }
  return runs;
}

/**
 * The places strictly BETWEEN the two ends. The leading run is the start's own place (it contains the sample at 0,
 * or has the start's name); the trailing run is the destination's own place. Only those two contiguous runs are
 * removed: a place the road reaches again later is still listed.
 */
export function middleRuns(runs: Run[], origin: { name: string }, destination: { name: string }, totalM: number): Run[] {
  let out = runs;
  if (out.length && (out[0].firstM === 0 || sameRegion(out[0].name, origin.name))) out = out.slice(1);
  const last = out[out.length - 1];
  if (last && (last.lastM >= totalM || sameRegion(last.name, destination.name))) out = out.slice(0, -1);
  return out;
}

export interface FoundPlace {
  /** Fixed stop id (the middle stop). Others get one made from their position and name. */
  id?: string;
  name: string;
  /** Road metres at which the road enters this place. */
  entryM: number;
  lat: number;
  lon: number;
  /** Kind of area Google calls it (`locality` = a town). */
  type?: string | null;
  /** Road metres of a point well inside the place, where hubs are looked for (the entry point can be at its edge). */
  centerM?: number;
  /** scaleScore (see stopScore.ts). */
  score?: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Serial list: start, every place in road order with its entry km, destination with the total. Never out of order. */
export function buildStops(origin: PlaceEnd, destination: PlaceEnd, found: FoundPlace[], totalM: number): TripStop[] {
  const stops: TripStop[] = [{ id: `g-${origin.placeId}`, name: origin.name, bn: origin.name, lat: origin.lat, lon: origin.lon, km: 0, status: 'upcoming' }];
  const endKm = r2(totalM / 1000);
  found.forEach((f, i) => {
    const km = r2(f.entryM / 1000);
    if (!(km > stops[stops.length - 1].km) || !(km < endKm)) return; // would be out of order after rounding
    stops.push({
      id: f.id ?? `p-${i}-${normalize(f.name).replace(/\s+/g, '-')}`,
      name: f.name,
      bn: f.name,
      lat: Math.round(f.lat * 1e5) / 1e5,
      lon: Math.round(f.lon * 1e5) / 1e5,
      km,
      status: 'upcoming',
      ...(f.score !== undefined ? { scaleScore: f.score } : {}),
    });
  });
  stops.push({ id: `g-${destination.placeId}`, name: destination.name, bn: destination.name, lat: destination.lat, lon: destination.lon, km: endKm, status: 'upcoming' });
  return stops.map((st, i) => ({ ...st, stepKm: i === 0 ? 0 : r2(st.km - stops[i - 1].km) }));
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: 'fulfilled', value: await fn(items[i], i) };
      } catch (e) {
        out[i] = { status: 'rejected', reason: e };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/* ------------------------------------------------------------------------------------------------ built-in city stops */

export interface CityStopsResult {
  found: FoundPlace[];
  /** Google found no place with that name near the start city. */
  missing: string[];
  /** Found, but not on the road this bus takes (e.g. in the opposite direction): left out. */
  offRoad: string[];
  /** Lookups that failed (API refused / not enabled / network). */
  failed: number;
  firstError: unknown;
}

/** Gap used to keep two built-in stops that project onto the same spot of the road in strict road order. */
const CITY_STOP_MIN_GAP_M = 20;

/**
 * The built-in stops of the start city that lie on this road: each name is found on Google Places near the start,
 * then placed at the nearest point of the road (its km). Stops that are the start place itself, the last stop, or
 * not on the road are left out. Returns them in road order.
 */
export async function findCityStops(
  set: CityStopSet,
  origin: PlaceEnd,
  destination: PlaceEnd,
  path: { points: LatLng[]; cumM: number[]; totalM: number },
  lookup: (query: string, near: LatLng) => Promise<TextHit | null> = searchPlaceByText,
): Promise<CityStopsResult> {
  const out: CityStopsResult = { found: [], missing: [], offRoad: [], failed: 0, firstError: null };
  const settled = await mapLimit(set.stops, 4, (name) => lookup(`${name}, ${set.city}, West Bengal`, origin));
  const hits: Array<{ name: string; hit: TextHit; m: number }> = [];
  settled.forEach((r, i) => {
    const name = set.stops[i];
    if (r.status === 'rejected') {
      out.failed++;
      out.firstError ??= r.reason;
      return;
    }
    const hit = r.value;
    if (!hit || haversineM(hit, origin) > CITY_STOP_MAX_FROM_START_M) {
      out.missing.push(name);
      return;
    }
    const near = nearestOnPath(path.points, path.cumM, hit);
    if (!near || near.offM > CITY_STOP_MAX_OFF_ROAD_M) {
      out.offRoad.push(name);
      return;
    }
    // the start place itself (or its own spot) and the last stop are never repeated in the middle
    if (normalize(name) === normalize(origin.name) || normalize(name) === normalize(destination.name) || near.m < 100 || near.m > path.totalM - 100) return;
    hits.push({ name, hit, m: near.m });
  });
  hits.sort((a, b) => a.m - b.m);
  let prev = 0;
  for (const h of hits) {
    const entryM = Math.max(h.m, prev + CITY_STOP_MIN_GAP_M);
    if (entryM > path.totalM - 100) continue;
    out.found.push({ name: h.name, entryM, lat: h.hit.lat, lon: h.hit.lon, type: cityStopType(h.name), centerM: entryM });
    prev = entryM;
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------ the plan */

export interface RoutePlan {
  /** [Start 0 km, ...every place on the way, Last stop total km], serial order, cumulative road km. */
  stops: TripStop[];
  /** Decoded road path (for drawing on the map). */
  path: LatLng[];
  /** Compact copy of the path stored on the trip for the live journey: ONE encoded-polyline string (Firestore-safe). */
  route: string;
  totalKm: number;
  /** Google's own route distance and duration, for display. */
  googleKm: number;
  duration?: string;
  /** The middle stop the road was forced through, and where it is on the road. */
  middle: { name: string; km: number };
  /** Number of places found between the two ends (the middle stop included). */
  places: number;
  /** How many of the places in between are major hubs (the middle stop included) / minor. */
  majors: number;
  minors: number;
  /** The built-in stops of the start city that were added to this route (null when the route does not start in one of the cities). */
  cityStops: { city: string; stops: string[] } | null;
  /** Place-name lookups made (samples + boundary refinements). */
  lookups: number;
  warnings: string[];
  seconds: number;
}

/** One leg of the journey. "No road" / "not found" from Google means this pair of places is not joined by a road. */
async function driveLeg(from: PlaceEnd, to: PlaceEnd): Promise<RawRoute> {
  const noRoad = () => new MiddleStopError('MIDDLE_NO_ROAD', `We could not find a road for the bus from ${from.name} to ${to.name}. Please choose a different middle stop.`);
  let raw: RawRoute | null;
  try {
    raw = await computeDrivingRoute(from.placeId, to.placeId);
  } catch (e) {
    if (e instanceof GoogleApiError && (e.code === 'ZERO_RESULTS' || e.code === 'NOT_FOUND')) throw noRoad();
    throw e;
  }
  if (!raw) throw noRoad();
  return raw;
}

export async function planRoadRoute(origin: PlaceEnd, destination: PlaceEnd, middle: PlaceEnd | null | undefined): Promise<RoutePlan> {
  const t0 = Date.now();
  const warnings: string[] = [];

  // 0. the middle stop is mandatory and must make sense (no Google call spent on a nonsense choice)
  assertMiddleChoice(origin, destination, middle);

  // 1. the road is built ONLY through the middle stop: Start -> Middle and Middle -> Last stop, never Start -> Last stop directly
  const [leg1, leg2] = await Promise.all([driveLeg(origin, middle), driveLeg(middle, destination)]);
  const [d1, d2] = await Promise.all([decodeRoutePath(leg1.encodedPolyline), decodeRoutePath(leg2.encodedPolyline)]);
  if (d1.totalM < MIDDLE_MIN_LEG_M || d2.totalM < MIDDLE_MIN_LEG_M) {
    throw new MiddleStopError('MIDDLE_TOO_CLOSE', `The middle stop ${q(middle.name)} is too close to the start or the last stop. Choose a town or village that is somewhere in between.`);
  }
  // Google puts the middle on the nearest road. A place far from any road the bus can use is not a stop on the way.
  if (haversineM(middle, d1.points[d1.points.length - 1]) > MIDDLE_MAX_OFF_ROAD_M) {
    throw new MiddleStopError('MIDDLE_OFF_ROAD', `${q(middle.name)} is not on a road the bus can take. Please choose a town or village on the way from ${origin.name} to ${destination.name}.`);
  }
  const decoded = joinPaths(d1, d2);
  const midM = decoded.joinM;
  const raw = { distanceMeters: leg1.distanceMeters + leg2.distanceMeters, durationS: leg1.durationS !== undefined && leg2.durationS !== undefined ? leg1.durationS + leg2.durationS : undefined };

  const at = (m: number) => pointAtM(decoded.points, decoded.cumM, m);
  let lookups = 0;
  // The origin's and the destination's own city (`locality`) must never come back as a stop in the middle of the route.
  const cityAt = async (m: number): Promise<string | null> => {
    try {
      lookups++;
      return pickPlace(await reverseGeocode(at(m)), ['locality'], { allowDistrictName: true })?.name ?? null;
    } catch {
      return null;
    }
  };
  const [originCity, destinationCity] = await Promise.all([cityAt(0), cityAt(decoded.totalM)]);
  const isCity = (n: string) =>
    samePlace(n, origin.name) || samePlace(n, destination.name) || (originCity !== null && samePlace(n, originCity)) || (destinationCity !== null && samePlace(n, destinationCity));

  // Fallback when the geocoder names nothing usable (or only the parent city / district): Nearby Search, 600 m, English.
  let fallbackCalls = 0;
  let fallbackFailures = 0;
  let fallbackCapped = false;
  const fallbackAt = async (m: number): Promise<{ name: string; type: string } | null> => {
    if (fallbackCalls >= MAX_FALLBACK_LOOKUPS) {
      fallbackCapped = true;
      return null;
    }
    fallbackCalls++;
    let found;
    try {
      found = await searchNearbyNames(at(m));
    } catch {
      fallbackFailures++;
      return null;
    }
    for (const f of found) {
      const name = titleCase(stripStopSuffix(f.name));
      if (!name || isJunkName(name) || isCity(name)) continue;
      const type = f.types.includes('locality') ? 'locality' : f.types.some((t) => t === 'sublocality' || t === 'sublocality_level_1') ? 'sublocality_level_1' : 'station';
      return { name, type };
    }
    return null;
  };

  // English names, in the order locality -> sublocality 1 -> sublocality 2 -> neighborhood (never the block), minus the
  // two cities, the district and junk labels; if that leaves nothing, the Nearby Search fallback.
  const placeAt = async (m: number, withFallback = true) => {
    lookups++;
    const hit = pickPlace(await reverseGeocode(at(m)), PLACE_TYPES, { isRejected: isCity });
    return hit ?? (withFallback ? await fallbackAt(m) : null);
  };
  // Only to recognise the place the conductor picked as the middle stop (the district's own name is fine there).
  const looseAt = async (m: number) => {
    lookups++;
    return pickPlace(await reverseGeocode(at(m)), PLACE_TYPES, { allowDistrictName: true });
  };
  const nameAt = async (m: number): Promise<string | null> => (await placeAt(m, false))?.name ?? null;

  // 2. which place is the road in, every 500 m (and at both ends)?
  const positions = samplePositions(decoded.totalM);
  const settled = await mapLimit(positions, CONCURRENCY, (m) => placeAt(m));
  const failed = settled.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
  if (positions.length > 0 && failed.length === positions.length) throw failed[0].reason;
  const samples: Sample[] = positions.map((m, i) => {
    const hit = settled[i].status === 'fulfilled' ? (settled[i] as PromiseFulfilledResult<{ name: string; type: string } | null>).value : null;
    return { m, name: hit?.name ?? null, type: hit?.type ?? null };
  });

  // 3. consecutive samples in the same place form one place; drop the start's and the destination's own place
  // ...and every place appears ONCE in the whole route: a later run of the same place, or a spelling variant, merges into the first
  const runs = dedupeRuns(middleRuns(buildRuns(samples), origin, destination, decoded.totalM));

  // 4. where exactly does the road enter each place? bisect between the last sample of the previous place and the first of this one
  const entries = await mapLimit(runs, CONCURRENCY, async (run) => {
    let lo = run.prevLastM;
    let hi = run.firstM;
    for (let step = 0; step < REFINE_STEPS && hi - lo > REFINE_TO_M; step++) {
      const mid = (lo + hi) / 2;
      let n: string | null = null;
      try {
        n = await nameAt(mid);
      } catch {
        n = null;
      }
      if (n && samePlace(n, run.name)) hi = mid;
      else lo = mid; // still the previous place, unnamed, or a third place: the boundary is further on
    }
    return hi;
  });
  let found: FoundPlace[] = runs.map((run, i) => {
    const e = entries[i];
    const entryM = e.status === 'fulfilled' ? e.value : run.firstM;
    const p = at(entryM);
    return { name: run.name, type: run.type, entryM, centerM: (entryM + run.lastM) / 2, lat: p.lat, lon: p.lon };
  });

  // 5. the middle stop is ALWAYS one of the stops, at its real position on the road (where the two legs meet)
  let midHit: { name: string; type: string } | null = null;
  try {
    midHit = await looseAt(midM);
  } catch {
    midHit = null;
  }
  const midName = midHit?.name ?? null;
  const isMid = (f: FoundPlace) => (midName !== null && samePlace(f.name, midName)) || samePlace(f.name, middle.name);
  const already = found.filter((f) => isMid(f) && f.entryM <= midM + 300).sort((a, b) => b.entryM - a.entryM)[0];
  const midId = `${MIDDLE_ID_PREFIX}${middle.placeId}`;
  if (already) {
    found = found.map((f) => (f === already ? { ...f, id: midId } : f)); // the road enters the middle's own place here: that is the stop
  } else {
    if (!midName) {
      // The road at the middle stop has no village / town name at all and nothing near it matches what was chosen.
      throw new MiddleStopError('MIDDLE_UNKNOWN_PLACE', `We could not recognise ${q(middle.name)} as a town or village on the way from ${origin.name} to ${destination.name}. Please choose a real town or village from the suggestions and try again.`);
    }
    const label = samePlace(midName, origin.name) || samePlace(midName, destination.name) ? middle.name : midName;
    const p = at(midM);
    found = [...found.filter((f) => Math.abs(f.entryM - midM) > 300), { id: midId, name: label, type: midHit?.type ?? null, entryM: midM, centerM: midM, lat: p.lat, lon: p.lon }].sort((a, b) => a.entryM - b.entryM);
  }

  // 5b. a route that STARTS in Cooch Behar / Alipurduar / Mathabhanga always carries that city's built-in stops that lie on its road,
  // as ordinary intermediate stops (found on Google by name, placed on the road, tracked like every other stop)
  let cityAdded: { city: string; stops: string[] } | null = null;
  const citySet = cityStopsFor(origin, originCity);
  if (citySet) {
    const cs = await findCityStops(citySet, origin, destination, decoded);
    const clash = (f: FoundPlace) => isMid(f) || Math.abs(f.entryM - midM) <= 300; // the middle stop keeps its place
    const keep = cs.found.filter((f) => !clash(f));
    if (keep.length) {
      // a place Google also discovered by itself is listed once: as the built-in stop
      found = [...found.filter((f) => !keep.some((k) => samePlace(k.name, f.name))), ...keep].sort((a, b) => a.entryM - b.entryM);
    }
    cityAdded = { city: citySet.city, stops: keep.map((k) => k.name) };
    const left = [...cs.missing, ...cs.offRoad];
    if (cs.failed > 0) {
      const why = cs.firstError instanceof Error ? ' Check that Places API (New) is enabled for this key.' : '';
      warnings.push(`Could not look up ${cs.failed} of the ${citySet.city} stops, so they are missing from this route.${why}`);
    }
    if (left.length) warnings.push(`${citySet.city} stops left out because they are not on this bus's road or were not found: ${left.join(', ')}.`);
  }

  // 6. how big is each place? Hubs within 800 m of it (bus / train stations, police, hospitals, banks ...) -> scaleScore
  let scoreFailed = 0;
  let firstScoreError: unknown = null;
  const scored = await mapLimit(found, CONCURRENCY, async (f) => {
    const pois = await searchNearbyPois(at(f.centerM ?? f.entryM));
    return { score: scaleScore(f.type, pois), station: pois.some((p) => p.types.some((t) => t === 'bus_station' || t === 'train_station')) };
  });
  const canBeMajor = new Set<string>();
  const isMajorKind = (t: string | null | undefined) => t === 'station' || (MAJOR_PLACE_TYPES as readonly string[]).includes(t ?? '');
  found = found.map((f, i) => {
    const r = scored[i];
    if (r.status === 'fulfilled') {
      if (isMajorKind(f.type) || r.value.station) canBeMajor.add(f.name); // a town / ward, or a place with a bus / train station: never a neighborhood alone
      return { ...f, score: r.value.score };
    }
    scoreFailed++;
    firstScoreError ??= r.reason;
    if (isMajorKind(f.type)) canBeMajor.add(f.name);
    return { ...f, score: scaleScore(f.type, []) }; // nothing known about what is nearby: only the town / ward kind counts
  });

  // 7. major hubs / minor stops (origin, destination and the middle stop are always major)
  const stops = applyTiers(buildStops(origin, destination, found, decoded.totalM), (s) => isMiddleStopId(s.id), (s) => canBeMajor.has(s.name));
  const midStop = stops.find((s) => isMiddleStopId(s.id));
  if (!midStop) {
    throw new MiddleStopError('MIDDLE_UNKNOWN_PLACE', `We could not place ${q(middle.name)} on the way from ${origin.name} to ${destination.name}. Please choose a different middle stop.`);
  }
  const places = stops.length - 2;
  const majors = stops.filter((s, i) => s.tier === 'major' && i > 0 && i < stops.length - 1).length;
  if (failed.length) warnings.push(`${failed.length} of ${positions.length} place-name lookups failed, so a few villages may be missing. Tap Fetch Route again to retry.`);
  if (fallbackFailures > 0) warnings.push(`Some unnamed stretches could not be checked with the nearby-places search (${fallbackFailures} failed), so a few villages may be missing.`);
  if (fallbackCapped) warnings.push('Some unnamed stretches were not checked with the nearby-places search (lookup limit reached), so a few villages may be missing.');
  if (scoreFailed > 0) {
    const why = firstScoreError instanceof Error ? ' Check that Places API (New) is enabled for this key.' : '';
    warnings.push(`Could not look up the hubs near ${scoreFailed} of ${found.length} places, so their size is unknown (they may be listed as minor stops).${why}`);
  }
  if (places === 1 && failed.length === 0) warnings.push('Google names no other village or town on this road. Only the start, the middle stop and the last stop are listed.');

  return {
    stops,
    path: decoded.points,
    route: encodePolyline(simplifyTo(decoded.points, 400, 8)),
    totalKm: r2(decoded.totalM / 1000),
    googleKm: r2(raw.distanceMeters / 1000),
    duration: raw.durationS !== undefined ? `${Math.round(raw.durationS)}s` : undefined,
    middle: { name: midStop.name, km: midStop.km },
    places,
    majors,
    minors: places - majors,
    cityStops: cityAdded,
    lookups,
    warnings,
    seconds: (Date.now() - t0) / 1000,
  };
}
