import { haversineM } from './geo';
import { decodePolyline } from './polylineCodec';
import type { LatLng } from './types';

/**
 * Google Maps Platform, current (non-legacy) APIs only:
 *   1. Maps JavaScript API (libraries: places, geometry; Geocoder for place names) : map canvas, polyline decoding, distances
 *   2. Places API (New)   : AutocompleteSuggestion + Place.fetchFields (the two place inputs)
 *   3. Routes API (New)   : computeRoutes, DRIVE only (shortest main road)
 *   4. Geocoding API      : reverse geocoding of points along the road, which is what names the villages / towns
 *                           the bus passes. (Places has no "list the localities on this road" call; locality types
 *                           cannot be searched, only returned.)
 * No Directions/DirectionsService, no legacy Places, no bus-stop search, no transit or two-wheeler mode.
 * Called ONLY during search / trip setup. The live journey never calls Google.
 */

export type GoogleErrorCode =
  | 'NO_KEY'
  | 'LOAD_FAILED'
  | 'AUTH_FAILED'
  | 'ZERO_RESULTS'
  | 'NOT_FOUND'
  | 'OVER_QUERY_LIMIT'
  | 'REQUEST_DENIED'
  | 'INVALID_REQUEST'
  | 'TIMEOUT'
  | 'UNKNOWN';

export class GoogleApiError extends Error {
  constructor(
    public code: GoogleErrorCode,
    message: string,
    /** Short technical reason (Google's own wording), used when several methods are tried. */
    public detail: string = message,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

const key = () => (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim();
export const googleKeyConfigured = Boolean(key());

/**
 * Google explains WHY it refused a key only in the browser console (e.g. RefererNotAllowedMapError).
 * We capture those lines so the on-screen message can name the exact setting to fix.
 */
let lastConsoleError = '';
let consoleHooked = false;
function hookConsole() {
  if (consoleHooked || typeof console === 'undefined') return;
  consoleHooked = true;
  const orig = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    const m = args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : '')).join(' ');
    if (/MapError|Google Maps JavaScript API|Geocoding Service|legacy API|not authorized to use this|API project|referer/i.test(m)) lastConsoleError = m;
    orig(...args);
  };
}

/** Plain-words fix for the most common reasons Google refuses a request. */
export function denialHint(): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const m = lastConsoleError;
  if (/Geocoding Service|Geocoding API/i.test(m)) return 'The Geocoding API is not enabled for this key (or the key’s API restrictions block it). The app needs it to name the villages and towns along the road. Enable “Geocoding API” in APIs & Services → Library and add it to the key’s API restrictions.';
  if (/RefererNotAllowed/i.test(m)) return `Your key's website restrictions do not allow this address. Add ${origin}/* under Credentials → your key → Website restrictions, save, wait 2 to 5 minutes, then refresh.`;
  if (/ApiNotActivated/i.test(m)) return 'The Maps JavaScript API is not enabled for this key’s project. Enable it in APIs & Services → Library.';
  if (/BillingNotEnabled/i.test(m)) return 'Billing is not enabled on the Google Cloud project. Turn it on in Billing.';
  if (/InvalidKey|keyInvalid/i.test(m)) return 'Google says the key is invalid. Re-copy it into .env (no spaces or quotes) and restart npm run dev.';
  if (/ApiTargetBlocked/i.test(m)) return 'The key’s API restrictions block an API the app needs. Allow Maps JavaScript, Places API (New), Routes API and Geocoding API on the key.';
  return `Check, in this order: (1) APIs enabled in APIs & Services → Library: Maps JavaScript API, Places API (New), Routes API, Geocoding API; (2) the key's website restrictions include ${origin}/* ; (3) billing is on; (4) the key's API restrictions list those APIs. Changes take 2 to 5 minutes. F12 → Console shows Google's exact reason.`;
}

interface GWindow extends Window {
  google?: typeof google;
  gm_authFailure?: () => void;
  __bpGmapsReady?: () => void;
}
const win = () => window as GWindow;

let loader: Promise<void> | null = null;
let authFailed = false;
const AUTH_MSG = 'Google rejected the API key.';

