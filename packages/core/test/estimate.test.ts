import { describe, expect, it } from 'vitest';
import { estimatePosition, type Stop, type Trip } from '../src/index.js';

const DAY = Date.UTC(2026, 10, 30);
const t = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return DAY + (h * 60 + m) * 60_000;
};
const stop = (name: string, arr: string | null, dep: string | null): Stop => ({
  stationId: name,
  name,
  arrival: arr ? t(arr) : null,
  departure: dep ? t(dep) : null,
});

// Haifa -> Tel Aviv, direct (sample times, not a real timetable)
const direct: Trip = {
  id: 'direct',
  legs: [
    {
      trainNumber: '123',
      stops: [
        stop('Haifa', null, '08:15'),
        stop('Hof HaCarmel', '08:23', '08:24'),
        stop('Binyamina', '08:43', '08:44'),
        stop('Netanya', '09:02', '09:03'),
        stop('Herzliya', '09:14', '09:15'),
        stop('Tel Aviv', '09:24', null),
      ],
    },
  ],
};

// Netanya -> Tel Aviv, then change to a train to Jerusalem
const withTransfer: Trip = {
  id: 'transfer',
  legs: [
    { trainNumber: 'A', stops: [stop('Netanya', null, '09:03'), stop('Herzliya', '09:14', '09:15'), stop('Tel Aviv', '09:24', null)] },
    { trainNumber: 'B', stops: [stop('Tel Aviv', null, '09:35'), stop('Ben Gurion', '09:45', '09:46'), stop('Jerusalem', '10:10', null)] },
  ],
};

const live = (now: number, delays: Record<string, number> = {}) => ({ delays, fetchedAt: now });

describe('estimatePosition – direct trip', () => {
  it('before departure', () => {
    const p = estimatePosition(direct, t('08:00'), live(t('08:00')));
    expect(p.state).toBe('before');
    expect(p.at).toEqual({ leg: 0, stop: 0 });
    expect(p.tripProgress).toBe(0);
  });

  it('dwelling at a station', () => {
    const p = estimatePosition(direct, t('08:43') + 30_000, live(t('08:43')));
    expect(p.state).toBe('dwelling');
    expect(p.at.stop).toBe(2);
    expect(p.next.stop).toBe(3);
  });

  it('halfway between two stations', () => {
    // Binyamina dep 08:44 -> Netanya arr 09:02, 18 minutes. 08:53 = halfway.
    const p = estimatePosition(direct, t('08:53'), live(t('08:53')));
    expect(p.state).toBe('moving');
    expect(p.at.stop).toBe(2);
    expect(p.next.stop).toBe(3);
    expect(p.segmentProgress).toBeCloseTo(0.5, 5);
    expect(p.nextEta).toBe(t('09:02'));
  });

  it('applies the delay', () => {
    // With 5 minutes delay, at 08:53 the train only left Binyamina 4 minutes ago (dep 08:49).
    const p = estimatePosition(direct, t('08:53'), live(t('08:53'), { '123': 5 }));
    expect(p.segmentProgress).toBeCloseTo(4 / 18, 5);
    expect(p.nextEta).toBe(t('09:07'));
    expect(p.destinationEta).toBe(t('09:29'));
  });

  it('still on the way when it is late, past the scheduled arrival', () => {
    const p = estimatePosition(direct, t('09:26'), live(t('09:26'), { '123': 5 }));
    expect(p.state).toBe('moving');
    expect(p.next.stop).toBe(5);
  });

  it('arrived', () => {
    const p = estimatePosition(direct, t('09:30'), live(t('09:30')));
    expect(p.state).toBe('arrived');
    expect(p.tripProgress).toBe(1);
  });

  it('the arrival counts as seen only when the train was seen at the destination', () => {
    const seen = (now: string, arrivalSeen?: boolean, delay = 0) =>
      estimatePosition(direct, t(now), { delays: { '123': delay }, fetchedAt: t(now), arrivalSeen }).arrivalSeen;
    expect(seen('09:38')).toBe(false); // live data, but the train is still on its way
    expect(seen('09:38', false)).toBe(false);
    expect(seen('09:38', true)).toBe(true);
    expect(seen('09:20', true)).toBe(false); // the trip is not over yet
    expect(seen('09:28', true, 6)).toBe(false);
  });

  it('trip progress grows over time', () => {
    const a = estimatePosition(direct, t('08:30'), live(t('08:30'))).tripProgress;
    const b = estimatePosition(direct, t('09:00'), live(t('09:00'))).tripProgress;
    expect(b).toBeGreaterThan(a);
  });
});

