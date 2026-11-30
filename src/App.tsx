import { useEffect, useState } from 'react';
import { AlertTriangle, Bus, Cloud, CloudOff, HardDrive, UserRound, Users } from 'lucide-react';
import CommuterPage from './pages/CommuterPage';
import ConductorPage from './pages/ConductorPage';
import PermissionOnboarding from './components/PermissionOnboarding';
import { useSyncStatus } from './hooks/useTrips';
import { firebaseConfigured } from './lib/firebase';

type Tab = 'commuter' | 'conductor';

function ConnectionPill() {
  const sync = useSyncStatus();
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  const mode = !firebaseConfigured ? 'local' : sync.state === 'error' && online ? 'error' : !online ? 'offline' : sync.state === 'live' ? 'live' : 'cache';
  const meta = {
    live: { icon: Cloud, text: 'Live sync', cls: 'bg-emerald-100 text-emerald-800' },
    cache: { icon: CloudOff, text: 'Connecting…', cls: 'bg-amber-100 text-amber-800' },
    offline: { icon: CloudOff, text: 'Offline · cached', cls: 'bg-amber-100 text-amber-800' },
    error: { icon: AlertTriangle, text: 'Sync problem', cls: 'bg-red-100 text-red-800' },
    local: { icon: HardDrive, text: 'Local mode', cls: 'bg-ink-100 text-ink-700' },
  }[mode];
  const Icon = meta.icon;
  return (
    <span className={`chip ${meta.cls}`} data-testid="sync-pill" title={mode === 'local' ? 'No Firebase keys configured: data syncs between tabs on this device only.' : mode === 'error' ? sync.problem?.hint : undefined}>
      <Icon className="h-3.5 w-3.5" aria-hidden /> {meta.text}
    </span>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>('commuter');
  return (
    <div className="mx-auto min-h-screen max-w-xl px-4 pb-10">
      <PermissionOnboarding />
      <header className="sticky top-0 z-20 -mx-4 mb-4 border-b border-ink-100 bg-cream/95 px-4 pb-3 pt-4 backdrop-blur">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-route text-white shadow-md">
              <Bus className="h-6 w-6" aria-hidden />
            </span>
            <div>
              <h1 className="text-xl font-bold leading-none tracking-tight">BusPulse</h1>
              <p className="text-xs font-medium text-ink-500">Cooch Behar · কোচবিহার</p>
            </div>
          </div>
          <ConnectionPill />
        </div>
        <nav className="mt-3 grid grid-cols-2 gap-1 rounded-xl bg-ink-100 p-1" aria-label="Portal">
          {(
            [
              ['commuter', 'Commuter', Users],
              ['conductor', 'Conductor', UserRound],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              aria-current={tab === id ? 'page' : undefined}
              data-testid={`tab-${id}`}
              className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-semibold transition ${tab === id ? 'bg-white text-route-dark shadow' : 'text-ink-500'}`}
            >
              <Icon className="h-4 w-4" aria-hidden /> {label}
            </button>
          ))}
        </nav>
      </header>
      <main>{tab === 'commuter' ? <CommuterPage /> : <ConductorPage />}</main>
      <footer className="mt-8 text-center text-xs text-ink-500">
        Prototype · NBSTC &amp; private syndicate buses · Free-tier stack (₹0)
      </footer>
    </div>
  );
}