/** Load the Maps JavaScript API once. Safe to call repeatedly. */
export function loadGoogleMaps(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new GoogleApiError('LOAD_FAILED', 'No browser available.'));
  hookConsole();
  if (win().google?.maps) return Promise.resolve();
  if (!key()) {
    return Promise.reject(
      new GoogleApiError('NO_KEY', 'Google Maps API key is missing. Add VITE_GOOGLE_MAPS_API_KEY to the .env file and rebuild.'),
    );
  }
  if (loader) return loader;
  loader = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = (e: GoogleApiError) => {
      script.remove();
      loader = null;
      reject(e);
    };
    win().gm_authFailure = () => {
      authFailed = true;
      // Google logs the precise reason just after this callback; read it on the next tick.
      setTimeout(() => fail(new GoogleApiError('AUTH_FAILED', `${AUTH_MSG} ${denialHint()}`, 'Maps JavaScript API refused the key')), 50);
    };
    win().__bpGmapsReady = () => resolve();
    script.src =
      `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key() as string)}` +
      `&libraries=places,geometry&language=en&region=IN&v=weekly&callback=__bpGmapsReady`;
    script.async = true;
    script.onerror = () => fail(new GoogleApiError('LOAD_FAILED', 'Could not load Google Maps. Check your internet connection.'));
    document.head.appendChild(script);
    setTimeout(() => fail(new GoogleApiError('TIMEOUT', 'Google Maps took too long to load. Check your connection and retry.')), 20000);
  });
  return loader;
}

export function statusToError(status: string, what: string): GoogleApiError {
  switch (status) {
    case 'ZERO_RESULTS':
      return new GoogleApiError('ZERO_RESULTS', `No results found for ${what}.`, 'ZERO_RESULTS');
    case 'NOT_FOUND':
      return new GoogleApiError('NOT_FOUND', `Google could not find one of the places for ${what}.`, 'NOT_FOUND');
    case 'OVER_QUERY_LIMIT':
    case 'OVER_DAILY_LIMIT':
      return new GoogleApiError('OVER_QUERY_LIMIT', 'Google usage limit reached (OVER_QUERY_LIMIT). Wait a minute and retry, or check billing/quota in Google Cloud.', 'OVER_QUERY_LIMIT');
    case 'REQUEST_DENIED':
      return new GoogleApiError('REQUEST_DENIED', `Google denied the ${what} request. ${denialHint()}`, 'REQUEST_DENIED');
    case 'INVALID_REQUEST':
      return new GoogleApiError('INVALID_REQUEST', `Google could not understand the ${what} request. Please pick the places again.`, 'INVALID_REQUEST');
    default:
      return new GoogleApiError('UNKNOWN', `Google ${what} failed (${status}). Please retry.`, status);
  }
}

export function friendlyGoogleError(e: unknown): string {
  if (e instanceof GoogleApiError) return e.message;
  return e instanceof Error ? e.message : 'Something went wrong talking to Google Maps.';
}

