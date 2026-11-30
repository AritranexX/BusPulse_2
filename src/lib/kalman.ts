/**
 * 1D Kalman filter for ETA smoothing (minutes).
 *
 * State x = ETA in minutes. Between measurements the ETA falls by the elapsed
 * time (predict), then the raw ETA computed from distance/speed corrects it (update).
 * Large jumps in raw speed therefore move the displayed ETA only gradually.
 */
export class KalmanETA {
  private x: number | null = null;
  private p = 1;
  private lastTs: number | null = null;

  constructor(
    /** Process noise per minute: how fast we believe the true ETA can drift. */
    private readonly q = 0.35,
    /** Measurement noise: how noisy the raw distance/speed ETA is. */
    private readonly r = 9,
  ) {}

  /** Feed a raw ETA (minutes) observed at `ts` (epoch ms); returns the smoothed ETA. */
  update(rawMinutes: number, ts: number): number {
    if (this.x === null || this.lastTs === null) {
      this.x = rawMinutes;
      this.p = this.r;
      this.lastTs = ts;
      return this.x;
    }
    // Same fix seen twice (e.g. a re-render): idempotent.
    if (ts <= this.lastTs) return this.x;
    const dtMin = (ts - this.lastTs) / 60000;
    // predict
    this.x = Math.max(0, this.x - dtMin);
    this.p = this.p + this.q * Math.max(dtMin, 0.05);
    // update
    const k = this.p / (this.p + this.r);
    this.x = this.x + k * (rawMinutes - this.x);
    this.p = (1 - k) * this.p;
    this.lastTs = ts;
    return this.x;
  }

  get value(): number | null {
    return this.x;
  }
}

/** Speed floor so a bus stopped at a signal does not produce an infinite ETA. */
export const MIN_ETA_SPEED_KMH = 12;
export const MAX_ETA_SPEED_KMH = 70;

export function rawEtaMinutes(remainingKm: number, speedKmh: number): number {
  if (remainingKm <= 0) return 0;
  const v = Math.min(MAX_ETA_SPEED_KMH, Math.max(MIN_ETA_SPEED_KMH, speedKmh));
  return (remainingKm / v) * 60;
}

/** Keeps one filter per (trip, stop) pair across live snapshots. */
export class EtaBank {
  private filters = new Map<string, KalmanETA>();
  eta(tripId: string, stopId: string, remainingKm: number, speedKmh: number, ts: number): number {
    const key = `${tripId}:${stopId}`;
    let f = this.filters.get(key);
    if (!f) {
      f = new KalmanETA();
      this.filters.set(key, f);
    }
    return f.update(rawEtaMinutes(remainingKm, speedKmh), ts);
  }
  prune(liveTripIds: Set<string>) {
    for (const k of this.filters.keys()) if (!liveTripIds.has(k.split(':')[0])) this.filters.delete(k);
  }
}
