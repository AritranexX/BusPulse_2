import type { LatLng } from './types';

/**
 * Google encoded-polyline format (precision 5), pure TypeScript.
 *
 * A trip's road path is stored in Firestore as ONE string in this format. Firestore rejects nested arrays
 * ([[lat, lon], ...]) so the path can never be an array of pairs; a string is also ~5x smaller than an
 * array of {lat, lng} objects. Decoding needs no Google SDK, so the live journey stays Google-free.
 */
export function encodePolyline(points: LatLng[]): string {
  let out = '';
  let pLat = 0;
  let pLon = 0;
  const enc = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (n >= 0x20) {
      s += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    return s + String.fromCharCode(n + 63);
  };
  for (const p of points) {
    const la = Math.round(p.lat * 1e5);
    const lo = Math.round(p.lon * 1e5);
    out += enc(la - pLat) + enc(lo - pLon);
    pLat = la;
    pLon = lo;
  }
  return out;
}

export function decodePolyline(encoded: string): LatLng[] {
  const out: LatLng[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  while (i < encoded.length) {
    for (const axis of ['lat', 'lon'] as const) {
      let shift = 0;
      let result = 0;
      let b: number;
      do {
        if (i >= encoded.length) return out; // truncated input: keep what decoded cleanly
        b = encoded.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 'lat') lat += d;
      else lon += d;
    }
    out.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }
  return out;
}

const cache = new Map<string, LatLng[]>();
/** Decode with a tiny memo: the engine reads the route on every GPS fix. */
export function decodeCached(encoded: string): LatLng[] {
  let v = cache.get(encoded);
  if (!v) {
    v = decodePolyline(encoded);
    if (cache.size > 8) cache.clear();
    cache.set(encoded, v);
  }
  return v;
}
