import data from '../data/routes.json';
import { haversineKm, haversineM, ROAD_CIRCUITY } from './geo';
import type { LatLng, Stop, TripStop } from './types';

export const DISTRICT_ID: string = data.meta.district;
export const STOPS: Stop[] = data.stops as Stop[];
export const MATCH_RADIUS_M = 500;

const byId = new Map(STOPS.map((s) => [s.id, s]));
export const getStop = (id: string): Stop | undefined => byId.get(id);

/** Turn an ordered list of stops into trip stops with cumulative road km. */
export function toTripStops(stops: Array<Stop | TripStop>): TripStop[] {
  let km = 0;
  return stops.map((s, i) => {
    if (i > 0) km += haversineKm(stops[i - 1], s) * ROAD_CIRCUITY;
    return { id: s.id, name: s.name, bn: s.bn, lat: s.lat, lon: s.lon, km: Math.round(km * 100) / 100 };
  });
}

/** Nearest known stop within radius, or null. */
export function findStopNear(p: LatLng, radiusM = MATCH_RADIUS_M): Stop | null {
  let best: Stop | null = null;
  let bestD = Infinity;
  for (const s of STOPS) {
    const d = haversineM(s, p);
    if (d <= radiusM && d < bestD) ((best = s), (bestD = d));
  }
  return best;
}

/* ---------- typo-tolerant local search (0 ms, offline) ---------- */

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u0980-\u09ff ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function scoreName(query: string, candidate: string): number {
  const q = normalize(query);
  const c = normalize(candidate);
  if (!q || !c) return 0;
  if (c === q) return 100;
  if (c.startsWith(q)) return 90 - Math.min(10, c.length - q.length) * 0.2;
  if (c.includes(q)) return 75;
  let best = 0;
  const words = c.split(' ');
  for (const w of [c, ...words]) {
    const d = levenshtein(q.length > w.length ? q.slice(0, w.length + 1) : q, w);
    const maxLen = Math.max(q.length, w.length);
    const tol = q.length <= 3 ? 0 : q.length <= 6 ? 1 : 2;
    if (d <= tol) best = Math.max(best, 60 - d * 8);
    else if (1 - d / maxLen > 0.72) best = Math.max(best, 40 * (1 - d / maxLen));
  }
  return best;
}

export function searchLocalStops(query: string, limit = 6): Stop[] {
  if (!normalize(query)) return STOPS.slice(0, limit);
  return STOPS.map((s) => {
    const names = [s.name, s.bn, ...(s.aliases ?? [])];
    return { s, score: Math.max(...names.map((n) => scoreName(query, n))) };
  })
    .filter((x) => x.score >= 30)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.s);
}
