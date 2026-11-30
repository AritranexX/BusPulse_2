import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clear } from 'idb-keyval';

const tts = vi.hoisted(() => ({
  getSupportedLanguages: vi.fn(),
  isLanguageSupported: vi.fn(),
  speak: vi.fn(),
  stop: vi.fn(),
  openInstall: vi.fn(),
}));
vi.mock('@capacitor-community/text-to-speech', () => ({ TextToSpeech: tts }));
vi.mock('@capacitor/core', async (orig) => {
  const real = await orig<typeof import('@capacitor/core')>();
  return { ...real, Capacitor: { ...real.Capacitor, isNativePlatform: () => true } };
});

import CommuterPage from '../pages/CommuterPage';
import { getStore } from '../lib/store';
import { makeTrip } from './helpers';

beforeEach(async () => {
  await clear();
  localStorage.clear();
  getStore().clearLocalForTests();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  Object.values(tts).forEach((f) => f.mockReset());
  tts.stop.mockResolvedValue(undefined);
  tts.speak.mockResolvedValue(undefined);
  tts.openInstall.mockResolvedValue(undefined);
  tts.isLanguageSupported.mockResolvedValue({ supported: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openResult(user: ReturnType<typeof userEvent.setup>) {
  const trip = makeTrip({ currentKm: 6, speedKmh: 40, lastMoveAt: Date.now(), lastFixAt: Date.now() });
  await getStore().put(trip, { force: true });
  render(<CommuterPage />);
  for (const [id, typed, name] of [['board-input', 'mathabanga', /Mathabhanga/], ['dest-input', 'Haldibari', /Haldibari/]] as const) {
    const input = screen.getByTestId(id);
    await user.click(input);
    await user.type(input, typed);
    await user.click(await screen.findByRole('option', { name }));
  }
  await screen.findByTestId('trip-card');
  return trip;
}

describe('voice buttons in the Android app', () => {
  it('the Bengali button speaks the Bengali announcement through the phone engine', async () => {
    tts.getSupportedLanguages.mockResolvedValue({ languages: ['bn-IN', 'en-US'] });
    const user = userEvent.setup();
    const trip = await openResult(user);
    await user.click(screen.getByTestId('speak-bn'));
    await vi.waitFor(() => expect(tts.speak).toHaveBeenCalled());
    const call = tts.speak.mock.calls[0][0];
    expect(call.lang).toBe('bn-IN');
    expect(call.text).toContain(trip.plate);
    expect(call.text).toMatch(/[\u0980-\u09FF]/); // Bengali script
    expect(screen.queryByTestId('voice-note')).not.toBeInTheDocument();
  });

  it('with no Bengali voice installed, says so and offers the voice installer; nothing is spoken', async () => {
    tts.getSupportedLanguages.mockResolvedValue({ languages: ['en-US'] });
    const user = userEvent.setup();
    await openResult(user);
    await user.click(screen.getByTestId('speak-bn'));
    expect(await screen.findByTestId('voice-note', undefined, { timeout: 4000 })).toHaveTextContent(/No Bengali voice is installed/);
    expect(tts.speak).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('voice-install'));
    expect(tts.openInstall).toHaveBeenCalled();
  });

  it('the English button works on the same phone', async () => {
    tts.getSupportedLanguages.mockResolvedValue({ languages: ['en-US'] });
    const user = userEvent.setup();
    await openResult(user);
    await user.click(screen.getByTestId('speak-en'));
    await vi.waitFor(() => expect(tts.speak).toHaveBeenCalled());
    expect(tts.speak.mock.calls[0][0].text).toMatch(/Bus WB 63 A 1234/);
  });
});
