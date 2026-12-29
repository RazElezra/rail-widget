import { describe, expect, it } from 'vitest';
import { alarmDue, alarmEta, alarmPostponed, estimatePosition, type Stop, type Trip } from '../src/index.js';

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
const eta = (now: number, delay: number, readAgoMin: number | null) =>
  alarmEta(trip, estimatePosition(trip, now, { delays: { '634': delay }, fetchedAt: readAgoMin == null ? null : now - readAgoMin * MIN }, opts));

describe('alarmEta', () => {
  it('uses the shown estimate when the data is live', () => {
    expect(eta(t('10:36'), 7, 3)).toBe(t('10:49'));
  });

  it('assumes the train caught up when the data is old, so the alert never comes late', () => {
    // The morning of 2 Dec: 7 min late per a reading 36 min old; it really arrived about on time.
    expect(eta(t('10:36'), 7, 36)).toBe(t('10:42'));
    expect(eta(t('10:36'), 7, 12)).toBe(t('10:42'));
  });

  it('comes at most 10 minutes early', () => {
    expect(eta(t('10:36'), 25, 20)).toBe(t('10:42') + 15 * MIN);
  });

  it('respects a custom limit', () => {
    const p = estimatePosition(trip, t('10:36'), { delays: { '634': 8 }, fetchedAt: t('10:00') }, opts);
    expect(alarmEta(trip, p, { maxEarlyMinutes: 3 })).toBe(t('10:47'));
  });

  it('never moves an on-time or early train', () => {
    expect(eta(t('10:36'), 0, 30)).toBe(t('10:42'));
    expect(eta(t('10:36'), -2, 30)).toBe(t('10:40'));
  });

  it('with no live data at all it is the timetable', () => {
    expect(alarmEta(trip, estimatePosition(trip, t('10:36'), { delays: {}, fetchedAt: null }, opts))).toBe(t('10:42'));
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
  const now = t('10:37');
  it('sets the alert again only after a big new delay', () => {
    expect(alarmPostponed(now + 5 * MIN, now, 5)).toBe(false);
    expect(alarmPostponed(now + 10 * MIN, now, 5)).toBe(false);
    expect(alarmPostponed(now + 11 * MIN, now, 5)).toBe(true);
  });
});