describe('estimatePosition – confidence', () => {
  it('schedule only, never fetched: estimated', () => {
    const p = estimatePosition(direct, t('08:53'), { delays: {}, fetchedAt: null });
    expect(p.confidence).toBe('estimated');
    expect(p.staleMinutes).toBeNull();
  });

  it('fresh data: live', () => {
    const p = estimatePosition(direct, t('08:53'), { delays: {}, fetchedAt: t('08:52') });
    expect(p.confidence).toBe('live');
  });

  it('stale between 2 and 15 minutes: estimated', () => {
    const p = estimatePosition(direct, t('08:53'), { delays: {}, fetchedAt: t('08:43') });
    expect(p.confidence).toBe('estimated');
    expect(p.staleMinutes).toBeCloseTo(10);
    expect(p.range).toBeUndefined();
  });

  it('stale over 15 minutes: uncertain, with a range of stops', () => {
    // Last update at 08:30, now 08:55 (25 min stale). Extra assumed delay = 12.5 min.
    const p = estimatePosition(direct, t('08:55'), { delays: {}, fetchedAt: t('08:30') });
    expect(p.confidence).toBe('uncertain');
    expect(p.range).toBeDefined();
    // On schedule: between Binyamina and Netanya. 15 min late: between Hof HaCarmel and Binyamina.
    expect(p.range!.from).toEqual({ leg: 0, stop: 1 });
    expect(p.range!.to).toEqual({ leg: 0, stop: 3 });
  });

  it('thresholds are configurable', () => {
    const p = estimatePosition(direct, t('08:53'), { delays: {}, fetchedAt: t('08:48') }, { liveForMinutes: 10 });
    expect(p.confidence).toBe('live');
  });
});

describe('estimatePosition – transfers', () => {
  it('waiting for the second train', () => {
    const p = estimatePosition(withTransfer, t('09:30'), live(t('09:30')));
    expect(p.state).toBe('transfer');
    expect(p.at).toEqual({ leg: 0, stop: 2 });
    expect(p.next).toEqual({ leg: 1, stop: 1 });
  });

  it('on the second train', () => {
    const p = estimatePosition(withTransfer, t('09:40'), live(t('09:40')));
    expect(p.state).toBe('moving');
    expect(p.at).toEqual({ leg: 1, stop: 0 });
    expect(p.segmentProgress).toBeCloseTo(0.5, 5);
  });

  it('delays are per train', () => {
    // First train 4 min late, second on time.
    const p = estimatePosition(withTransfer, t('09:26'), live(t('09:26'), { A: 4 }));
    expect(p.state).toBe('moving');
    expect(p.next).toEqual({ leg: 0, stop: 2 });
    expect(p.destinationEta).toBe(t('10:10'));
  });

  it('second train late: still in transfer after its scheduled departure', () => {
    const p = estimatePosition(withTransfer, t('09:37'), live(t('09:37'), { B: 6 }));
    expect(p.state).toBe('transfer');
    expect(p.destinationEta).toBe(t('10:16'));
  });
});

describe('validation', () => {
  it('rejects a leg with one stop', () => {
    const bad: Trip = { id: 'x', legs: [{ trainNumber: '1', stops: [stop('A', null, '08:00')] }] };
    expect(() => estimatePosition(bad, t('08:00'), { delays: {}, fetchedAt: null })).toThrow();
  });
});
