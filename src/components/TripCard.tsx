import { useEffect, useState } from 'react';
import { AlertTriangle, Clock, Gauge, Users, Volume2 } from 'lucide-react';
import LiveStrip from './LiveStrip';
import type { Match } from '../lib/matching';
import { formatClock } from '../lib/timeUtil';
import { announcement, speak, stopSpeaking, type VoiceLang } from '../lib/voice';
import VoiceNote, { type VoiceState } from './VoiceNote';
import type { Crowd } from '../lib/types';

const CROWD: Record<Crowd, { label: string; cls: string }> = {
  SEATS: { label: 'Seats available', cls: 'bg-emerald-100 text-emerald-800' },
  STANDING: { label: 'Standing room', cls: 'bg-amber-100 text-amber-800' },
  PACKED: { label: 'Packed', cls: 'bg-red-100 text-red-800' },
};

interface Props {
  match: Match;
  now: number;
  etaFor: (stopId: string, remainingKm: number) => number | null;
}

export default function TripCard({ match, now, etaFor }: Props) {
  const { trip, ghost } = match;
  const [open, setOpen] = useState(true);
  const [voice, setVoice] = useState<VoiceState>(null);
  const active = trip.status === 'ACTIVE';
  const eta = active && !match.passedBoarding ? etaFor(match.boardStop.id, match.kmToBoard) : null;
  const ageS = trip.lastFixAt ? Math.max(0, Math.round((now - trip.lastFixAt) / 1000)) : null;

  // Stop talking when the card goes away (bus list changed, page left).
  useEffect(() => () => void stopSpeaking(), []);

  const say = async (lang: VoiceLang) => {
    setVoice(null);
    setVoice({ result: await speak(announcement(match, eta, lang), lang), lang });
  };

  return (
    <article className="card overflow-hidden" data-testid="trip-card" aria-label={`Bus ${trip.plate}`}>
      <div className={`h-1.5 ${ghost ? 'bg-red-500' : active ? 'bg-route' : 'bg-signal'}`} />
      <div className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-mono text-lg font-bold tracking-tight">{trip.plate}</h3>
              <span className={`chip ${trip.operator === 'NBSTC' ? 'bg-sky-100 text-sky-800' : 'bg-violet-100 text-violet-800'}`}>
                {trip.operator === 'NBSTC' ? 'NBSTC' : 'Private'}
              </span>
              {active && (
                <span className={`chip ${CROWD[trip.crowd].cls}`}>
                  <Users className="h-3 w-3" aria-hidden /> {CROWD[trip.crowd].label}
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-ink-500">
              {trip.stops[0].name} → {trip.stops[trip.stops.length - 1].name}
            </p>
          </div>
          {active && !match.passedBoarding && (
            <div className="text-right">
              <div className="text-3xl font-bold leading-none tabular-nums text-route" data-testid="eta-min">
                {eta === null ? '–' : Math.max(0, Math.round(eta))}
                <span className="ml-1 text-sm font-semibold">min</span>
              </div>
              <div className="mt-1 text-xs text-ink-500">to {match.boardStop.name}</div>
            </div>
          )}
        </div>

        {ghost && (
          <p role="alert" className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm font-medium text-red-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            Likely Cancelled / Delayed. No GPS movement for over 20 minutes after departure time.
          </p>
        )}

        {trip.status === 'SCHEDULED' && !ghost && (
          <p className="mt-3 flex items-center gap-2 rounded-xl bg-signal-light p-3 text-sm font-semibold text-signal-dark" data-testid="banner">
            <Clock className="h-4 w-4 shrink-0" aria-hidden />
            {trip.banner}
            <span className="ml-auto whitespace-nowrap text-xs font-medium">
              {match.minsUntilStart > 0 ? `in ${match.minsUntilStart} min` : 'departing now'}
            </span>
          </p>
        )}

        {active && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-700">
            <span className="inline-flex items-center gap-1">
              <Gauge className="h-4 w-4 text-route" aria-hidden />
              <b className="tabular-nums">{Math.round(trip.speedKmh)}</b> km/h
            </span>
            {match.passedBoarding ? (
              <span className="chip bg-ink-100 text-ink-700">Already passed {match.boardStop.name}</span>
            ) : match.atBoarding ? (
              <span className="chip bg-signal text-ink-900" data-testid="at-boarding">Bus is in {match.boardStop.name} now</span>
            ) : (
              <span>
                <b className="tabular-nums">{match.kmToBoard.toFixed(1)} km</b> to your stop
              </span>
            )}
            {ageS !== null && <span className="text-xs text-ink-500">updated {ageS < 90 ? `${ageS}s` : `${Math.round(ageS / 60)} min`} ago</span>}
          </div>
        )}

        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn-ghost !px-3 !py-2" onClick={() => void say('bn-IN')} aria-label={`Speak ETA in Bengali for ${trip.plate}`}>
            <Volume2 className="h-4 w-4" aria-hidden /> বাংলা
          </button>
          <button className="btn-ghost !px-3 !py-2" onClick={() => void say('en-IN')} aria-label={`Speak ETA in English for ${trip.plate}`}>
            <Volume2 className="h-4 w-4" aria-hidden /> English
          </button>
          <button className="btn-ghost !px-3 !py-2 ml-auto" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? 'Hide stops' : 'Show stops'}
          </button>
        </div>
        <VoiceNote state={voice} />
        {open && <LiveStrip match={match} etaFor={etaFor} />}
        {trip.status === 'SCHEDULED' && !ghost && <p className="mt-1 text-xs text-ink-500">Departs {formatClock(trip.startTime)}.</p>}
      </div>
    </article>
  );
}
