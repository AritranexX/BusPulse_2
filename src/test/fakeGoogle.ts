import { resetNearbyNamesState } from '../lib/google';
import { vi } from 'vitest';

/**
 * A scripted stand-in for the Google services this app uses, with call counters:
 *   - Maps JavaScript API: places (AutocompleteSuggestion, Place), geometry (decodePath, computeDistanceBetween),
 *     Geocoder (reverse geocoding: names the village / town the road is in), Map / Polyline / Marker / LatLngBounds
 *   - Routes API computeRoutes (REST, via a stubbed global fetch) enforcing the required field-mask header like Google does.
 * There is deliberately NO DirectionsService, AutocompleteService, PlacesService or searchNearby here: if the app
 * touched one, it would crash / count as an unexpected call.
 */
export interface FakeGoogle {
  calls: { predict: number; placeDetails: number; routes: number; geocode: number; nearby: number; other: number };
  /** DRIVE availability: 'ok' returns routes, 'none' returns {} (no routes), 'http404' returns HTTP 404. */
  drive: 'ok' | 'none' | 'http404';
  /**
   * Which driving routes Google proposes. 'two' = [a long detour first (Google's default), the shorter road];
   * 'shortcut' = the same two plus an even shorter back-lane that is much slower; 'single' = only the road.
   */
  alt: 'two' | 'shortcut' | 'single';
  /** Reply HTTP 400 when computeAlternativeRoutes is true (the app must ask again without). */
  rejectAlternatives: boolean;
  /** Where Text Search (New) finds a built-in stop, by the stop's name (default: nothing found). */
  textPlaces: Record<string, { lat: number; lon: number }>;
  /** Every Text Search request's query. */
  textQueries: string[];
  fail: { predict?: string; text?: string; placeDetails?: string; routes?: number; geocode?: string; nearby?: string };
  /** What Nearby Search (New) finds around each place, by the place's name (default: a small town, a big hub, a village). */
  hubs: Record<string, Array<{ types: string[]; userRatingCount: number }>>;
  /** Replaces REGIONS (which place the reverse geocoder names where along the road) for one test. */
  regions?: typeof REGIONS;
  /** false = the SDK has no Place.searchNearby (the app must use the HTTPS endpoint). */
  sdkNearby: boolean;
  /** Every Nearby Search request (centre, radius, kinds asked for). */
  nearbyRequests: Array<{ lat: number; lng: number; radius: number; includedTypes: string[]; fields?: string[]; language?: string; via: 'sdk' | 'https' }>;
  /** The `language` of every reverse-geocode request. */
  geocodeLanguages: Array<string | undefined>;
  /** Named places Nearby Search finds around a place, by the place's name (or 'none' for an unnamed stretch). Used by the name fallback. */
  nearbyNames: Record<string, Array<{ displayName: string; types: string[] }>>;
  /** true = Google refuses `locality` / `sublocality` as search types (INVALID_ARGUMENT). */
  refuseTownTypes: boolean;
  /** Number of leading Geocoder calls that answer OVER_QUERY_LIMIT (the app must retry them). */
  geocodeThrottle: number;
  routeRequests: Array<{ body: Record<string, unknown>; headers: Record<string, string> }>;
  geocodeRequests: Array<{ lat: number; lng: number }>;
  map: { created: number; polylinePath: unknown[]; markers: Array<{ title?: string; label?: unknown; position: { lat: number; lng: number } }>; fitBounds: number };
  lastPredictRequest?: unknown;
  lastDetailsFields?: string[];
  lastSessionToken?: unknown;
  remove(): void;
}

export const CBE = { lat: 26.3226, lon: 89.4467 };
export const DINHATA = { lat: 26.1306, lon: 89.4686 };
/** `t` = how far along the Cooch Behar -> Dinhata road (0..1) the road reaches this place; `amp` = it lies on a different (winding) road. */
const PLACES: Record<string, { id: string; name: string; sub: string; lat: number; lon: number; t?: number; amp?: number }> = {
  cooch: { id: 'pid-cbe', name: 'Cooch Behar Bus Stand', sub: 'Cooch Behar, West Bengal, India', ...CBE, t: 0 },
  dinhata: { id: 'pid-dh', name: 'Dinhata Bus Stand', sub: 'Dinhata, West Bengal, India', ...DINHATA, t: 1 },
};

