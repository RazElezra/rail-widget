import { describe, expect, it } from 'vitest';
import { alarmDue, alarmEta, estimatePosition, type Realtime, type Trip } from '@rail/core';
import { StrideSource, type RideStopRow, type VehicleLocationRow } from '../src/stride.js';

const MIN = 60_000;
const DAY = Date.UTC(2026, 10, 30, 8);
const time = (minutes: number) => DAY + minutes * MIN;

function makeRide(id = 1, times = [0, 11, 60]): RideStopRow[] {
  return times.map((minute, i) => ({
    gtfs_ride_id: id,
    arrival_time: new Date(time(minute - (i === 1 ? 1 : 0))).toISOString(),
    departure_time: new Date(time(minute)).toISOString(),
    stop_sequence: i + 1,
    pickup_type: 0,
    drop_off_type: 0,
    gtfs_stop__code: id * 10 + i,
    gtfs_stop__name: `S${id * 10 + i}`,
    gtfs_stop__lat: 32 + i * 0.1,
    gtfs_stop__lon: 34.8,
    gtfs_route__line_ref: id * 10,
  }));
}

function makeTrip(ride: RideStopRow[], trainNumber = `ride:${ride[0].gtfs_ride_id}`): Trip {
  return {
    id: `trip-${ride[0].gtfs_ride_id}`,
    legs: [{
      trainNumber,
      ref: { rideId: ride[0].gtfs_ride_id, lineRef: ride[0].gtfs_route__line_ref },
      stops: ride.map((row, i) => ({
        stationId: String(row.gtfs_stop__code),
        name: row.gtfs_stop__name,
        arrival: i === 0 ? null : Date.parse(row.arrival_time),
        departure: i === ride.length - 1 ? null : Date.parse(row.departure_time),
      })),
    }],
  };
}

function point(ride: RideStopRow[], atStop: number, minute: number): VehicleLocationRow {
  return {
    recorded_at_time: new Date(time(minute)).toISOString(),
    lat: ride[atStop].gtfs_stop__lat,
    lon: ride[atStop].gtfs_stop__lon,
    velocity: 0,
    siri_ride__journey_ref: `2026-11-30-${ride[0].gtfs_ride_id * 100}`,
    siri_ride__scheduled_start_time: ride[0].departure_time,
  };
}

function setup(rides = [makeRide()]) {
  let now = time(16);
  const locations = new Map<number, VehicleLocationRow[]>();
  const get = async (url: string) => {
    const q = new URL(url).searchParams;
    if (url.includes('/gtfs_ride_stops/')) return rides.find((ride) => ride[0].gtfs_ride_id === Number(q.get('gtfs_ride_ids'))) ?? [];
    return locations.get(Number(q.get('siri_routes__line_ref')) / 10) ?? [];
  };
  return {
    source: new StrideSource('https://stride.test', get, () => now),
    locations,
    setNow: (minute: number) => { now = time(minute); },
  };
}

describe('a train leaving a station, still near it (train 662, 30 Dec)', () => {
  const near = (ride: RideStopRow[], minute: number, meters: number) => ({ ...point(ride, 1, minute), lat: 32.1 + meters / 111_195 });

  it('is not late by the time since it left', async () => {
    const ride = makeRide(); // at the second station from minute 10 to 11
    const { source, locations } = setup([ride]);
    const before = [near(ride, 11, 20), near(ride, 10, 0), near(ride, 8, -3000)];
    locations.set(1, [near(ride, 13, 450), near(ride, 12, 200), ...before]);
    expect(await source.fetchRealtime(makeTrip(ride))).toMatchObject({ delays: { '100': 0 }, fetchedAt: time(13) });
  });

  it('keeps the delay of a train that stood there long, and then moved on', async () => {
    const ride = makeRide();
    const { source, locations, setNow } = setup([ride]);
    const stood = Array.from({ length: 16 }, (_, i) => near(ride, 25 - i, 0)); // minutes 10 to 25
    locations.set(1, [near(ride, 26, 300), ...stood, near(ride, 8, -3000)]);
    setNow(27);
    expect(await source.fetchRealtime(makeTrip(ride))).toMatchObject({ delays: { '100': 14 }, fetchedAt: time(26) });
  });
});

