import { useEffect, useState } from 'react';
import { Download, Smartphone } from 'lucide-react';
import { isNativeApp } from '../lib/tracker';

export const APK_PATH = '/downloads/buspulse-coochbehar.apk';

/**
 * Prominent direct APK download. Hidden inside the native Android app.
 * A HEAD probe tells us if the file is really deployed (a missing file would otherwise be
 * answered by the SPA shell with HTML), so we never hand the user a broken download silently.
 */
export default function ApkDownload() {
  const [state, setState] = useState<'unknown' | 'present' | 'missing'>('unknown');
  useEffect(() => {
    if (isNativeApp()) return;
    let cancelled = false;
    fetch(APK_PATH, { method: 'HEAD', cache: 'no-store' })
      .then((r) => {
        if (cancelled) return;
        const type = r.headers.get('content-type') ?? '';
        setState(r.ok && !type.includes('text/html') ? 'present' : 'missing');
      })
      .catch(() => !cancelled && setState('unknown'));
    return () => {
      cancelled = true;
    };
  }, []);

  if (isNativeApp()) return null;
  return (
    <div className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between" data-testid="apk-block">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-route text-white">
          <Smartphone className="h-6 w-6" aria-hidden />
        </span>
        <div>
          <p className="font-semibold leading-tight">BusPulse for Android</p>
          <p className="text-xs text-ink-500">Conductors: needed for GPS that keeps running with the screen locked.</p>
        </div>
      </div>
      <a className="btn-signal" href={APK_PATH} download="buspulse-coochbehar.apk" data-testid="apk-download">
        <Download className="h-5 w-5" aria-hidden /> Download Android App (.apk)
      </a>
      {state === 'missing' && (
        <p className="text-xs text-red-700 sm:basis-full" role="status">
          The APK file is not on this server yet. Build it with the included script and redeploy (see README).
        </p>
      )}
    </div>
  );
}
