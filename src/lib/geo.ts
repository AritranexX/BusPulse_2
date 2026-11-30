import { decodeCached } from './polylineCodec';
import type { LatLng } from './types';

const R_KM = 6371.0088;
const toRad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

export const haversineM = (a: LatLng, b: LatLng) => haversineKm(a, b) * 1000;

/** Road km are longer than straight lines; calibrated for North Bengal plains roads. */
export const ROAD_CIRCUITY = 1.22;

/** Cumulative straight-line km along a polyline (index 0 = 0). */
export function cumulativeKm(points: LatLng[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + haversineKm(points[i - 1], points[i]));
  return out;
}

export interface Projection {
  /** Straight-line km along the polyline to the projected point. */
  alongKm: number;
  /** Perpendicular distance from the query point to the polyline, metres. */
  offM: number;
  segment: number;
  point: LatLng;
}

/**
 * 1D projection of a GPS point onto a polyline (the "spline"): the bus's position
 * is reduced to a single number, distance along the route.
 * Uses a local equirectangular plane per segment, accurate to < 1 m at these scales.
 */
export function projectOnPolyline(points: LatLng[], p: LatLng): Projection {
  if (points.length === 0) throw new Error('empty polyline');
  if (points.length === 1) {
    return { alongKm: 0, offM: haversineM(points[0], p), segment: 0, point: points[0] };
  }
  const cum = cumulativeKm(points);
  let best: Projection | null = null;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const kx = Math.cos(toRad((a.lat + b.lat) / 2));
    const ax = 0,
      ay = 0;
    const bx = (b.lon - a.lon) * kx,
      by = b.lat - a.lat;
    const px = (p.lon - a.lon) * kx,
      py = p.lat - a.lat;
    const len2 = bx * bx + by * by;
    let t = len2 === 0 ? 0 : ((px - ax) * bx + (py - ay) * by) / len2;
    t = Math.max(0, Math.min(1, t));
    const point = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
    const offM = haversineM(point, p);
    if (!best || offM < best.offM) {
      best = { alongKm: cum[i] + (cum[i + 1] - cum[i]) * t, offM, segment: i, point };
    }
  }
  return best as Projection;
}

/** Interpolate a point at `km` straight-line km along the polyline. */
export function pointAtKm(points: LatLng[], km: number): LatLng {
  const cum = cumulativeKm(points);
  if (km <= 0) return points[0];
  const total = cum[cum.length - 1];
  if (km >= total) return points[points.length - 1];
  let i = 0;
  while (i < cum.length - 2 && cum[i + 1] < km) i++;
  const span = cum[i + 1] - cum[i];
  const t = span === 0 ? 0 : (km - cum[i]) / span;
  return {
    lat: points[i].lat + (points[i + 1].lat - points[i].lat) * t,
    lon: points[i].lon + (points[i + 1].lon - points[i].lon) * t,
  };
}

/**
 * The polyline a trip is projected on, and the factor that turns its straight-line km into road km.
 * With the stored Directions road path the factor makes the line length equal the last stop's road km;
 * without it we fall back to stop-to-stop straight lines x circuity.
 */
export function routeLine(trip: { stops: Array<LatLng & { km: number }>; route?: string }): {
  line: LatLng[];
  scale: number;
} {
  if (trip.route) {
    const line = decodeCached(trip.route);
    if (line.length >= 2) {
      const len = cumulativeKm(line).at(-1) as number;
      const total = trip.stops[trip.stops.length - 1].km;
      return { line, scale: len > 0 ? total / len : ROAD_CIRCUITY };
    }
  }
  return { line: trip.stops, scale: ROAD_CIRCUITY };
}
