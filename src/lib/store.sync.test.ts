import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Trip } from './types';

vi.mock('./firebase', () => ({
  firebaseConfigured: true,
  remoteUpsertTrips: vi.fn(),
  subscribeLiveTrips: vi.fn(() => () => undefined),
}));

import { remoteUpsertTrips, subscribeLiveTrips } from './firebase';
import { LIVE_WRITE_GAP_MS, TripStore } from './store';
import { describeSyncProblem } from './syncProblem';
import { makeTrip } from '../test/helpers';

const write = vi.mocked(remoteUpsertTrips);
const sent = (call: number): Trip[] => write.mock.calls[call][0];
const ok = () => Promise.resolve({ ok: true as const });
const denied = () => Promise.resolve({ ok: false as const, problem: describeSyncProblem('permission-denied') });

let store: TripStore;
beforeEach(() => {
  vi.useFakeTimers();
  write.mockReset();
  write.mockImplementation(ok);
  localStorage.clear();
  store = new TripStore();
  store.clearLocalForTests();
});
afterEach(() => {
  store.clearLocalForTests();
  vi.useRealTimers();
});

describe('live write queue: always delivers the newest state, retries until Firestore accepts it', () => {
  it('a forced write (go live, completion) is sent immediately and recorded', async () => {
    await store.put(makeTrip({ id: 'a' }), { force: true });
    expect(write).toHaveBeenCalledTimes(1);
    expect(sent(0).map((t) => t.id)).toEqual(['a']);
    expect(store.syncStatus()).toMatchObject({ state: 'connecting', problem: null, pending: 0 });
    expect(store.syncStatus().lastWriteOkAt).not.toBeNull();
  });

  it('pings inside the 5 s gap are held back, then the NEWEST one is sent when the gap ends (no lost final update)', async () => {
    await store.put(makeTrip({ id: 'a', currentKm: 1 }), { force: true });
    await store.put(makeTrip({ id: 'a', currentKm: 2 }));
    await store.put(makeTrip({ id: 'a', currentKm: 3 }));
    expect(write).toHaveBeenCalledTimes(1); // throttled
    await vi.advanceTimersByTimeAsync(LIVE_WRITE_GAP_MS + 50);
    expect(write).toHaveBeenCalledTimes(2);
    expect(sent(1)[0].currentKm).toBe(3);
  });

  it('crossing into a new place is written at once, not after the gap', async () => {
    const t = makeTrip({ id: 'a', currentKm: 1 });
    t.stops = t.stops.map((s) => ({ ...s, status: 'upcoming' as const }));
    await store.put(t, { force: true });
    const crossed = { ...t, currentKm: 2, stops: t.stops.map((s, i) => (i === 0 ? { ...s, status: 'reached' as const } : s)) };
    await store.put(crossed);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a refused write is explained and retried with backoff until it succeeds, sending the latest state', async () => {
    write.mockImplementation(denied);
    await store.put(makeTrip({ id: 'a', currentKm: 1 }), { force: true });
    let st = store.syncStatus();
    expect(st.state).toBe('error');
    expect(st.problem?.code).toBe('permission-denied');
    expect(st.problem?.hint).toMatch(/Rules|Anonymous/);
    expect(st.pending).toBe(1);

    // the bus keeps moving while sync is broken
    await store.put(makeTrip({ id: 'a', currentKm: 4 }));
    await vi.advanceTimersByTimeAsync(2_100); // 1st retry still refused
    expect(write.mock.calls.length).toBeGreaterThanOrEqual(2);
    await vi.advanceTimersByTimeAsync(4_100); // 2nd retry (backoff doubled)

    write.mockImplementation(ok);
    await vi.advanceTimersByTimeAsync(9_000);
    st = store.syncStatus();
    expect(st.problem).toBeNull();
    expect(st.pending).toBe(0);
    const last = sent(write.mock.calls.length - 1);
    expect(last[0].currentKm).toBe(4); // newest, not the first one that failed
  });

  it('a failed COMPLETED write is still retried although no later ping ever comes', async () => {
    write.mockImplementationOnce(() => Promise.resolve({ ok: false as const, problem: describeSyncProblem('unavailable') }));
    await store.put(makeTrip({ id: 'a', status: 'COMPLETED', completedAt: Date.now() }), { force: true });
    expect(store.syncStatus().pending).toBe(1);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(write).toHaveBeenCalledTimes(2);
    expect(sent(1)[0].status).toBe('COMPLETED');
    expect(store.syncStatus().pending).toBe(0);
  });

  it('several buses are batched into one write', async () => {
    write.mockImplementationOnce(denied);
    await store.put(makeTrip({ id: 'a' }), { force: true });
    await store.put(makeTrip({ id: 'b' }), { force: true });
    await vi.advanceTimersByTimeAsync(2_100);
    const lastBatch = sent(write.mock.calls.length - 1).map((t) => t.id).sort();
    expect(lastBatch).toEqual(['a', 'b']);
  });
});

describe('listener state is surfaced', () => {
  it('shows connecting -> live, and an explained error when the listener dies', () => {
    const states: string[] = [];
    store.onSyncStatus((s) => states.push(s.state));
    store.subscribe(() => undefined);
    const onState = vi.mocked(subscribeLiveTrips).mock.calls.at(-1)![1];
    expect(states.at(-1)).toBe('connecting');
    onState(true);
    expect(states.at(-1)).toBe('live');
    onState(false, describeSyncProblem('permission-denied'));
    expect(states.at(-1)).toBe('error');
    expect(store.syncStatus().problem?.hint).toMatch(/firestore\.rules/);
    onState(true);
    expect(states.at(-1)).toBe('live');
  });
});

describe('remote: false keeps routine updates local (the Android trip service is writing them)', () => {
  it('is not sent to Firestore, but is still shown locally; a forced write still goes out', async () => {
    const t = makeTrip({ id: 'a', currentKm: 2 });
    await store.put(t, { force: true });
    expect(write).toHaveBeenCalledTimes(1);

    const seen: number[] = [];
    store.subscribe((all) => seen.push(all.find((x) => x.id === 'a')?.currentKm ?? -1));
    await store.put({ ...t, currentKm: 3 }, { remote: false });
    await vi.advanceTimersByTimeAsync(LIVE_WRITE_GAP_MS * 3); // not even a trailing send
    expect(write).toHaveBeenCalledTimes(1);
    expect(seen.at(-1)).toBe(3);

    await store.put({ ...t, currentKm: 4, status: 'COMPLETED' }, { remote: false, force: true });
    expect(write).toHaveBeenCalledTimes(2);
    expect(sent(1)[0].status).toBe('COMPLETED');
  });
});
