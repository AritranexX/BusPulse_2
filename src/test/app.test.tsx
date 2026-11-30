import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clear } from 'idb-keyval';
import App from '../App';
import CommuterPage from '../pages/CommuterPage';
import { getStore } from '../lib/store';
import { makeTrip } from './helpers';
import { MIN } from '../lib/timeUtil';
import { installFakeGoogle, type FakeGoogle } from './fakeGoogle';
import { tripToFirestore } from '../lib/firestorePayload';

beforeEach(async () => {
  await clear();
  localStorage.clear();
  getStore().clearLocalForTests();
  // No real network in tests: the APK HEAD probe fails; Google is replaced by a scripted fake where needed.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function pickStop(user: ReturnType<typeof userEvent.setup>, testId: string, typed: string, optionName: RegExp) {
  const input = screen.getByTestId(testId);
  await user.click(input);
  await user.type(input, typed);
  const opt = await screen.findByRole('option', { name: optionName });
  await user.click(opt);
}

describe('Commuter portal', () => {
  it('2-box search with typo tolerance finds an active bus with remaining km per stop', async () => {
    const trip = makeTrip({ currentKm: 6, speedKmh: 40, lastMoveAt: Date.now(), lastFixAt: Date.now() });
    await getStore().put(trip, { force: true });
    const user = userEvent.setup();
    render(<CommuterPage />);
    expect(screen.getByTestId('empty-prompt')).toBeInTheDocument();
    await pickStop(user, 'board-input', 'mathabanga', /Mathabhanga/);
    await pickStop(user, 'dest-input', 'Haldibari', /Haldibari/);
    const card = await screen.findByTestId('trip-card');
    expect(within(card).getByText('WB 63 A 1234')).toBeInTheDocument();
    // remaining km to Mathabhanga = stop.km - currentKm
    const haldiKm = trip.stops[2].km;
    expect(screen.getByTestId(`km-${trip.id}-haldibari`)).toHaveTextContent(`${(haldiKm - 6).toFixed(1)} km`);
    expect(within(card).getByTestId('eta-min')).toHaveTextContent(/\d+\s*min/);
    expect(screen.getByTestId('speak-bn')).toBeInTheDocument();
    expect(screen.getByTestId('speak-en')).toBeInTheDocument();
  });

  it('marks a bus that already passed the boarding stop', async () => {
    // the bus has crossed out of Cooch Behar into the next place
    await getStore().put(makeTrip({ currentKm: makeTrip().stops[1].km + 0.5 }), { force: true });
    const user = userEvent.setup();
    render(<CommuterPage />);
    await pickStop(user, 'board-input', 'Cooch Bihar', /Cooch Behar Bus Stand/);
    await pickStop(user, 'dest-input', 'mathabanga', /Mathabhanga/);
    expect(await screen.findByText(/Already passed Cooch Behar Bus Stand/)).toBeInTheDocument();
  });

  it('swap reverses direction and the bus (outbound only) disappears', async () => {
    await getStore().put(makeTrip({ currentKm: 6 }), { force: true });
    const user = userEvent.setup();
    render(<CommuterPage />);
    await pickStop(user, 'board-input', 'Cooch Behar', /Cooch Behar Bus Stand/);
    await pickStop(user, 'dest-input', 'Mathabhanga', /Mathabhanga/);
    expect(await screen.findByTestId('trip-card')).toBeInTheDocument();
    await user.click(screen.getByTestId('swap'));
    expect(await screen.findByTestId('no-buses')).toBeInTheDocument();
  });

  it('shows the instant < 1 hour upcoming banner when nothing is active', async () => {
    const start = Date.now() + 25 * MIN;
    await getStore().put(
      makeTrip({ id: 'sched', status: 'SCHEDULED', startTime: start, lastMoveAt: null, lastFixAt: null, banner: 'WB 63 A 1234 · Starting from Cooch Behar Bus Stand at 10:00 AM' }),
      { force: true },
    );
    const user = userEvent.setup();
    render(<CommuterPage />);
    await pickStop(user, 'board-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickStop(user, 'dest-input', 'Haldibari', /Haldibari/);
    expect(await screen.findByTestId('banner')).toHaveTextContent(/Starting from Cooch Behar Bus Stand/);
  });

  it('flags a ghost bus', async () => {
    await getStore().put(
      makeTrip({ id: 'ghost', status: 'SCHEDULED', startTime: Date.now() - 30 * MIN, lastMoveAt: null, lastFixAt: null }),
      { force: true },
    );
    const user = userEvent.setup();
    render(<CommuterPage />);
    await pickStop(user, 'board-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickStop(user, 'dest-input', 'Mekhliganj', /Mekhliganj/);
    expect(await screen.findByText(/Likely Cancelled \/ Delayed/)).toBeInTheDocument();
  });

  it('shows the APK download button on the web build', async () => {
    render(<App />);
    const a = await screen.findByTestId('apk-download');
    expect(a).toHaveAttribute('href', '/downloads/buspulse-coochbehar.apk');
    expect(a).toHaveTextContent('Download Android App (.apk)');
  });
});


async function registerConductor(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('tab-conductor'));
  const reg = await screen.findByTestId('register-form');
  await user.type(within(reg).getByLabelText(/full name/i), 'Ramen Barman');
  await user.click(within(reg).getByRole('button', { name: /ETM-NB-4092/ }));
  await user.type(within(reg).getByLabelText('6-digit PIN'), '123456');
  await user.type(within(reg).getByLabelText('Repeat PIN'), '123456');
  await user.click(within(reg).getByRole('button', { name: /verify & register/i }));
  return screen.findByTestId('trip-setup');
}

async function pickGoogle(user: ReturnType<typeof userEvent.setup>, setup: HTMLElement, testId: string, typed: string, option: RegExp) {
  const input = within(setup).getByTestId(testId);
  await user.click(input);
  await user.type(input, typed);
  await user.click(await screen.findByRole('option', { name: option }));
  await waitFor(() => expect(input).toHaveValue(option.source.replace(/\\/g, '').replace(/[/]/g, '').split('|')[0].replace(/\(\?:|\)/g, '')));
}

describe('Conductor setup: Routes API + place names along the road, then a journey with ZERO Google calls', () => {
  let fake: FakeGoogle;
  beforeEach(() => {
    fake = installFakeGoogle();
    vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
  });
  afterEach(() => {
    fake.remove();
    vi.unstubAllEnvs();
  });

  it('Autocomplete (place id + name) -> Fetch Route -> every place on the road in order with cum/segment km + map -> publish -> Start Journey (demo) -> timeline', async () => {
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);

    await pickGoogle(user, setup, 'start-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickGoogle(user, setup, 'middle-input', 'Ghughumari', /Ghughumari/);
    await pickGoogle(user, setup, 'end-input', 'Dinhata', /Dinhata Bus Stand/);
    expect(fake.lastPredictRequest).toMatchObject({ includedRegionCodes: ['in'] });
    expect(fake.calls.routes).toBe(0); // nothing routed until the button is pressed

    await user.type(within(setup).getByLabelText(/bus plate/i), 'WB 63 A 1234');
    await user.click(within(setup).getByTestId('fetch-route'));
    await waitFor(() => expect(within(setup).getByTestId('route-meta')).toHaveTextContent(/3 places found on the way/));

    // serial order, origin 0.0 km, cumulative + segment km, destination = total
    // default view: only the MAJOR stops (origin, the middle stop, the regional hub, destination), and a pill for the minor stop between two of them
    const list = within(setup).getByTestId('resolved-stops');
    expect(within(list).getAllByTestId(/^stop-\d+$/)).toHaveLength(4);
    expect(within(setup).queryByTestId('stop-2')).toBeNull(); // Dhaluabari is a minor stop: hidden
    const pill = within(setup).getByRole('button', { name: /show 1 stop/i });
    expect(pill).toHaveTextContent(/•••\s*1 stop\s*•\s*\+9\.[3-7] km/);
    expect(pill).toHaveAttribute('aria-expanded', 'false');
    expect(within(setup).getByTestId('stop-3')).toHaveTextContent('Dewanhat');
    expect(within(within(setup).getByTestId('stop-3')).getByTestId('major-badge')).toHaveTextContent('Major hub'); // green badge on an intermediate major hub
    expect(within(within(setup).getByTestId('stop-0')).queryByTestId('major-badge')).toBeNull();
    // expanding the pill shows the minor stop inline, in order, with its own +km
    await user.click(pill);
    expect(pill).toHaveAttribute('aria-expanded', 'true');
    const rows = [0, 1, 2, 3, 4].map((i) => within(setup).getByTestId(`stop-${i}`));
    expect(rows[2]).toHaveAttribute('data-tier', 'minor');
    expect(rows[0]).toHaveTextContent('Cooch Behar Bus Stand');
    expect(within(setup).getByTestId('cum-0')).toHaveTextContent('0.0 km');
    expect(rows[1]).toHaveTextContent('Ghughumari');
    expect(rows[2]).toHaveTextContent('Dhaluabari');
    expect(rows[3]).toHaveTextContent('Dewanhat');
    expect(rows[4]).toHaveTextContent('Dinhata Bus Stand');
    const cum = [0, 1, 2, 3, 4].map((i) => parseFloat(within(setup).getByTestId(`cum-${i}`).textContent!));
    for (let i = 1; i < 5; i++) {
      const seg = parseFloat(within(setup).getByTestId(`seg-${i}`).textContent!.replace('+', ''));
      expect(seg).toBeCloseTo(cum[i] - cum[i - 1], 1);
    }
    for (const r of rows.slice(1, 4)) expect(r.textContent).not.toMatch(/bus st(op|and)/i); // villages, not bus stops
    await user.click(pill);
    expect(within(setup).queryByTestId('stop-2')).toBeNull(); // collapsed again
    expect(within(setup).getByTestId('route-mode')).toHaveTextContent('Driving route · through Ghughumari');
    expect(within(setup).getByTestId('middle-chip')).toHaveTextContent('Your middle stop');
    expect(screen.getByTestId('routes-attribution')).toHaveTextContent(/^Powered by Google, ©\d{4} Google$/);

    // map: polyline drawn, a marker for the origin, each stop and the destination, bounds fitted
    await waitFor(() => expect(fake.map.created).toBe(1));
    expect(fake.map.polylinePath.length).toBeGreaterThan(50);
    expect(fake.map.markers).toHaveLength(5);
    expect(fake.map.markers[0].label).toMatchObject({ text: 'A' });
    expect(fake.map.markers[4].label).toMatchObject({ text: 'B' });
    expect(fake.map.fitBounds).toBe(1);

    const routesAfterSetup = fake.calls.routes;
    const geocodeAfterSetup = fake.calls.geocode;
    expect(routesAfterSetup).toBe(2); // Start -> Middle and Middle -> Last stop
    expect(geocodeAfterSetup).toBeGreaterThan(10); // one place-name lookup every 1.5 km of road

    await user.click(within(setup).getByRole('button', { name: /publish trip/i }));
    await screen.findByTestId('trip-panel');
    const published = getStore().snapshot()[0];
    expect(published.stops.map((x) => x.name)).toEqual(['Cooch Behar Bus Stand', 'Ghughumari', 'Dhaluabari', 'Dewanhat', 'Dinhata Bus Stand']);
    expect(published.stops.every((x) => x.status === 'upcoming')).toBe(true);
    expect(typeof published.route).toBe('string'); // one encoded polyline, never nested arrays
    expect(published.route!.length).toBeGreaterThan(20);
    expect(tripToFirestore(published)).toBeTruthy(); // exactly what setDoc() will receive

    // Demo Simulation Mode + Start Journey
    await user.click(screen.getByTestId('demo-mode-panel'));
    await user.click(screen.getByTestId('go-live'));
    await waitFor(() => expect(screen.getByTestId('trip-panel')).toHaveAttribute('data-status', 'ACTIVE'));
    await waitFor(() => expect(screen.getByTestId('tracker-kind')).toHaveTextContent(/Demo simulation/));
    await waitFor(() => expect(screen.getByTestId('live-speed')).toHaveTextContent(/4[3-7]\s*km\/h/)); // ~45 km/h
    await waitFor(() => expect(screen.getByTestId('tl-0')).toHaveAttribute('data-state', 'reached'));
    expect(screen.getByTestId('tl-1')).toHaveAttribute('data-state', 'next');
    expect(screen.getByTestId('tl-dist-1')).toHaveTextContent(/^\d+(\.\d)? km$|^\d+ m$/);

    // while running: no further Google calls of any kind
    await new Promise((r) => setTimeout(r, 2500));
    expect(fake.calls.routes).toBe(routesAfterSetup);
    expect(fake.calls.geocode).toBe(geocodeAfterSetup);
    expect(fake.calls.placeDetails).toBe(3); // one Place.fetchFields per picked place (start, middle, last), none while running
    expect(fake.lastDetailsFields).toEqual(['location']);
    expect(fake.calls.other).toBe(0);
    expect(getStore().snapshot()[0].status).toBe('ACTIVE');
  }, 30000);

  it('no driving route is explained on screen, and only plain DRIVE is ever requested', async () => {
    fake.drive = 'none';
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    await pickGoogle(user, setup, 'start-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickGoogle(user, setup, 'middle-input', 'Ghughumari', /Ghughumari/);
    await pickGoogle(user, setup, 'end-input', 'Dinhata', /Dinhata Bus Stand/);
    await user.click(within(setup).getByTestId('fetch-route'));
    expect(await within(setup).findByTestId('route-error')).toHaveTextContent(/could not find a road/i);
    expect(fake.routeRequests.length).toBeGreaterThan(0);
    expect(fake.routeRequests.every((r) => r.body.travelMode === 'DRIVE')).toBe(true);
  }, 20000);

  it('a refused Geocoding API is explained on screen (the village names need it)', async () => {
    fake.fail.geocode = 'REQUEST_DENIED';
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    await pickGoogle(user, setup, 'start-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickGoogle(user, setup, 'middle-input', 'Ghughumari', /Ghughumari/);
    await pickGoogle(user, setup, 'end-input', 'Dinhata', /Dinhata Bus Stand/);
    await user.click(within(setup).getByTestId('fetch-route'));
    expect(await within(setup).findByTestId('route-error')).toHaveTextContent(/Geocoding API/);
    expect(within(setup).getByRole('button', { name: /publish trip/i })).toBeDisabled();
  }, 20000);

  it('tells the conductor whether live sync can reach commuters (no Firebase keys here -> says so)', async () => {
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    const notice = within(setup).getByTestId('sync-notice');
    expect(notice).toHaveAttribute('data-state', 'local');
    expect(notice).toHaveTextContent(/Firebase keys are not set/);
  });

  it('shows a clear on-screen alert for quota and for a refused API, and retry works', async () => {
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    await pickGoogle(user, setup, 'start-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickGoogle(user, setup, 'middle-input', 'Ghughumari', /Ghughumari/);
    await pickGoogle(user, setup, 'end-input', 'Dinhata', /Dinhata Bus Stand/);

    fake.fail.routes = 429;
    await user.click(within(setup).getByTestId('fetch-route'));
    expect(await within(setup).findByTestId('route-error')).toHaveTextContent(/usage limit/i);
    expect(within(setup).getByRole('button', { name: /publish trip/i })).toBeDisabled();

    fake.fail.routes = 403;
    await user.click(within(setup).getByTestId('fetch-route'));
    await waitFor(() => expect(within(setup).getByTestId('route-error')).toHaveTextContent(/Routes API/));

    fake.fail.routes = undefined;
    await user.click(within(setup).getByTestId('fetch-route'));
    await waitFor(() => expect(within(setup).getByTestId('route-meta')).toBeInTheDocument());
    expect(within(setup).queryByTestId('route-error')).toBeNull();
  }, 20000);

  it('the middle stop is mandatory: Fetch Route stays disabled and Publish is refused until it is chosen', async () => {
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    expect(within(setup).getByLabelText(/choose a middle stop/i)).toBeInTheDocument();
    await pickGoogle(user, setup, 'start-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickGoogle(user, setup, 'end-input', 'Dinhata', /Dinhata Bus Stand/);
    expect(within(setup).getByTestId('fetch-route')).toBeDisabled();
    expect(within(setup).getByRole('button', { name: /publish trip/i })).toBeDisabled();
    await pickGoogle(user, setup, 'middle-input', 'Ghughumari', /Ghughumari/);
    expect(within(setup).getByTestId('fetch-route')).toBeEnabled();
    expect(fake.calls.routes).toBe(0);
  }, 20000);

  it('changing the middle stop clears the old route so it must be fetched again', async () => {
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    await pickGoogle(user, setup, 'start-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickGoogle(user, setup, 'middle-input', 'Ghughumari', /Ghughumari/);
    await pickGoogle(user, setup, 'end-input', 'Dinhata', /Dinhata Bus Stand/);
    await user.click(within(setup).getByTestId('fetch-route'));
    await waitFor(() => expect(within(setup).getByTestId('route-meta')).toBeInTheDocument());
    await user.type(within(setup).getByTestId('middle-input'), 'x');
    expect(within(setup).queryByTestId('route-meta')).toBeNull();
    expect(within(setup).getByRole('button', { name: /publish trip/i })).toBeDisabled();
  }, 20000);

  it('a nonsense middle stop gives a plain-words message, no route, and cannot be published', async () => {
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    await pickGoogle(user, setup, 'start-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickGoogle(user, setup, 'middle-input', 'Openroad', /Openroad Chowk/);
    await pickGoogle(user, setup, 'end-input', 'Dinhata', /Dinhata Bus Stand/);
    await user.click(within(setup).getByTestId('fetch-route'));
    const err = await within(setup).findByTestId('route-error');
    expect(err).toHaveTextContent(/could not recognise .*Openroad Chowk/i);
    expect(err.textContent).not.toMatch(/api|http|google|[A-Z]{3,}_[A-Z_]{3,}/i);
    expect(within(setup).queryByTestId('route-meta')).toBeNull();
    expect(within(setup).getByRole('button', { name: /publish trip/i })).toBeDisabled();
  }, 20000);

  it('a middle stop far away from the way is refused in plain words', async () => {
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    await pickGoogle(user, setup, 'start-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickGoogle(user, setup, 'middle-input', 'Nowhere', /Nowhere Junction/);
    await pickGoogle(user, setup, 'end-input', 'Dinhata', /Dinhata Bus Stand/);
    await user.click(within(setup).getByTestId('fetch-route'));
    expect(await within(setup).findByTestId('route-error')).toHaveTextContent(/real town or village/i);
    expect(fake.calls.routes).toBe(0);
  }, 20000);

  it('a refused place search is explained in the picker', async () => {
    fake.fail.predict = 'REQUEST_DENIED';
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    const input = within(setup).getByTestId('start-input');
    await user.click(input);
    await user.type(input, 'Cooch');
    expect(await within(setup).findByTestId('picker-error')).toHaveTextContent(/Places API \(New\)[\s\S]*enabled|billing|API key/i);
  });
});

describe('Conductor identity (unchanged flow)', () => {
  it('login rejects a leaked name + PIN on an unbound phone, and the bound phone resumes its trip', async () => {
    const fake = installFakeGoogle();
    vi.stubEnv('VITE_GOOGLE_MAPS_API_KEY', 'AIzaTEST');
    const user = userEvent.setup();
    render(<App />);
    const setup = await registerConductor(user);
    await pickGoogle(user, setup, 'start-input', 'Cooch', /Cooch Behar Bus Stand/);
    await pickGoogle(user, setup, 'middle-input', 'Ghughumari', /Ghughumari/);
    await pickGoogle(user, setup, 'end-input', 'Dinhata', /Dinhata Bus Stand/);
    await user.type(within(setup).getByLabelText(/bus plate/i), 'WB 63 A 1234');
    await user.click(within(setup).getByTestId('fetch-route'));
    await waitFor(() => expect(within(setup).getByTestId('route-meta')).toBeInTheDocument());
    await user.click(within(setup).getByRole('button', { name: /publish trip/i }));
    await screen.findByTestId('trip-panel');
    await user.click(screen.getByTestId('demo-mode-panel'));
    await user.click(screen.getByTestId('go-live'));
    await waitFor(() => expect(screen.getByTestId('trip-panel')).toHaveAttribute('data-status', 'ACTIVE'));

    await user.click(screen.getByRole('button', { name: /end shift/i }));
    const login = await screen.findByTestId('login-form');
    await user.click(within(login).getByTestId('sim-unbound'));
    await user.clear(within(login).getByLabelText(/full name/i));
    await user.type(within(login).getByLabelText(/full name/i), 'Ramen Barman');
    await user.type(within(login).getByLabelText('PIN'), '123456');
    await user.click(within(login).getByRole('button', { name: /start shift/i }));
    expect(await screen.findByTestId('login-error')).toHaveAttribute('data-code', 'UNBOUND_DEVICE');

    await user.click(within(login).getByTestId('sim-unbound'));
    await user.type(within(login).getByLabelText('PIN'), '123456');
    await user.click(within(login).getByRole('button', { name: /start shift/i }));
    expect(await screen.findByTestId('trip-panel')).toHaveAttribute('data-status', 'ACTIVE');
    await user.click(screen.getByRole('button', { name: /end shift/i }));
    fake.remove();
    vi.unstubAllEnvs();
  }, 30000);

  it('rejects an invalid ID format at registration', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByTestId('tab-conductor'));
    const reg = await screen.findByTestId('register-form');
    await user.type(within(reg).getByLabelText(/full name/i), 'Ramen Barman');
    await user.type(within(reg).getByLabelText(/NBSTC ETM Operator ID/i), 'ETM-12');
    await user.type(within(reg).getByLabelText('6-digit PIN'), '123456');
    await user.type(within(reg).getByLabelText('Repeat PIN'), '123456');
    await user.click(within(reg).getByRole('button', { name: /verify & register/i }));
    expect(await within(reg).findByRole('alert')).toHaveTextContent(/ETM-NB-1234/);
  });
});
