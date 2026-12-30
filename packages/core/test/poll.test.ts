import { describe, expect, it } from 'vitest';
import { nextPollDelay, type Trip } from '../src/index.js';

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 30, 8, 0);
const trip: Trip = {
  id: 't',
  legs: [
    {
      trainNumber: '1',
      stops: [
        { stationId: 'a', name: 'A', arrival: null, departure: T0 },
        { stationId: 'b', name: 'B', arrival: T0 + 30 * MIN, departure: null },
      ],
    },
  ],
};

describe('nextPollDelay', () => {
  it('every minute while the train runs', () => expect(nextPollDelay(trip, T0 + 10 * MIN)).toBe(MIN));
  it('every minute close to departure', () => expect(nextPollDelay(trip, T0 - 10 * MIN)).toBe(MIN));
  it('rarely while departure is far away', () => expect(nextPollDelay(trip, T0 - 60 * MIN)).toBe(5 * MIN));
  it('wakes up in time when departure gets close', () => {
    // 17 minutes before departure: next check 2 min (when it becomes "close") + 1 min, not 5.
    expect(nextPollDelay(trip, T0 - 17 * MIN)).toBe(3 * MIN);
  });
  it('keeps polling a little after arrival', () => expect(nextPollDelay(trip, T0 + 49 * MIN)).toBe(MIN));
  it('stops after arrival + grace', () => expect(nextPollDelay(trip, T0 + 51 * MIN)).toBeNull());
  it('a late train is polled longer', () => expect(nextPollDelay(trip, T0 + 51 * MIN, 8)).toBe(MIN));
});