/** Turn whatever an API method threw (SDK Error, HTTP body, status string) into a GoogleApiError. */
export function classify(e: unknown, what: string): GoogleApiError {
  if (e instanceof GoogleApiError) return e;
  const m = e instanceof Error ? e.message : String(e);
  const short = m.length > 220 ? `${m.slice(0, 220)}…` : m;
  if (/ZERO_RESULTS|NOT_FOUND/.test(m)) return statusToError(/ZERO/.test(m) ? 'ZERO_RESULTS' : 'NOT_FOUND', what);
  if (/OVER_QUERY_LIMIT|OVER_DAILY_LIMIT|RESOURCE_EXHAUSTED|quota|\b429\b/i.test(m)) return statusToError('OVER_QUERY_LIMIT', what);
  if (/denied|permission|\b40[13]\b|not enabled|not been used|disabled|blocked|API[_ ]KEY|invalid key|unauthor|referer|legacy/i.test(m)) {
    return new GoogleApiError('REQUEST_DENIED', `Google denied the ${what} request. ${denialHint()}`, short);
  }
  if (/INVALID_ARGUMENT|INVALID_REQUEST/.test(m)) return statusToError('INVALID_REQUEST', what);
  return new GoogleApiError('UNKNOWN', `Google ${what} failed: ${short}`, short);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new GoogleApiError('TIMEOUT', `Google ${what} timed out. Check your connection and retry.`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

async function ready(): Promise<typeof google> {
  await loadGoogleMaps();
  if (authFailed) throw new GoogleApiError('AUTH_FAILED', `${AUTH_MSG} ${denialHint()}`, 'Maps JavaScript API refused the key');
  return win().google as typeof google;
}

/** google.maps.importLibrary(name) when available (current SDK), else the namespace already on google.maps. */
async function lib<T>(name: 'places' | 'geometry' | 'geocoding'): Promise<T> {
  const g = await ready();
  const maps = g.maps as unknown as { importLibrary?: (n: string) => Promise<unknown> } & Record<string, unknown>;
  if (typeof maps.importLibrary === 'function') {
    try {
      return (await maps.importLibrary(name)) as T;
    } catch {
      /* fall through to the namespace */
    }
  }
  return maps[name] as T;
}

const num = (v: number | (() => number)): number => (typeof v === 'function' ? v() : v);
/** Accepts google.maps.LatLng / LatLngAltitude objects and plain {lat,lng} literals. */
export function toLatLng(p: { lat: number | (() => number); lng: number | (() => number) }): LatLng {
  return { lat: num(p.lat), lon: num(p.lng) };
}

type Attempt<T> = { label: string; run: () => Promise<T> };
const preferred = new Map<string, number>();

/**
 * Try the API methods in order (remembering the one that worked). Quota, "no results" and bad-input
 * errors stop the chain at once; availability errors (denied / not enabled / SDK missing) move to the next method,
 * and if all fail the message lists Google's reason for each so you know exactly what to enable.
 */
async function firstThatWorks<T>(what: string, attempts: Attempt<T>[]): Promise<T> {
  const start = preferred.get(what) ?? 0;
  const order = [...attempts.keys()].sort((a, b) => (a === start ? -1 : b === start ? 1 : a - b));
  const reasons: string[] = [];
  let firstCode: GoogleErrorCode = 'UNKNOWN';
  let denied = false;
  for (const i of order) {
    try {
      const out = await attempts[i].run();
      preferred.set(what, i);
      return out;
    } catch (raw) {
      const e = classify(raw, what);
      if (['OVER_QUERY_LIMIT', 'ZERO_RESULTS', 'INVALID_REQUEST', 'NO_KEY', 'NOT_FOUND', 'TIMEOUT'].includes(e.code)) throw e;
      if (e.code === 'REQUEST_DENIED' || e.code === 'AUTH_FAILED') denied = true;
      if (reasons.length === 0) firstCode = e.code;
      reasons.push(`${attempts[i].label}: ${e.detail}`);
    }
  }
  throw new GoogleApiError(
    denied ? 'REQUEST_DENIED' : firstCode,
    `Google ${denied ? 'denied' : 'could not complete'} the ${what} request. Tried → ${reasons.join(' | ')}. ${denialHint()}`,
    reasons.join(' | '),
  );
}

/** Test hook: forget which API generation worked. */
export function resetGoogleFallbacks() {
  preferred.clear();
  lastConsoleError = '';
}

/* ---------------- Places API (New) ---------------- */

/**
 * One autocomplete "session": the predictions typed in one box plus the single Place Details call
 * that follows. Passing the same token to both is what Google bills as one session.
 */
export interface PlacesSession {
  id: string;
  /** google.maps.places.AutocompleteSessionToken, created lazily by the SDK path. */
  sdk?: unknown;
}
export function newPlacesSession(): PlacesSession {
  const c = globalThis.crypto;
  const id = c?.randomUUID ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return { id };
}

export interface Prediction {
  placeId: string;
  main: string;
  secondary: string;
  description: string;
  /** SDK PlacePrediction: lets us call toPlace() so the session token carries over to fetchFields(). */
  raw?: { toPlace?: () => PlaceLike };
}

interface FormattableText {
  text?: string;
}
interface PlacePredictionLike {
  placeId: string;
  text?: FormattableText;
  mainText?: FormattableText;
  secondaryText?: FormattableText;
  toPlace?: () => PlaceLike;
}
interface PlaceLike {
  fetchFields(req: { fields: string[] }): Promise<unknown>;
  location?: { lat: number | (() => number); lng: number | (() => number) } | null;
}

/** Current SDK: google.maps.places.AutocompleteSuggestion.fetchAutocompleteSuggestions (India only). */
async function predictViaSuggestion(input: string, session: PlacesSession): Promise<Prediction[]> {
  const places = await lib<{
    AutocompleteSessionToken?: new () => unknown;
    AutocompleteSuggestion?: {
      fetchAutocompleteSuggestions(req: Record<string, unknown>): Promise<{ suggestions?: Array<{ placePrediction?: PlacePredictionLike | null }> }>;
    };
  }>('places');
  if (!places?.AutocompleteSuggestion) throw new GoogleApiError('UNKNOWN', 'AutocompleteSuggestion is missing from this SDK version', 'AutocompleteSuggestion not in SDK');
  if (!session.sdk && places.AutocompleteSessionToken) session.sdk = new places.AutocompleteSessionToken();
  const { suggestions } = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
    input,
    includedRegionCodes: ['in'],
    region: 'in',
    language: 'en',
    ...(session.sdk ? { sessionToken: session.sdk } : {}),
  });
  return (suggestions ?? [])
    .map((s) => s.placePrediction)
    .filter((p): p is PlacePredictionLike => Boolean(p))
    .map((p) => ({
      placeId: p.placeId,
      main: p.mainText?.text ?? p.text?.text ?? '',
      secondary: p.secondaryText?.text ?? '',
      description: p.text?.text ?? '',
      raw: p,
    }));
}