describe('a train the feed never shows leaving its first station', () => {
  const standing = (ride: RideStopRow[], from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => point(ride, 0, to - i));

  it('has no position and no delay, only its number, and forgets a false delay saved before', async () => {
    const ride = makeRide();
    const trip = makeTrip(ride);
    const { source, locations, setNow } = setup([ride]);
    locations.set(1, standing(ride, -18, 7)); // then it disappears from the feed
    setNow(45);
    const rt = await source.fetchRealtime(trip, { delays: { 'ride:1': 7 }, fetchedAt: time(7) });
    expect(trip.legs[0].trainNumber).toBe('100');
    expect(rt).toEqual({ delays: {}, fetchedAt: null, observedAtByTrain: { '100': null } });
    // Later its points leave the time window too.
    locations.set(1, []);
    setNow(58);
    expect(await source.fetchRealtime(trip, rt)).toEqual({ delays: {}, fetchedAt: null, observedAtByTrain: { '100': null } });
  });

  it('is not "on time" when it disappeared before its departure time', async () => {
    const ride = makeRide();
    const { source, locations, setNow } = setup([ride]);
    const trip = makeTrip(ride);
    locations.set(1, standing(ride, -10, -1));
    setNow(12); // the feed can simply be this late
    const first = await source.fetchRealtime(trip);
    expect(first).toMatchObject({ delays: { '100': 0 }, fetchedAt: time(-1) });
    setNow(25);
    expect(await source.fetchRealtime(trip, first)).toEqual({ delays: {}, fetchedAt: null, observedAtByTrain: { '100': null } });
  });

  it('gets its position and delay as soon as it is seen on the way', async () => {
    const ride = makeRide();
    const trip = makeTrip(ride);
    const { source, locations, setNow } = setup([ride]);
    locations.set(1, standing(ride, -5, 9));
    setNow(12);
    const before = await source.fetchRealtime(trip);
    expect(before.delays).toEqual({});
    locations.set(1, [point(ride, 1, 19), ...standing(ride, -5, 9)]);
    setNow(22);
    expect(await source.fetchRealtime(trip, before)).toMatchObject({ delays: { '100': 9 }, fetchedAt: time(19) });
  });

  it('ignores a point at a station the train cannot have reached yet (the train 652 case)', async () => {
    const ride = makeRide(); // last station at minute 60
    const trip = makeTrip(ride);
    const { source, locations } = setup([ride]);
    const good = [point(ride, 1, 13), { ...point(ride, 1, 10), lat: 32.05 }];
    locations.set(1, [point(ride, 2, 15), ...good]); // newest
    expect(await source.fetchRealtime(trip)).toMatchObject({ delays: { '100': 3 }, fetchedAt: time(13) });
    // Also when it is an older point and the train is between stations now.
    const other = setup([ride]);
    other.locations.set(1, [{ ...point(ride, 1, 15), lat: 32.05 }, point(ride, 2, 14), { ...point(ride, 1, 13), lat: 32.04 }]);
    expect(await other.source.fetchRealtime(makeTrip(ride))).toEqual({ delays: {}, fetchedAt: time(15), observedAtByTrain: { '100': time(15) } });
  });

  it('stood too long at the first station, then seen on the way: a position, but no invented delay', async () => {
    const ride = makeRide();
    const { source, locations } = setup([ride]);
    locations.set(1, [{ ...point(ride, 0, 10), lat: 32.05 }, ...standing(ride, -5, 8)]);
    expect(await source.fetchRealtime(makeTrip(ride))).toEqual({ delays: {}, fetchedAt: time(10), observedAtByTrain: { '100': time(10) } });
  });

  it('frozen at a station on the way, arrival not seen: no invented delay', async () => {
    const ride = makeRide(); // at the second station from minute 10 to 11
    const { source, locations, setNow } = setup([ride]);
    locations.set(1, Array.from({ length: 13 }, (_, i) => point(ride, 1, 22 - i))); // minutes 10 to 22
    setNow(24);
    expect(await source.fetchRealtime(makeTrip(ride))).toEqual({ delays: {}, fetchedAt: time(10), observedAtByTrain: { '100': time(10) } });
  });

  it('keeps a saved position that has no delay after a restart', async () => {
    const saved = { delays: {}, fetchedAt: time(15), observedAtByTrain: { '100': time(15) } };
    expect(await setup().source.fetchRealtime(makeTrip(makeRide(), '100'), saved)).toEqual(saved);
  });

  it('on the second train, does not show the position of the first one as its own', async () => {
    const a = makeRide(1, [0, 11, 20]);
    const b = makeRide(2, [25, 36, 60]);
    const trip = makeTrip(a);
    trip.legs.push(makeTrip(b).legs[0]);
    const { source, locations, setNow } = setup([a, b]);
    locations.set(1, [point(a, 2, 21)]);
    setNow(23); // waiting for the second train
    expect((await source.fetchRealtime(trip)).fetchedAt).toBe(time(21));
    locations.set(1, [point(a, 2, 38)]);
    locations.set(2, standing(b, 15, 33));
    setNow(40);
    expect((await source.fetchRealtime(trip)).fetchedAt).toBeNull();
  });

  it('between stations with no station seen yet: a position, but no delay', async () => {
    const ride = makeRide();
    const { source, locations } = setup([ride]);
    locations.set(1, [{ ...point(ride, 1, 15), lat: 32.15 }]);
    expect(await source.fetchRealtime(makeTrip(ride))).toEqual({ delays: {}, fetchedAt: time(15), observedAtByTrain: { '100': time(15) } });
  });
});

