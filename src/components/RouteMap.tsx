import { useEffect, useRef, useState } from 'react';
import { loadGoogleMaps, friendlyGoogleError } from '../lib/google';
import type { LatLng, TripStop } from '../lib/types';

interface Props {
  /** Decoded road polyline (from the Routes API). */
  path: LatLng[];
  stops: TripStop[];
}

/**
 * Google Map canvas: the decoded road polyline, custom markers for the origin (A), each place on the road and
 * the destination (B), and bounds fitted to the route.
 */
export default function RouteMap({ path, stops }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!el.current || path.length < 2) return;
    let cancelled = false;
    const created: Array<{ setMap(m: null): void }> = [];
    loadGoogleMaps()
      .then(() => {
        if (cancelled || !el.current) return;
        const g = (window as unknown as { google: typeof google }).google;
        const map = new g.maps.Map(el.current, { mapTypeControl: false, streetViewControl: false, fullscreenControl: false, clickableIcons: false, gestureHandling: 'cooperative' });
        const bounds = new g.maps.LatLngBounds();
        const poly = new g.maps.Polyline({ path: path.map((p) => ({ lat: p.lat, lng: p.lon })), strokeColor: '#0f766e', strokeOpacity: 0.95, strokeWeight: 5, map });
        created.push(poly as unknown as { setMap(m: null): void });
        path.forEach((p) => bounds.extend({ lat: p.lat, lng: p.lon }));
        stops.forEach((s, i) => {
          const isEnd = i === 0 || i === stops.length - 1;
          const marker = new g.maps.Marker({
            position: { lat: s.lat, lng: s.lon },
            map,
            title: `${s.name} · ${s.km.toFixed(1)} km`,
            label: isEnd ? { text: i === 0 ? 'A' : 'B', color: '#ffffff', fontWeight: '700' } : undefined,
            icon: {
              path: g.maps.SymbolPath.CIRCLE,
              scale: isEnd ? 12 : 7,
              fillColor: i === 0 ? '#0f766e' : isEnd ? '#b45309' : '#f59e0b',
              fillOpacity: 1,
              strokeColor: '#ffffff',
              strokeWeight: 2,
            },
          });
          created.push(marker as unknown as { setMap(m: null): void });
          bounds.extend({ lat: s.lat, lng: s.lon });
        });
        map.fitBounds(bounds, 28);
      })
      .catch((e) => !cancelled && setError(friendlyGoogleError(e)));
    return () => {
      cancelled = true;
      created.forEach((c) => c.setMap(null));
    };
  }, [path, stops]);

  if (error) {
    return (
      <p role="alert" className="rounded-xl bg-amber-50 p-3 text-xs font-medium text-amber-900">
        The map could not be drawn ({error}) but the stop list below is complete.
      </p>
    );
  }
  return <div ref={el} data-testid="route-map" className="h-60 w-full overflow-hidden rounded-xl border border-ink-100 bg-ink-100" aria-label="Route map" />;
}
