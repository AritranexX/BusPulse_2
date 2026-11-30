import { useState } from 'react';
import { BadgeCheck, ShieldCheck } from 'lucide-react';
import { registerConductor, type ConductorSession } from '../../lib/conductorAuth';
import { SEEDED_IDS } from '../../lib/allowlist';
import type { Operator } from '../../lib/types';

interface Props {
  onRegistered: (s: ConductorSession) => void | Promise<void>;
  onBack?: () => void;
  notice?: string | null;
}

/** One-time registration: Full Name + NBSTC ETM ID (state) or RTO badge (private) + 6-digit PIN. */
export default function RegisterForm({ onRegistered, onBack, notice }: Props) {
  const [kind, setKind] = useState<Operator>('NBSTC');
  const [name, setName] = useState('');
  const [govId, setGovId] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (pin !== pin2) return setError('The two PINs do not match.');
    setBusy(true);
    const r = await registerConductor({ name, govId, pin, kind });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    await onRegistered(r.value);
  };

  return (
    <form onSubmit={submit} className="card space-y-4 p-5" aria-label="Conductor registration" data-testid="register-form">
      <div>
        <h2 className="flex items-center gap-2 text-xl font-bold">
          <ShieldCheck className="h-6 w-6 text-route" aria-hidden /> Register this phone
        </h2>
        <p className="mt-1 text-sm text-ink-500">One-time setup. After this you only need your name and 6-digit PIN each shift.</p>
        {notice && <p className="mt-2 rounded-lg bg-signal-light p-2 text-xs font-medium text-signal-dark">{notice}</p>}
      </div>

      <div role="radiogroup" aria-label="Operator type" className="grid grid-cols-2 gap-1 rounded-xl bg-ink-100 p-1">
        {(['NBSTC', 'PRIVATE'] as Operator[]).map((k) => (
          <button
            type="button"
            key={k}
            role="radio"
            aria-checked={kind === k}
            onClick={() => {
              setKind(k);
              setGovId('');
            }}
            className={`rounded-lg py-2 text-sm font-semibold ${kind === k ? 'bg-white text-route-dark shadow' : 'text-ink-500'}`}
          >
            {k === 'NBSTC' ? 'State bus (NBSTC)' : 'Private syndicate'}
          </button>
        ))}
      </div>

      <div>
        <label className="label" htmlFor="reg-name">Full name</label>
        <input id="reg-name" className="field" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="As on your ID" required />
      </div>

      <div>
        <label className="label" htmlFor="reg-gov">{kind === 'NBSTC' ? 'NBSTC ETM Operator ID' : 'RTO Conductor Licence / Badge No.'}</label>
        <input
          id="reg-gov"
          className="field font-mono uppercase"
          value={govId}
          onChange={(e) => setGovId(e.target.value)}
          placeholder={kind === 'NBSTC' ? 'ETM-NB-4092' : 'WB-RTO-63-8821'}
          autoCapitalize="characters"
          required
        />
        <div className="mt-2 flex flex-wrap gap-2" aria-label="Sample IDs for testers">
          <span className="text-xs text-ink-500">Test IDs:</span>
          {SEEDED_IDS.filter((s) => s.kind === kind).map((s) => (
            <button type="button" key={s.id} className="chip bg-route-light font-mono text-route-dark hover:bg-teal-200" title={s.label} onClick={() => setGovId(s.id)}>
              <BadgeCheck className="h-3 w-3" aria-hidden /> {s.id}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-500">
          Prototype verification: government databases are not public, so IDs are checked against the depot allowlist, and any ID in the official format ({kind === 'NBSTC' ? 'ETM-NB-####' : 'WB-RTO-##-####'}) is accepted for testing.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="reg-pin">6-digit PIN</label>
          <input id="reg-pin" className="field tracking-[.4em]" type="password" inputMode="numeric" maxLength={6} pattern="\d{6}" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} autoComplete="new-password" required />
        </div>
        <div>
          <label className="label" htmlFor="reg-pin2">Repeat PIN</label>
          <input id="reg-pin2" className="field tracking-[.4em]" type="password" inputMode="numeric" maxLength={6} value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} autoComplete="new-password" required />
        </div>
      </div>

      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-medium text-red-800">{error}</p>}
      <div className="flex gap-2">
        {onBack && <button type="button" className="btn-ghost" onClick={onBack}>Back</button>}
        <button className="btn-primary flex-1" disabled={busy}>{busy ? 'Verifying…' : 'Verify & register'}</button>
      </div>
    </form>
  );
}
