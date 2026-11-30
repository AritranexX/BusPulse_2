import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, signInAnonymously, type Auth } from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  deleteField,
  serverTimestamp,
  type Firestore,
} from 'firebase/firestore';
import { DISTRICT_ID } from './routeGraph';
import { isCompleteTrip, normalizeTrip, tripToFirestore } from './firestorePayload';
import { describeSyncProblem, type SyncProblem } from './syncProblem';
import type { Trip } from './types';

/**
 * Firebase Spark plan only: Firestore + Anonymous Auth. No Cloud Functions, no Blaze features.
 * If the VITE_FIREBASE_* variables are blank the whole module is inert and the app runs in
 * local mode (see store.ts), so nothing here can break the prototype.
 */
const cfg = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

const firebaseConfigured = Boolean(cfg.apiKey && cfg.projectId && cfg.appId);

let app: FirebaseApp | null = null;
let db: Firestore | null = null;
let auth: Auth | null = null;
let dbPromise: Promise<boolean> | null = null;
let authPromise: Promise<SyncProblem | null> | null = null;
let authFailedAt = 0;
const AUTH_RETRY_MS = 8_000;

/** Firestore itself (no sign-in needed: the rules let anyone READ live trips). Never rejects. */
function firestoreReady(): Promise<boolean> {
  if (!firebaseConfigured) return Promise.resolve(false);
  if (dbPromise) return dbPromise;
  dbPromise = (async () => {
    try {
      app = initializeApp(cfg as Record<string, string>);
      try {
        db = initializeFirestore(app, {
          localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
          // Belt and braces: tripToFirestore() already strips undefined, this makes the SDK tolerate any stray one.
          ignoreUndefinedProperties: true,
        });
      } catch {
        db = initializeFirestore(app, { ignoreUndefinedProperties: true });
      }
      auth = getAuth(app);
      return true;
    } catch (e) {
      console.warn('[BusPulse] Firebase could not start', e);
      db = null;
      dbPromise = null; // allow a later retry
      return false;
    }
  })();
  return dbPromise;
}

/**
 * Anonymous sign-in, needed for WRITES (and the allow-list / binding documents). Resolves null when signed in,
 * otherwise the explained problem. A failure is retried (after a short pause) on the next call instead of being
 * remembered forever.
 */
function authReady(): Promise<SyncProblem | null> {
  if (authPromise && !(authFailedAt && Date.now() - authFailedAt > AUTH_RETRY_MS)) return authPromise;
  authFailedAt = 0;
  authPromise = (async () => {
    if (!(await firestoreReady()) || !auth) return describeSyncProblem('unavailable', 'Firebase did not start');
    try {
      if (!auth.currentUser) await signInAnonymously(auth);
      return null;
    } catch (e) {
      const err = e as { code?: string; message?: string };
      console.error(`[BusPulse] Firebase sign-in failed (${err.code}): ${err.message}`);
      authFailedAt = Date.now();
      return describeSyncProblem(err.code, err.message);
    }
  })();
  return authPromise;
}

/** Resolves true once Firestore + anonymous auth are both usable, false otherwise (never rejects). */
export async function firebaseReady(): Promise<boolean> {
  if (!(await firestoreReady())) return false;
  return (await authReady()) === null;
}

const liveRef = () => doc(db as Firestore, 'live_trips', DISTRICT_ID);

const RESUBSCRIBE_MS = 5_000;

/**
 * Subscribe to the single district document: 1 commuter search = 1 read. Reads need no sign-in. If the listener
 * dies (permission, network) the reason is reported and it is re-attached every few seconds until stopped.
 */
export function subscribeLiveTrips(cb: (trips: Trip[]) => void, onState: (online: boolean, problem?: SyncProblem) => void): () => void {
  let unsub: (() => void) | null = null;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const attach = async () => {
    if (cancelled) return;
    if (!(await firestoreReady()) || cancelled || !db) {
      onState(false, describeSyncProblem('unavailable', 'Firebase did not start'));
      timer = setTimeout(attach, RESUBSCRIBE_MS);
      return;
    }
    void authReady(); // sign in in the background so this device can also write
    unsub = onSnapshot(
      liveRef(),
      { includeMetadataChanges: true },
      (snap) => {
        const data = snap.data() as { trips?: Record<string, Trip> } | undefined;
        cb(Object.values(data?.trips ?? {}).filter(isCompleteTrip).map(normalizeTrip));
        onState(!snap.metadata.fromCache);
      },
      (err) => {
        console.error('[BusPulse] Firestore listener error:', err.code, err.message);
        onState(false, describeSyncProblem(err.code, err.message));
        unsub?.();
        unsub = null;
        if (!cancelled) timer = setTimeout(attach, RESUBSCRIBE_MS);
      },
    );
  };
  void attach();
  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
    unsub?.();
  };
}

export type RemoteWriteResult = { ok: true } | { ok: false; problem: SyncProblem };

/**
 * Write trips into the district document in ONE setDoc.
 * Payloads are converted to plain JSON-safe data first (no nested arrays, no undefined, no class instances).
 * On failure the explained reason is returned so the caller can show it and retry.
 */
export async function remoteUpsertTrips(trips: Trip[], pruneIds: string[] = []): Promise<RemoteWriteResult> {
  if (!(await firestoreReady()) || !db) return { ok: false, problem: describeSyncProblem('unavailable', 'Firebase did not start') };
  const authProblem = await authReady();
  if (authProblem) return { ok: false, problem: authProblem };
  try {
    const map: Record<string, unknown> = {};
    for (const id of pruneIds) map[id] = deleteField();
    for (const t of trips) map[t.id] = tripToFirestore(t);
    await setDoc(liveRef(), { trips: map, updatedAt: serverTimestamp() }, { merge: true });
    return { ok: true };
  } catch (e) {
    const err = e as { code?: string; message?: string };
    console.error(`[BusPulse] live_trips write failed${err.code ? ` (${err.code})` : ''}: ${err.message ?? e}`);
    return { ok: false, problem: describeSyncProblem(err.code, err.message) };
  }
}

/* ---------- gov_allowlist & device bindings ---------- */

export async function remoteGetAllowlist(id: string): Promise<{ kind?: string } | null> {
  if (!(await firebaseReady()) || !db) return null;
  try {
    const s = await getDoc(doc(db, 'gov_allowlist', id));
    return s.exists() ? (s.data() as { kind?: string }) : null;
  } catch {
    return null;
  }
}

export async function remotePutAllowlist(id: string, kind: string, source: 'seed' | 'prototype-quickadd'): Promise<void> {
  if (!(await firebaseReady()) || !db) return;
  try {
    await setDoc(doc(db, 'gov_allowlist', id), { kind, source, createdAt: serverTimestamp() });
  } catch {
    /* rules forbid overwrite: the entry already exists, which is fine */
  }
}

export async function remoteGetBinding(hash: string): Promise<{ deviceToken: string } | null> {
  if (!(await firebaseReady()) || !db) return null;
  try {
    const s = await getDoc(doc(db, 'conductor_bindings', hash));
    return s.exists() ? (s.data() as { deviceToken: string }) : null;
  } catch {
    return null;
  }
}

export async function remotePutBinding(hash: string, deviceToken: string): Promise<boolean> {
  if (!(await firebaseReady()) || !db) return false;
  try {
    await setDoc(doc(db, 'conductor_bindings', hash), { deviceToken, createdAt: serverTimestamp() });
    return true;
  } catch {
    return false;
  }
}
