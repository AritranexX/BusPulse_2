import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ConductorTimeline from './ConductorTimeline';
import LiveStrip from './LiveStrip';
import StopTimeline from './StopTimeline';
import type { Match } from '../lib/matching';
import type { Trip, TripStop } from '../lib/types';

type Row = [string, number, 'major' | 'minor'];
const rows: Row[] = [
  ['Origin Stand', 0, 'major'],
  ['Alpha', 3.2, 'minor'],
  ['Beta', 6.9, 'minor'],
  ['Gamma', 9.4, 'minor'],
  ['Big Hub', 14.0, 'major'],
  ['Delta', 17.5, 'minor'],
  ['End Stand', 25.0, 'major'],
];
const stops: TripStop[] = rows.map(([name, km, tier], i) => ({ id: `s${i}`, name, bn: name, lat: 26 + i * 0.01, lon: 89, km, tier, stepKm: i ? Math.round((km - rows[i - 1][1]) * 100) / 100 : 0, status: 'upcoming' as const }));

describe('StopTimeline: major stops by default, minor stops behind a pill', () => {
  it('shows origin, hub and destination with cumulative km, and one pill per run of minor stops', () => {
    render(<StopTimeline stops={stops} />);
    for (const i of [0, 4, 6]) expect(screen.getByTestId(`stop-${i}`)).toBeInTheDocument();
    for (const i of [1, 2, 3, 5]) expect(screen.queryByTestId(`stop-${i}`)).toBeNull();
    expect(screen.getByTestId('cum-0')).toHaveTextContent('0.0 km');
    expect(screen.getByTestId('cum-4')).toHaveTextContent('14.0 km');
    expect(screen.getByRole('button', { name: /show 3 stops/i })).toHaveTextContent(/•••\s*3 stops\s*•\s*\+14\.0 km/);
    expect(screen.getByRole('button', { name: /show 1 stop \(/i })).toHaveTextContent(/•••\s*1 stop\s*•\s*\+11\.0 km/);
  });

  it('only an intermediate major hub gets the green badge', () => {
    render(<StopTimeline stops={stops} />);
    expect(screen.getAllByTestId('major-badge')).toHaveLength(1);
    expect(within(screen.getByTestId('stop-4')).getByTestId('major-badge')).toHaveTextContent('Major hub');
  });

  it('clicking the pill shows that segment\'s minor stops inline with their own +km; clicking again hides them', () => {
    render(<StopTimeline stops={stops} />);
    const pill = screen.getByRole('button', { name: /show 3 stops/i });
    fireEvent.click(pill);
    expect(pill).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('stop-1')).toHaveTextContent('Alpha');
    expect(screen.getByTestId('stop-1')).toHaveAttribute('data-tier', 'minor');
    expect(screen.getByTestId('seg-1')).toHaveTextContent('+3.2 km');
    expect(screen.getByTestId('seg-2')).toHaveTextContent('+3.7 km');
    expect(screen.getByTestId('seg-3')).toHaveTextContent('+2.5 km');
    expect(screen.getByTestId('seg-4')).toHaveTextContent('+4.6 km'); // hub: from the minor stop before it, now on screen
    expect(screen.queryByTestId('stop-5')).toBeNull(); // the other segment stays closed
    fireEvent.click(pill);
    expect(screen.queryByTestId('stop-1')).toBeNull();
  });

  it('the other pill is independent, and "Show all" opens every segment', () => {
    render(<StopTimeline stops={stops} />);
    fireEvent.click(screen.getByRole('button', { name: /show 1 stop \(/i }));
    expect(screen.getByTestId('stop-5')).toHaveTextContent('Delta');
    expect(screen.queryByTestId('stop-1')).toBeNull();
    fireEvent.click(screen.getByTestId('resolved-stops-toggle-all'));
    for (let i = 0; i < 7; i++) expect(screen.getByTestId(`stop-${i}`)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('resolved-stops-toggle-all'));
    expect(screen.queryByTestId('stop-1')).toBeNull();
  });

  it('a trip with no tiers (older trips) lists every stop and has no pills', () => {
    render(<StopTimeline stops={stops.map(({ tier: _t, ...s }) => (void _t, s))} />);
    for (let i = 0; i < 7; i++) expect(screen.getByTestId(`stop-${i}`)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('ConductorTimeline: the segment the bus is in stays open', () => {
  const reached = (n: number) => stops.map((s, i) => ({ ...s, status: i < n ? ('reached' as const) : s.status }));
  it('the bus between Alpha and Beta: that segment is open and locked, the later segment is a pill', () => {
    render(<ConductorTimeline stops={reached(2)} currentKm={4} speedKmh={30} />); // Origin, Alpha passed; Beta next
    expect(screen.getByTestId('tl-2')).toHaveAttribute('data-state', 'next');
    expect(screen.getByTestId('tl-1')).toHaveAttribute('data-state', 'reached');
    expect(screen.getByTestId('tl-3')).toBeInTheDocument();
    expect(screen.queryByTestId('tl-5')).toBeNull();
    const open = screen.getByRole('button', { name: /hide 3 stops/i });
    expect(open).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /show 1 stop/i }));
    expect(screen.getByTestId('tl-5')).toHaveTextContent('Delta');
  });
  it('trips without tiers behave exactly as before (no pills)', () => {
    render(<ConductorTimeline stops={reached(1).map(({ tier: _t, ...s }) => (void _t, s))} currentKm={0} speedKmh={0} />);
    expect(screen.queryByRole('button')).toBeNull();
    for (let i = 0; i < 7; i++) expect(screen.getByTestId(`tl-${i}`)).toBeInTheDocument();
  });
});

describe('LiveStrip: the passenger\'s boarding stop, destination and the bus are never hidden', () => {
  const trip = { id: 't', plate: 'WB 1', operator: 'X', status: 'ACTIVE', stops, currentKm: 7.5, speedKmh: 30 } as unknown as Trip;
  const match = (boardIdx: number, destIdx: number) => ({ trip, boardIdx, destIdx, boardStop: stops[boardIdx], destStop: stops[destIdx] }) as unknown as Match;
  it('boarding at a minor stop opens its segment; other segments stay folded', () => {
    render(<LiveStrip match={match(1, 6)} etaFor={() => null} />);
    expect(screen.getAllByText('Alpha').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Gamma').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Delta')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /show 1 stop/i })).toBeInTheDocument();
  });
});
