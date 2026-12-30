import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { estimatePosition, validateTrip, type Trip } from '@rail/core';
import {
  delayFromLocation,
  isWrongPoint,
  lastKnownDelay,
  readLocations,
  transferTrips,
  mergeOptions,
  directTrips,
  groupRides,
  resolveStation,
  stationsFromRows,
  StrideSource,
  targetedTrips,
  trainNumberFromJourneyRef,
  type RideStopRow,
  type VehicleLocationRow,
} from '../src/stride.js';
import { STATIONS } from '../src/stations.js';

// Real rows from the Stride API (2026-11-30): two Nahariya -> south rides and one Ben Gurion -> Nahariya ride.
const rows: RideStopRow[] = JSON.parse(readFileSync(new URL('./fixtures/stride-ride-stops.json', import.meta.url), 'utf8'));
const HAIFA = '17016';
const TLV = '17038';
const dayStart = Date.parse('2026-11-30T00:00:00Z');
const dayEnd = Date.parse('2026-12-01T00:00:00Z');

describe('Stride parsing', () => {
  it('finds stations by name and by code', () => {
    const st = stationsFromRows(rows);
    expect(resolveStation(st, 'חיפה מרכז')).toBe(HAIFA);
    expect(resolveStation(st, 'תל אביב מרכז')).toBe(TLV);
    expect(resolveStation(st, TLV)).toBe(TLV);
    expect(() => resolveStation(st, 'אילת')).toThrow();
  });

  it('cleans the double apostrophe in names', () => {
    expect(stationsFromRows(rows).some((s) => s.name === 'נתב״ג')).toBe(true);
  });

  it('builds direct Haifa -> Tel Aviv trips only in the right direction', () => {
    const trips = directTrips(rows, HAIFA, TLV, dayStart, dayEnd);
    expect(trips).toHaveLength(2);
    for (const trip of trips) {
      expect(() => validateTrip(trip)).not.toThrow();
      const s = trip.legs[0].stops;
      expect(s[0].stationId).toBe(HAIFA);
      expect(s.at(-1)!.stationId).toBe(TLV);
      expect(s[0].arrival).toBeNull();
      expect(s.at(-1)!.departure).toBeNull();
      expect(s[0].lat).toBeGreaterThan(32);
      // Until live data names the train, the placeholder must not look like a train number.
      expect(trip.legs[0].trainNumber).not.toMatch(/^\d+$/);
    }
    // Tel Aviv -> Haifa uses the third ride.
    expect(directTrips(rows, TLV, HAIFA, dayStart, dayEnd)).toHaveLength(1);
  });

  it('respects the departure window', () => {
    const trips = directTrips(rows, HAIFA, TLV, dayStart, dayEnd);
    const firstDep = trips[0].legs[0].stops[0].departure!;
    expect(directTrips(rows, HAIFA, TLV, firstDep + 1, dayEnd)).toHaveLength(1);
  });

  it('works with the position engine', () => {
    const [trip] = directTrips(rows, HAIFA, TLV, dayStart, dayEnd);
    const mid = (trip.legs[0].stops[0].departure! + trip.legs[0].stops.at(-1)!.arrival!) / 2;
    const p = estimatePosition(trip, mid, { delays: {}, fetchedAt: null });
    expect(['moving', 'dwelling']).toContain(p.state);
  });

  it('reads the train number from the SIRI journey ref', () => {
    expect(trainNumberFromJourneyRef('2026-11-30-27')).toBe('27');
    expect(trainNumberFromJourneyRef('nonsense')).toBe('');
  });
});

describe('delay from a GPS point', () => {
  const ride = groupRides(rows).get(164776799)!; // Ben Gurion -> Nahariya
  const at = (i: number, minutesAfterScheduled: number): VehicleLocationRow => ({
    recorded_at_time: new Date(Date.parse(ride[i].departure_time) + minutesAfterScheduled * 60_000).toISOString(),
    lat: ride[i].gtfs_stop__lat + 0.001, // ~110m away
    lon: ride[i].gtfs_stop__lon,
    velocity: 0,
    siri_ride__journey_ref: '2026-11-30-1',
    siri_ride__scheduled_start_time: ride[0].departure_time,
  });

  it('at a station, late', () => expect(delayFromLocation(at(5, 4), ride)).toBe(4));
  it('waiting at the origin early is not a negative delay', () => expect(delayFromLocation(at(0, -3), ride)).toBeNull());
  it('standing at the terminus after arrival is not a delay', () => expect(delayFromLocation(at(ride.length - 1, 10), ride)).toBeNull());
  it('between stations: unknown', () => {
    const p = { ...at(5, 4), lat: (ride[5].gtfs_stop__lat + ride[6].gtfs_stop__lat) / 2, lon: (ride[5].gtfs_stop__lon + ride[6].gtfs_stop__lon) / 2 };
    expect(delayFromLocation(p, ride)).toBeNull();
  });
});

