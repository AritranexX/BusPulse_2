import { AlertTriangle, CheckCircle2, HardDrive, Loader2 } from 'lucide-react';
import { useSyncStatus } from '../hooks/useTrips';

const hhmmss = (t: number) => new Date(t).toLocaleTimeString('en-IN', { hour12: false });

/**
 * Says plainly whether this bus is reaching Firestore (and therefore the commuters' phones), and if not, why and what
 * to fix. Retries run in the background; this only explains.
 */
export default function SyncNotice() {
  const st = useSyncStatus();
  if (st.state === 'local')
    return (
      <p role="status" data-testid="sync-notice" data-state="local" className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs font-medium text-amber-900">
        <HardDrive className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>Firebase keys are not set in this build, so this bus is visible on THIS device only. Fill the VITE_FIREBASE_* values in .env and rebuild to show it to commuters on other phones.</span>
      </p>
    );
  if (st.state === 'error' && st.problem)
    return (
      <p role="alert" data-testid="sync-notice" data-state="error" className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-xs font-medium text-red-900">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>
          Live sync is not reaching commuters. {st.problem.hint}
          {st.pending > 0 && ' Retrying automatically.'}
        </span>
      </p>
    );
  if (st.state === 'live')
    return (
      <p role="status" data-testid="sync-notice" data-state="live" className="flex items-center gap-2 text-xs font-medium text-emerald-800">
        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
        {st.lastWriteOkAt ? `Live sync working · last update sent ${hhmmss(st.lastWriteOkAt)}` : 'Live sync connected'}
      </p>
    );
  return (
    <p role="status" data-testid="sync-notice" data-state="connecting" className="flex items-center gap-2 text-xs font-medium text-ink-500">
      <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden /> Connecting to live sync…
    </p>
  );
}
