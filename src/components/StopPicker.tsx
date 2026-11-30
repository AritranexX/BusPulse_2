import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Loader2, MapPin } from 'lucide-react';
import { searchLocalStops } from '../lib/routeGraph';
import { friendlyGoogleError, fetchPlaceLocation, googleKeyConfigured, newPlacesSession, predictPlaces, type PlacesSession, type Prediction } from '../lib/google';
import type { PlaceRef, Stop } from '../lib/types';

interface Props {
  label: string;
  value: PlaceRef | null;
  onChange: (p: PlaceRef | null) => void;
  placeholder: string;
  testId?: string;
  /**
   * commuter : saved stands first (instant, works offline), then Google Places predictions.
   * conductor: Google Places predictions only (India).
   */
  mode?: 'commuter' | 'conductor';
}

const DEBOUNCE_MS = 350;

export function placeFromStop(s: Stop): PlaceRef {
  return { name: s.name, bn: s.bn, lat: s.lat, lon: s.lon, stopId: s.id, source: 'local' };
}

type Option = { kind: 'local'; place: PlaceRef } | { kind: 'google'; pred: Prediction };

/**
 * Place picker. Google Places Autocomplete (restricted to India) is queried after a 350 ms debounce,
 * and only when the person types. A picked prediction is resolved to coordinates with one Place Details (New) call (Place.fetchFields).
 */
export default function StopPicker({ label, value, onChange, placeholder, testId, mode = 'commuter' }: Props) {
  const id = useId();
  const [text, setText] = useState(value?.name ?? '');
  const [open, setOpen] = useState(false);
  const [local, setLocal] = useState<PlaceRef[]>([]);
  const [preds, setPreds] = useState<Prediction[]>([]);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const seq = useRef(0);
  // One Places session per picker: the predictions typed here + the one details call on selection.
  const session = useRef<PlacesSession>(newPlacesSession());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => setText(value?.name ?? ''), [value]);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const search = (q: string) => {
    if (timer.current) clearTimeout(timer.current);
    const my = ++seq.current;
    setError(null);
    setActive(-1);
    setLocal(mode === 'commuter' ? searchLocalStops(q).map(placeFromStop) : []);
    setPreds([]);
    if (q.trim().length < 2) return setLoading(false);
    setLoading(true);
    timer.current = setTimeout(async () => {
      try {
        const res = await predictPlaces(q.trim(), session.current);
        if (my === seq.current) setPreds(res);
      } catch (e) {
        if (my === seq.current) setError(friendlyGoogleError(e));
      } finally {
        if (my === seq.current) setLoading(false);
      }
    }, DEBOUNCE_MS);
  };

  const options: Option[] = [
    ...local.map((place) => ({ kind: 'local' as const, place })),
    ...preds
      .filter((p) => !local.some((l) => p.main.toLowerCase() === l.name.toLowerCase()))
      .map((pred) => ({ kind: 'google' as const, pred })),
  ];

  const pick = async (o: Option) => {
    setOpen(false);
    if (o.kind === 'local') {
      setText(o.place.name);
      return onChange(o.place);
    }
    setText(o.pred.main);
    setResolving(true);
    setError(null);
    try {
      const ll = await fetchPlaceLocation(o.pred, session.current);
      session.current = newPlacesSession(); // the session ends with the details call
      onChange({ name: o.pred.main, lat: ll.lat, lon: ll.lon, placeId: o.pred.placeId, source: 'google' });
    } catch (e) {
      setError(friendlyGoogleError(e));
      onChange(null);
    } finally {
      setResolving(false);
    }
  };

  const noKey = !googleKeyConfigured && mode === 'conductor' && typeof window !== 'undefined' && !(window as unknown as { google?: unknown }).google;

  return (
    <div ref={boxRef} className="relative">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <MapPin className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-route" aria-hidden />
        <input
          id={id}
          data-testid={testId}
          className="field pl-10 pr-10"
          placeholder={placeholder}
          value={text}
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={active >= 0 ? `${id}-opt-${active}` : undefined}
          onFocus={() => {
            search(text);
            setOpen(true);
          }}
          onChange={(e) => {
            setText(e.target.value);
            if (value) onChange(null);
            search(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(options.length - 1, a + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === 'Enter' && options.length) {
              e.preventDefault();
              void pick(options[active >= 0 ? active : 0]);
            } else if (e.key === 'Escape') setOpen(false);
          }}
        />
        {(loading || resolving) && <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-ink-500" aria-label="Searching" />}
      </div>
      {noKey && (
        <p role="alert" className="mt-1 flex items-start gap-1 text-xs font-medium text-red-700">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> Google Maps API key is missing. Add VITE_GOOGLE_MAPS_API_KEY to .env and rebuild.
        </p>
      )}
      {error && mode === 'conductor' && (
        <p role="alert" data-testid="picker-error" className="mt-1 flex items-start gap-1 text-xs font-medium text-red-700">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> {error}
        </p>
      )}
      {error && mode === 'commuter' && (
        <p data-testid="picker-note" className="mt-1 text-xs text-ink-500">
          Online place search is unavailable ({error}) Saved stands still work.
        </p>
      )}
      {open && (
        <ul id={`${id}-list`} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-ink-100 bg-white py-1 shadow-xl">
          {options.map((o, i) => {
            const name = o.kind === 'local' ? o.place.name : o.pred.main;
            const sub = o.kind === 'local' ? o.place.bn : o.pred.secondary;
            return (
              <li
                key={o.kind === 'local' ? `l-${o.place.stopId}` : `g-${o.pred.placeId}`}
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={i === active}
                className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-sm ${i === active ? 'bg-route-light' : 'hover:bg-ink-100'}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  void pick(o);
                }}
              >
                <span className="min-w-0">
                  <span className="font-medium">{name}</span>
                  {sub && <span className="ml-2 truncate text-ink-500">{sub}</span>}
                </span>
                <span className={`chip shrink-0 ${o.kind === 'local' ? 'bg-route-light text-route-dark' : 'bg-signal-light text-signal-dark'}`}>
                  {o.kind === 'local' ? 'Stop' : 'Google'}
                </span>
              </li>
            );
          })}
          {options.length === 0 && !loading && !error && <li className="px-3 py-3 text-sm text-ink-500">No place found. Try another spelling or a nearby town.</li>}
        </ul>
      )}
    </div>
  );
}