describe('StrideSource with a fake API', () => {
  it('search + realtime: train number, delay and fetchedAt from the GPS time', async () => {
    const [trip0] = directTrips(rows, HAIFA, TLV, dayStart, dayEnd);
    const rideId = trip0.legs[0].ref!.rideId as number;
    const ride = groupRides(rows).get(rideId)!;
    const haifaIdx = ride.findIndex((s) => String(s.gtfs_stop__code) === HAIFA);
    const recorded = Date.parse(ride[haifaIdx].departure_time) + 3 * 60_000;
    const calls: string[] = [];
    const fake = async (url: string) => {
      calls.push(url);
      const path = new URL(url).pathname;
      const q = new URL(url).searchParams;
      if (path === '/gtfs_ride_stops/list' && q.get('gtfs_ride_ids')) return ride;
      // A sloppy server that ignores the station filter: the client must filter itself.
      if (path === '/gtfs_ride_stops/list' && q.get('gtfs_stop__code')) return rows;
      if (path === '/siri_vehicle_locations/list')
        return [
          {
            recorded_at_time: new Date(recorded).toISOString(),
            lat: ride[haifaIdx].gtfs_stop__lat,
            lon: ride[haifaIdx].gtfs_stop__lon,
            velocity: 0,
            siri_ride__journey_ref: '2026-11-30-157',
            siri_ride__scheduled_start_time: ride[0].departure_time,
          },
        ];
      throw new Error(`unexpected ${url}`);
    };
    const src = new StrideSource('https://stride.test', fake);
    const trips = await src.searchTrips('חיפה מרכז', 'תל אביב מרכז', new Date(dayStart), 24 * 60);
    expect(trips.length).toBe(2);
    const light = trips.find((t) => t.legs[0].ref!.rideId === rideId)!;
    expect(light.legs[0].stops).toHaveLength(2);
    const trip = await src.hydrate(light);
    expect(trip.id).toBe(light.id);
    expect(trip.legs[0].stops.length).toBe(trip0.legs[0].stops.length);
    const rt = await src.fetchRealtime(trip);
    expect(trip.legs[0].trainNumber).toBe('157');
    expect(rt.delays['157']).toBe(3);
    expect(rt.fetchedAt).toBe(recorded);
    expect(calls.every((u) => u.startsWith('https://stride.test/'))).toBe(true);
  });
});

describe('targeted search', () => {
  const codes = (tr: { legs: { ref?: Record<string, string | number> }[] }[]) => tr.map((t) => t.legs[0].ref!.rideId).sort();
  it('finds exactly the same trains as scanning every stop', () => {
    for (const [a, b] of [
      [HAIFA, TLV],
      [TLV, HAIFA],
    ]) {
      const originRows = rows.filter((r) => String(r.gtfs_stop__code) === a);
      const destRows = rows.filter((r) => String(r.gtfs_stop__code) === b);
      const fast = targetedTrips(originRows, destRows, a, b, dayStart, dayEnd);
      expect(codes(fast)).toEqual(codes(directTrips(rows, a, b, dayStart, dayEnd)));
      for (const t of fast) expect(() => validateTrip(t)).not.toThrow();
    }
  });

  it('counts the stations in between from the stop sequence', () => {
    const [fast] = targetedTrips(rows, rows, HAIFA, TLV, dayStart, dayEnd);
    const full = directTrips(rows, HAIFA, TLV, dayStart, dayEnd).find((t) => t.legs[0].ref!.rideId === fast.legs[0].ref!.rideId)!;
    expect(fast.legs[0].ref!.between).toBe(full.legs[0].stops.length - 2);
  });

  it('bundled station list has every station and resolves names', () => {
    expect(STATIONS.length).toBeGreaterThanOrEqual(70);
    expect(resolveStation(STATIONS, 'אשקלון')).toBe('17072');
    expect(STATIONS.find((s) => s.code === '17046')?.city).toBe('תל אביב');
  });
});

