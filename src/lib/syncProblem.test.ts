import { describe, expect, it } from 'vitest';
import { describeSyncProblem } from './syncProblem';

describe('describeSyncProblem: every common Firebase failure becomes a fix', () => {
  const cases: Array<[string, RegExp]> = [
    ['auth/operation-not-allowed', /Authentication → Sign-in method → Anonymous/],
    ['auth/admin-restricted-operation', /Anonymous/],
    ['auth/invalid-api-key', /VITE_FIREBASE_API_KEY/],
    ['auth/network-request-failed', /connection is back/],
    ['unavailable', /connection is back/],
    ['permission-denied', /firestore\.rules.*Anonymous/],
    ['unauthenticated', /firestore\.rules/],
    ['not-found', /Create database/],
    ['resource-exhausted', /quota/],
    ['invalid-argument', /invalid/],
  ];
  it.each(cases)('%s', (code, re) => {
    const p = describeSyncProblem(code, 'detail');
    expect(p.code).toBe(code);
    expect(p.hint).toMatch(re);
  });
  it('unknown codes keep the code and message and promise a retry', () => {
    expect(describeSyncProblem('weird', 'boom').hint).toMatch(/weird.*boom.*retry/);
    expect(describeSyncProblem(undefined).code).toBe('unknown');
  });
});
