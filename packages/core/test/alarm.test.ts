import { describe, expect, it } from 'vitest';
import { alarmDue, alarmEta, alarmPostponed, estimatePosition, type Position, type Stop, type Trip } from '../src/index.js';

const DAY = Date.UTC(2026, 11, 2);
const MIN = 60_000;
const t = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return DAY + (h * 60 + m) * MIN;
};
const stop = (name: string, arr: string | null, dep: string | null): Stop => ({
  stationId: name,
  name,
  arrival: arr ? t(arr) : null,
  departure: dep ? t(dep) : null,
});

// Rishon -> Yavne, one stop (sample times): due 10:42.
const trip: Trip = {
  id: 'rishon-yavne',
  legs: [{ trainNumber: '634', stops: [stop('Rishon', null, '10:34'), stop('Yavne', '10:42', null)] }],
};
const opts = { liveForMinutes: 10, estimatedForMinutes: 25 };
const eta = (now: number, delay: number, readAgoMin: number | null, minutes = 5) =>
  alarmEta(trip, estimatePosition(trip, now, { delays: { '634': delay }, fetchedAt: readAgoMin == null ? null : now - readAgoMin * MIN }, opts), minutes);

describe('alarmEta', () => {
  it('uses the shown estimate when the data is live', () => {
    expect(eta(t('10:36'), 7, 3)).toBe(t('10:49'));
    expect(eta(t('10:36'), 7, 3, 2)).toBe(t('10:49'));
  });

  it.each([5, 10, 15, 20])('set to %i minutes, with data a little old: at most 1 minute before the screen says', (minutes) => {
    expect(eta(t('10:36'), 7, 12, minutes)).toBe(t('10:48'));
    expect(eta(t('10:36'), 1, 12, minutes)).toBe(t('10:42'));
  });

  it('train 662, 30 Dec: 2 minutes late, set to 5: rings when the screen says 6, not 7', () => {
    const rings = (shown: number) => alarmDue(eta(t('10:44') - shown * MIN, 2, 14), t('10:44'), t('10:44') - shown * MIN, 5);
    expect(rings(7)).toBe(false);
    expect(rings(6)).toBe(true);
  });

  it('set to 2 minutes: assumes the train caught up, up to 10 minutes', () => {
    expect(eta(t('10:36'), 7, 12, 2)).toBe(t('10:42'));
    expect(eta(t('10:36'), 25, 20, 2)).toBe(t('10:42') + 15 * MIN);
  });

  it('goes by the timetable when the delay was last seen long ago', () => {
    // The morning of 2 Dec: 7 min late per a reading 36 min old; it really arrived about on time.
    for (const minutes of [2, 5]) {
      expect(eta(t('10:36'), 7, 36, minutes)).toBe(t('10:42'));
      expect(eta(t('10:36'), 25, 26, minutes)).toBe(t('10:42'));
    }
  });

  it('never moves an on-time or early train', () => {
    expect(eta(t('10:36'), 0, 30)).toBe(t('10:42'));
    expect(eta(t('10:36'), -2, 30)).toBe(t('10:40'));
  });

  it('with no live data at all it is the timetable', () => {
    expect(alarmEta(trip, estimatePosition(trip, t('10:36'), { delays: {}, fetchedAt: null }, opts), 5)).toBe(t('10:42'));
  });
});

describe('alarmDue', () => {
  const eta = t('10:42');
  it('rings from the chosen number of minutes before arrival, not earlier', () => {
    expect(alarmDue(eta, eta, eta - 5 * MIN - 1, 5)).toBe(false);
    expect(alarmDue(eta, eta, eta - 5 * MIN, 5)).toBe(true);
    expect(alarmDue(eta, eta, eta - 1 * MIN, 5)).toBe(true); // the computer slept over the exact time
  });

  it('still rings when only the careful estimate has passed', () => {
    expect(alarmDue(eta, eta + 7 * MIN, eta + 1 * MIN, 5)).toBe(true);
  });

  it('does not ring after the trip or when it is off', () => {
    expect(alarmDue(eta, eta, eta, 5)).toBe(false);
    expect(alarmDue(eta, eta, eta - 1 * MIN, 0)).toBe(false);
  });
});

describe('alarmPostponed', () => {
  const pos = (confidence: Position['confidence'], eta: number) => ({ confidence, destinationEta: eta }) as Position;
  const now = t('10:35');
  const rangFor = t('10:40');

  it('sets the alert again after a big new delay', () => {
    expect(alarmPostponed(rangFor, pos('live', t('10:55')), now, 5)).toBe(true);
  });

  it('not for a small delay, or when the arrival is still near', () => {
    expect(alarmPostponed(rangFor, pos('live', t('10:45')), now, 5)).toBe(false);
    expect(alarmPostponed(rangFor, pos('live', t('10:46')), t('10:39'), 5)).toBe(false);
  });

  it('not when the data only gets older and newer, with the same delay', () => {
    // 10 minutes late all along. With old data the alert came early, for 10:40 instead of 10:50.
    const shown = t('10:50');
    for (const c of ['live', 'estimated', 'live', 'estimated'] as const) {
      expect(alarmPostponed(shown, pos(c, shown), now, 5)).toBe(false);
    }
  });

  it('not by old data', () => {
    expect(alarmPostponed(rangFor, pos('estimated', t('10:55')), now, 5)).toBe(false);
  });
});
