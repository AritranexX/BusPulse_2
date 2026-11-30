import { Capacitor } from '@capacitor/core';
import { openVoiceInstall, voiceMessage, type SpeakResult, type VoiceLang } from '../lib/voice';

export type VoiceState = { result: SpeakResult; lang: VoiceLang } | null;

/** One-line status under a speak button. When the phone lacks the voice, offers to open the voice-data installer. */
export default function VoiceNote({ state, className = 'mt-2 text-xs text-ink-500' }: { state: VoiceState; className?: string }) {
  if (!state) return null;
  const msg = voiceMessage(state.result, state.lang);
  if (!msg) return null;
  const canInstall = state.result === 'no-voice' && Capacitor.isNativePlatform();
  return (
    <p className={className} role="status" data-testid="voice-note">
      {msg}
      {canInstall && (
        <>
          {' '}
          <button type="button" className="font-semibold text-route underline" onClick={() => void openVoiceInstall()} data-testid="voice-install">
            Open voice settings
          </button>
        </>
      )}
    </p>
  );
}