/** Autocomplete (New) over HTTPS: works even if the Maps JavaScript SDK failed to load. */
export async function predictPlacesRest(input: string, session: PlacesSession): Promise<Prediction[]> {
  const k = key();
  if (!k) throw new GoogleApiError('LOAD_FAILED', 'no API key available for the HTTPS call', 'skipped (no key)');
  const res = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': k },
    body: JSON.stringify({ input, includedRegionCodes: ['in'], languageCode: 'en', regionCode: 'in', sessionToken: session.id }),
  });
  const body = (await res.json().catch(() => null)) as {
    suggestions?: Array<{ placePrediction?: { placeId: string; text?: FormattableText; structuredFormat?: { mainText?: FormattableText; secondaryText?: FormattableText } } }>;
    error?: { message?: string };
  } | null;
  if (!res.ok) throw classify(new Error(`HTTP ${res.status}: ${body?.error?.message ?? 'request refused'}`), 'place search');
  return (body?.suggestions ?? [])
    .map((x) => x.placePrediction)
    .filter((p): p is NonNullable<typeof p> => Boolean(p))
    .map((p) => ({
      placeId: p.placeId,
      main: p.structuredFormat?.mainText?.text ?? p.text?.text ?? '',
      secondary: p.structuredFormat?.secondaryText?.text ?? '',
      description: p.text?.text ?? '',
    }));
}

/** Autocomplete predictions restricted to India: SDK first, then HTTPS. */
export function predictPlaces(input: string, session: PlacesSession = newPlacesSession()): Promise<Prediction[]> {
  return firstThatWorks('place search', [
    { label: 'Places API (New) via SDK', run: () => withTimeout(predictViaSuggestion(input, session), 8000, 'place search') },
    { label: 'Places API (New) via HTTPS', run: () => withTimeout(predictPlacesRest(input, session), 8000, 'place search') },
  ]);
}

/**
 * The FieldMask for Place Details. Required by Places API (New); "location" is all we need and is the
 * cheapest tier (Essentials). The display name already came from the prediction.
 */
export const PLACE_DETAILS_FIELDS = ['location'] as const;
export const PLACE_DETAILS_FIELD_MASK = PLACE_DETAILS_FIELDS.join(',');

/** Place.fetchFields() with fields = ['location'] (replaces PlacesService.getDetails). */
async function detailsViaSdk(pred: Prediction): Promise<LatLng> {
  let place: PlaceLike | undefined = pred.raw?.toPlace?.();
  if (!place) {
    const places = await lib<{ Place?: new (o: { id: string }) => PlaceLike }>('places');
    if (!places?.Place) throw new GoogleApiError('UNKNOWN', 'Place class is missing from this SDK version', 'Place class not in SDK');
    place = new places.Place({ id: pred.placeId });
  }
  await place.fetchFields({ fields: [...PLACE_DETAILS_FIELDS] });
  if (!place.location) throw statusToError('ZERO_RESULTS', 'place lookup');
  return toLatLng(place.location);
}

