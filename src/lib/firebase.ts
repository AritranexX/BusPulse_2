import type { SyncProblem } from './syncProblem';
import type { Trip } from './types';

/**
 * Thin facade so the ~400 kB Firebase SDK is only downloaded when Firebase keys are configured.
 * In local mode (no VITE_FIREBASE_* values) every function is an instant no-op.
 */
export const firebaseConfigured = Boolean(
  import.meta.env.VITE_FIREBASE_API_KEY && import.meta.env.VITE_FIREBASE_PROJECT_ID && import.meta.env.VITE_FIREBASE_APP_ID,
);

const impl = () => import('./firebaseImpl');

export async function firebaseReady(): Promise<boolean> {
  if (!firebaseConfigured) return false;
  return (await impl()).firebaseReady();
}

export function subscribeLiveTrips(cb: (trips: Trip[]) => void, onState: (online: boolean, problem?: SyncProblem) => void): () => void {
  if (!firebaseConfigured) {
    onState(false);
    return () => undefined;
  }
  let unsub: (() => void) | null = null;
  let cancelled = false;
  impl().then((m) => {
    if (cancelled) return;
    unsub = m.subscribeLiveTrips(cb, onState);
  });
  return () => {
    cancelled = true;
    unsub?.();
  };
}

export type RemoteWriteResult = { ok: true } | { ok: false; problem: SyncProblem };

export async function remoteUpsertTrips(trips: Trip[], pruneIds: string[] = []): Promise<RemoteWriteResult> {
  if (!firebaseConfigured) return { ok: false, problem: { code: 'not-configured', hint: 'Firebase keys are not set.' } };
  return (await impl()).remoteUpsertTrips(trips, pruneIds);
}
export async function remoteGetAllowlist(id: string): Promise<{ kind?: string } | null> {
  return firebaseConfigured ? (await impl()).remoteGetAllowlist(id) : null;
}
export async function remotePutAllowlist(id: string, kind: string, source: 'seed' | 'prototype-quickadd'): Promise<void> {
  if (firebaseConfigured) await (await impl()).remotePutAllowlist(id, kind, source);
}
export async function remoteGetBinding(hash: string): Promise<{ deviceToken: string } | null> {
  return firebaseConfigured ? (await impl()).remoteGetBinding(hash) : null;
}
export async function remotePutBinding(hash: string, deviceToken: string): Promise<boolean> {
  return firebaseConfigured ? (await impl()).remotePutBinding(hash, deviceToken) : false;
}

/**
 * The public Firebase web config the native trip service needs to write to Firestore on its own.
 * (These values are public by design; Firestore security is the rules file.) Null in local mode.
 */
export function firebaseWebConfig(): { apiKey: string; projectId: string } | null {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined;
  return firebaseConfigured && apiKey && projectId ? { apiKey, projectId } : null;
}
