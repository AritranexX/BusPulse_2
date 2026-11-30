import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLACE_DETAILS_FIELD_MASK, denialHint, fetchPlaceLocation, newPlacesSession, predictPlaces, resetGoogleFallbacks, routesAttribution } from './google';
import { DINHATA, installFakeGoogle, type FakeGoogle } from '../test/fakeGoogle';

let fake: FakeGoogle;
beforeEach(() => {
  fake = installFakeGoogle();
  resetGoogleFallbacks();
});
afterEach(() => {
  fake.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const refused = (message: string) => ({ ok: false, status: 403, json: async () => ({ error: { message } }) });
const withKey = () => vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');

describe('Places API (New): AutocompleteSuggestion + Place.fetchFields (no legacy PlacesService)', () => {
  it('predicts with AutocompleteSuggestion: India only, with a session token', async () => {
    const out = await predictPlaces('dinh', newPlacesSession());
    expect(out[0]).toMatchObject({ placeId: 'pid-dh', main: 'Dinhata Bus Stand', secondary: 'Dinhata, West Bengal, India' });
    expect(fake.lastPredictRequest).toMatchObject({ includedRegionCodes: ['in'], region: 'in' });
    expect(fake.lastSessionToken).toBeDefined();
  });
  it('place details use Place.fetchFields with the required fields list (FieldMask) = location only', async () => {
    const [pred] = await predictPlaces('dinh');
    const ll = await fetchPlaceLocation(pred);
    expect(ll).toEqual({ lat: DINHATA.lat, lon: DINHATA.lon });
    expect(fake.lastDetailsFields).toEqual(['location']);
    expect(PLACE_DETAILS_FIELD_MASK).toBe('location');
  });
  it('SDK refused -> Autocomplete (New) over HTTPS, with the session token in the body', async () => {
    withKey();
    fake.fail.predict = 'PERMISSION_DENIED';
    const f = vi.fn().mockResolvedValue(ok({ suggestions: [{ placePrediction: { placeId: 'p1', text: { text: 'Dinhata, West Bengal, India' }, structuredFormat: { mainText: { text: 'Dinhata' }, secondaryText: { text: 'West Bengal, India' } } } }] }));
    vi.stubGlobal('fetch', f);
    const session = newPlacesSession();
    const out = await predictPlaces('dinh', session);
    expect(out[0]).toMatchObject({ placeId: 'p1', main: 'Dinhata' });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://places.googleapis.com/v1/places:autocomplete');
    expect(JSON.parse(init.body)).toMatchObject({ includedRegionCodes: ['in'], sessionToken: session.id });
    expect(init.headers['X-Goog-Api-Key']).toBe('AIzaTEST');
    await predictPlaces('dinha', session);
    expect(fake.calls.predict).toBe(1); // SDK not retried once HTTPS worked
  });
  it('SDK details refused -> Place Details (New) over HTTPS with the REQUIRED X-Goog-FieldMask header', async () => {
    withKey();
    fake.fail.placeDetails = 'PERMISSION_DENIED';
    const f = vi.fn().mockResolvedValue(ok({ location: { latitude: 26.13, longitude: 89.47 } }));
    vi.stubGlobal('fetch', f);
    const session = newPlacesSession();
    const ll = await fetchPlaceLocation({ placeId: 'ChIJabc', main: 'Dinhata', secondary: '', description: '' }, session);
    expect(ll).toEqual({ lat: 26.13, lon: 89.47 });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(`https://places.googleapis.com/v1/places/ChIJabc?sessionToken=${session.id}`);
    expect(init.headers['X-Goog-FieldMask']).toBe('location');
    expect(init.headers['X-Goog-Api-Key']).toBe('AIzaTEST');
  });
  it('everything refused -> one message with Google’s reason for each method', async () => {
    withKey();
    fake.fail.predict = 'PERMISSION_DENIED';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refused('Places API (New) has not been used in project 1 before or it is disabled.')));
    await expect(predictPlaces('dinh')).rejects.toMatchObject({
      code: 'REQUEST_DENIED',
      message: expect.stringMatching(/Places API \(New\) via SDK: PERMISSION_DENIED[\s\S]*via HTTPS: HTTP 403: Places API \(New\) has not been used[\s\S]*Maps JavaScript API, Places API \(New\), Routes API/),
    });
  });
  it('quota errors stop at once (no pointless retries)', async () => {
    fake.fail.predict = 'OVER_QUERY_LIMIT';
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    await expect(predictPlaces('dinh')).rejects.toMatchObject({ code: 'OVER_QUERY_LIMIT' });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('current Google APIs only, nothing legacy', () => {
  it('the SDK has no DirectionsService, AutocompleteService or PlacesService, and place search still works', async () => {
    const maps = (window as unknown as { google: { maps: Record<string, unknown> } }).google.maps;
    for (const legacy of ['DirectionsService', 'DirectionsRenderer', 'DistanceMatrixService']) expect(maps[legacy]).toBeUndefined();
    expect((maps.places as Record<string, unknown>).AutocompleteService).toBeUndefined();
    expect((maps.places as Record<string, unknown>).PlacesService).toBeUndefined();
    await expect(predictPlaces('cooch')).resolves.toHaveLength(1);
  });
  it('shows the attribution Google requires for Routes results', () => {
    expect(routesAttribution()).toBe(`Powered by Google, ©${new Date().getFullYear()} Google`);
  });
});

describe('denial hints name the exact setting', () => {
  it('tells you to enable the Geocoding API when the village-name lookup is refused', () => {
    console.error('Geocoding Service: This API key is not authorized to use this service or API.');
    expect(denialHint()).toMatch(/Geocoding API/);
  });
  it('includes this page address for the referrer restriction', () => {
    expect(denialHint()).toContain(`${window.location.origin}/*`);
  });
  it('turns Google console reasons into fixes', () => {
    console.error('Google Maps JavaScript API error: RefererNotAllowedMapError');
    expect(denialHint()).toMatch(/Add .*\/\* under Credentials/);
    console.error('Google Maps JavaScript API error: BillingNotEnabledMapError');
    expect(denialHint()).toMatch(/Billing is not enabled/);
  });
});
