import { DISTRICT_ID } from './routeGraph';
import { firebaseConfigured, remoteUpsertTrips, subscribeLiveTrips } from './firebase';
import type { SyncProblem, SyncStatus } from './syncProblem';
import { normalizeTrip } from './firestorePayload';
import { MIN } from './timeUtil';
import type { Trip } from './types';

/**
 * Live trip store.
 *
 * - LocalLayer: localStorage + BroadcastChannel. Always written first, so the UI is instant,
 *   works with no network / no Firebase keys, and syncs between tabs on the same device.
 * - Remote layer (Firestore, optional): all trips for the district live in ONE document,
 *   so a commuter's search costs exactly one read. Writes are throttled by the caller.
 * - Subscribers see the union of both layers, newest `updatedAt` wins per trip.
 */

const LS_KEY = `bp.live_trips.${DISTRICT_ID}.v1`;
const CHANNEL = `bp.live_trips.${DISTRICT_ID}`;
const STALE_COMPLETED_MS = 10 * MIN;
const STALE_ANY_MS = 14 * 60 * MIN;

/**
 * Minimum gap between live position writes per bus. Commuters see a new position within ~0.3 s of each write
 * (Firestore pushes snapshots), so this gap is the real "refresh rate". 5 s = ~5,700 writes per bus per 8 h shift
 * (free plan: 20,000 writes/day, so about 3 buses tracked all day; raise the gap to carry more).
 * Status changes and stops being reached are always written immediately.
 */
export const LIVE_WRITE_GAP_MS = 5_000;
/** A failed write is retried after 2 s, then 4, 8 ... up to 30 s, until Firestore accepts the latest state. */
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 30_000;

const reachedCount = (t: Trip) => t.stops.filter((s) => s.status === 'reached').length;

type Listener = (trips: Trip[]) => void;

function readLocal(): Record<string, Trip> {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Trip>;
    // Old builds saved `route` as [[lat, lon], ...]; convert to the encoded-polyline string.
    return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, normalizeTrip(v)]));
  } catch {
    return {};
  }
}

function writeLocal(trips: Record<string, Trip>) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(trips));
  } catch {
    /* quota / private mode: in-memory state in subscribers still works */
  }
}

export function stalePruneIds(trips: Trip[], now: number): string[] {
  return trips
    .filter(
      (t) =>
        (t.status === 'COMPLETED' && now - (t.completedAt ?? t.updatedAt) > STALE_COMPLETED_MS) ||
        t.status === 'CANCELLED' ||
        now - t.updatedAt > STALE_ANY_MS,
    )
    .map((t) => t.id);
}

export class TripStore {
  private listeners = new Set<Listener>();
  private local: Record<string, Trip> = readLocal();
  private remote: Trip[] = [];
  private channel: BroadcastChannel | null = null;
  private remoteUnsub: (() => void) | null = null;
  private onlineListeners = new Set<(online: boolean) => void>();
  private _remoteOnline = false;
  private lastRemoteWrite = new Map<string, number>();
  /** Latest state of each trip not yet accepted by Firestore. Newer puts overwrite older ones, so nothing stale is sent. */
  private pending = new Map<string, Trip>();
  private pendingPrune = new Set<string>();
  private flushing = false;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerDue = 0;
  private retryMs = RETRY_FIRST_MS;
  private writeProblem: SyncProblem | null = null;
  private listenProblem: SyncProblem | null = null;
  private lastWriteOkAt: number | null = null;
  private statusListeners = new Set<(s: SyncStatus) => void>();

