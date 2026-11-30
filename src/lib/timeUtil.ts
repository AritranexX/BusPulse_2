import type { Trip } from './types';

export const MIN = 60_000;

/** "07:30" -> epoch ms today. A time more than 3 h in the past is read as tomorrow. */
export function resolveStartTime(hhmm: string, now: number): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  const d = new Date(now);
  d.setHours(h, mi, 0, 0);
  let t = d.getTime();
  if (t < now - 3 * 60 * MIN) t += 24 * 60 * MIN;
  return t;
}

export function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }).toUpperCase();
}

export function buildBanner(plate: string, standName: string, startTime: number): string {
  return `${plate} · Starting from ${standName} at ${formatClock(startTime)}`;
}

export function tripLabel(t: Pick<Trip, 'plate' | 'operator'>): string {
  return `${t.plate} (${t.operator === 'NBSTC' ? 'NBSTC' : 'Private'})`;
}

const PLATE_RE = /^[A-Z]{2}\s?-?\d{1,2}\s?-?[A-Z]{0,3}\s?-?\d{3,4}$/;
export function normalizePlate(p: string): string {
  return p.toUpperCase().replace(/\s+/g, ' ').trim();
}
/** West Bengal style plates, e.g. WB 63 A 1234 / WB-63-1234 / WB 65B 4821. */
export function isValidPlate(p: string): boolean {
  return PLATE_RE.test(normalizePlate(p).replace(/(\d)([A-Z])/g, '$1 $2'));
}