describe('search cache', () => {
  it('reuses a search of the same route for 2 minutes, then asks again', async () => {
    let now = dayStart + 8 * 3600_000;
    let calls = 0;
    const fake = async (url: string) => {
      calls++;
      return new URL(url).searchParams.get('gtfs_stop__code') ? rows : [];
    };
    const src = new StrideSource('https://stride.test', fake, () => now);
    // Few direct trains in the fixture, so each search also looks for changes: 4 requests.
    const a = await src.searchTrips(HAIFA, TLV, new Date(dayStart), 24 * 60);
    expect(calls).toBe(4);
    now += 60_000;
    const b = await src.searchTrips(HAIFA, TLV, new Date(dayStart + 30_000), 24 * 60);
    expect(calls).toBe(4); // from cache
    expect(b.map((t) => t.id)).toEqual(a.map((t) => t.id));
    await src.searchTrips(TLV, HAIFA, new Date(dayStart), 24 * 60);
    expect(calls).toBe(8); // other route: not cached
    now += 2 * 60_000;
    await src.searchTrips(HAIFA, TLV, new Date(dayStart + 30_000), 24 * 60);
    expect(calls).toBe(12); // expired
  });

  it('two identical searches at the same time share one request', async () => {
    let calls = 0;
    const fake = async (url: string) => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return new URL(url).searchParams.get('gtfs_stop__code') ? rows : [];
    };
    const src = new StrideSource('https://stride.test', fake);
    const [a, b] = await Promise.all([
      src.searchTrips(HAIFA, TLV, new Date(dayStart), 24 * 60),
      src.searchTrips(HAIFA, TLV, new Date(dayStart), 24 * 60),
    ]);
    expect(calls).toBe(4);
    expect(a).toEqual(b);
  });
});

describe('reading delay from GPS history (frozen GPS)', () => {
  const ride = groupRides(rows).get(164776799)!; // Ben Gurion -> Nahariya
  const MIN = 60_000;
  const arr = (i: number) => Date.parse(ride[i].arrival_time);
  const dep = (i: number) => Date.parse(ride[i].departure_time);
  const pt = (lat: number, lon: number, at: number): VehicleLocationRow => ({
    recorded_at_time: new Date(at).toISOString(),
    lat,
    lon,
    velocity: 0,
    siri_ride__journey_ref: '2026-11-30-1',
    siri_ride__scheduled_start_time: ride[0].departure_time,
  });
  const atStation = (i: number, at: number) => pt(ride[i].gtfs_stop__lat, ride[i].gtfs_stop__lon, at);
  const between = (i: number, at: number) =>
    pt((ride[i].gtfs_stop__lat + ride[i + 1].gtfs_stop__lat) / 2, (ride[i].gtfs_stop__lon + ride[i + 1].gtfs_stop__lon) / 2, at);
  /** Points every minute from `from` to `to` at one place, newest first, after some points on the way there. */
  const history = (place: (at: number) => VehicleLocationRow, from: number, to: number, before: VehicleLocationRow[] = []) => {
    const out: VehicleLocationRow[] = [];
    for (let at = to; at >= from; at -= MIN) out.push(place(at));
    return [...out, ...before];
  };

  it('GPS stuck at a station for 48 minutes: delay from the arrival, data counts as old (the train 635 case)', () => {
    const i = 5;
    const arrived = arr(i) + 1 * MIN;
    const locs = history((at) => atStation(i, at), arrived, arrived + 48 * MIN, [between(i - 1, arrived - 3 * MIN)]);
    const r = readLocations(locs, ride);
    expect(r.frozen).toBe(true);
    expect(r.delay).toBe(1);
    expect(r.observedAt).toBe(arrived);
  });

  it('really standing a little longer than planned: a real delay', () => {
    const i = 5;
    const arrived = arr(i) + 2 * MIN;
    const locs = history((at) => atStation(i, at), arrived, dep(i) + 4 * MIN, [between(i - 1, arrived - 3 * MIN)]);
    const r = readLocations(locs, ride);
    expect(r.frozen).toBe(false);
    expect(r.delay).toBe(4);
  });

  it('a little late leaving the origin: a real delay', () => {
    const locs = history((at) => atStation(0, at), dep(0) - 10 * MIN, dep(0) + 5 * MIN);
    expect(readLocations(locs, ride)).toMatchObject({ delay: 5, frozen: false, atOrigin: true });
  });

  it('"still at the origin" 7 minutes after departure: not believed (the train 38 case)', () => {
    const locs = history((at) => atStation(0, at), dep(0) - 18 * MIN, dep(0) + 7 * MIN);
    expect(readLocations(locs, ride)).toMatchObject({ delay: null, frozen: true, atOrigin: true });
  });

  it('between stations: the delay at the last station it was seen at', () => {
    const at5 = history((at) => atStation(5, at), arr(5) + 4 * MIN, dep(5) + 4 * MIN, [between(4, arr(5))]);
    const locs = [between(5, dep(5) + 6 * MIN), between(5, dep(5) + 5.5 * MIN), ...at5];
    expect(readLocations(locs, ride).delay).toBeNull();
    expect(lastKnownDelay(locs, ride)).toBe(4);
    expect(lastKnownDelay([between(5, dep(5) + 6 * MIN)], ride)).toBeNull();
  });

  it('between stations after a frozen stay nobody saw begin: no invented delay', () => {
    const locs = [between(5, dep(5) + 62 * MIN), ...history((at) => atStation(5, at), dep(5), dep(5) + 60 * MIN)];
    expect(lastKnownDelay(locs, ride)).toBeNull();
  });

  it('a wrong point: at a later station more than 10 minutes early', () => {
    expect(isWrongPoint(atStation(5, arr(5) - 11 * MIN), ride)).toBe(true);
    expect(isWrongPoint(atStation(5, arr(5) - 10 * MIN), ride)).toBe(false);
    expect(isWrongPoint(atStation(0, arr(0) - 60 * MIN), ride)).toBe(false); // waiting at the first station
    expect(isWrongPoint(between(5, arr(5) - 60 * MIN), ride)).toBe(false);
  });

  it('"still at the origin" 30 minutes after departure: frozen GPS, delay unknown', () => {
    const locs = history((at) => atStation(0, at), dep(0) - 10 * MIN, dep(0) + 30 * MIN);
    expect(readLocations(locs, ride)).toMatchObject({ delay: null, frozen: true, observedAt: dep(0) });
  });

  it('a whole hour in one place without seeing it arrive: delay unknown', () => {
    const locs = history((at) => atStation(5, at), arr(5), arr(5) + 70 * MIN);
    expect(readLocations(locs, ride)).toMatchObject({ delay: null, frozen: true });
  });

  it('arrived at the destination 3 minutes late', () => {
    const last = ride.length - 1;
    const arrived = arr(last) + 3 * MIN;
    const locs = history((at) => atStation(last, at), arrived, arrived + 10 * MIN, [between(last - 1, arrived - 4 * MIN)]);
    expect(readLocations(locs, ride).delay).toBe(3);
  });

  it('between stations: no delay reading, data is fresh', () => {
    const at = arr(5) - 3 * MIN;
    const r = readLocations([between(4, at)], ride);
    expect(r).toMatchObject({ delay: null, frozen: false, observedAt: at });
  });
});

