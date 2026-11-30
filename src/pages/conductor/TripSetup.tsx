import { useMemo, useState } from 'react';
import {AlertTriangle, Car, Loader2, LogOut, Route as RouteIcon, TestTube2, Wand2 } from 'lucide-react';
import SyncNotice from '../../components/SyncNotice';
import RouteMap from '../../components/RouteMap';
import StopPicker from '../../components/StopPicker';
import { planRoadRoute, type RoutePlan } from '../../lib/roadRoute';
import StopTimeline from '../../components/StopTimeline';
import { friendlyGoogleError, routesAttribution } from '../../lib/google';
import { buildBanner, isValidPlate, normalizePlate, resolveStartTime } from '../../lib/timeUtil';
import { haversineKm } from '../../lib/geo';
import { getStore } from '../../lib/store';
import { kvSet, KV } from '../../lib/kv';
import type { ConductorSession } from '../../lib/conductorAuth';
import type { Operator, PlaceRef, Trip } from '../../lib/types';

interface Props {
  session: ConductorSession;
  demoMode: boolean;
  onDemoMode: (v: boolean) => void;
  onCreated: (t: Trip) => void;
  onLogout: () => void;
}

const hhmmIn = (mins: number) => {
  const d = new Date(Date.now() + mins * 60000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};


/**
 * One-time trip setup. Google APIs are used HERE ONLY:
 * Places Autocomplete (Start, MIDDLE stop, Last stop; the middle is mandatory) -> Routes API (DRIVE) for Start -> Middle and
 * Middle -> Last stop, so the road always goes through the middle stop -> reverse geocoding every 1.5 km names every
 * village / town on the road, in order.
 */
export default function TripSetup({ session, demoMode, onDemoMode, onCreated, onLogout }: Props) {
  const [plate, setPlate] = useState('');
  const [operator, setOperator] = useState<Operator>(session.kind); // fixed by the verified ID type
  const [startPlace, setStartPlace] = useState<PlaceRef | null>(null);
  const [midPlace, setMidPlace] = useState<PlaceRef | null>(null);
  const [endPlace, setEndPlace] = useState<PlaceRef | null>(null);
  const [time, setTime] = useState(hhmmIn(10));
  const [route, setRoute] = useState<RoutePlan | null>(null);
  const [fetching, setFetching] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const startTs = useMemo(() => resolveStartTime(time, Date.now()), [time]);
  const bannerPreview = startTs && plate.trim() && startPlace ? buildBanner(normalizePlate(plate), startPlace.name, startTs) : null;
  const same = Boolean(startPlace && endPlace && haversineKm(startPlace, endPlace) < 1);
  const midClose = Boolean(midPlace && ((startPlace && haversineKm(startPlace, midPlace) < 1) || (endPlace && haversineKm(midPlace, endPlace) < 1)));
  const canFetch = Boolean(startPlace?.placeId && midPlace?.placeId && endPlace?.placeId) && !same && !midClose;

  const resetRoute = () => {
    setRoute(null);
    setRouteError(null);
  };

  const fetchRoute = async () => {
    if (!startPlace?.placeId || !midPlace?.placeId || !endPlace?.placeId || fetching) return;
    resetRoute();
    setFetching(true);
    try {
      setRoute(
        await planRoadRoute(
          { placeId: startPlace.placeId, name: startPlace.name, lat: startPlace.lat, lon: startPlace.lon },
          { placeId: endPlace.placeId, name: endPlace.name, lat: endPlace.lat, lon: endPlace.lon },
          { placeId: midPlace.placeId, name: midPlace.name, lat: midPlace.lat, lon: midPlace.lon },
        ),
      );
    } catch (e) {
      setRouteError(friendlyGoogleError(e));
    } finally {
      setFetching(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const p = normalizePlate(plate);
    if (!isValidPlate(p)) return setError('Enter a valid bus plate, like WB 63 A 1234.');
    if (!startPlace || !endPlace) return setError('Choose the Start Stand and the Last Stop.');
    if (!midPlace) return setError('Choose a middle stop. The route is made only through it.');
    if (same) return setError('Start Stand and Last Stop are too close together.');
    if (midClose) return setError('The middle stop is too close to the Start Stand or the Last Stop.');
    if (!startTs) return setError('Enter a valid start time.');
    if (!route) return setError('Tap “Fetch Route / Auto-Populate Stops” first.');
    setBusy(true);
    try {
      const now = Date.now();
      const stops = route.stops;
      const trip: Trip = {
        id: `${p.replace(/[^A-Z0-9]/g, '')}-${now.toString(36)}`,
        plate: p,
        operator,
        status: 'SCHEDULED',
        startStopId: stops[0].id,
        endStopId: stops[stops.length - 1].id,
        startTime: startTs,
        banner: buildBanner(p, startPlace.name, startTs),
        stops,
        route: route.route,
        currentKm: 0,
        speedKmh: 0,
        lat: null,
        lon: null,
        crowd: 'SEATS',
        lastMoveAt: null,
        lastFixAt: null,
        createdAt: now,
        updatedAt: now,
      };
      await getStore().put(trip, { force: true });
      await kvSet(KV.activeTrip, trip.id);
      onCreated(trip);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="card space-y-4 p-5" aria-label="Trip setup" data-testid="trip-setup">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold"><RouteIcon className="h-6 w-6 text-route" aria-hidden /> Today’s trip</h2>
          <p className="text-sm text-ink-500">Welcome, {session.name}. Set this up once. GPS then runs hands-free.</p>
        </div>
        <button type="button" className="btn-ghost !px-3 !py-2" onClick={onLogout} aria-label="Log out"><LogOut className="h-4 w-4" /></button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="trip-plate">Bus plate number</label>
          <input id="trip-plate" className="field font-mono uppercase" value={plate} onChange={(e) => setPlate(e.target.value)} placeholder="WB 63 A 1234" autoCapitalize="characters" required />
        </div>
        <div>
          <label className="label" htmlFor="trip-op">Operator</label>
          <select id="trip-op" className="field disabled:bg-ink-100" value={operator} disabled onChange={(e) => setOperator(e.target.value as Operator)} title="Set by your verified ID type">
            <option value="NBSTC">NBSTC</option>
            <option value="PRIVATE">PRIVATE</option>
          </select>
        </div>
      </div>

      <SyncNotice />

      <StopPicker label="Start Stand" value={startPlace} onChange={(p) => { setStartPlace(p); resetRoute(); }} placeholder="e.g. Cooch Behar Bus Stand" testId="start-input" mode="conductor" />
      <div>
        <StopPicker label="Choose a Middle stop" value={midPlace} onChange={(p) => { setMidPlace(p); resetRoute(); }} placeholder="e.g. Ghughumari" testId="middle-input" mode="conductor" />
        <p className="mt-1 text-xs text-ink-500" data-testid="middle-hint">Required. The bus route is made only through this place, even if another road is shorter.</p>
        {midClose && <p className="mt-1 text-sm text-red-700" data-testid="middle-close">The middle stop is too close to the Start Stand or the Last Stop. Choose a place in between.</p>}
      </div>
      <StopPicker label="Last Stop" value={endPlace} onChange={(p) => { setEndPlace(p); resetRoute(); }} placeholder="e.g. Dinhata Bus Stand" testId="end-input" mode="conductor" />

      <button type="button" className="btn-primary w-full" onClick={() => void fetchRoute()} disabled={!canFetch || fetching} data-testid="fetch-route">
        {fetching ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Wand2 className="h-5 w-5" aria-hidden />}
        {fetching ? 'Fetching route…' : 'Fetch Route / Auto-Populate Stops'}
      </button>
      {same && <p className="text-sm text-red-700">Start Stand and Last Stop are too close together.</p>}

      {routeError && (
        <div role="alert" data-testid="route-error" className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm font-medium text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {routeError}
        </div>
      )}

      {route && (
        <section aria-label="Route and places on the way" className="space-y-3 rounded-xl bg-ink-100 p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold" data-testid="route-mode">
            <span className="chip bg-route text-white">
              <Car className="h-3 w-3" aria-hidden /> Driving route · through {route.middle.name}
            </span>
          </div>

          <RouteMap path={route.path} stops={route.stops} />

          <StopTimeline stops={route.stops} />

          <p className="text-xs text-ink-500" data-testid="route-meta">
            {route.places} places found on the way ({route.majors} major hubs) · {route.totalKm.toFixed(1)} km total · {route.lookups} lookups · {route.seconds.toFixed(1)} s
          </p>
          {route.cityStops && route.cityStops.stops.length > 0 && (
            <p className="text-xs font-semibold text-route" data-testid="city-stops-note">
              Includes {route.cityStops.stops.length} built-in {route.cityStops.city} stop{route.cityStops.stops.length === 1 ? '' : 's'}: {route.cityStops.stops.join(', ')}.
            </p>
          )}
          {route.warnings.map((w) => (
            <p key={w} role="status" data-testid="route-warning" className="rounded-lg bg-amber-50 p-2 text-xs font-medium text-amber-900">{w}</p>
          ))}
          <p className="text-[11px] text-ink-500" data-testid="routes-attribution">{routesAttribution()}</p>
        </section>
      )}

      <div>
        <label className="label" htmlFor="trip-time">Start time</label>
        <input id="trip-time" className="field" type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
      </div>

      {bannerPreview && (
        <p className="rounded-xl bg-signal-light p-3 text-sm font-semibold text-signal-dark" data-testid="banner-preview">
          Commuters will see: {bannerPreview}
        </p>
      )}

      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-dashed border-signal-dark bg-signal-light p-3">
        <input type="checkbox" className="mt-1 h-5 w-5 accent-amber-600" checked={demoMode} onChange={(e) => onDemoMode(e.target.checked)} data-testid="demo-mode" />
        <span className="text-sm">
          <span className="flex items-center gap-1 font-semibold text-signal-dark"><TestTube2 className="h-4 w-4" aria-hidden /> Demo Simulation Mode</span>
          <span className="text-xs text-ink-700">Moves a virtual bus along the route at 45 km/h and skips the start-stand check, for indoor demos.</span>
        </span>
      </label>

      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-medium text-red-800">{error}</p>}
      <button className="btn-primary w-full" disabled={busy || fetching || !route}>{busy ? 'Publishing…' : 'Publish trip'}</button>
    </form>
  );
}
