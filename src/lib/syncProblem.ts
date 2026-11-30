/**
 * Turns a Firebase / Firestore error into a sentence a person can act on. Pure, so it is unit-tested.
 * The codes are the ones the Firebase SDK reports ("permission-denied", "auth/operation-not-allowed", ...).
 */
export interface SyncProblem {
  code: string;
  hint: string;
}

export function describeSyncProblem(code: string | undefined, message?: string): SyncProblem {
  const c = code ?? 'unknown';
  const m = message ?? '';
  const hint = (() => {
    if (c === 'auth/operation-not-allowed' || c === 'auth/admin-restricted-operation')
      return 'Anonymous sign-in is switched off. In the Firebase console open Authentication → Sign-in method → Anonymous and enable it.';
    if (c === 'auth/invalid-api-key' || c === 'auth/api-key-not-valid' || /api-key-not-valid|API key not valid/i.test(m))
      return 'The Firebase API key is not valid. Check VITE_FIREBASE_API_KEY in .env, then rebuild.';
    if (c === 'auth/network-request-failed' || c === 'unavailable' || c === 'deadline-exceeded')
      return 'Cannot reach Firebase right now (no internet?). The latest bus position is kept and sent automatically as soon as the connection is back.';
    if (c === 'permission-denied' || c === 'unauthenticated')
      return 'Firestore refused the request. In the Firebase console open Firestore Database → Rules, publish the firestore.rules file from this project, and make sure Anonymous sign-in is enabled.';
    if (c === 'not-found' || /database .* does not exist|NOT_FOUND/i.test(m))
      return 'The Firestore database has not been created yet. In the Firebase console open Firestore Database → Create database.';
    if (c === 'resource-exhausted')
      return 'The free Firestore quota for today is used up. Live updates resume when the quota resets, or after moving to a paid plan.';
    if (c === 'invalid-argument' || c === 'failed-precondition')
      return `Firestore rejected the data as invalid${m ? `: ${m.slice(0, 140)}` : ''}.`;
    return `Sync failed (${c})${m ? `: ${m.slice(0, 140)}` : ''}. It will retry automatically.`;
  })();
  return { code: c, hint };
}

export type SyncState = 'local' | 'connecting' | 'live' | 'error';

export interface SyncStatus {
  state: SyncState;
  problem: SyncProblem | null;
  /** Epoch ms of the last write Firestore accepted from this device. */
  lastWriteOkAt: number | null;
  /** Trips waiting to be (re)sent. */
  pending: number;
}
