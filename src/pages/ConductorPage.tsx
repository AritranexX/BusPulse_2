import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import RegisterForm from './conductor/RegisterForm';
import LoginForm from './conductor/LoginForm';
import TripSetup from './conductor/TripSetup';
import TripPanel from './conductor/TripPanel';
import { loadProfile, resetPhone, type ConductorProfile, type ConductorSession } from '../lib/conductorAuth';
import { kvGet, kvSet, KV } from '../lib/kv';
import { getStore } from '../lib/store';
import { seedRemoteAllowlist } from '../lib/allowlist';
import type { Trip } from '../lib/types';

type Phase = 'loading' | 'register' | 'login' | 'session';

export default function ConductorPage() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [profile, setProfile] = useState<ConductorProfile | null>(null);
  const [session, setSession] = useState<ConductorSession | null>(null);
  const [resume, setResume] = useState<Trip | null>(null);
  const [demoMode, setDemoModeState] = useState(false);
  const [simUnbound, setSimUnbound] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      void seedRemoteAllowlist();
      const [p, prefs] = await Promise.all([loadProfile(), kvGet<{ demoMode?: boolean }>(KV.prefs)]);
      setDemoModeState(Boolean(prefs?.demoMode));
      setProfile(p ?? null);
      setPhase(p ? 'login' : 'register');
    })();
  }, []);

  const setDemoMode = useCallback((v: boolean) => {
    setDemoModeState(v);
    kvGet<Record<string, unknown>>(KV.prefs).then((p) => kvSet(KV.prefs, { ...(p ?? {}), demoMode: v }));
  }, []);

  const enterSession = useCallback(async (s: ConductorSession) => {
    // Resume an unfinished trip after an app restart / re-login.
    const id = await kvGet<string>(KV.activeTrip);
    const t = id ? getStore().snapshot().find((x) => x.id === id) : undefined;
    setResume(t && (t.status === 'ACTIVE' || t.status === 'SCHEDULED') ? t : null);
    setSession(s);
    setPhase('session');
  }, []);

  if (phase === 'loading') {
    return (
      <div className="flex justify-center py-16" role="status" aria-label="Loading">
        <Loader2 className="h-8 w-8 animate-spin text-route" />
      </div>
    );
  }

  if (phase === 'register') {
    return (
      <RegisterForm
        onRegistered={async (s) => {
          setProfile(await loadProfile().then((p) => p ?? null));
          await enterSession(s);
        }}
        onBack={profile ? () => setPhase('login') : undefined}
        notice={notice}
      />
    );
  }

  if (phase === 'login') {
    return (
      <LoginForm
        defaultName={profile?.name ?? ''}
        simUnbound={simUnbound}
        onSimUnbound={setSimUnbound}
        onLoggedIn={enterSession}
        onRegisterOther={async () => {
          await resetPhone();
          setProfile(null);
          setNotice('Phone reset. Register the conductor who will use this phone.');
          setPhase('register');
        }}
      />
    );
  }

  return (
    <SessionView
      session={session as ConductorSession}
      resume={resume}
      demoMode={demoMode}
      onDemoMode={setDemoMode}
      onLogout={() => {
        setSession(null);
        setPhase('login');
      }}
    />
  );
}

function SessionView({
  session,
  resume,
  demoMode,
  onDemoMode,
  onLogout,
}: {
  session: ConductorSession;
  resume: Trip | null;
  demoMode: boolean;
  onDemoMode: (v: boolean) => void;
  onLogout: () => void;
}) {
  const [trip, setTrip] = useState<Trip | null>(resume);
  return trip ? (
    <TripPanel
      key={trip.id}
      initial={trip}
      session={session}
      demoMode={demoMode}
      onDemoMode={onDemoMode}
      onDone={() => setTrip(null)}
      onLogout={onLogout}
    />
  ) : (
    <TripSetup session={session} demoMode={demoMode} onDemoMode={onDemoMode} onCreated={setTrip} onLogout={onLogout} />
  );
}