const R = 6371008.8;
export const metres = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/* ---- encoded polyline helpers (test fixture only) ---- */
export function encodePolyline(points: Array<{ lat: number; lon: number }>): string {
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
function decodeToPoints(encoded: string) {
  const out: Array<{ lat: number; lon: number }> = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  while (i < encoded.length) {
    for (const axis of [0, 1]) {
      let shift = 0;
      let result = 0;
      let b: number;
      do {
        b = encoded.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 0) lat += d;
      else lon += d;
    }
    out.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }
  return out;
}

/** The "highway" from Cooch Behar to Dinhata: a gently bending road with a vertex every ~180 m. */
export const ROUTE_POINTS = Array.from({ length: 121 }, (_, i) => {
  const t = i / 120;
  return { lat: CBE.lat + (DINHATA.lat - CBE.lat) * t, lon: CBE.lon + (DINHATA.lon - CBE.lon) * t + Math.sin(t * Math.PI) * 0.01 };
});
export const ROUTE_ENCODED = encodePolyline(ROUTE_POINTS);
const ROUTE_CUM = ROUTE_POINTS.map((_, i) => ROUTE_POINTS.slice(1, i + 1).reduce((s, p, j) => s + metres(ROUTE_POINTS[j], p), 0));
export const ROUTE_TOTAL_M = ROUTE_CUM[ROUTE_CUM.length - 1];
export const ROUTE_CUM_FOR_TESTS = ROUTE_CUM;

/** A longer, more winding road between the same two places (Google's "default" route in the 'two' scenario). */
const LONG_POINTS = Array.from({ length: 121 }, (_, i) => {
  const t = i / 120;
  return { lat: CBE.lat + (DINHATA.lat - CBE.lat) * t, lon: CBE.lon + (DINHATA.lon - CBE.lon) * t + Math.sin(t * Math.PI) * 0.03 };
});
const LONG_M = LONG_POINTS.slice(1).reduce((sum, p, j) => sum + metres(LONG_POINTS[j], p), 0);
/** A back-lane that is shorter than the road but far slower. */
const LANE_POINTS = Array.from({ length: 121 }, (_, i) => {
  const t = i / 120;
  return { lat: CBE.lat + (DINHATA.lat - CBE.lat) * t, lon: CBE.lon + (DINHATA.lon - CBE.lon) * t + Math.sin(t * Math.PI) * 0.004 };
});
const LANE_M = LANE_POINTS.slice(1).reduce((sum, p, j) => sum + metres(LANE_POINTS[j], p), 0);

/**
 * What the reverse geocoder says about each stretch of the road, by road metres from Cooch Behar:
 * the start's own town, a village, open road with NO name (only a road + district), a sublocality-type village,
 * an admin-level-3 area, then the destination's own town. `type` is how Google classifies that place.
 */
/**
 * Places a conductor might pick as the MIDDLE stop (added to PLACES here because they need the road geometry):
 *   ghughumari / dewanhat : real places ON the road;  openroad : on the road but Google names no village there;
 *   hillpur : on a longer winding road (NOT the shortest one);  fieldside : 13 km from any road;
 *   nowhere : another corner of India altogether;  annex : a few hundred metres from the start.
 */
const vertexAtM = (m: number) => Math.max(1, ROUTE_CUM.findIndex((c) => c >= m));
const onRoad = (id: string, name: string, sub: string, m: number) => {
  const i = vertexAtM(m);
  return { id, name, sub, ...ROUTE_POINTS[i], t: i / 120 };
};
Object.assign(PLACES, {
  ghughumari: onRoad('pid-ghug', 'Ghughumari', 'Ghughumari, West Bengal, India', 3000),
  dewanhat: onRoad('pid-dewan', 'Dewanhat', 'Dewanhat, West Bengal, India', 13000),
  openroad: onRoad('pid-open', 'Openroad Chowk', 'West Bengal, India', 5800),
  hillpur: { id: 'pid-hill', name: 'Hillpur', sub: 'Hillpur, West Bengal, India', ...LONG_POINTS[60], t: 0.5, amp: 0.03 },
  fieldside: { id: 'pid-field', name: 'Fieldside', sub: 'West Bengal, India', lat: ROUTE_POINTS[vertexAtM(9000)].lat + 0.12, lon: ROUTE_POINTS[vertexAtM(9000)].lon, t: vertexAtM(9000) / 120 },
  nowhere: { id: 'pid-nowhere', name: 'Nowhere Junction', sub: 'Kerala, India', lat: 9.93, lon: 76.27 },
  annex: { id: 'pid-annex', name: 'Cooch Annex', sub: 'Cooch Behar, West Bengal, India', lat: CBE.lat + 0.003, lon: CBE.lon, t: 0.01 },
});

/** A picked place as the app hands it to planRoadRoute (id, name, coordinates), by its key in the fake's place list. */
export const fakePlace = (key: string) => {
  const x = PLACES[key];
  return { placeId: x.id, name: x.name, lat: x.lat, lon: x.lon };
};

export const REGIONS: Array<{ name: string | null; type?: string; fromM: number; also?: Array<{ name: string; type: string }> }> = [
  { name: 'Cooch Behar', type: 'locality', fromM: 0 },
  { name: 'Ghughumari', type: 'sublocality_level_1', fromM: 2300 },
  { name: null, fromM: 5600 },
  { name: 'Dhaluabari', type: 'sublocality_level_1', fromM: 6400 },
  { name: 'Dewanhat', type: 'sublocality_level_2', fromM: 11800 },
  { name: 'Dinhata', type: 'locality', fromM: ROUTE_TOTAL_M - 4500 },
];
export const regionAtM = (m: number, regions: typeof REGIONS = REGIONS) => [...regions].reverse().find((r) => m >= r.fromM) ?? regions[0];

const ll = (lat: number, lon: number) => ({ lat: () => lat, lng: () => lon });
const matches = (input: string) => {
  const q = input.toLowerCase();
  return Object.entries(PLACES)
    .filter(([k]) => q.includes(k) || k.includes(q.split(' ')[0]))
    .map(([, p]) => p);
};

export function installFakeGoogle(): FakeGoogle {
  resetNearbyNamesState();
  const originalFetch = globalThis.fetch;
  const fake: FakeGoogle = {
    calls: { predict: 0, placeDetails: 0, routes: 0, geocode: 0, nearby: 0, other: 0 },
    hubs: {
      Ghughumari: [{ types: ['bank'], userRatingCount: 60 }, { types: ['post_office'], userRatingCount: 30 }],
      Dhaluabari: [{ types: ['school'], userRatingCount: 10 }],
      Dewanhat: [{ types: ['bus_station', 'transit_station'], userRatingCount: 200 }, { types: ['police'], userRatingCount: 20 }],
    },
    sdkNearby: true,
    nearbyRequests: [],
    textPlaces: {},
    textQueries: [],
    geocodeLanguages: [],
    nearbyNames: {},
    refuseTownTypes: false,
    drive: 'ok',
    alt: 'two',
    rejectAlternatives: false,
    fail: {},
    geocodeThrottle: 0,
    routeRequests: [],
    geocodeRequests: [],
    map: { created: 0, polylinePath: [], markers: [], fitBounds: 0 },
    remove() {
      delete (window as unknown as { google?: unknown }).google;
      globalThis.fetch = originalFetch;
    },
  };

  const hubsAround = (lat: number, lon: number) => {
    let best = 0;
    let bestD = Infinity;
    ROUTE_POINTS.forEach((p, i) => {
      const d = metres(p, { lat, lon });
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    const name = regionAtM(ROUTE_CUM[best], fake.regions).name;
    return { name, hubs: (name && fake.hubs[name]) || [] };
  };
  const TOWN_TYPES = ['locality', 'sublocality'];
  const textMatches = (q: string) => Object.entries(fake.textPlaces).filter(([name]) => q.toLowerCase().startsWith(name.toLowerCase())).map(([name, p]) => ({ name, ...p }));

  /* Places API (New), SDK */
  class AutocompleteSessionToken {}
  class Place {
    static async searchNearby(req: { fields: string[]; locationRestriction: { center: { lat: number; lng: number }; radius: number }; includedTypes: string[]; maxResultCount: number }) {
      if (!fake.sdkNearby) throw new TypeError('places.Place.searchNearby is not a function');
      fake.calls.nearby++;
      fake.nearbyRequests.push({ ...req.locationRestriction.center, radius: req.locationRestriction.radius, includedTypes: req.includedTypes, fields: req.fields, language: (req as { language?: string }).language, via: 'sdk' });
      if (fake.fail.nearby) throw new Error(fake.fail.nearby);
      if (!req.fields?.length) throw new Error('INVALID_ARGUMENT: fields are required (FieldMask)');
      const c = req.locationRestriction.center;
      const around = hubsAround(c.lat, c.lng);
      if (req.fields.includes('displayName')) {
        // the NAME fallback: named places near the point
        if (fake.refuseTownTypes && req.includedTypes.some((t) => TOWN_TYPES.includes(t))) throw new Error('INVALID_ARGUMENT: Unsupported types in includedTypes');
        return { places: (fake.nearbyNames[around.name ?? 'none'] ?? []).filter((n) => n.types.some((t) => req.includedTypes.includes(t))) };
      }
      return { places: around.hubs.filter((h) => h.types.some((t) => req.includedTypes.includes(t))) };
    }
    static async searchByText(req: { textQuery: string; fields: string[] }) {
      fake.textQueries.push(req.textQuery);
      if (fake.fail.text) throw new Error(fake.fail.text);
      if (!req.fields?.length) throw new Error('INVALID_ARGUMENT: fields are required (FieldMask)');
      return { places: textMatches(req.textQuery).map((m) => ({ displayName: m.name, location: ll(m.lat, m.lon) })) };
    }
    location: { lat: () => number; lng: () => number } | null = null;
    constructor(public opts: { id: string }) {}
    async fetchFields(req: { fields: string[] }) {
      fake.calls.placeDetails++;
      fake.lastDetailsFields = req.fields;
      if (fake.fail.placeDetails) throw new Error(fake.fail.placeDetails);
      if (!req.fields?.length) throw new Error('INVALID_ARGUMENT: fields are required (FieldMask)');
      const p = Object.values(PLACES).find((x) => x.id === this.opts.id);
      if (!p) throw new Error('NOT_FOUND');
      if (req.fields.includes('location')) this.location = ll(p.lat, p.lon);
      return { place: this };
    }
  }
  const AutocompleteSuggestion = {
    async fetchAutocompleteSuggestions(req: { input: string; sessionToken?: unknown }) {
      fake.calls.predict++;
      fake.lastPredictRequest = req;
      fake.lastSessionToken = req.sessionToken;
      if (fake.fail.predict) throw new Error(fake.fail.predict);
      return {
        suggestions: matches(req.input).map((p) => ({
          placePrediction: { placeId: p.id, text: { text: `${p.name}, ${p.sub}` }, mainText: { text: p.name }, secondaryText: { text: p.sub }, toPlace: () => new Place({ id: p.id }) },
        })),
      };
    },
  };

  /* Maps JavaScript API: geometry */
  const geometry = {
    encoding: { decodePath: (enc: string) => decodeToPoints(enc).map((p) => ll(p.lat, p.lon)) },
    spherical: {
      computeDistanceBetween: (a: { lat(): number; lng(): number }, b: { lat(): number; lng(): number }) =>
        metres({ lat: a.lat(), lon: a.lng() }, { lat: b.lat(), lon: b.lng() }),
    },
  };

  /** Reverse geocoder: finds the nearest road vertex, then answers like Google (most specific result first). */
  class Geocoder {
    geocode(req: { location: { lat: number; lng: number }; language?: string }, cb: (results: unknown[] | null, status: string) => void) {
      fake.calls.geocode++;
      fake.geocodeRequests.push(req.location);
      fake.geocodeLanguages.push(req.language);
      queueMicrotask(() => {
        if (fake.geocodeThrottle > 0) {
          fake.geocodeThrottle--;
          return cb(null, 'OVER_QUERY_LIMIT');
        }
        if (fake.fail.geocode) return cb(null, fake.fail.geocode);
        let best = 0;
        let bestD = Infinity;
        ROUTE_POINTS.forEach((p, i) => {
          const d = metres(p, { lat: req.location.lat, lon: req.location.lng });
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        });
        const region = regionAtM(ROUTE_CUM[best], fake.regions);
        const district = { long_name: 'Koch Bihar', types: ['administrative_area_level_2', 'political'] };
        const state = { long_name: 'West Bengal', types: ['administrative_area_level_1', 'political'] };
        const results: unknown[] = [{ types: ['route'], address_components: [{ long_name: 'NH 12', types: ['route'] }, district, state] }];
        if (region.name && region.type) {
          const place = { long_name: region.name, types: [region.type, 'political'] };
          const extras = (region.also ?? []).map((e) => ({ long_name: e.name, types: [e.type, 'political'] })); // more tags on the same point
          results.push({ types: [region.type, 'political'], address_components: [place, ...extras, district, state] });
        }
        results.push({ types: ['administrative_area_level_2', 'political'], address_components: [district, state] });
        results.push({ types: ['administrative_area_level_1', 'political'], address_components: [state] });
        cb(results, 'OK');
      });
    }
  }

  /* Maps JavaScript API: map canvas */
  class MapC {
    constructor() {
      fake.map.created++;
    }
    fitBounds() {
      fake.map.fitBounds++;
    }
  }
  class Polyline {
    constructor(o: { path: unknown[] }) {
      fake.map.polylinePath = o.path;
    }
    setMap() {}
  }
  class Marker {
    constructor(o: { title?: string; label?: unknown; position: { lat: number; lng: number } }) {
      fake.map.markers.push({ title: o.title, label: o.label, position: o.position });
    }
    setMap() {}
  }
  class LatLngBounds {
    extend() {}
  }

  const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  globalThis.fetch = vi.fn(async (url: string | URL, init?: { body?: string; headers?: Record<string, string> }) => {
    const u = String(url);
    const headers = init?.headers ?? {};
    const body = init?.body ? JSON.parse(init.body) : {};
    if (u === 'https://places.googleapis.com/v1/places:searchNearby') {
      fake.calls.nearby++;
      const c = body.locationRestriction?.circle;
      fake.nearbyRequests.push({ lat: c?.center?.latitude, lng: c?.center?.longitude, radius: c?.radius, includedTypes: body.includedTypes ?? [], fields: String(headers['X-Goog-FieldMask'] ?? '').split(',').map((f) => f.replace('places.', '')), language: body.languageCode, via: 'https' });
      if (!headers['X-Goog-FieldMask']) return json(400, { error: { message: 'FieldMask is required' } });
      if (fake.fail.nearby) return json(403, { error: { message: 'Places API (New) has not been used in project 1 before or it is disabled.' } });
      const around = hubsAround(c.center.latitude, c.center.longitude);
      if (String(headers['X-Goog-FieldMask']).includes('displayName')) {
        if (fake.refuseTownTypes && (body.includedTypes ?? []).some((t: string) => TOWN_TYPES.includes(t))) return json(400, { error: { message: 'INVALID_ARGUMENT: Unsupported types in includedTypes' } });
        return json(200, { places: (fake.nearbyNames[around.name ?? 'none'] ?? []).filter((n) => n.types.some((t) => (body.includedTypes ?? []).includes(t))).map((n) => ({ displayName: { text: n.displayName }, types: n.types })) });
      }
      return json(200, { places: around.hubs.filter((h) => h.types.some((t: string) => (body.includedTypes ?? []).includes(t))) });
    }
    if (u === 'https://places.googleapis.com/v1/places:searchText') {
      fake.textQueries.push(body.textQuery);
      if (!headers['X-Goog-FieldMask']) return json(400, { error: { message: 'FieldMask is required' } });
      if (fake.fail.text) return json(403, { error: { message: 'Places API (New) has not been used in project 1 before or it is disabled.' } });
      return json(200, { places: textMatches(body.textQuery).map((m) => ({ displayName: { text: m.name }, location: { latitude: m.lat, longitude: m.lon } })) });
    }
    if (u === 'https://routes.googleapis.com/directions/v2:computeRoutes') {
      fake.calls.routes++;
      fake.routeRequests.push({ body, headers });
      if (!headers['X-Goog-FieldMask']) return json(400, { error: { message: 'FieldMask is required' } });
      if (fake.fail.routes) return json(fake.fail.routes, { error: { message: fake.fail.routes === 429 ? 'Quota exceeded' : 'Routes API has not been used in project 1 before or it is disabled.' } });
      if (body.travelMode !== 'DRIVE') return json(400, { error: { message: `unsupported travelMode ${String(body.travelMode)} (the app must use DRIVE)` } });
      if (fake.drive === 'none') return json(200, {});
      if (fake.drive === 'http404') return json(404, { error: { message: 'No route' } });
      if (body.computeAlternativeRoutes && fake.rejectAlternatives) return json(400, { error: { message: 'alternatives not supported for this request' } });
      const from = Object.values(PLACES).find((x) => x.id === (body.origin as { placeId?: string })?.placeId);
      const to = Object.values(PLACES).find((x) => x.id === (body.destination as { placeId?: string })?.placeId);
      const whole = from?.id === 'pid-cbe' && to?.id === 'pid-dh';
      if (!whole) {
        if (!from || !to) return json(404, { error: { message: 'No route' } });
        const mk = (pts: Array<{ lat: number; lon: number }>, seconds: number) => ({
          distanceMeters: Math.round(pts.slice(1).reduce((sum, p, j) => sum + metres(pts[j], p), 0)),
          duration: `${Math.round(seconds)}s`,
          polyline: { encodedPolyline: encodePolyline(pts) },
        });
        let routes: ReturnType<typeof mk>[];
        if (from.t === undefined || to.t === undefined) {
          // no shared road geometry: Google would still find some long road, here a straight line
          const pts = Array.from({ length: 41 }, (_, i) => ({ lat: from.lat + ((to.lat - from.lat) * i) / 40, lon: from.lon + ((to.lon - from.lon) * i) / 40 }));
          routes = [mk(pts, 36000)];
        } else {
          const frac = Math.abs(to.t - from.t);
          const n = Math.max(2, Math.round(frac * 120));
          const line = (amp: number) =>
            Array.from({ length: n + 1 }, (_, i) => {
              const t = from.t! + ((to.t! - from.t!) * i) / n;
              return { lat: CBE.lat + (DINHATA.lat - CBE.lat) * t, lon: CBE.lon + (DINHATA.lon - CBE.lon) * t + Math.sin(t * Math.PI) * amp };
            });
          const winding = from.amp ?? to.amp;
          const road = mk(line(winding ?? 0.01), 1400 * frac);
          const detour = mk(line(0.03), 1300 * frac);
          const lane = mk(line(0.004), 3200 * frac);
          routes = winding !== undefined || fake.alt === 'single' ? [road] : fake.alt === 'shortcut' ? [detour, lane, road] : [detour, road];
        }
        if (!body.computeAlternativeRoutes) routes = routes.slice(0, 1);
        return json(200, { routes });
      }
      const road = { distanceMeters: Math.round(ROUTE_TOTAL_M), duration: '1400s', polyline: { encodedPolyline: ROUTE_ENCODED } };
      const detour = { distanceMeters: Math.round(LONG_M), duration: '1300s', polyline: { encodedPolyline: encodePolyline(LONG_POINTS) } };
      const lane = { distanceMeters: Math.round(LANE_M), duration: '3200s', polyline: { encodedPolyline: encodePolyline(LANE_POINTS) } };
      let routes = fake.alt === 'single' ? [road] : fake.alt === 'shortcut' ? [detour, lane, road] : [detour, road];
      if (!body.computeAlternativeRoutes) routes = routes.slice(0, 1);
      return json(200, { routes });
    }
    if (u.startsWith('/')) throw new Error('offline'); // the app's own files (e.g. APK probe), not Google
    fake.calls.other++;
    throw new Error(`unexpected network call: ${u}`);
  }) as unknown as typeof fetch;

  (window as unknown as { google: unknown }).google = {
    maps: { places: { AutocompleteSuggestion, AutocompleteSessionToken, Place }, geometry, Geocoder, Map: MapC, Polyline, Marker, LatLngBounds, SymbolPath: { CIRCLE: 0 } },
  };
  return fake;
}
