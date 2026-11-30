import { get, set, del } from 'idb-keyval';

/**
 * On-device storage (IndexedDB via idb-keyval). Falls back to memory if IndexedDB is
 * blocked (private mode on some browsers) so the app never crashes.
 */
const mem = new Map<string, unknown>();

export async function kvGet<T>(key: string): Promise<T | undefined> {
  try {
    return await get<T>(key);
  } catch {
    return mem.get(key) as T | undefined;
  }
}

export async function kvSet<T>(key: string, value: T): Promise<void> {
  try {
    await set(key, value);
  } catch {
    mem.set(key, value); // IndexedDB blocked: keep it for this session
  }
}

export async function kvDel(key: string): Promise<void> {
  mem.delete(key);
  try {
    await del(key);
  } catch {
    /* ignore */
  }
}

export const KV = {
  conductor: 'bp.conductor.v1',
  attempts: 'bp.pin.attempts.v1',
  allowlistExtra: 'bp.allowlist.extra.v1',
  activeTrip: 'bp.conductor.activeTrip.v1',
  stopCache: 'bp.stopcache.v1',
  prefs: 'bp.prefs.v1',
} as const;