describe('realtime data disappearing', () => {
  it('retains the cached delay and GPS age through repeated empty responses', async () => {
    const ride = makeRide();
    const trip = makeTrip(ride);
    const { source, locations, setNow } = setup([ride]);
    locations.set(1, [point(ride, 1, 15)]);
    const first = await source.fetchRealtime(trip);
    expect(first.delays['100']).toBe(4);
    expect(first.fetchedAt).toBe(time(15));
    expect(estimatePosition(trip, time(16), first).confidence).toBe('live');

    locations.set(1, []);
    setNow(20);
    const missing = await source.fetchRealtime(trip);
    expect(missing).toEqual(first);
    expect(estimatePosition(trip, time(20), missing).confidence).toBe('estimated');
    setNow(40);
    const stillMissing = await source.fetchRealtime(trip);
    expect(stillMissing).toEqual(first);
    const position = estimatePosition(trip, time(40), stillMissing);
    expect(position.confidence).toBe('uncertain');
    expect(position.destinationEta).toBe(time(64));
  });

  it('keeps an empty initial response as schedule-only rather than inventing a reading', async () => {
    const { source } = setup();
    const rt = await source.fetchRealtime(makeTrip(makeRide()));
    expect(rt.delays).toEqual({});
    expect(rt.fetchedAt).toBeNull();
  });

  it('restores a legacy saved delay and timestamp when the first response is empty', async () => {
    const trip = makeTrip(makeRide(), '100');
    const saved: Realtime = JSON.parse(JSON.stringify({ delays: { '100': 9 }, fetchedAt: time(5) }));
    const { source } = setup();
    const rt = await source.fetchRealtime(trip, saved);
    expect(rt.delays).toEqual(saved.delays);
    expect(rt.fetchedAt).toBe(time(5));
    expect(rt.observedAtByTrain).toEqual({ '100': time(5) });
    // The restored reading must also be available to later callers without a snapshot.
    expect(await source.fetchRealtime(trip)).toEqual(rt);
    expect(saved).toEqual({ delays: { '100': 9 }, fetchedAt: time(5) });
  });

  it('preserves a restored delay when the first GPS point is between stations', async () => {
    const ride = makeRide();
    const trip = makeTrip(ride, '100');
    const { source, locations } = setup([ride]);
    locations.set(1, [{ ...point(ride, 1, 15), lat: 32.15 }]);
    const rt = await source.fetchRealtime(trip, { delays: { '100': 9 }, fetchedAt: time(5) });
    expect(rt.delays).toEqual({ '100': 9 });
    expect(rt.fetchedAt).toBe(time(15));
  });

  it('allows an explicit on-time reading to clear a previous delay', async () => {
    const ride = makeRide();
    const trip = makeTrip(ride);
    const { source, locations, setNow } = setup([ride]);
    locations.set(1, [point(ride, 0, 4)]);
    setNow(5);
    const first = await source.fetchRealtime(trip);
    expect(first.delays['100']).toBe(4);
    setNow(16);
    locations.set(1, [point(ride, 1, 11)]);
    const onTime = await source.fetchRealtime(trip, first);
    expect(onTime.delays['100']).toBe(0);
    expect(onTime.fetchedAt).toBe(time(11));
  });

  it('moves a retained delay and its timestamp to the resolved train-number key', async () => {
    const ride = makeRide();
    const trip = makeTrip(ride);
    const { source, locations } = setup([ride]);
    const previous: Realtime = {
      delays: { 'ride:1': 9, unrelated: 20 },
      fetchedAt: time(5),
      observedAtByTrain: { 'ride:1': time(5), unrelated: time(10) },
    };
    locations.set(1, [{ ...point(ride, 1, 15), lat: 32.15 }]);
    const rt = await source.fetchRealtime(trip, previous);
    expect(trip.legs[0].trainNumber).toBe('100');
    expect(rt.delays).toEqual({ '100': 9 });
    expect(rt.observedAtByTrain).toEqual({ '100': time(15) });
    expect(previous.delays).toEqual({ 'ride:1': 9, unrelated: 20 });
  });

  it('does not refresh the current leg when only another leg has new GPS points', async () => {
    const a = makeRide(1, [0, 11, 20]);
    const b = makeRide(2, [25, 36, 60]);
    const trip = makeTrip(a);
    trip.legs.push(makeTrip(b).legs[0]);
    const { source, locations, setNow } = setup([a, b]);
    locations.set(1, [point(a, 1, 15)]);
    locations.set(2, [point(b, 0, 16)]);
    const first = await source.fetchRealtime(trip);
    expect(first.fetchedAt).toBe(time(15));

    locations.set(1, []);
    locations.set(2, [point(b, 0, 20)]);
    setNow(20);
    const missingFirst = await source.fetchRealtime(trip, first);
    expect(missingFirst.delays['100']).toBe(4);
    expect(missingFirst.observedAtByTrain).toEqual({ '100': time(15), '200': time(20) });
    expect(missingFirst.fetchedAt).toBe(time(15));

    locations.set(1, [point(a, 2, 35)]);
    locations.set(2, []);
    setNow(35);
    const missingSecond = await source.fetchRealtime(trip, missingFirst);
    expect(missingSecond.fetchedAt).toBe(time(20));
    expect(missingSecond.observedAtByTrain).toEqual({ '100': time(35), '200': time(20) });
  });

  it('uses per-train saved timestamps instead of the aggregate timestamp after restart', async () => {
    const trip = makeTrip(makeRide(), '100');
    const { source } = setup();
    const previous: Realtime = {
      delays: { '100': 9 },
      fetchedAt: time(15),
      observedAtByTrain: { '100': time(5) },
    };
    const rt = await source.fetchRealtime(trip, previous);
    expect(rt.fetchedAt).toBe(time(5));
  });

  it('does not borrow aggregate freshness for a train whose per-train timestamp is unknown', async () => {
    const trip = makeTrip(makeRide(), '100');
    const { source } = setup();
    const rt = await source.fetchRealtime(trip, {
      delays: { '100': 9 },
      fetchedAt: time(15),
      observedAtByTrain: { '100': null },
    });
    expect(rt.delays['100']).toBe(9);
    expect(rt.fetchedAt).toBeNull();
  });

  it('does not reuse another ride’s delay even if its train number is the same', async () => {
    const a = makeRide(1);
    const b = makeRide(2);
    const { source, locations } = setup([a, b]);
    locations.set(1, [point(a, 1, 15)]);
    await source.fetchRealtime(makeTrip(a));
    const rt = await source.fetchRealtime(makeTrip(b, '100'));
    expect(rt.delays).toEqual({});
    expect(rt.fetchedAt).toBeNull();
  });

  it('does not let an older snapshot replace a more recent cached reading', async () => {
    const ride = makeRide();
    const trip = makeTrip(ride);
    const { source, locations } = setup([ride]);
    locations.set(1, [point(ride, 1, 15)]);
    await source.fetchRealtime(trip);
    locations.set(1, []);
    const rt = await source.fetchRealtime(trip, { delays: { '100': 9 }, fetchedAt: time(5) });
    expect(rt.delays['100']).toBe(4);
    expect(rt.fetchedAt).toBe(time(15));
  });

  it('still rings the arrival alarm on time when the GPS data disappears', async () => {
    const ride = makeRide(); // arrives at minute 60
    const trip = makeTrip(ride);
    const { source, locations, setNow } = setup([ride]);
    locations.set(1, [point(ride, 1, 26)]); // 15 minutes late
    setNow(26);
    let rt = await source.fetchRealtime(trip);
    locations.set(1, []);
    let rang: number | null = null;
    for (let minute = 27; minute <= 70 && rang == null; minute++) {
      setNow(minute);
      rt = await source.fetchRealtime(trip, rt);
      const p = estimatePosition(trip, time(minute), rt, { liveForMinutes: 10, estimatedForMinutes: 25 }); // as in the app
      if (alarmDue(alarmEta(trip, p), p.destinationEta, time(minute), 5)) rang = minute;
    }
    // The delay may be gone by now, so 5 minutes before the timetable, not before minute 75.
    expect(rt.delays['100']).toBe(15);
    expect(rang).toBe(55);
  });
});

