import { lookupGovId, normalizeGovId } from './allowlist';
import { remoteGetBinding, remotePutBinding } from './firebase';
import { kvDel, kvGet, kvSet, KV } from './kv';
import { randomToken, sha256Hex } from './sha256';
import type { Operator } from './types';

export interface ConductorProfile {
  name: string;
  govId: string;
  kind: Operator;
  deviceToken: string;
  /** SHA-256(name + govId + pin), also the Firestore binding document id. */
  bindHash: string;
  createdAt: number;
}

export interface ConductorSession {
  name: string;
  govId: string;
  kind: Operator;
}

export type AuthResult<T> =
  | { ok: true; value: T; note?: string }
  | { ok: false; code: string; message: string };

export const MAX_ATTEMPTS = 5;
export const LOCKOUT_MS = 5 * 60_000;

export const normalizeName = (n: string) => n.trim().replace(/\s+/g, ' ');

export async function bindingHash(name: string, govId: string, pin: string): Promise<string> {
  return sha256Hex(`${normalizeName(name).toLowerCase()}|${normalizeGovId(govId)}|${pin}`);
}

export const loadProfile = () => kvGet<ConductorProfile>(KV.conductor);

export async function registerConductor(input: {
  name: string;
  govId: string;
  pin: string;
  kind: Operator;
}): Promise<AuthResult<ConductorSession>> {
  const name = normalizeName(input.name);
  if (name.length < 3) return { ok: false, code: 'NAME', message: 'Enter your full name (at least 3 letters).' };
  if (!/^\d{6}$/.test(input.pin)) return { ok: false, code: 'PIN', message: 'PIN must be exactly 6 digits.' };

  const gov = await lookupGovId(input.govId, input.kind);
  if (!gov.valid) return { ok: false, code: 'GOV_ID', message: gov.message ?? 'ID not recognised.' };

  const bindHash = await bindingHash(name, gov.id, input.pin);
  const existing = await remoteGetBinding(bindHash);
  if (existing) {
    return {
      ok: false,
      code: 'ALREADY_BOUND',
      message: 'This ID + PIN is already bound to another phone. Ask your depot to reset it, or choose a different PIN.',
    };
  }
  const profile: ConductorProfile = {
    name,
    govId: gov.id,
    kind: gov.kind as Operator,
    deviceToken: randomToken(16),
    bindHash,
    createdAt: Date.now(),
  };
  await kvSet(KV.conductor, profile);
  await kvDel(KV.attempts);
  void remotePutBinding(bindHash, profile.deviceToken);
  return {
    ok: true,
    value: { name, govId: gov.id, kind: profile.kind },
    note: gov.via === 'pattern' ? 'Format-valid ID enrolled via the prototype quick-add validator.' : undefined,
  };
}

interface Attempts {
  count: number;
  lockedUntil: number;
}

export async function loginConductor(input: {
  name: string;
  pin: string;
  /** Judge toggle: behave as a phone that has never been registered. */
  simulateUnbound?: boolean;
  now?: number;
}): Promise<AuthResult<ConductorSession>> {
  const now = input.now ?? Date.now();
  const profile = input.simulateUnbound ? undefined : await loadProfile();
  if (!profile) {
    return {
      ok: false,
      code: 'UNBOUND_DEVICE',
      message:
        'Login rejected: this phone has no verified conductor ID. Name + PIN alone are never enough. Register on your own phone first.',
    };
  }
  const att = (await kvGet<Attempts>(KV.attempts)) ?? { count: 0, lockedUntil: 0 };
  if (att.lockedUntil > now) {
    const mins = Math.ceil((att.lockedUntil - now) / 60000);
    return { ok: false, code: 'LOCKED', message: `Too many wrong PINs. Try again in ${mins} min.` };
  }
  const hash = await bindingHash(input.name, profile.govId, input.pin);
  if (hash !== profile.bindHash) {
    const count = att.count + 1;
    const lockedUntil = count >= MAX_ATTEMPTS ? now + LOCKOUT_MS : 0;
    await kvSet<Attempts>(KV.attempts, { count: lockedUntil ? 0 : count, lockedUntil });
    return {
      ok: false,
      code: 'BAD_CREDENTIALS',
      message: lockedUntil
        ? 'Too many wrong PINs. Locked for 5 minutes.'
        : `Name or PIN is wrong. ${MAX_ATTEMPTS - count} attempt(s) left.`,
    };
  }
  const remote = await remoteGetBinding(profile.bindHash);
  if (remote && remote.deviceToken !== profile.deviceToken) {
    return { ok: false, code: 'DEVICE_MISMATCH', message: 'This ID is bound to a different phone.' };
  }
  await kvDel(KV.attempts);
  return { ok: true, value: { name: profile.name, govId: profile.govId, kind: profile.kind } };
}

export async function resetPhone(): Promise<void> {
  await kvDel(KV.conductor);
  await kvDel(KV.attempts);
  await kvDel(KV.activeTrip);
}
