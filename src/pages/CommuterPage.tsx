import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownUp, Bus, Clock, Search, Volume2 } from 'lucide-react';
import StopPicker from '../components/StopPicker';
import TripCard from '../components/TripCard';
import ApkDownload from '../components/ApkDownload';
import { useNow, useTrips } from '../hooks/useTrips';
import { EtaBank } from '../lib/kalman';
import { kvGet, kvSet, KV } from '../lib/kv';
import { matchTrips, type Match } from '../lib/matching';
import { announcement, speak, stopSpeaking, type VoiceLang } from '../lib/voice';
import VoiceNote, { type VoiceState } from '../components/VoiceNote';
import type { OperatorFilter, PlaceRef } from '../lib/types';

const FILTERS: Array<{ id: OperatorFilter; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'NBSTC', label: 'NBSTC' },
  { id: 'PRIVATE', label: 'Private' },
];

interface Saved {
  board: PlaceRef | null;
  dest: PlaceRef | null;
  filter: OperatorFilter;
}

export default function CommuterPage() {
  const { trips } = useTrips();
  const now = useNow(5000);
  const [board, setBoard] = useState<PlaceRef | null>(null);
  const [dest, setDest] = useState<PlaceRef | null>(null);
  const [filter, setFilter] = useState<OperatorFilter>('ALL');
  const [loaded, setLoaded] = useState(false);
  const [voiceNote, setVoiceNote] = useState<VoiceState>(null);
  const bank = useRef(new EtaBank());

  useEffect(() => {
    kvGet<{ commuter?: Saved }>(KV.prefs).then((p) => {
      if (p?.commuter) {
        setBoard(p.commuter.board);
        setDest(p.commuter.dest);
        setFilter(p.commuter.filter);
      }
      setLoaded(true);
    });
  }, []);
  useEffect(() => {
    if (!loaded) return;
    kvGet<Record<string, unknown>>(KV.prefs).then((p) => kvSet(KV.prefs, { ...(p ?? {}), commuter: { board, dest, filter } }));
  }, [board, dest, filter, loaded]);

  const result = useMemo(
    () => (board && dest ? matchTrips(trips, board, dest, filter, now) : null),
    [trips, board, dest, filter, now],
  );

  useEffect(() => {
    bank.current.prune(new Set(trips.map((t) => t.id)));
  }, [trips]);

  const etaFor = (tripId: string, speed: number, ts: number) => (stopId: string, remainingKm: number) =>
    bank.current.eta(tripId, stopId, remainingKm, speed, ts);

  const swap = () => {
    setBoard(dest);
    setDest(board);
  };

  const showUpcoming = result && result.boardableActive === 0;
  const nextBus: Match | undefined = result?.active.find((m) => !m.passedBoarding) ?? (showUpcoming ? result?.upcoming[0] : undefined);

  useEffect(() => () => void stopSpeaking(), []);

  const speakNext = async (lang: VoiceLang) => {
    if (!nextBus) return;
    const eta =
      nextBus.trip.status === 'ACTIVE'
        ? bank.current.eta(nextBus.trip.id, nextBus.boardStop.id, nextBus.kmToBoard, nextBus.trip.speedKmh, nextBus.trip.lastFixAt ?? nextBus.trip.updatedAt)
        : null;
    setVoiceNote(null);
    setVoiceNote({ result: await speak(announcement(nextBus, eta, lang), lang), lang });
  };

  return (
    <div className="space-y-4">
      <section className="card p-4" aria-label="Find a bus">
        <div className="space-y-3">
          <StopPicker label="Boarding stop" value={board} onChange={setBoard} placeholder="e.g. Cooch Behar Bus Stand" testId="board-input" mode="commuter" />
          <div className="flex items-center justify-center">
            <button className="btn-ghost !py-2" onClick={swap} aria-label="Swap boarding and destination" data-testid="swap">
              <ArrowDownUp className="h-4 w-4" aria-hidden /> ⇄ Swap
            </button>
          </div>
          <StopPicker label="Destination stop" value={dest} onChange={setDest} placeholder="e.g. Mathabhanga" testId="dest-input" mode="commuter" />
          <div role="radiogroup" aria-label="Operator filter" className="grid grid-cols-3 gap-1 rounded-xl bg-ink-100 p-1">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                role="radio"
                aria-checked={filter === f.id}
                onClick={() => setFilter(f.id)}
                className={`rounded-lg py-2 text-sm font-semibold transition ${filter === f.id ? 'bg-white text-route-dark shadow' : 'text-ink-500'}`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {!result && (
        <section className="card p-5 text-center" data-testid="empty-prompt">
          <Search className="mx-auto h-8 w-8 text-route" aria-hidden />
          <p className="mt-2 font-semibold">Pick where you are and where you’re going</p>
          <p className="mt-1 text-sm text-ink-500">No login, no QR code. Live buses on your route appear instantly.</p>
        </section>
      )}

      {result && (
        <>
          {nextBus && (
            <div className="card flex flex-wrap items-center gap-2 p-3">
              <Volume2 className="h-5 w-5 text-route" aria-hidden />
              <span className="mr-auto text-sm font-semibold">Speak ETA of next bus</span>
              <button className="btn-primary !py-2" onClick={() => void speakNext('bn-IN')} data-testid="speak-bn">বাংলা</button>
              <button className="btn-primary !py-2" onClick={() => void speakNext('en-IN')} data-testid="speak-en">English</button>
              <VoiceNote state={voiceNote} className="basis-full text-xs text-ink-500" />
            </div>
          )}

          {result.active.length > 0 && (
            <section aria-label="Active buses" className="space-y-3">
              <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-route-dark">
                <span className="h-2 w-2 rounded-full bg-route" /> Running now ({result.active.length})
              </h2>
              {result.active.map((m) => (
                <TripCard key={m.trip.id} match={m} now={now} etaFor={etaFor(m.trip.id, m.trip.speedKmh, m.trip.lastFixAt ?? m.trip.updatedAt)} />
              ))}
            </section>
          )}

          {showUpcoming && result.upcoming.length > 0 && (
            <section aria-label="Starting within the hour" className="space-y-3">
              <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-signal-dark">
                <Clock className="h-4 w-4" aria-hidden /> Starting within the hour
              </h2>
              {result.upcoming.map((m) => (
                <TripCard key={m.trip.id} match={m} now={now} etaFor={() => null} />
              ))}
            </section>
          )}

          {result.ghosts.length > 0 && (
            <section aria-label="Possibly cancelled" className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wider text-red-700">Possibly cancelled or delayed</h2>
              {result.ghosts.map((m) => (
                <TripCard key={m.trip.id} match={m} now={now} etaFor={() => null} />
              ))}
            </section>
          )}

          {result.active.length === 0 && result.upcoming.length === 0 && result.ghosts.length === 0 && (
            <section className="card p-5 text-center" data-testid="no-buses">
              <Bus className="mx-auto h-8 w-8 text-ink-300" aria-hidden />
              <p className="mt-2 font-semibold">No bus running or starting within the hour on this route</p>
              <p className="mt-1 text-sm text-ink-500">
                Buses appear here as soon as a conductor publishes today’s trip. Try swapping direction, or a nearby stop.
              </p>
              <details className="mt-3 text-left text-xs text-ink-500">
                <summary className="cursor-pointer font-semibold text-route-dark">Testing on one device?</summary>
                Open the Conductor tab, register with a sample ID (tap a badge), publish a trip, then start the “Live Highway GPS Simulator”. This tab updates live.
              </details>
            </section>
          )}
        </>
      )}

      <ApkDownload />
    </div>
  );
}