  constructor() {
    try {
      this.channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : null;
      this.channel?.addEventListener('message', () => this.reloadLocal());
    } catch {
      this.channel = null;
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (e) => {
        if (e.key === LS_KEY) this.reloadLocal();
      });
    }
  }

  get remoteOnline() {
    return this._remoteOnline;
  }

  private reloadLocal() {
    this.local = readLocal();
    this.emit();
  }

  private merged(): Trip[] {
    const map = new Map<string, Trip>();
    for (const t of this.remote) map.set(t.id, t);
    for (const t of Object.values(this.local)) {
      const r = map.get(t.id);
      if (!r || t.updatedAt >= r.updatedAt) map.set(t.id, t);
    }
    return [...map.values()];
  }

  private emit() {
    const all = this.merged();
    this.listeners.forEach((l) => l(all));
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    if (this.listeners.size === 1 && firebaseConfigured && !this.remoteUnsub) {
      this.remoteUnsub = subscribeLiveTrips(
        (trips) => {
          this.remote = trips.map(normalizeTrip);
          this.emit();
        },
        (online, problem) => {
          this._remoteOnline = online;
          this.listenProblem = online ? null : (problem ?? null);
          this.onlineListeners.forEach((f) => f(online));
          this.emitStatus();
        },
      );
    }
    l(this.merged());
    return () => {
      this.listeners.delete(l);
      if (this.listeners.size === 0) {
        this.remoteUnsub?.();
        this.remoteUnsub = null;
      }
    };
  }

  onRemoteState(f: (online: boolean) => void): () => void {
    this.onlineListeners.add(f);
    f(this._remoteOnline);
    return () => this.onlineListeners.delete(f);
  }

  /** Why live sync is (not) working, for the on-screen notice. */
  syncStatus(): SyncStatus {
    const problem = this.writeProblem ?? this.listenProblem;
    const state = !firebaseConfigured ? 'local' : problem ? 'error' : this._remoteOnline ? 'live' : 'connecting';
    return { state, problem, lastWriteOkAt: this.lastWriteOkAt, pending: this.pending.size };
  }

  onSyncStatus(f: (s: SyncStatus) => void): () => void {
    this.statusListeners.add(f);
    f(this.syncStatus());
    return () => this.statusListeners.delete(f);
  }

  private emitStatus() {
    const st = this.syncStatus();
    this.statusListeners.forEach((f) => f(st));
  }

  snapshot(): Trip[] {
    return this.merged();
  }

  /**
   * Write a trip. Local layer is always immediate. The remote write is skipped when called
   * again for the same trip within `minRemoteGapMs` unless `force` (status changes).
   * `remote: false` keeps routine updates local: used while the Android trip service is the one writing live
   * positions to Firestore (a forced write, e.g. completion or a crowd change, still goes out).
   */
  async put(trip: Trip, opts: { force?: boolean; minRemoteGapMs?: number; remote?: boolean } = {}): Promise<void> {
    const now = Date.now();
    const prune = stalePruneIds(Object.values(this.local), now).filter((id) => id !== trip.id);
    const before = this.local[trip.id];
    const stopReached = Boolean(before) && reachedCount(trip) !== reachedCount(before);
    this.local = { ...this.local, [trip.id]: trip };
    for (const id of prune) delete this.local[id];
    writeLocal(this.local);
    this.channel?.postMessage('changed');
    this.emit();

    if (!firebaseConfigured) return;
    if (opts.remote === false && !opts.force) return;
    // Always remember the newest state of this trip; it is sent now (status changes, stops crossed, gap elapsed)
    // or at the end of the throttle gap, and re-sent with backoff if Firestore refuses it.
    this.pending.set(trip.id, trip);
    for (const id of [...prune, ...stalePruneIds(this.remote, now)]) if (id !== trip.id) this.pendingPrune.add(id);
    const gap = opts.minRemoteGapMs ?? LIVE_WRITE_GAP_MS;
    const last = this.lastRemoteWrite.get(trip.id) ?? 0;
    if (opts.force || stopReached || now - last >= gap) await this.flush();
    else this.arm(gap - (now - last));
  }

  /** Schedule a send. An already scheduled EARLIER send is never postponed by a later ping. */
  private arm(ms: number) {
    const due = Date.now() + Math.max(0, ms);
    if (this.timer && this.timerDue <= due) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerDue = due;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, Math.max(0, ms));
  }

  /** Send everything pending in one Firestore write. Coalesces concurrent calls; schedules a retry on failure. */
  private async flush(): Promise<void> {
    if (this.flushing) {
      this.again = true;
      return;
    }
    this.flushing = true;
    try {
      do {
        this.again = false;
        if (this.timer) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        if (this.pending.size === 0) break;
        const batch = [...this.pending.values()];
        const ids = new Set(batch.map((t) => t.id));
        const prune = [...this.pendingPrune].filter((id) => !ids.has(id));
        this.pending.clear();
        this.pendingPrune.clear();
        const sentAt = Date.now();
        batch.forEach((t) => this.lastRemoteWrite.set(t.id, sentAt));
        const res = await remoteUpsertTrips(batch, prune);
        if (res.ok) {
          this.writeProblem = null;
          this.lastWriteOkAt = Date.now();
          this.retryMs = RETRY_FIRST_MS;
        } else {
          // keep the newest version of each trip (a newer put during the write wins) and try again later
          for (const t of batch) if (!this.pending.has(t.id)) this.pending.set(t.id, t);
          prune.forEach((id) => this.pendingPrune.add(id));
          this.writeProblem = res.problem;
          this.arm(this.retryMs);
          this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
        }
        this.emitStatus();
      } while (this.again);
    } finally {
      this.flushing = false;
    }
  }

  clearLocalForTests() {
    this.local = {};
    this.remote = [];
    this.pending.clear();
    this.pendingPrune.clear();
    this.lastRemoteWrite.clear();
    this.writeProblem = null;
    this.retryMs = RETRY_FIRST_MS;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      localStorage.removeItem(LS_KEY);
    } catch {
      /* ignore */
    }
    this.emit();
  }
}

let singleton: TripStore | null = null;
export function getStore(): TripStore {
  if (!singleton) singleton = new TripStore();
  return singleton;
}
