import { remoteGetAllowlist, remotePutAllowlist } from './firebase';
import { kvGet, kvSet, KV } from './kv';
import type { Operator } from './types';

/**
 * Prototype Verification Layer.
 *
 * Real NBSTC ETM-operator and West Bengal RTO conductor-licence databases are NOT exposed by
 * any public API, so nothing here calls a government endpoint. Instead:
 *   1. a pre-seeded Depot & Syndicate Allowlist (Firestore `gov_allowlist` + local fallback)
 *   2. a Depot Starter Quick-Add / Pattern Validator: any ID in the official format is accepted
 *      and added to the allowlist, so any tester can run the complete flow immediately.
 * In production, replace `lookupGovId` with a call to the depot's own verification service.
 */

export const ETM_PATTERN = /^ETM-NB-\d{4}$/;
export const RTO_PATTERN = /^WB-RTO-\d{2}-\d{4}$/;

export const SEEDED_IDS: Array<{ id: string; kind: Operator; label: string }> = [
  { id: 'ETM-NB-4092', kind: 'NBSTC', label: 'NBSTC · Cooch Behar Depot' },
  { id: 'ETM-NB-5120', kind: 'NBSTC', label: 'NBSTC · Dinhata Sub-depot' },
  { id: 'ETM-NB-3307', kind: 'NBSTC', label: 'NBSTC · Mathabhanga Sub-depot' },
  { id: 'WB-RTO-63-8821', kind: 'PRIVATE', label: 'Private · Cooch Behar Syndicate' },
  { id: 'WB-RTO-63-1022', kind: 'PRIVATE', label: 'Private · Tufanganj Syndicate' },
  { id: 'WB-RTO-63-4455', kind: 'PRIVATE', label: 'Private · Alipurduar Syndicate' },
];

export function normalizeGovId(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');
}

export function kindOfGovId(id: string): Operator | null {
  if (ETM_PATTERN.test(id)) return 'NBSTC';
  if (RTO_PATTERN.test(id)) return 'PRIVATE';
  return null;
}

export interface GovCheck {
  valid: boolean;
  id: string;
  kind: Operator | null;
  via: 'allowlist' | 'pattern' | 'none';
  message?: string;
}

export async function lookupGovId(raw: string, expected: Operator): Promise<GovCheck> {
  const id = normalizeGovId(raw);
  const kind = kindOfGovId(id);
  if (!kind) {
    return {
      valid: false,
      id,
      kind: null,
      via: 'none',
      message:
        expected === 'NBSTC'
          ? 'NBSTC ETM ID looks like ETM-NB-1234 (four digits).'
          : 'RTO badge looks like WB-RTO-63-1234.',
    };
  }
  if (kind !== expected) {
    return {
      valid: false,
      id,
      kind,
      via: 'none',
      message:
        expected === 'NBSTC'
          ? 'That is an RTO badge, not an NBSTC ETM ID. Switch to Private syndicate.'
          : 'That is an NBSTC ETM ID, not an RTO badge. Switch to NBSTC.',
    };
  }
  if (SEEDED_IDS.some((s) => s.id === id)) return { valid: true, id, kind, via: 'allowlist' };
  const extra = (await kvGet<string[]>(KV.allowlistExtra)) ?? [];
  if (extra.includes(id)) return { valid: true, id, kind, via: 'allowlist' };
  if (await remoteGetAllowlist(id)) return { valid: true, id, kind, via: 'allowlist' };

  // Pattern validator + quick-add: format-valid IDs are enrolled so the flow is testable end to end.
  await kvSet(KV.allowlistExtra, [...extra, id]);
  void remotePutAllowlist(id, kind, 'prototype-quickadd');
  return { valid: true, id, kind, via: 'pattern' };
}

/** Idempotently pre-seed Firestore `gov_allowlist` (rules permit create-only). */
export async function seedRemoteAllowlist(): Promise<void> {
  for (const s of SEEDED_IDS) await remotePutAllowlist(s.id, s.kind, 'seed');
}
