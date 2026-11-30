import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tts = vi.hoisted(() => ({
  getSupportedLanguages: vi.fn(),
  isLanguageSupported: vi.fn(),
  speak: vi.fn(),
  stop: vi.fn(),
  openInstall: vi.fn(),
}));
const cap = vi.hoisted(() => ({ native: true }));

vi.mock('@capacitor-community/text-to-speech', () => ({ TextToSpeech: tts }));
vi.mock('@capacitor/core', async (orig) => {
  const real = await orig<typeof import('@capacitor/core')>();
  return { ...real, Capacitor: { ...real.Capacitor, isNativePlatform: () => cap.native } };
});

import { announcement, openVoiceInstall, resolveNativeLang, speak, speechSupported, stopSpeaking, toBengaliDigits, voiceMessage } from './voice';
import { makeTrip } from '../test/helpers';
import type { Match } from './matching';

beforeEach(() => {
  cap.native = true;
  Object.values(tts).forEach((f) => f.mockReset());
  tts.stop.mockResolvedValue(undefined);
  tts.speak.mockResolvedValue(undefined);
  tts.openInstall.mockResolvedValue(undefined);
  tts.isLanguageSupported.mockResolvedValue({ supported: false });
  tts.getSupportedLanguages.mockResolvedValue({ languages: ['en-US', 'bn-IN'] });
});
afterEach(() => vi.useRealTimers());

describe('native voice (Android app)', () => {
  it('is supported on the native platform even without speechSynthesis', () => {
    expect(speechSupported()).toBe(true);
  });

  it('speaks Bengali through the phone engine with the bn-IN voice', async () => {
    expect(await speak('বাস এখনই', 'bn-IN')).toBe('ok');
    expect(tts.stop).toHaveBeenCalled();
    expect(tts.speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'বাস এখনই', lang: 'bn-IN', rate: 0.95, queueStrategy: 0 }));
  });

  it('accepts a Bengali voice installed as bn-BD or a bare "bn", written with an underscore', async () => {
    tts.getSupportedLanguages.mockResolvedValue({ languages: ['en_US', 'bn_BD'] });
    expect(await resolveNativeLang('bn-IN')).toBe('bn-BD');
    tts.getSupportedLanguages.mockResolvedValue({ languages: ['bn'] });
    expect(await resolveNativeLang('bn-IN')).toBe('bn');
  });

  it('asks the engine directly when the language list is empty or fails', async () => {
    tts.getSupportedLanguages.mockRejectedValue(new Error('x'));
    tts.isLanguageSupported.mockImplementation(async ({ lang }: { lang: string }) => ({ supported: lang === 'bn-BD' }));
    expect(await resolveNativeLang('bn-IN')).toBe('bn-BD');
  });

  it('never reads Bengali with another language: no Bengali voice -> "no-voice", nothing spoken', async () => {
    vi.useFakeTimers();
    tts.getSupportedLanguages.mockResolvedValue({ languages: ['en-US', 'hi-IN'] });
    const p = speak('বাস', 'bn-IN');
    await vi.advanceTimersByTimeAsync(2000);
    expect(await p).toBe('no-voice');
    expect(tts.speak).not.toHaveBeenCalled();
  });

  it('waits for an engine that is still starting on the first tap, then speaks', async () => {
    vi.useFakeTimers();
    tts.getSupportedLanguages.mockRejectedValueOnce(new Error('not ready')).mockResolvedValue({ languages: ['bn-IN'] });
    const p = speak('বাস', 'bn-IN');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toBe('ok');
    expect(tts.speak).toHaveBeenCalledWith(expect.objectContaining({ lang: 'bn-IN' }));
  });

  it('English falls back to any English voice', async () => {
    tts.getSupportedLanguages.mockResolvedValue({ languages: ['en-US'] });
    expect(await speak('Bus is arriving', 'en-IN')).toBe('ok');
    expect(tts.speak).toHaveBeenCalledWith(expect.objectContaining({ lang: 'en-US' }));
  });

  it('reports "error" when the engine fails to play', async () => {
    tts.speak.mockRejectedValue(new Error('Failed to read text.'));
    expect(await speak('Bus', 'en-IN')).toBe('error');
  });

  it('a newer tap replacing an utterance is not an error', async () => {
    let rejectFirst: (e: Error) => void = () => {};
    tts.speak.mockImplementationOnce(() => new Promise((_, rej) => (rejectFirst = rej)));
    const first = speak('one', 'en-IN');
    await vi.waitFor(() => expect(tts.speak).toHaveBeenCalledTimes(1));
    const second = speak('two', 'en-IN');
    rejectFirst(new Error('interrupted'));
    expect(await first).toBe('ok');
    expect(await second).toBe('ok');
    expect(tts.speak).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'two' }));
  });

  it('stopSpeaking stops the engine; openVoiceInstall opens the installer', async () => {
    await stopSpeaking();
    expect(tts.stop).toHaveBeenCalled();
    await openVoiceInstall();
    expect(tts.openInstall).toHaveBeenCalled();
    tts.openInstall.mockRejectedValue(new Error('none'));
    await expect(openVoiceInstall()).resolves.toBeUndefined();
  });
});

describe('browser fallback (website / PWA)', () => {
  beforeEach(() => {
    cap.native = false;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reports unsupported when the browser has no speechSynthesis', async () => {
    expect(speechSupported()).toBe(false);
    expect(await speak('x', 'en-IN')).toBe('unsupported');
    expect(tts.speak).not.toHaveBeenCalled();
  });

  it('uses speechSynthesis with the matching voice and flags a missing one', async () => {
    const speakFn = vi.fn();
    const synth = { cancel: vi.fn(), speak: speakFn, getVoices: vi.fn(() => [{ lang: 'en_IN', name: 'EN' }]) };
    vi.stubGlobal('speechSynthesis', synth);
    vi.stubGlobal('SpeechSynthesisUtterance', class { text: string; lang = ''; rate = 1; voice: unknown; constructor(t: string) { this.text = t; } });
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    expect(await speak('Bus', 'en-IN')).toBe('ok');
    expect(speakFn).toHaveBeenCalledTimes(1);
    expect(await speak('বাস', 'bn-IN')).toBe('no-voice');
    expect(tts.speak).not.toHaveBeenCalled();
    delete (window as unknown as Record<string, unknown>).speechSynthesis;
  });
});

describe('messages and announcements', () => {
  it('has a plain sentence per outcome', () => {
    expect(voiceMessage('ok', 'bn-IN')).toBeNull();
    expect(voiceMessage('unsupported', 'en-IN')).toMatch(/not supported/);
    expect(voiceMessage('no-voice', 'bn-IN')).toMatch(/Bengali voice is installed/);
    expect(voiceMessage('no-voice', 'en-IN')).toMatch(/English voice is installed/);
    expect(voiceMessage('error', 'en-IN')).toMatch(/volume/);
  });

  it('Bengali announcement uses Bengali digits and the Bengali stop name', () => {
    const trip = makeTrip({ currentKm: 6, speedKmh: 40 });
    const m = { trip, boardStop: trip.stops[1], kmToBoard: 4.5, atBoarding: false, passedBoarding: false, minsUntilStart: 0 } as unknown as Match;
    const bn = announcement(m, 7, 'bn-IN');
    expect(bn).toContain(toBengaliDigits(7));
    expect(bn).toContain(trip.stops[1].bn);
    expect(announcement(m, 7, 'en-IN')).toMatch(/in about 7 minutes/);
  });
});
