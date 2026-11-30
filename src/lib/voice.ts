import { Capacitor } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import type { Match } from './matching';

export type VoiceLang = 'bn-IN' | 'en-IN';

const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
export const toBengaliDigits = (n: number | string) => String(n).replace(/\d/g, (d) => BN_DIGITS[Number(d)]);

export function announcement(m: Match, etaMin: number | null, lang: VoiceLang): string {
  const { trip } = m;
  if (trip.status === 'SCHEDULED') {
    const mins = Math.max(0, m.minsUntilStart);
    return lang === 'bn-IN'
      ? `বাস ${trip.plate}, ${trip.stops[0].bn} থেকে ${toBengaliDigits(mins)} মিনিটের মধ্যে ছাড়বে।`
      : `Bus ${trip.plate} leaves ${trip.stops[0].name} in ${mins} minutes.`;
  }
  const eta = Math.max(0, Math.round(etaMin ?? 0));
  const km = Math.max(0, m.kmToBoard);
  const kmTxt = (Math.round(km * 10) / 10).toString();
  if (lang === 'bn-IN') {
    return eta <= 1 || m.atBoarding
      ? `বাস ${trip.plate} এখনই ${m.boardStop.bn} এ পৌঁছাচ্ছে।`
      : `বাস ${trip.plate}, ${m.boardStop.bn} এ পৌঁছাবে প্রায় ${toBengaliDigits(eta)} মিনিটে। দূরত্ব ${toBengaliDigits(kmTxt)} কিলোমিটার।`;
  }
  return eta <= 1 || m.atBoarding
    ? `Bus ${trip.plate} is arriving at ${m.boardStop.name} now.`
    : `Bus ${trip.plate} will reach ${m.boardStop.name} in about ${eta} minutes. It is ${kmTxt} kilometres away.`;
}

export type SpeakResult = 'ok' | 'unsupported' | 'no-voice' | 'error';

/**
 * Voice output.
 *
 * In the Android app we use the phone's own text-to-speech engine through @capacitor-community/text-to-speech.
 * The WebView's built-in `speechSynthesis` is unreliable there (often missing, and silent for Bengali), so it is
 * only the fallback for the website/PWA in a normal browser.
 *
 * Bengali is NEVER read with a different language's voice: if no Bengali voice is installed, `speak` returns
 * 'no-voice' (the UI then offers to open the phone's voice-data installer) instead of saying Bengali text with an
 * English accent. English falls back to any English voice.
 */
const isNative = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

/** Language tags to try, best first. Bengali may be installed as bn-IN, bn-BD or plain bn. */
export const LANG_CANDIDATES: Record<VoiceLang, string[]> = {
  'bn-IN': ['bn-IN', 'bn-BD', 'bn'],
  'en-IN': ['en-IN', 'en-GB', 'en-US', 'en'],
};

const norm = (t: string) => t.replace('_', '-').toLowerCase();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function speechSupported(): boolean {
  if (isNative()) return true;
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

/** Picks the first candidate tag the native engine can speak, or null when no voice for that language is installed. */
export async function resolveNativeLang(lang: VoiceLang): Promise<string | null> {
  let installed: string[] = [];
  try {
    installed = (await TextToSpeech.getSupportedLanguages()).languages.map(norm);
  } catch {
    /* fall through to per-tag checks */
  }
  const cands = LANG_CANDIDATES[lang];
  for (const c of cands) {
    if (installed.includes(norm(c))) return c;
  }
  // Some engines list only 'bn' but accept 'bn-IN' (or the reverse), so ask the engine directly too.
  for (const c of cands) {
    try {
      if ((await TextToSpeech.isLanguageSupported({ lang: c })).supported) return c;
    } catch {
      /* try next */
    }
  }
  return null;
}

let speakToken = 0;

async function speakNative(text: string, lang: VoiceLang): Promise<SpeakResult> {
  const my = ++speakToken;
  // The engine starts asynchronously after launch; the first call can land before it is ready, so retry briefly.
  let tag: string | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      tag = await resolveNativeLang(lang);
      if (tag) break;
      // null can also mean "engine not ready yet" on the very first call, so give it a moment before giving up.
      if (attempt < 3) await wait(350);
    } catch {
      await wait(350);
    }
  }
  if (!tag) return 'no-voice';
  if (my !== speakToken) return 'ok'; // a newer request replaced this one while we were checking
  try {
    await TextToSpeech.stop().catch(() => undefined);
    await TextToSpeech.speak({ text, lang: tag, rate: 0.95, pitch: 1, volume: 1, category: 'playback', queueStrategy: 0 });
    return 'ok';
  } catch {
    // An utterance replaced by a newer one rejects; that is not an error for the person.
    return my !== speakToken ? 'ok' : 'error';
  }
}

function speakWeb(text: string, lang: VoiceLang): SpeakResult {
  if (!speechSupported()) return 'unsupported';
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.rate = 0.95;
  const voices = synth.getVoices();
  const prefix = lang.split('-')[0];
  const v = voices.find((x) => x.lang.replace('_', '-') === lang) ?? voices.find((x) => x.lang.toLowerCase().startsWith(prefix));
  if (v) u.voice = v;
  synth.speak(u);
  // If no matching voice is installed the browser may fall back silently; report it so the UI can hint.
  return voices.length > 0 && !v ? 'no-voice' : 'ok';
}

export async function speak(text: string, lang: VoiceLang): Promise<SpeakResult> {
  if (isNative()) return speakNative(text, lang);
  return speakWeb(text, lang);
}

export async function stopSpeaking(): Promise<void> {
  speakToken++;
  try {
    if (isNative()) await TextToSpeech.stop();
    else if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  } catch {
    /* nothing is speaking */
  }
}

/** Opens the phone's "install voice data" screen (Android only). Harmless no-op elsewhere. */
export async function openVoiceInstall(): Promise<void> {
  if (!isNative()) return;
  try {
    await TextToSpeech.openInstall();
  } catch {
    /* the phone has no installer screen; the on-screen hint already explains the manual route */
  }
}

/** One plain sentence for each outcome, shared by every place that has a speak button. */
export function voiceMessage(r: SpeakResult, lang: VoiceLang): string | null {
  const name = lang === 'bn-IN' ? 'Bengali' : 'English';
  switch (r) {
    case 'ok':
      return null;
    case 'unsupported':
      return 'Voice is not supported on this device.';
    case 'no-voice':
      return `No ${name} voice is installed on this phone. Install it in Settings → Text-to-speech output → Google, then try again.`;
    case 'error':
      return 'The voice could not play. Check the phone volume is up and try again.';
  }
}
