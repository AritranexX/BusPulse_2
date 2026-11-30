import { describe, expect, it } from 'vitest';
import { haversineKm, pointAtKm, projectOnPolyline, cumulativeKm } from './geo';
import { KalmanETA, rawEtaMinutes } from './kalman';
import { findStopNear, getStop, levenshtein, searchLocalStops, STOPS, toTripStops } from './routeGraph';
import { sha256Hex, sha256Js } from './sha256';
import { isValidPlate, resolveStartTime, buildBanner } from './timeUtil';


describe('geo', () => {
  it('haversine Cooch Behar -> Dinhata is ~20 km straight line', () => {
    const d = haversineKm(getStop('cbe')!, getStop('dinhata')!);
    expect(d).toBeGreaterThan(19);
    expect(d).toBeLessThan(23);
  });
  it('projects points onto a polyline monotonically', () => {
    const pts = [getStop('cbe')!, { lat: 26.23, lon: 89.45 }, getStop('dinhata')!];
    const total = cumulativeKm(pts).at(-1)!;
    const mid = pointAtKm(pts, total / 2);
    const pr = projectOnPolyline(pts, mid);
    expect(pr.alongKm).toBeCloseTo(total / 2, 2);
    expect(pr.offM).toBeLessThan(2);
    const a = projectOnPolyline(pts, pointAtKm(pts, 3)).alongKm;
    const b = projectOnPolyline(pts, pointAtKm(pts, 9)).alongKm;
    expect(b).toBeGreaterThan(a);
  });
  it('clamps before start and after end', () => {
    const pts = [getStop('cbe')!, getStop('dinhata')!];
    expect(projectOnPolyline(pts, { lat: 26.5, lon: 89.45 }).alongKm).toBe(0);
    const total = cumulativeKm(pts).at(-1)!;
    expect(projectOnPolyline(pts, { lat: 26.0, lon: 89.47 }).alongKm).toBeCloseTo(total, 1);
  });
});

describe('kalman ETA', () => {
  it('raw ETA uses a speed floor', () => {
    expect(rawEtaMinutes(12, 0)).toBeCloseTo(60, 5);
    expect(rawEtaMinutes(0, 40)).toBe(0);
  });
  it('smooths a noisy raw ETA and counts down with time', () => {
    const k = new KalmanETA();
    const t0 = 1_000_000;
    expect(k.update(20, t0)).toBe(20);
    // one minute later the raw reading spikes to 40 (speed dropped); filter must not jump fully
    const v = k.update(40, t0 + 60_000);
    expect(v).toBeGreaterThan(19);
    expect(v).toBeLessThan(40);
    // idempotent on same timestamp
    expect(k.update(5, t0 + 60_000)).toBe(v);
  });
  it('converges to a steady measurement', () => {
    const k = new KalmanETA();
    let ts = 0;
    let v = 0;
    for (let i = 0; i < 40; i++) {
      ts += 10_000;
      v = k.update(Math.max(0, 30 - (i * 10) / 60), ts);
    }
    expect(Math.abs(v - (30 - (39 * 10) / 60))).toBeLessThan(2);
  });
});

describe('stop list', () => {
  it('ids are unique and only major, verifiable stands are hand-listed', () => {
    expect(new Set(STOPS.map((x) => x.id)).size).toBe(STOPS.length);
    expect(STOPS.map((x) => x.id)).not.toContain('pundibari');
  });
  it('builds cumulative road km for the offline endpoints-only fallback', () => {
    const ts = toTripStops([getStop('cbe')!, getStop('dinhata')!]);
    expect(ts[0].km).toBe(0);
    expect(ts[1].km).toBeGreaterThan(20);
  });
  it('finds stops within 500 m and not beyond', () => {
    const cbe = getStop('cbe')!;
    expect(findStopNear({ lat: cbe.lat + 0.003, lon: cbe.lon })?.id).toBe('cbe');
    expect(findStopNear({ lat: cbe.lat + 0.008, lon: cbe.lon })).toBeNull();
  });
  it('typo-tolerant local search', () => {
    expect(searchLocalStops('Cooch Bihar')[0].id).toBe('cbe');
    expect(searchLocalStops('Dinhta')[0].id).toBe('dinhata');
    expect(searchLocalStops('mathabanga')[0].id).toBe('mathabhanga');
    expect(searchLocalStops('Tufangunj')[0].id).toBe('tufanganj');
    expect(searchLocalStops('কোচবিহার')[0].id).toBe('cbe');
    expect(searchLocalStops('zzzzqq')).toHaveLength(0);
    expect(levenshtein('kitten', 'sitting')).toBe(3);
  });
});

describe('sha256', () => {
  it('matches the known vector for "abc" (WebCrypto and pure-JS)', async () => {
    const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(await sha256Hex('abc')).toBe(expected);
    expect(sha256Js(new TextEncoder().encode('abc'))).toBe(expected);
  });
  it('pure-JS handles multi-block input', () => {
    const s = 'a'.repeat(1000);
    return sha256Hex(s).then((h) => expect(sha256Js(new TextEncoder().encode(s))).toBe(h));
  });
});

describe('time utils', () => {
  it('resolves HH:MM today, rolling to tomorrow when long past', () => {
    const now = new Date('2026-11-15T10:00:00').getTime();
    expect(new Date(resolveStartTime('10:30', now)!).getDate()).toBe(15);
    expect(new Date(resolveStartTime('05:00', now)!).getDate()).toBe(16);
    expect(resolveStartTime('25:00', now)).toBeNull();
    expect(resolveStartTime('abc', now)).toBeNull();
  });
  it('banner has the required shape', () => {
    const t = new Date('2026-11-15T07:30:00').getTime();
    expect(buildBanner('WB 63 A 1234', 'Cooch Behar Bus Stand', t)).toMatch(/^WB 63 A 1234 · Starting from Cooch Behar Bus Stand at 0?7:30 AM$/);
  });
  it('validates West Bengal plates', () => {
    for (const ok of ['WB 63 A 1234', 'wb-63-1234', 'WB 65B 4821', 'WB63A1234']) expect(isValidPlate(ok)).toBe(true);
    for (const bad of ['', '1234', 'WB', 'HELLO']) expect(isValidPlate(bad)).toBe(false);
  });
});
