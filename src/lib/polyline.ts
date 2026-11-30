import { projectOnPolyline } from './geo';
import type { LatLng } from './types';

/** Douglas-Peucker (iterative), tolerance in metres. Used to store a compact copy of the route on a trip. */
export function simplifyLine(points: LatLng[], tolM: number): LatLng[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop() as [number, number];
    let worst = -1;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = projectOnPolyline([points[a], points[b]], points[i]).offM;
      if (d > worst) ((worst = d), (idx = i));
    }
    if (worst > tolM && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Simplify to at most `maxPoints`, widening the tolerance if needed. */
export function simplifyTo(points: LatLng[], maxPoints: number, startTolM = 20): LatLng[] {
  let tol = startTolM;
  let out = simplifyLine(points, tol);
  while (out.length > maxPoints && tol < 5000) {
    tol *= 1.6;
    out = simplifyLine(points, tol);
  }
  return out;
}