describe('search with one change', () => {
  // Synthetic timetable: A -> B -> C on ride 1, C -> D -> E on ride 2 (and an earlier ride 3 that leaves C too soon).
  const day = Date.UTC(2026, 10, 30, 8, 0);
  const row = (ride: number, seq: number, code: number, min: number): RideStopRow => ({
    gtfs_ride_id: ride,
    arrival_time: new Date(day + min * 60_000).toISOString(),
    departure_time: new Date(day + min * 60_000).toISOString(),
    stop_sequence: seq,
    pickup_type: 0,
    drop_off_type: 0,
    gtfs_stop__code: code,
    gtfs_stop__name: `S${code}`,
    gtfs_stop__lat: 32,
    gtfs_stop__lon: 34.8,
    gtfs_route__line_ref: ride * 10,
  });
  const r1 = [row(1, 1, 1, 0), row(1, 2, 2, 10), row(1, 3, 3, 20)];
  const r2 = [row(2, 1, 3, 30), row(2, 2, 4, 40), row(2, 3, 5, 50)];
  const r3 = [row(3, 1, 3, 21), row(3, 2, 5, 35)]; // only 1 minute to change: too tight
  const group = (...rides: RideStopRow[][]) => groupRides(rides.flat());

  it('connects two trains at the shared station', () => {
    const [trip] = transferTrips(group(r1), group(r2, r3), '1', '5', day, day + 3600_000);
    expect(trip.legs).toHaveLength(2);
    expect(trip.legs[0].stops.at(-1)!.stationId).toBe('3');
    expect(trip.legs[1].stops[0].stationId).toBe('3');
    expect(trip.legs[1].stops.at(-1)!.stationId).toBe('5');
    expect(() => validateTrip(trip)).not.toThrow();
  });

  it('respects the minimum change time', () => {
    const [trip] = transferTrips(group(r1), group(r2, r3), '1', '5', day, day + 3600_000);
    expect(trip.legs[1].ref!.rideId).toBe(2);
  });

  it('a late first train misses a tight connection and takes the next one', () => {
    // r1 reaches station 3 at minute 20; r2 leaves at 30, r4 at 50. Running 8 minutes late: 28 + 5 > 30.
    const r4 = [row(4, 1, 3, 50), row(4, 2, 5, 70)];
    const onTime = transferTrips(group(r1), group(r2, r4), '1', '5', day, day + 3600_000);
    expect(onTime[0].legs[1].ref!.rideId).toBe(2);
    const late = transferTrips(group(r1), group(r2, r4), '1', '5', day, day + 3600_000, { delaysByRide: new Map([[1, 8]]) });
    expect(late[0].legs[1].ref!.rideId).toBe(4);
  });

  it('keeps 5 minutes to change by default', () => {
    const r5 = [row(5, 1, 3, 24), row(5, 2, 5, 34)]; // 4 minutes after r1 arrives: too tight
    const r6 = [row(6, 1, 3, 25), row(6, 2, 5, 36)]; // 5 minutes: fine
    const [trip] = transferTrips(group(r1), group(r5, r6), '1', '5', day, day + 3600_000);
    expect(trip.legs[1].ref!.rideId).toBe(6);
  });

  it('same arrival: change as late as possible (stay on the first train longer)', () => {
    // r1 goes on to station 6 at minute 40; r7 passes station 3 at 45 and station 6 at 50, then reaches 5.
    const r1long = [row(1, 1, 1, 0), row(1, 2, 2, 10), row(1, 3, 3, 20), row(1, 4, 6, 40)];
    const r7 = [row(7, 1, 3, 45), row(7, 2, 6, 50), row(7, 3, 5, 60)];
    const [trip] = transferTrips(group(r1long), group(r7), '1', '5', day, day + 3600_000);
    expect(trip.legs[1].stops[0].stationId).toBe('6');
  });

  it('nothing when the wait would be too long', () => {
    expect(transferTrips(group(r1), group(r2), '1', '5', day, day + 3600_000, { maxChangeMs: 5 * 60_000 })).toHaveLength(0);
  });
});

