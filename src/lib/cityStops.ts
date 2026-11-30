import type { LatLng } from './types';
import { normalize } from './routeGraph';

/**
 * Built-in stops for the home cities (names only). When a route STARTS in one of these cities, every stop of that city
 * that lies on the bus's road is added as an ordinary intermediate stop, in road order, with normal tracking.
 *
 * No coordinates are stored here: each name is looked up on Google Places when the route is fetched (see
 * `findCityStops` in roadRoute.ts), so the map and the km positions come from the real place and the real road.
 * Every other stop on the way is still discovered from Google exactly as before.
 */
export interface CityStopSet {
  city: string;
  /** Spellings of the city that identify it in a start place or in the geocoder's town name. */
  aliases: string[];
  /** Stop names, as people say them. */
  stops: string[];
}

export const CITY_STOP_SETS: CityStopSet[] = [
  {
    city: 'Cooch Behar',
    aliases: ['cooch behar', 'coochbehar', 'cooch bihar', 'koch bihar', 'kochbihar'],
    stops: [
      'NBSTC Bus Terminus',
      'Cooch Behar Mini Bus Stand',
      'Kachari More',
      'Station Chowpathi',
      'New Cooch Behar More',
      'Khagrabari Chowpathi',
      'Harishpal Chowpathi',
      'Police Line Chowpathi',
      'New Town Chowpathi',
      'Chakir More',
    ],
  },
  {
    city: 'Alipurduar',
    aliases: ['alipurduar', 'alipur duar', 'alipurduar junction'],
    stops: ['NBSTC Bus Depot', 'Alipurduar Private Bus Stand', 'Alipurduar Chowpathi', 'College Halt', 'Mahakal Dham', 'New Alipurduar Station More', 'Junction More'],
  },
  {
    city: 'Mathabhanga',
    aliases: ['mathabhanga', 'mathabanga', 'mathabhangha', 'mathabangha'],
    stops: ['NBSTC Bus Stand', 'Mathabhanga Private Bus Terminus', 'Cooch Behar & Dinhata Route Bus Stop', 'Panchanon More', 'College More'],
  },
];

const hasWords = (text: string, alias: string) => ` ${normalize(text)} `.includes(` ${normalize(alias)} `);

const setFor = (text: string | null | undefined): CityStopSet | null =>
  text ? (CITY_STOP_SETS.find((s) => s.aliases.some((a) => hasWords(text, a))) ?? null) : null;

/**
 * The built-in stop set for a route that starts here, or null. The town the geocoder names at the start decides first
 * (so a stand called "Cooch Behar & Dinhata Route Bus Stop" in Mathabhanga is still Mathabhanga); the start place's own
 * name decides when no town was found.
 */
export function cityStopsFor(origin: { name: string }, originCity?: string | null): CityStopSet | null {
  return setFor(originCity) ?? setFor(origin.name);
}

/* ------------------------------------------------------------------------------------------------ on the road */

export const CITY_STOP_MAX_FROM_START_M = 8000;
export const CITY_STOP_MAX_OFF_ROAD_M = 500;
/** Only the first stretch of the road is searched: these are town stops, and it keeps a looping road from matching twice. */
export const CITY_STOP_SEARCH_M = 20000;

const rad = (d: number) => (d * Math.PI) / 180;

/** Nearest point of the road to `p`: its road metres and how far `p` is from it. */
export function nearestOnPath(points: LatLng[], cumM: number[], p: LatLng, searchToM = CITY_STOP_SEARCH_M): { m: number; offM: number } | null {
  let best: { m: number; offM: number } | null = null;
  const kLat = 111320;
  const kLon = 111320 * Math.cos(rad(p.lat));
  for (let i = 0; i + 1 < points.length; i++) {
    if (cumM[i] > searchToM) break;
    const ax = (points[i].lon - p.lon) * kLon;
    const ay = (points[i].lat - p.lat) * kLat;
    const bx = (points[i + 1].lon - p.lon) * kLon;
    const by = (points[i + 1].lat - p.lat) * kLat;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const off = Math.hypot(ax + dx * t, ay + dy * t);
    if (!best || off < best.offM) best = { m: cumM[i] + (cumM[i + 1] - cumM[i]) * t, offM: off };
  }
  return best;
}

/** What kind of place a built-in stop is, for the size scoring: bus stands / depots / terminuses are stations. */
export const cityStopType = (name: string): 'station' | 'neighborhood' => (/\b(bus|depot|terminus|stand|station)\b/i.test(name) ? 'station' : 'neighborhood');
