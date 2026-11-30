import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ConductorTimeline, { formatDistance } from './ConductorTimeline';
import type { TripStop } from '../lib/types';

const stops: TripStop[] = [
  ['Cooch Behar Bus Stand', 0],
  ['Ghughumari', 2.3],
  ['Dhaluabari', 6.4],
  ['Dewanhat', 11.8],
  ['Dinhata Bus Stand', 21.4],
].map(([name, km], i) => ({ id: `s${i}`, name: name as string, bn: name as string, lat: 26 + i * 0.01, lon: 89, km: km as number, status: 'upcoming' as const }));

const withReached = (n: number) => stops.map((s, i) => ({ ...s, status: i < n ? ('reached' as const) : s.status }));

describe('ConductorTimeline: crossing a place makes the next one "approaching" with the road distance left', () => {
  it('before the first place: start passed, Ghughumari is next with 2.3 km to go', () => {
    render(<ConductorTimeline stops={withReached(1)} currentKm={0} speedKmh={0} />);
    expect(screen.getByTestId('tl-0')).toHaveAttribute('data-state', 'reached');
    expect(screen.getByTestId('tl-1')).toHaveAttribute('data-state', 'next');
    expect(screen.getByTestId('tl-1')).toHaveTextContent(/Approaching · 2\.3 km to go/);
    expect(screen.getByTestId('tl-dist-1')).toHaveTextContent('2.3 km');
    expect(screen.getByTestId('tl-dist-3')).toHaveTextContent('11.8 km');
  });

  it('after crossing into Ghughumari at 3 km: it is passed, Dhaluabari is next with 3.4 km left', () => {
    render(<ConductorTimeline stops={withReached(2)} currentKm={3} speedKmh={40} />);
    expect(screen.getByTestId('tl-1')).toHaveAttribute('data-state', 'reached');
    expect(screen.getByTestId('tl-1')).toHaveTextContent('Passed');
    expect(screen.getByTestId('tl-2')).toHaveAttribute('data-state', 'next');
    expect(screen.getByTestId('tl-dist-2')).toHaveTextContent('3.4 km');
    expect(screen.getByTestId('tl-dist-4')).toHaveTextContent('18.4 km');
  });

  it('distance is road progress minus position, not a straight line, and shows metres under 1 km', () => {
    render(<ConductorTimeline stops={withReached(3)} currentKm={11.35} speedKmh={30} />);
    expect(screen.getByTestId('tl-dist-3')).toHaveTextContent('450 m');
    expect(formatDistance(0.84)).toBe('840 m');
    expect(formatDistance(12.34)).toBe('12.3 km');
  });

  it('the last place reads "Arrived" once reached', () => {
    render(<ConductorTimeline stops={withReached(5)} currentKm={21.4} speedKmh={0} />);
    expect(screen.getByTestId('tl-4')).toHaveTextContent('Arrived');
  });
});
