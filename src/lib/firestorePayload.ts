import { decodeCached, encodePolyline } from './polylineCodec';
import type { Trip } from './types';

/**
 * Everything written to Firestore goes through here.
 *
 * Firestore's data rules (that bit us): no nested arrays, no `undefined` values, only plain maps / arrays /
 * primitives (no class instances such as google.maps.LatLng), keys must not be empty or `__name__`-style.
 */

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Convert to plain JSON-safe data. Drops `undefined`, unwraps LatLng-like objects, maps non-finite numbers to null. Throws on nested arrays. */
export function toFirestoreData(value: unknown, path = 'trip'): Json {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      return Number.isFinite(value) ? value : null;
    case 'undefined':
    case 'function':
    case 'symbol':
      throw new Error(`${path}: unsupported ${typeof value}`); // callers strip undefined keys before recursing
    default:
  }
  if (Array.isArray(value)) {
    return value.map((v, i) => {
      if (Array.isArray(v)) throw new Error(`Nested arrays are not supported by Firestore (found at ${path}[${i}])`);
      return toFirestoreData(v, `${path}[${i}]`);
    });
  }
  const o = value as Record<string, unknown>;
  // google.maps.LatLng / LatLngAltitude style objects expose lat() and lng() methods
  if (typeof o.lat === 'function' && typeof o.lng === 'function') {
    return { lat: (o.lat as () => number)(), lng: (o.lng as () => number)() };
  }
  const out: { [k: string]: Json } = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || typeof v === 'function') continue; // optional fields: simply absent
    out[k] = toFirestoreData(v, `${path}.${k}`);
  }
  return out;
}

/**
 * Independent re-check of Firestore's documented limits on the final payload. Returns a list of problems
 * (empty = safe to pass to setDoc). Used by tests and as a last guard before every write.
 */
export function firestoreProblems(value: unknown, path = 'doc', depth = 0): string[] {
  const bad: string[] = [];
  if (depth > 18) return [`${path}: nesting deeper than 20 levels`];
  if (value === undefined) return [`${path}: undefined`];
  if (typeof value === 'function' || typeof value === 'symbol') return [`${path}: ${typeof value}`];
  if (typeof value === 'number') return Number.isFinite(value) ? [] : [`${path}: non-finite number`];
  if (value === null || typeof value !== 'object') return [];
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      if (Array.isArray(v)) bad.push(`${path}[${i}]: nested array`);
      else bad.push(...firestoreProblems(v, `${path}[${i}]`, depth + 1));
    });
    return bad;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return [`${path}: class instance (${proto.constructor?.name})`];
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === '' || /^__.*__$/.test(k)) bad.push(`${path}.${k}: reserved or empty field name`);
    bad.push(...firestoreProblems(v, `${path}.${k}`, depth + 1));
  }
  return bad;
}

/** The exact object handed to setDoc() for one trip. Throws (and so never writes) if the payload is not Firestore-safe. */
export function tripToFirestore(trip: Trip): Record<string, Json> {
  const data = toFirestoreData(trip) as Record<string, Json>;
  const problems = firestoreProblems(data);
  if (problems.length) throw new Error(`Trip payload is not Firestore-safe: ${problems.join('; ')}`);
  return data;
}

/**
 * Read side: accept whatever is in storage and return a clean Trip.
 * Old builds stored `route` as [[lat, lon], ...] (local storage only, since Firestore rejected it): convert it
 * to the encoded-polyline string. Also tolerates `{lat, lng}` object arrays.
 */
export function normalizeTrip(raw: Trip): Trip {
  const r = raw.route as unknown;
  let route: string | undefined;
  if (typeof r === 'string') route = r;
  else if (Array.isArray(r) && r.length >= 2) {
    const pts = r
      .map((p) => (Array.isArray(p) ? { lat: Number(p[0]), lon: Number(p[1]) } : { lat: Number((p as { lat: number }).lat), lon: Number((p as { lng?: number; lon?: number }).lng ?? (p as { lon?: number }).lon) }))
      .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
    if (pts.length >= 2) route = encodePolyline(pts);
  }
  // The Android trip service sends its live updates without `updatedAt` (to stay under ~130 bytes); the time of its
  // latest GPS fix is the version of that update, so merging and staleness keep working.
  const version = Math.max(raw.updatedAt ?? 0, raw.lastFixAt ?? 0);
  if (route === raw.route && version === raw.updatedAt) return raw;
  const { route: _drop, ...rest } = raw;
  void _drop;
  const out = { ...rest, updatedAt: version } as Trip;
  if (route) out.route = route;
  return out;
}

/**
 * A trip the app can show. The native service only ever PATCHes live fields of a trip the app already published, but if
 * such an update ever lands in a document that has no published trip, the record has no stops/plate: ignore it.
 */
export function isCompleteTrip(t: unknown): t is Trip {
  const x = t as Partial<Trip> | null;
  return Boolean(x) && typeof x!.id === 'string' && typeof x!.plate === 'string' && Array.isArray(x!.stops) && x!.stops.length >= 2;
}

/** Number of points in a trip's stored route (0 if none). */
export const routePointCount = (t: Trip) => (t.route ? decodeCached(t.route).length : 0);