/** Place Details (New) over HTTPS with the required X-Goog-FieldMask header. */
export async function detailsViaRest(placeId: string, session: PlacesSession): Promise<LatLng> {
  const k = key();
  if (!k) throw new GoogleApiError('LOAD_FAILED', 'no API key available for the HTTPS call', 'skipped (no key)');
  const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?sessionToken=${encodeURIComponent(session.id)}`, {
    headers: { 'X-Goog-Api-Key': k, 'X-Goog-FieldMask': PLACE_DETAILS_FIELD_MASK },
  });
  const body = (await res.json().catch(() => null)) as { location?: { latitude: number; longitude: number }; error?: { message?: string } } | null;
  if (!res.ok) throw classify(new Error(`HTTP ${res.status}: ${body?.error?.message ?? 'request refused'}`), 'place lookup');
  if (!body?.location) throw statusToError('ZERO_RESULTS', 'place lookup');
  return { lat: body.location.latitude, lon: body.location.longitude };
}

/** Coordinates of a picked prediction (ends the autocomplete session). */
export function fetchPlaceLocation(pred: Prediction, session: PlacesSession = newPlacesSession()): Promise<LatLng> {
  return firstThatWorks('place lookup', [
    { label: 'Place.fetchFields via SDK', run: () => withTimeout(detailsViaSdk(pred), 8000, 'place lookup') },
    { label: 'Place Details (New) via HTTPS', run: () => withTimeout(detailsViaRest(pred.placeId, session), 8000, 'place lookup') },
  ]);
}

/* ---------------- Maps JavaScript API: geometry library ---------------- */

interface GeometryLib {
  encoding?: { decodePath(encoded: string): Array<{ lat(): number; lng(): number }> };
  spherical?: { computeDistanceBetween(a: { lat(): number; lng(): number }, b: { lat(): number; lng(): number }): number };
}

export interface DecodedPath {
  points: LatLng[];
  /** Cumulative road distance in metres at each vertex (index 0 = 0). */
  cumM: number[];
  totalM: number;
}

/**
 * google.maps.geometry.encoding.decodePath() + google.maps.geometry.spherical.computeDistanceBetween():
 * decodes the Routes polyline and walks it vertex by vertex, accumulating metres.
 * If the geometry library is unavailable the same maths runs locally (identical result, no Google needed).
 */
export async function decodeRoutePath(encodedPolyline: string): Promise<DecodedPath> {
  let geo: GeometryLib | undefined;
  try {
    geo = await lib<GeometryLib>('geometry');
  } catch {
    geo = undefined;
  }
  let points: LatLng[];
  let cumM: number[];
  if (geo?.encoding?.decodePath && geo.spherical?.computeDistanceBetween) {
    const path = geo.encoding.decodePath(encodedPolyline);
    points = path.map(toLatLng as (p: unknown) => LatLng);
    cumM = [0];
    for (let i = 1; i < path.length; i++) cumM.push(cumM[i - 1] + geo.spherical.computeDistanceBetween(path[i - 1], path[i]));
  } else {
    points = decodePolyline(encodedPolyline);
    cumM = [0];
    for (let i = 1; i < points.length; i++) cumM.push(cumM[i - 1] + haversineM(points[i - 1], points[i]));
  }
  if (points.length < 2) throw statusToError('ZERO_RESULTS', 'driving route');
  return { points, cumM, totalM: cumM[cumM.length - 1] };
}

/* ---------------- Routes API (New): computeRoutes ---------------- */

/**
 * Response fields we ask for. The Routes API returns nothing without a field mask.
 * Plain DRIVE routing: no transit, no two-wheeler, no vehicle-specific flags.
 */
export const ROUTES_FIELD_MASK = 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline';

export interface RawRoute {
  encodedPolyline: string;
  /** Google's own distance for the route (metres). */
  distanceMeters: number;
  /** Static driving time in seconds (TRAFFIC_UNAWARE), when Google gave one. */
  durationS?: number;
  duration?: string;
}

interface ComputeRoutesResponse {
  routes?: Array<{ distanceMeters?: number; duration?: string; polyline?: { encodedPolyline?: string } }>;
  error?: { message?: string };
}

/**
 * "Shortest main road": a route may be this much slower (static driving time) than the fastest one
 * and still count as a main road. Anything slower is a back-lane shortcut and is ignored.
 */
export const MAIN_ROAD_MAX_SLOWDOWN = 1.3;

const parseSeconds = (d?: string): number | undefined => {
  const m = /^(\d+(?:\.\d+)?)s$/.exec(d ?? '');
  return m ? Number(m[1]) : undefined;
};

/** Among the driving routes Google proposes, the one with the fewest road kilometres that is still a main road. */
export function pickShortestMainRoad(routes: RawRoute[]): RawRoute | null {
  const usable = routes.filter((r) => r.encodedPolyline && r.distanceMeters > 0);
  if (usable.length === 0) return null;
  const times = usable.map((r) => r.durationS).filter((t): t is number => t !== undefined);
  const fastest = times.length ? Math.min(...times) : Infinity;
  const main = Number.isFinite(fastest) ? usable.filter((r) => r.durationS !== undefined && r.durationS <= fastest * MAIN_ROAD_MAX_SLOWDOWN) : usable;
  return main.reduce((best, r) => (r.distanceMeters < best.distanceMeters ? r : best));
}

/**
 * POST https://routes.googleapis.com/directions/v2:computeRoutes using the origin/destination PLACE IDS.
 * travelMode DRIVE, TRAFFIC_UNAWARE (the road shape does not depend on traffic), alternatives requested so the
 * SHORTEST main road can be chosen. Returns null when Google has no driving route (empty result or 404).
 */
export async function computeDrivingRoute(originPlaceId: string, destinationPlaceId: string): Promise<RawRoute | null> {
  const k = key();
  if (!k) throw new GoogleApiError('NO_KEY', 'Google Maps API key is missing. Add VITE_GOOGLE_MAPS_API_KEY to the .env file and rebuild.');
  const post = async (alternatives: boolean) => {
    const res = await withTimeout(
      fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': k, 'X-Goog-FieldMask': ROUTES_FIELD_MASK },
        body: JSON.stringify({
          origin: { placeId: originPlaceId },
          destination: { placeId: destinationPlaceId },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_UNAWARE',
          computeAlternativeRoutes: alternatives,
          polylineQuality: 'HIGH_QUALITY',
          languageCode: 'en',
          regionCode: 'IN',
        }),
      }),
      20000,
      'route',
    );
    const json = (await res.json().catch(() => null)) as ComputeRoutesResponse | null;
    return { res, json };
  };
  let { res, json } = await post(true);
  // Some origin/destination pairs refuse alternatives: ask again for the single recommended route.
  if (!res.ok && res.status === 400) ({ res, json } = await post(false));
  if (!res.ok) {
    if (res.status === 404) return null;
    throw classify(new Error(`HTTP ${res.status}: ${json?.error?.message ?? 'request refused'}`), 'route');
  }
  const routes: RawRoute[] = (json?.routes ?? []).map((r) => ({
    encodedPolyline: r.polyline?.encodedPolyline ?? '',
    distanceMeters: r.distanceMeters ?? 0,
    duration: r.duration,
    durationS: parseSeconds(r.duration),
  }));
  return pickShortestMainRoad(routes);
}

/** Routes API terms: results shown to users must carry this attribution. */
export const routesAttribution = () => `Powered by Google, ©${new Date().getFullYear()} Google`;

/* ---------------- Geocoding: names of the places the road passes through ---------------- */

export interface GeoComponent {
  long_name: string;
  types: string[];
}
/** The parts of a Geocoder result the app reads. */
export interface GeoResultLike {
  types?: string[];
  address_components?: GeoComponent[];
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Reverse geocode one point of the road (Maps JavaScript API Geocoder). "No address here" (open country) is an empty
 * list, not an error. Short bursts of OVER_QUERY_LIMIT are retried with a growing pause before giving up.
 */
export async function reverseGeocode(p: LatLng): Promise<GeoResultLike[]> {
  const g = await ready();
  let GeocoderCtor: (new () => google.maps.Geocoder) | undefined;
  try {
    GeocoderCtor = (await lib<{ Geocoder?: new () => google.maps.Geocoder }>('geocoding'))?.Geocoder;
  } catch {
    GeocoderCtor = undefined;
  }
  GeocoderCtor ??= g.maps.Geocoder;
  if (!GeocoderCtor) throw new GoogleApiError('UNKNOWN', 'The Google Geocoder is not available in this SDK build.', 'Geocoder missing');
  const geocoder = new GeocoderCtor();
  for (let attempt = 0; attempt < 4; attempt++) {
    const out = await withTimeout(
      new Promise<{ status: string; results: GeoResultLike[] }>((resolve) => {
        geocoder.geocode({ location: { lat: p.lat, lng: p.lon }, language: 'en', region: 'IN' }, (results, status) =>
          resolve({ status: String(status), results: (results ?? []) as unknown as GeoResultLike[] }),
        );
      }),
      10000,
      'place-name lookup',
    );
    if (out.status === 'OK') return out.results;
    if (out.status === 'ZERO_RESULTS') return [];
    if (out.status === 'OVER_QUERY_LIMIT' && attempt < 3) {
      await sleep(400 * (attempt + 1));
      continue;
    }
    throw statusToError(out.status, 'place-name lookup');
  }
  throw statusToError('OVER_QUERY_LIMIT', 'place-name lookup');
}

/* ---------------- Places API (New): searchNearby, used to tell a big hub from a small village ---------------- */

/** The kinds of place whose presence says "this is a significant stop". */
export const HUB_TYPES = ['bus_station', 'transit_station', 'train_station', 'police', 'post_office', 'bank', 'hospital', 'supermarket', 'school'] as const;
/** Radius around a stop that is searched. */
export const NEARBY_RADIUS_M = 800;
/** Places API (New) returns at most 20 places per searchNearby call. */
export const NEARBY_MAX_RESULTS = 20;
/** Response fields asked for: types and rating count are all the scoring needs. */
export const NEARBY_FIELDS = ['types', 'userRatingCount'] as const;
export const NEARBY_FIELD_MASK = NEARBY_FIELDS.map((f) => `places.${f}`).join(',');

/** One place found near a stop. */
export interface NearbyPoi {
  types: string[];
  userRatingCount: number;
}

interface NearbyPlaceLike {
  types?: string[] | null;
  userRatingCount?: number | null;
}

/** Place.searchNearby (Maps JavaScript API, Places API (New)). */
async function nearbyViaSdk(p: LatLng): Promise<NearbyPoi[]> {
  const places = await lib<{
    Place?: { searchNearby(req: Record<string, unknown>): Promise<{ places?: NearbyPlaceLike[] }> };
  }>('places');
  if (!places?.Place?.searchNearby) throw new GoogleApiError('UNKNOWN', 'Place.searchNearby is missing from this SDK version', 'Place.searchNearby not in SDK');
  const { places: found } = await places.Place.searchNearby({
    fields: [...NEARBY_FIELDS],
    locationRestriction: { center: { lat: p.lat, lng: p.lon }, radius: NEARBY_RADIUS_M },
    includedTypes: [...HUB_TYPES],
    maxResultCount: NEARBY_MAX_RESULTS,
    language: 'en',
    region: 'in',
  });
  return (found ?? []).map((x) => ({ types: x.types ?? [], userRatingCount: x.userRatingCount ?? 0 }));
}

/** Nearby Search (New) over HTTPS with the required field mask. */
export async function nearbyViaRest(p: LatLng): Promise<NearbyPoi[]> {
  const k = key();
  if (!k) throw new GoogleApiError('LOAD_FAILED', 'no API key available for the HTTPS call', 'skipped (no key)');
  const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': k, 'X-Goog-FieldMask': NEARBY_FIELD_MASK },
    body: JSON.stringify({
      includedTypes: [...HUB_TYPES],
      maxResultCount: NEARBY_MAX_RESULTS,
      languageCode: 'en',
      regionCode: 'in',
      locationRestriction: { circle: { center: { latitude: p.lat, longitude: p.lon }, radius: NEARBY_RADIUS_M } },
    }),
  });
  const body = (await res.json().catch(() => null)) as { places?: NearbyPlaceLike[]; error?: { message?: string } } | null;
  if (!res.ok) throw classify(new Error(`HTTP ${res.status}: ${body?.error?.message ?? 'request refused'}`), 'nearby places search');
  return (body?.places ?? []).map((x) => ({ types: x.types ?? [], userRatingCount: x.userRatingCount ?? 0 }));
}

/** Hubs within 800 m of a point: SDK first, then HTTPS. "Nothing nearby" is an empty list, not an error. */
export function searchNearbyPois(p: LatLng): Promise<NearbyPoi[]> {
  return firstThatWorks('nearby places search', [
    { label: 'Place.searchNearby via SDK', run: () => withTimeout(nearbyViaSdk(p), 10000, 'nearby places search') },
    { label: 'Nearby Search (New) via HTTPS', run: () => withTimeout(nearbyViaRest(p), 10000, 'nearby places search') },
  ]);
}

/* ---------------- Places API (New): searchNearby as the NAME fallback when the geocoder names nothing usable ---------------- */

/** Radius of the name fallback. */
export const FALLBACK_RADIUS_M = 600;
/** What the name fallback asks for. */
export const FALLBACK_TYPES = ['locality', 'sublocality', 'bus_station', 'train_station'] as const;
/**
 * Google documents `locality` / `sublocality` as types that come BACK in results but can not always be asked for in
 * `includedTypes`. If Google refuses the request because of them, the same search is repeated with the stations only.
 */
export const FALLBACK_TYPES_STATIONS_ONLY = ['bus_station', 'train_station'] as const;
export const FALLBACK_FIELDS = ['displayName', 'types'] as const;
const FALLBACK_FIELD_MASK = FALLBACK_FIELDS.map((f) => `places.${f}`).join(',');

/** A named place found around a point. */
export interface NearbyNamed {
  name: string;
  types: string[];
}

let fallbackStationsOnly = false;

async function namesViaSdk(p: LatLng, includedTypes: readonly string[]): Promise<NearbyNamed[]> {
  const places = await lib<{
    Place?: { searchNearby(req: Record<string, unknown>): Promise<{ places?: Array<{ displayName?: string | null; types?: string[] | null }> }> };
  }>('places');
  if (!places?.Place?.searchNearby) throw new GoogleApiError('UNKNOWN', 'Place.searchNearby is missing from this SDK version', 'Place.searchNearby not in SDK');
  const { places: found } = await places.Place.searchNearby({
    fields: [...FALLBACK_FIELDS],
    locationRestriction: { center: { lat: p.lat, lng: p.lon }, radius: FALLBACK_RADIUS_M },
    includedTypes: [...includedTypes],
    maxResultCount: 10,
    rankPreference: 'DISTANCE',
    language: 'en',
    region: 'in',
  });
  return (found ?? []).map((x) => ({ name: x.displayName ?? '', types: x.types ?? [] }));
}

async function namesViaRest(p: LatLng, includedTypes: readonly string[]): Promise<NearbyNamed[]> {
  const k = key();
  if (!k) throw new GoogleApiError('LOAD_FAILED', 'no API key available for the HTTPS call', 'skipped (no key)');
  const res = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': k, 'X-Goog-FieldMask': FALLBACK_FIELD_MASK },
    body: JSON.stringify({
      includedTypes: [...includedTypes],
      maxResultCount: 10,
      rankPreference: 'DISTANCE',
      languageCode: 'en',
      regionCode: 'in',
      locationRestriction: { circle: { center: { latitude: p.lat, longitude: p.lon }, radius: FALLBACK_RADIUS_M } },
    }),
  });
  const body = (await res.json().catch(() => null)) as { places?: Array<{ displayName?: { text?: string }; types?: string[] }>; error?: { message?: string } } | null;
  if (!res.ok) throw classify(new Error(`HTTP ${res.status}: ${body?.error?.message ?? 'request refused'}`), 'nearby place names');
  return (body?.places ?? []).map((x) => ({ name: x.displayName?.text ?? '', types: x.types ?? [] }));
}

const namesVia = (p: LatLng, types: readonly string[], what: string) =>
  firstThatWorks(what, [
    { label: 'Place.searchNearby via SDK', run: () => withTimeout(namesViaSdk(p, types), 10000, what) },
    { label: 'Nearby Search (New) via HTTPS', run: () => withTimeout(namesViaRest(p, types), 10000, what) },
  ]);

/**
 * The named places within 600 m of a point, nearest first, in English: towns, wards and bus / railway stations.
 * Asks for locality + sublocality + stations; if Google does not accept the first two as search types, the stations only.
 */
export async function searchNearbyNames(p: LatLng): Promise<NearbyNamed[]> {
  if (!fallbackStationsOnly) {
    try {
      return await namesVia(p, FALLBACK_TYPES, 'nearby place names');
    } catch (e) {
      if (!(e instanceof GoogleApiError) || (e.code !== 'INVALID_REQUEST' && e.code !== 'UNKNOWN')) throw e;
      fallbackStationsOnly = true;
    }
  }
  return namesVia(p, FALLBACK_TYPES_STATIONS_ONLY, 'nearby place names (stations)');
}

/** Test hook: forget that Google refused the town / ward search types. */
export function resetNearbyNamesState() {
  fallbackStationsOnly = false;
}

/* ---------------- Places API (New): searchText, used to find a built-in stop by its name ---------------- */

export const TEXT_SEARCH_FIELDS = ['displayName', 'location'] as const;
export const TEXT_SEARCH_FIELD_MASK = TEXT_SEARCH_FIELDS.map((f) => `places.${f}`).join(',');
export const TEXT_SEARCH_BIAS_RADIUS_M = 10000;

export interface TextHit extends LatLng {
  name: string;
}

/** Place.searchByText (Maps JavaScript API, Places API (New)). */
async function textViaSdk(query: string, near: LatLng): Promise<TextHit[]> {
  const places = await lib<{
    Place?: { searchByText(req: Record<string, unknown>): Promise<{ places?: Array<{ displayName?: string | null; location?: { lat(): number; lng(): number } | null }> }> };
  }>('places');
  if (!places?.Place?.searchByText) throw new GoogleApiError('UNKNOWN', 'Place.searchByText is missing from this SDK version', 'Place.searchByText not in SDK');
  const { places: found } = await places.Place.searchByText({
    textQuery: query,
    fields: [...TEXT_SEARCH_FIELDS],
    locationBias: { center: { lat: near.lat, lng: near.lon }, radius: TEXT_SEARCH_BIAS_RADIUS_M },
    maxResultCount: 5,
    language: 'en',
    region: 'in',
  });
  return (found ?? []).filter((x) => x.location).map((x) => ({ name: x.displayName ?? '', ...toLatLng(x.location as { lat(): number; lng(): number }) }));
}

/** Text Search (New) over HTTPS with the required field mask. */
export async function textViaRest(query: string, near: LatLng): Promise<TextHit[]> {
  const k = key();
  if (!k) throw new GoogleApiError('LOAD_FAILED', 'no API key available for the HTTPS call', 'skipped (no key)');
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': k, 'X-Goog-FieldMask': TEXT_SEARCH_FIELD_MASK },
    body: JSON.stringify({
      textQuery: query,
      maxResultCount: 5,
      languageCode: 'en',
      regionCode: 'in',
      locationBias: { circle: { center: { latitude: near.lat, longitude: near.lon }, radius: TEXT_SEARCH_BIAS_RADIUS_M } },
    }),
  });
  const body = (await res.json().catch(() => null)) as { places?: Array<{ displayName?: { text?: string }; location?: { latitude: number; longitude: number } }>; error?: { message?: string } } | null;
  if (!res.ok) throw classify(new Error(`HTTP ${res.status}: ${body?.error?.message ?? 'request refused'}`), 'place name search');
  return (body?.places ?? []).filter((x) => x.location).map((x) => ({ name: x.displayName?.text ?? '', lat: (x.location as { latitude: number }).latitude, lon: (x.location as { longitude: number }).longitude }));
}

/**
 * The place Google finds for a name near a point (nearest result), or null when it finds nothing. SDK first, then HTTPS.
 * "Nothing found" is null, not an error; a refused / disabled API is an error.
 */
export async function searchPlaceByText(query: string, near: LatLng): Promise<TextHit | null> {
  const hits = await firstThatWorks('place name search', [
    { label: 'Place.searchByText via SDK', run: () => withTimeout(textViaSdk(query, near), 10000, 'place name search') },
    { label: 'Text Search (New) via HTTPS', run: () => withTimeout(textViaRest(query, near), 10000, 'place name search') },
  ]);
  const rad = (d: number) => (d * Math.PI) / 180;
  const dist = (h: LatLng) => Math.hypot((h.lat - near.lat) * 111320, (h.lon - near.lon) * 111320 * Math.cos(rad(near.lat)));
  return hits.length ? hits.slice().sort((a, b) => dist(a) - dist(b))[0] : null;
}