describe('the server was down when the train was chosen', () => {
  it('fills in the stations between once it answers', async () => {
    const ride = makeRide();
    const full = makeTrip(ride);
    const { source } = setup([ride]);
    const trip: Trip = { ...full, legs: [{ ...full.legs[0], stops: [full.legs[0].stops[0], full.legs[0].stops[2]] }] };
    await source.fetchRealtime(trip);
    expect(trip.legs[0].stops.map((s) => s.stationId)).toEqual(['10', '11', '12']);
    expect(trip.legs[0].stops[0].arrival).toBeNull();
    expect(trip.legs[0].stops[2].departure).toBeNull();
  });
});

describe('search after midnight', () => {
  const firstDayAsked = async (when: string) => {
    const days: (string | null)[] = [];
    const get = async (url: string) => {
      days.push(new URL(url).searchParams.get('gtfs_stop__date_from'));
      return [];
    };
    await new StrideSource('https://stride.test', get).searchTrips('17016', '17038', new Date(when));
    return days[0];
  };
  it('also asks for trains that left before midnight, which belong to the day before', async () => {
    expect(await firstDayAsked('2026-12-29T00:30:00+02:00')).toBe('2026-12-28');
    expect(await firstDayAsked('2026-12-29T04:00:00+02:00')).toBe('2026-12-28');
  });
  it('asks only for the same day in the daytime', async () => {
    expect(await firstDayAsked('2026-12-29T08:00:00+02:00')).toBe('2026-12-29');
  });
});
