import { useState } from 'react';
import { KeyRound, Smartphone } from 'lucide-react';
import { loginConductor, type ConductorSession } from '../../lib/conductorAuth';

interface Props {
  defaultName: string;
  simUnbound: boolean;
  onSimUnbound: (v: boolean) => void;
  onLoggedIn: (s: ConductorSession) => void | Promise<void>;
  onRegisterOther: () => void;
}

/** Daily shift login: Name + 6-digit PIN. The gov ID never leaves the registered phone. */
export default function LoginForm({ defaultName, simUnbound, onSimUnbound, onLoggedIn, onRegisterOther }: Props) {
  const [name, setName] = useState(defaultName);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const r = await loginConductor({ name, pin, simulateUnbound: simUnbound });
    setBusy(false);
    if (!r.ok) {
      setPin('');
      return setError({ code: r.code, message: r.message });
    }
    await onLoggedIn(r.value);
  };

  return (
    <form onSubmit={submit} className="card space-y-4 p-5" aria-label="Conductor login" data-testid="login-form">
      <div>
        <h2 className="flex items-center gap-2 text-xl font-bold">
          <KeyRound className="h-6 w-6 text-route" aria-hidden /> Shift login
        </h2>
        <p className="mt-1 text-sm text-ink-500">Name and 6-digit PIN. Your verified ID is already saved on this phone.</p>
      </div>
      <div>
        <label className="label" htmlFor="login-name">Full name</label>
        <input id="login-name" className="field" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
      </div>
      <div>
        <label className="label" htmlFor="login-pin">PIN</label>
        <input id="login-pin" className="field tracking-[.5em]" type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} autoComplete="current-password" required />
      </div>

      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-dashed border-signal-dark bg-signal-light p-3">
        <input type="checkbox" className="mt-1 h-5 w-5 accent-amber-600" checked={simUnbound} onChange={(e) => onSimUnbound(e.target.checked)} data-testid="sim-unbound" />
        <span className="text-sm">
          <span className="flex items-center gap-1 font-semibold text-signal-dark"><Smartphone className="h-4 w-4" aria-hidden /> Simulate New / Unbound Phone</span>
          <span className="text-xs text-ink-700">Judge toggle: pretends this is someone else’s phone using a leaked name + PIN. Login must be rejected.</span>
        </span>
      </label>

      {error && (
        <p role="alert" data-testid="login-error" data-code={error.code} className="rounded-xl bg-red-50 p-3 text-sm font-medium text-red-800">
          {error.message}
        </p>
      )}
      <button className="btn-primary w-full" disabled={busy}>{busy ? 'Checking…' : 'Start shift'}</button>
      <button type="button" className="w-full text-center text-xs font-semibold text-route-dark underline" onClick={onRegisterOther}>
        New conductor on this phone? Register again
      </button>
    </form>
  );
}
