export type Operator = 'NBSTC' | 'PRIVATE';
export type OperatorFilter = 'ALL' | Operator;
export type TripStatus = 'SCHEDULED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
export type Crowd = 'SEATS' | 'STANDING' | 'PACKED';

export interface LatLng {
  lat: number;
  lon: number;
}

/** A stop in the static Cooch Behar stop graph (routes.json). */
export interface Stop extends LatLng {
  id: string;
  name: string;
  bn: string;
  aliases?: string[];
}

/**
 * A stop as it appears on one trip: ordered, with `km` = road distance from the start at which the road ENTERS this
 * place (village / town / locality). The first stop is the start (km 0), the last is the destination (km = total).
 */
export type StopStatus = 'upcoming' | 'reached';

export interface TripStop extends LatLng {
  id: string;
  name: string;
  bn: string;
  km: number;
  /** 'reached' once the bus's progress along the road has crossed into this place (progress >= km). */
  status?: StopStatus;
  /** Road km from the previous stop to this one (0 for the first stop). */
  stepKm?: number;
  /** How big the place is, from the hubs near it (see stopScore.ts). Absent on older trips. */
  scaleScore?: number;
  /**
   * 'major' = origin, destination, the conductor's middle stop and the regional hubs; 'minor' = every other place.
   * Absent (older trips) is treated as major, so those trips show every stop as before.
   */
  tier?: StopTier;
}
export type StopTier = 'major' | 'minor';

export interface Trip {
  id: string;
  plate: string;
  operator: Operator;
  status: TripStatus;
  startStopId: string;
  endStopId: string;
  /** Scheduled departure, epoch ms. */
  startTime: number;
  /** Published banner: "[Plate] · Starting from [Stand] at [Time]". */
  banner: string;
  stops: TripStop[];
  /**
   * Road path (start -> end) used for accurate 1D progress, as ONE Google encoded-polyline string (precision 5).
   * Never an array of coordinate pairs: Firestore rejects nested arrays.
   */
  route?: string;
  /** Road km travelled from the start stand along `stops`. */
  currentKm: number;
  speedKmh: number;
  lat: number | null;
  lon: number | null;
  crowd: Crowd;
  /** Epoch ms of the last GPS fix that showed real movement. null = never moved. */
  lastMoveAt: number | null;
  /** Epoch ms of the last accepted GPS fix. */
  lastFixAt: number | null;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  /** True when the trip is driven by the indoor GPS simulator (not a real bus position). */
  demo?: boolean;
}

export interface GpsFix extends LatLng {
  accuracy: number;
  /** km/h if the device reported Doppler speed, otherwise null. */
  speedKmh: number | null;
  ts: number;
}

export interface PlaceRef extends LatLng {
  name: string;
  bn?: string;
  stopId?: string;
  placeId?: string;
  source: 'local' | 'google';
}
