import { describe, expect, it } from 'vitest';
import type { WidgetState } from '../src/shared';
import { restoreTrip } from '../src/main/restore';

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 12, 10);

function savedTrip(arrival = NOW - 40 * MIN, delays: Record<string, number> = { B: 60 }): WidgetState {
  return {
    trip: {
      id: 'saved-trip',
      legs: [
        {
          trainNumber: 'A',
          stops: [
            { stationId: 'origin', name: 'Origin', arrival: null, departure: NOW - 120 * MIN },
            { stationId: 'change', name: 'Change', arrival: NOW - 90 * MIN, departure: null },
          ],
        },
        {
          trainNumber: 'B',
          stops: [
            { stationId: 'change', name: 'Change', arrival: null, departure: NOW - 80 * MIN },
            { stationId: 'destination', name: 'Destination', arrival, departure: null },
          ],
        },
      ],
    },
    realtime: { delays, fetchedAt: NOW - 5 * MIN },
    checkedAt: NOW - MIN,
    thresholds: { liveForMinutes: 10, estimatedForMinutes: 25 },
  };
}

describe('restoreTrip', () => {
  it('restores a late trip even when scheduled arrival was more than 30 minutes ago', () => {
    const saved = savedTrip();
    const before = structuredClone(saved);
    expect(restoreTrip(saved, NOW)).toBe(saved);
    expect(saved).toEqual(before);
  });

  it('expires the same trip without a saved delay', () => {
    expect(restoreTrip(savedTrip(NOW - 40 * MIN, {}), NOW)).toBeNull();
  });

  it('uses only the final train’s delay, not an earlier leg’s delay', () => {
    expect(restoreTrip(savedTrip(NOW - 40 * MIN, { A: 120 }), NOW)).toBeNull();
    const saved = savedTrip(NOW - 40 * MIN, { A: 0, B: 60 });
    expect(restoreTrip(saved, NOW)).toBe(saved);
  });

  it('keeps the existing retention allowance for on-time trips', () => {
    const saved = savedTrip(NOW - 20 * MIN, { B: 0 });
    expect(restoreTrip(saved, NOW)).toBe(saved);
    expect(restoreTrip(savedTrip(NOW - 31 * MIN, { B: 0 }), NOW)).toBeNull();
  });

  it('expires exactly 30 minutes after delayed arrival, but not one millisecond earlier', () => {
    const saved = savedTrip();
    const expiry = NOW - 40 * MIN + 60 * MIN + 30 * MIN;
    expect(restoreTrip(saved, expiry - 1)).toBe(saved);
    expect(restoreTrip(saved, expiry)).toBeNull();
    expect(restoreTrip(saved, expiry + 1)).toBeNull();
  });

  it('keeps the strict expiry boundary when the final delay is missing', () => {
    const saved = savedTrip(NOW - 30 * MIN, {});
    expect(restoreTrip(saved, NOW - 1)).toBe(saved);
    expect(restoreTrip(saved, NOW)).toBeNull();
  });

  it('does not let negative delays shorten the retention allowance', () => {
    const saved = savedTrip(NOW - 20 * MIN, { B: -20 });
    expect(restoreTrip(saved, NOW)).toBe(saved);
  });

  it.each([NaN, Infinity, -Infinity])('treats a non-finite delay (%s) as unknown', (delay) => {
    expect(restoreTrip(savedTrip(NOW - 40 * MIN, { B: delay }), NOW)).toBeNull();
    const saved = savedTrip(NOW - 20 * MIN, { B: delay });
    expect(restoreTrip(saved, NOW)).toBe(saved);
  });

  it('does not retain a corrupt delay that overflows the expected arrival', () => {
    expect(restoreTrip(savedTrip(NOW - 40 * MIN, { B: Number.MAX_VALUE }), NOW)).toBeNull();
  });

  it('handles legacy snapshots without a delay map', () => {
    const saved = savedTrip();
    const legacy = { ...saved, realtime: { fetchedAt: null } } as WidgetState;
    expect(restoreTrip(legacy, NOW)).toBeNull();
  });

  it('does not restore absent trips or trips without a final arrival', () => {
    expect(restoreTrip(null, NOW)).toBeNull();
    expect(restoreTrip({ trip: null, realtime: { delays: {}, fetchedAt: null } }, NOW)).toBeNull();
    const saved = savedTrip();
    saved.trip!.legs = [];
    expect(restoreTrip(saved, NOW)).toBeNull();
    const noArrival = savedTrip();
    noArrival.trip!.legs.at(-1)!.stops.at(-1)!.arrival = null;
    expect(restoreTrip(noArrival, NOW)).toBeNull();
  });

  it.each([NaN, Infinity, -Infinity])('rejects a non-finite scheduled arrival (%s)', (arrival) => {
    expect(restoreTrip(savedTrip(arrival), NOW)).toBeNull();
  });
});