describe('live data for a trip found by the change search', () => {
  it('asks for live data with the ride\'s true first departure, not the cut search window', async () => {
    // Haifa -> Tel Aviv University on the real Nahariya ride: the ride starts in Nahariya, long before Haifa.
    const [direct] = directTrips(rows, HAIFA, '17036', dayStart, dayEnd);
    const rideId = direct.legs[0].ref!.rideId as number;
    const full = groupRides(rows).get(rideId)!;
    const cut = full.filter((r) => Date.parse(r.arrival_time) >= Date.parse(full.find((x) => String(x.gtfs_stop__code) === HAIFA)!.arrival_time));
    const siriStarts: string[] = [];
    const fake = async (url: string) => {
      const q = new URL(url).searchParams;
      if (url.includes('/siri_vehicle_locations/')) {
        siriStarts.push(q.get('siri_rides__scheduled_start_time_from')!);
        return [];
      }
      if (q.get('gtfs_ride_ids')) return q.get('arrival_time_from') && url.includes('limit=5000') ? cut : full;
      return [];
    };
    const src = new StrideSource('https://stride.test', fake);
    // Simulate the change search having fetched the cut ride (it must not be cached for live data).
    await (src as unknown as { ridesById(ids: number[], a: number, b: number): Promise<unknown> }).ridesById([rideId], dayStart, dayEnd);
    await src.fetchRealtime(direct);
    const expected = new Date(Date.parse(full[0].departure_time) - 2 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    expect(siriStarts[0]).toBe(expected);
  });
});

describe('mixing direct trains and trains with a change', () => {
  const T0 = Date.UTC(2026, 10, 30, 9, 0);
  const trip = (id: string, depMin: number, arrMin: number, legs = 1): Trip => ({
    id,
    legs: Array.from({ length: legs }, (_, l) => ({
      trainNumber: `${id}${l}`,
      stops: [
        { stationId: 'a', name: 'A', arrival: null, departure: T0 + (depMin + l) * 60_000 },
        { stationId: 'b', name: 'B', arrival: T0 + (l === legs - 1 ? arrMin : depMin + l + 1) * 60_000, departure: null },
      ],
    })),
  });
  it('keeps a direct train even if a change leaves later and arrives at the same time', () => {
    // The Ashkelon -> Netanya case: direct 11:59 -> 13:28, with a change 12:04 -> 13:28, and 12:26 -> 13:59.
    const out = mergeOptions([trip('d', 0, 89)], [trip('c1', 5, 89, 2), trip('c2', 27, 120, 2)]);
    expect(out.map((t) => t.id)).toEqual(['d', 'c1', 'c2']);
  });
  it('drops a change that is beaten by a direct train', () => {
    const out = mergeOptions([trip('d', 10, 60)], [trip('c', 5, 70, 2)]);
    expect(out.map((t) => t.id)).toEqual(['d']);
  });
});
