import { useEffect, useState } from 'react';
import { getStore } from '../lib/store';
import type { SyncStatus } from '../lib/syncProblem';
import type { Trip } from '../lib/types';

export function useTrips() {
  const store = getStore();
  const [trips, setTrips] = useState<Trip[]>(() => store.snapshot());
  const [remoteOnline, setRemoteOnline] = useState(store.remoteOnline);
  useEffect(() => store.subscribe(setTrips), [store]);
  useEffect(() => store.onRemoteState(setRemoteOnline), [store]);
  return { trips, remoteOnline, store };
}

export function useSyncStatus(): SyncStatus {
  const store = getStore();
  const [status, setStatus] = useState<SyncStatus>(() => store.syncStatus());
  useEffect(() => store.onSyncStatus(setStatus), [store]);
  return status;
}

export function useNow(intervalMs = 5000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
