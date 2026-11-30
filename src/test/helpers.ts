import { getStop, toTripStops } from '../lib/routeGraph';
import type { Stop, Trip } from '../lib/types';

export function makeTrip(over: Partial<Trip> & { path?: string[] } = {}): Trip {
  const path = over.path ?? ['cbe', 'mathabhanga', 'haldibari', 'mekhliganj'];
  const stops = toTripStops(path.map((id) => getStop(id) as Stop));
  const now = Date.now();
  const { path: _p, ...rest } = over;
  void _p;
  return {
    id: 'WB-63-A-1234-0900',
    plate: 'WB 63 A 1234',
    operator: 'NBSTC',
    status: 'ACTIVE',
    startStopId: path[0],
    endStopId: path[path.length - 1],
    startTime: now - 5 * 60_000,
    banner: 'WB 63 A 1234 · Starting from Cooch Behar Bus Stand at 09:00 AM',
    stops,
    currentKm: 0,
    speedKmh: 0,
    lat: stops[0].lat,
    lon: stops[0].lon,
    crowd: 'SEATS',
    lastMoveAt: now,
    lastFixAt: now,
    createdAt: now - 3600_000,
    updatedAt: now,
    ...rest,
  };
}

