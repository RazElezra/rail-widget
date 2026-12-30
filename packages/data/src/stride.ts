import type { Leg, Realtime, Stop, Trip } from '@rail/core';
import type { StationInfo, TripSource } from './source.js';
import { STATIONS } from './stations.js';

/**
 * Open Bus Stride API (Hasadna): public, no key. Mirrors the Ministry of Transport
 * GTFS timetable and SIRI real-time feed, including Israel Railways (operator 2).
 * Docs: https://open-bus-stride-api.hasadna.org.il/docs
 *
 * Nothing is stored: every search and every real-time update is a live query.
 * Real-time data is GPS positions, a few minutes old at night and 10-16 minutes at busy hours. Delay is estimated by
 * comparing the GPS time at a station with that station's scheduled time.
 */
export const STRIDE_URL = 'https://open-bus-stride-api.hasadna.org.il';
const RAIL = 2;
const MIN = 60_000;
/** A train within this distance of a station is "at" it. */
const AT_STATION_M = 500;

export interface RideStopRow {
  gtfs_ride_id: number;
  arrival_time: string;
  departure_time: string;
  stop_sequence: number;
  pickup_type: number | null;
  drop_off_type: number | null;
  gtfs_stop__code: number;
  gtfs_stop__name: string;
  gtfs_stop__lat: number;
  gtfs_stop__lon: number;
  gtfs_route__line_ref: number;
}

export interface VehicleLocationRow {
  recorded_at_time: string;
  lat: number;
  lon: number;
  velocity: number | null;
  siri_ride__journey_ref: string;
  siri_ride__scheduled_start_time: string;
}

type Fetch = (url: string) => Promise<unknown>;

/** A cold query once took 20.6s, so wait 30s, then try once more before giving up. */
const TIMEOUT_MS = 30_000;
const defaultFetch: Fetch = async (url) => {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`Stride ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
};

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const t = (s: string) => Date.parse(s);
const cleanName = (s: string) => s.replace(/''/g, '״').trim();
const jerusalemDay = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(ms);
/**
 * The first timetable day to ask for. After midnight, a train that left before it still belongs to the day before
 * (29.12.2026, 00:05-03:00: 19 of 31 trains). No train runs longer than 6 hours.
 */
const firstDay = (ms: number) => jerusalemDay(ms - 6 * 60 * MIN);

export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const k = Math.PI / 180;
  const x = (lon2 - lon1) * k * Math.cos(((lat1 + lat2) / 2) * k);
  const y = (lat2 - lat1) * k;
  return 6371000 * Math.hypot(x, y);
}

/** Group rows by ride, each ride's stops in order. */
export function groupRides(rows: RideStopRow[]): Map<number, RideStopRow[]> {
  const rides = new Map<number, RideStopRow[]>();
  for (const r of rows) {
    const list = rides.get(r.gtfs_ride_id) ?? [];
    list.push(r);
    rides.set(r.gtfs_ride_id, list);
  }
  for (const list of rides.values()) list.sort((a, b) => a.stop_sequence - b.stop_sequence);
  return rides;
}

/** Stations whose GTFS name does not include their city, so typing the city still finds them. */
const CITY_BY_CODE: Record<string, string> = {
  '17046': 'תל אביב', // השלום
  '17018': 'חיפה', // בת גלים
  '17020': 'חיפה', // חוף הכרמל
  '17008': 'חיפה', // מרכזית המפרץ/קו החוף
  '17123': 'חיפה', // מרכזית המפרץ
  '17010': 'חיפה', // חוצות המפרץ
  '17102': 'ראשון לציון', // רשל״צ משה דיין
  '17098': 'ראשון לציון', // ראשונים
};

export function stationsFromRows(rows: RideStopRow[]): StationInfo[] {
  const m = new Map<string, string>();
  for (const r of rows) m.set(String(r.gtfs_stop__code), cleanName(r.gtfs_stop__name));
  return [...m]
    .map(([code, name]) => ({ code, name, ...(CITY_BY_CODE[code] ? { city: CITY_BY_CODE[code] } : {}) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));
}

/** Station code from a code or (part of) a name. */
export function resolveStation(stations: StationInfo[], q: string): string {
  if (stations.some((s) => s.code === q)) return q;
  const norm = (s: string) => s.replace(/[\s'"״׳\-/]/g, '');
  const n = norm(q);
  const hit = stations.find((s) => norm(s.name) === n) ?? stations.filter((s) => norm(s.name).includes(n)).sort((a, b) => a.name.length - b.name.length)[0];
  if (!hit) throw new Error(`Station not found: ${q}`);
  return hit.code;
}

/** The part of a ride from stop index i to j, as a Leg. */
function legFromRide(rideId: number, stops: RideStopRow[], i: number, j: number): Leg {
  const legStops: Stop[] = [];
  for (let k = i; k <= j; k++) {
    const s = stops[k];
    // Skip stations the train passes without stopping.
    if (k !== i && k !== j && s.pickup_type === 1 && s.drop_off_type === 1) continue;
    legStops.push({
      stationId: String(s.gtfs_stop__code),
      name: cleanName(s.gtfs_stop__name),
      arrival: k === i ? null : t(s.arrival_time),
      departure: k === j ? null : t(s.departure_time),
      lat: s.gtfs_stop__lat,
      lon: s.gtfs_stop__lon,
    });
  }
  return { trainNumber: `ride:${rideId}`, stops: legStops, ref: { rideId, lineRef: stops[0].gtfs_route__line_ref } };
}

const tripId = (rideId: number, from: string, to: string) => `stride-${rideId}-${from}-${to}`;

/**
 * Fast search: from the stops at the origin and the stops at the destination only
 * (two small queries instead of every rail stop in the country). Rides that appear in both,
 * origin before destination, are the direct trains. The trips have just the two stops;
 * `hydrate` fills in the stations between when one is chosen. Same trains as directTrips.
 */
export function targetedTrips(originRows: RideStopRow[], destRows: RideStopRow[], from: string, to: string, start: number, end: number): Trip[] {
  const origin = new Map<number, RideStopRow>();
  for (const r of originRows) {
    // Filter here too: never rely on the server's filter alone.
    if (String(r.gtfs_stop__code) !== from || r.pickup_type === 1) continue;
    const dep = t(r.departure_time);
    if (dep < start || dep > end) continue;
    origin.set(r.gtfs_ride_id, r);
  }
  const trips: Trip[] = [];
  for (const d of destRows) {
    const o = origin.get(d.gtfs_ride_id);
    if (!o || String(d.gtfs_stop__code) !== to || d.drop_off_type === 1 || d.stop_sequence <= o.stop_sequence) continue;
    const leg: Leg = {
      ...legFromRide(d.gtfs_ride_id, [o, d], 0, 1),
      ref: { rideId: d.gtfs_ride_id, lineRef: o.gtfs_route__line_ref, between: d.stop_sequence - o.stop_sequence - 1 },
    };
    trips.push({ id: tripId(d.gtfs_ride_id, from, to), legs: [leg] });
  }
  return trips.sort((a, b) => a.legs[0].stops[0].departure! - b.legs[0].stops[0].departure!);
}

/** Default minimum time to change trains. */
export const MIN_CHANGE_MS = 5 * MIN;

export interface TransferOptions {
  /** Minimum time to change trains (walking between platforms, small delays). Default 5 minutes. */
  minChangeMs?: number;
  /** Known live delays in minutes, by ride id: first trains arrive later, second trains leave later. */
  delaysByRide?: Map<number, number>;
  /** Longest wait for the second train. Default 45 minutes. */
  maxChangeMs?: number;
  limit?: number;
}

/**
 * Trips with one change: the first train from `from` to some station X, then a second train from X to `to`.
 * `originRides` are full rides that stop at `from`, `destRides` full rides that stop at `to`.
 * Keeps, for each first train, the connection that arrives earliest, then drops options another one beats
 * (leaves no earlier and arrives no later).
 */
export function transferTrips(
  originRides: Map<number, RideStopRow[]>,
  destRides: Map<number, RideStopRow[]>,
  from: string,
  to: string,
  start: number,
  end: number,
  opts: TransferOptions = {},
): Trip[] {
  const minX = opts.minChangeMs ?? MIN_CHANGE_MS;
  const late = (rideId: number) => (opts.delaysByRide?.get(rideId) ?? 0) * MIN;
  const maxX = opts.maxChangeMs ?? 45 * MIN;
  type Option = { dep: number; arr: number; changeAt: number; trip: Trip };
  const options: Option[] = [];
  for (const [aId, a] of originRides) {
    const i = a.findIndex((s) => String(s.gtfs_stop__code) === from && s.pickup_type !== 1);
    if (i < 0) continue;
    const dep = t(a[i].departure_time);
    if (dep < start || dep > end) continue;
    if (a.slice(i + 1).some((s) => String(s.gtfs_stop__code) === to)) continue; // direct: not a transfer
    let best: Option | null = null;
    for (let x = i + 1; x < a.length; x++) {
      if (a[x].drop_off_type === 1) continue;
      const xCode = String(a[x].gtfs_stop__code);
      const arrX = t(a[x].arrival_time) + late(aId);
      for (const [bId, b] of destRides) {
        if (bId === aId) continue;
        const bi = b.findIndex((s) => String(s.gtfs_stop__code) === xCode && s.pickup_type !== 1);
        if (bi < 0) continue;
        const wait = t(b[bi].departure_time) + late(bId) - arrX;
        if (wait < minX || wait > maxX) continue;
        const bj = b.findIndex((s, k) => k > bi && String(s.gtfs_stop__code) === to && s.drop_off_type !== 1);
        if (bj < 0) continue;
        const arr = t(b[bj].arrival_time);
        // Earliest arrival; for the same arrival, change as late as possible (stay on the first train longer).
        if (!best || arr < best.arr || (arr === best.arr && arrX > best.changeAt)) {
          best = {
            dep,
            arr,
            changeAt: arrX,
            trip: { id: `stride-${aId}-${bId}-${from}-${xCode}-${to}`, legs: [legFromRide(aId, a, i, x), legFromRide(bId, b, bi, bj)] },
          };
        }
      }
    }
    if (best) options.push(best);
  }
  const kept = options.filter((o) => !options.some((p) => p !== o && p.dep >= o.dep && p.arr <= o.arr && (p.dep > o.dep || p.arr < o.arr)));
  return kept.sort((a, b) => a.dep - b.dep).slice(0, opts.limit ?? 6).map((o) => o.trip);
}

/** Fewer direct trains than this in the search window (3 h): also offer trips with one change. */
const SPARSE_DIRECT = 4;

/**
 * Direct trips and trips with a change, in one list by departure. An option is dropped only if another one
 * with no more changes leaves no earlier and arrives no later. So a direct train stays even when a change
 * would leave later.
 */
export function mergeOptions(direct: Trip[], withChange: Trip[], limit = 8): Trip[] {
  const all = [...direct, ...withChange];
  const dep = (x: Trip) => x.legs[0].stops[0].departure!;
  const arr = (x: Trip) => x.legs.at(-1)!.stops.at(-1)!.arrival!;
  const kept = all.filter(
    (o) =>
      !all.some(
        (p) =>
          p !== o &&
          p.legs.length <= o.legs.length &&
          dep(p) >= dep(o) &&
          arr(p) <= arr(o) &&
          (dep(p) > dep(o) || arr(p) < arr(o) || p.legs.length < o.legs.length),
      ),
  );
  return kept.sort((a, b) => dep(a) - dep(b) || a.legs.length - b.legs.length).slice(0, limit);
}

/** Build direct trips from ride rows: rides that stop at `from` and later at `to`, departing in [start, end]. */
export function directTrips(rows: RideStopRow[], from: string, to: string, start: number, end: number): Trip[] {
  const trips: Trip[] = [];
  for (const [rideId, stops] of groupRides(rows)) {
    const i = stops.findIndex((s) => String(s.gtfs_stop__code) === from && s.pickup_type !== 1);
    if (i < 0) continue;
    const dep = t(stops[i].departure_time);
    if (dep < start || dep > end) continue;
    const j = stops.findIndex((s, k) => k > i && String(s.gtfs_stop__code) === to && s.drop_off_type !== 1);
    if (j < 0) continue;
    const leg = legFromRide(rideId, stops, i, j);
    trips.push({ id: tripId(rideId, from, to), legs: [leg] });
  }
  return trips.sort((a, b) => a.legs[0].stops[0].departure! - b.legs[0].stops[0].departure!);
}

/** Points within this distance of each other count as "not moving". */
const SAME_PLACE_M = 60;
/** Standing this much longer than the timetable allows at a station means the GPS is frozen, not the train. */
const FROZEN_EXTRA_MIN = 10;
/**
 * Still at the origin this long after departure time: no longer believed. In a full day of trains (485),
 * one in five never moved in the feed at all, and of the trains that still "stood" there 8 minutes after
 * departure and moved later, about two in three had really left before.
 */
const ORIGIN_FROZEN_MIN = 5;
/** The feed runs up to about 16 minutes behind at busy hours. No news for longer than this: the train is gone from it. */
const ORIGIN_LOST_MIN = 20;

export interface LocationReading {
  /** Delay in minutes, or null when the points don't tell (between stations, waiting to depart, frozen GPS). */
  delay: number | null;
  /** Up to when the position can be trusted (epoch ms). Older than the newest point when the GPS is frozen. */
  observedAt: number;
  /** The GPS stopped updating: the server keeps repeating an old position. */
  frozen: boolean;
  /** Still at the first station: this says nothing about where the train is once it should have left. */
  atOrigin?: boolean;
}

/**
 * Where a train that is moving now last stood during its stay at this station (index in `locs`, newest first).
 * A stop farther out than it is now was on the way in, and does not count.
 * `place`: distance from the station. Trains stop up to 300 m from the station's point, so standing comes first,
 * and only without it (one point a minute can miss a short stop) the point nearest to the station.
 */
function lastStop(locs: VehicleLocationRow[], place: (l: VehicleLocationRow) => number): number {
  const same = (a: VehicleLocationRow, b: VehicleLocationRow) => distanceM(a.lat, a.lon, b.lat, b.lon) <= SAME_PLACE_M;
  let nearest = 0;
  for (let i = 1; i < locs.length && place(locs[i]) <= AT_STATION_M; i++) {
    if (place(locs[0]) - place(locs[i]) > SAME_PLACE_M && locs[i + 1] && same(locs[i], locs[i + 1])) return i;
    if (place(locs[i]) < place(locs[nearest])) nearest = i;
  }
  return nearest;
}

/**
 * Read the delay from a train's recent GPS points (newest first) and its timetable.
 *
 * The rail feed sometimes stops updating while the server keeps repeating the last position,
 * so a train that "stands" at a station far longer than the timetable allows is treated as
 * frozen GPS: the delay is taken from when it arrived there, and the data counts as old.
 */
export function readLocations(locs: VehicleLocationRow[], ride: RideStopRow[]): LocationReading {
  const newest = locs[0];
  const newestAt = t(newest.recorded_at_time);
  // How long has it been in the same place?
  let runStartAt = newestAt;
  let wholeWindow = true;
  for (const l of locs) {
    if (distanceM(l.lat, l.lon, newest.lat, newest.lon) > SAME_PLACE_M) {
      wholeWindow = false;
      break;
    }
    runStartAt = t(l.recorded_at_time);
  }
  const standingMin = (newestAt - runStartAt) / MIN;

  let best = 0;
  let bestD = Infinity;
  ride.forEach((st, i) => {
    const d = distanceM(newest.lat, newest.lon, st.gtfs_stop__lat, st.gtfs_stop__lon);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  if (bestD > AT_STATION_M) return { delay: null, observedAt: newestAt, frozen: false }; // between stations
  const st = ride[best];
  const arr = t(st.arrival_time);
  const dep = t(st.departure_time);
  const mins = (ms: number) => Math.round(ms / MIN);

  if (best === 0) {
    // At the origin: before departure time it is just waiting.
    if (newestAt <= dep) return { delay: null, observedAt: newestAt, frozen: false, atOrigin: true };
    const late = (newestAt - dep) / MIN;
    if (late <= ORIGIN_FROZEN_MIN) return { delay: mins(newestAt - dep), observedAt: newestAt, frozen: false, atOrigin: true };
    return { delay: null, observedAt: dep, frozen: true, atOrigin: true };
  }
  // Already leaving, but still near the station: not standing here, so the time since then is no delay.
  // It is as late as it was when it last stood here. A train that stands still, wherever it stopped, is read below.
  if (best < ride.length - 1 && standingMin <= 1) {
    const place = (l: VehicleLocationRow) => distanceM(l.lat, l.lon, st.gtfs_stop__lat, st.gtfs_stop__lon);
    const stood = lastStop(locs, place);
    if (bestD - place(locs[stood]) > SAME_PLACE_M) {
      const r = readLocations(locs.slice(stood), ride);
      // It moved on, so it was no frozen GPS: it really stood here until then.
      return { delay: r.frozen ? mins(t(locs[stood].recorded_at_time) - dep) : r.delay, observedAt: newestAt, frozen: false };
    }
  }
  // If every fetched point is in this one place, we did not see it arrive.
  const sawArrival = !wholeWindow;
  if (!sawArrival && standingMin >= 60) return { delay: null, observedAt: runStartAt, frozen: true };
  const arrivalDelay = mins(runStartAt - arr);
  if (best === ride.length - 1) {
    // Arrived. The delay is when it got here, which we only know if we saw it arrive.
    return { delay: sawArrival ? arrivalDelay : null, observedAt: newestAt, frozen: false };
  }
  const dwellMin = (dep - arr) / MIN;
  if (standingMin - dwellMin > FROZEN_EXTRA_MIN) {
    // Frozen GPS: it got here `arrivalDelay` late; after that we know nothing.
    return { delay: sawArrival ? arrivalDelay : null, observedAt: runStartAt, frozen: true };
  }
  // Really standing here: late by the arrival delay, or more if it is overstaying its departure time.
  const overstay = mins(newestAt - dep);
  return { delay: sawArrival ? Math.max(arrivalDelay, overstay) : overstay, observedAt: newestAt, frozen: false };
}

/** Index of the station this point is at, or -1 between stations. */
function stationAt(loc: VehicleLocationRow, ride: RideStopRow[]): number {
  let near = -1;
  let nearD = AT_STATION_M;
  ride.forEach((st, i) => {
    const d = distanceM(loc.lat, loc.lon, st.gtfs_stop__lat, st.gtfs_stop__lon);
    if (d <= nearD) {
      nearD = d;
      near = i;
    }
  });
  return near;
}

/** Trains do not reach a station this much before its timetable. */
const TOO_EARLY_MIN = 10;

/**
 * A wrong point: the feed sometimes puts a train at a station further on, long before it can be there
 * (seen: at its last station two hours early, for one minute). Believing it would mean "arrived".
 */
export function isWrongPoint(loc: VehicleLocationRow, ride: RideStopRow[]): boolean {
  const near = stationAt(loc, ride);
  return near > 0 && t(ride[near].arrival_time) - t(loc.recorded_at_time) > TOO_EARLY_MIN * MIN;
}

/** The delay at the last station that tells it, when the newest point does not (between stations, frozen GPS). */
export function lastKnownDelay(locs: VehicleLocationRow[], ride: RideStopRow[]): number | null {
  let i = 0;
  while (i < locs.length) {
    const station = stationAt(locs[i], ride);
    // The newest point was read already, and gave no delay: its stay is skipped too.
    if (i > 0 && station >= 0) {
      const { delay } = readLocations(locs.slice(i), ride);
      if (delay != null) return delay;
    }
    // Judge each stay at a station once, whole. Cut short, a frozen GPS would look like a short, real stop.
    do i++;
    while (station >= 0 && i < locs.length && stationAt(locs[i], ride) === station);
  }
  return null;
}

/** Delay from a single GPS point (see readLocations). */
export function delayFromLocation(loc: VehicleLocationRow, ride: RideStopRow[]): number | null {
  return readLocations([loc], ride).delay;
}

/** Train number from the SIRI journey ref "YYYY-MM-DD-<train>". */
export function trainNumberFromJourneyRef(ref: string): string {
  const m = /^\d{4}-\d{2}-\d{2}-(\d+)$/.exec(ref);
  return m ? m[1] : '';
}

interface RideReading {
  train: string;
  /** null: not known. */
  delay: number | null;
  observedAt: number | null;
}

interface LegLive {
  ride: RideStopRow[];
  reading?: RideReading;
  /** The last station the train was seen at (index in `ride`). */
  lastSeenAt?: number;
}

/** Search results are reused for this long (the timetable does not change minute to minute). */
const SEARCH_CACHE_MS = 2 * MIN;

export class StrideSource implements TripSource {
  private live = new Map<string, LegLive>();
  private searches = new Map<string, { at: number; start: number; end: number; trips: Trip[] }>();
  /** Searches still running, so a second identical search waits for the first instead of asking again. */
  private inflight = new Map<string, Promise<Trip[]>>();

  constructor(
    private base = STRIDE_URL,
    private get: Fetch = defaultFetch,
    private clock: () => number = Date.now,
  ) {}

  private url(path: string, params: Record<string, string | number>) {
    const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    return `${this.base}${path}?${q}`;
  }

  /** All rail stops between two times (one request, about 1MB for 3 hours). */
  private async window(from: number, to: number): Promise<RideStopRow[]> {
    const day = jerusalemDay(from);
    return (await this.get(
      this.url('/gtfs_ride_stops/list', {
        gtfs_route__operator_refs: RAIL,
        gtfs_stop__date_from: day,
        gtfs_stop__date_to: jerusalemDay(to),
        arrival_time_from: iso(from),
        arrival_time_to: iso(to),
        limit: 5000,
      }),
    )) as RideStopRow[];
  }

  /** The bundled station list: instant, no network. */
  async listStations(): Promise<StationInfo[]> {
    return STATIONS;
  }

  /**
   * Every rail station from the live timetable, to regenerate stations.ts.
   * Uses one morning (all stations have trains then); today first, then the next days (no trains on Saturday).
   */
  async fetchStations(): Promise<StationInfo[]> {
    for (let day = 0; day < 4; day++) {
      // 06:00-07:00 UTC is 08:00-10:00 in Israel. One hour already covers every station.
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + day);
      d.setUTCHours(6, 0, 0, 0);
      const rows = await this.window(d.getTime(), d.getTime() + 60 * MIN);
      if (rows.length > 0) return stationsFromRows(rows);
    }
    return [];
  }

  /** Rail stops at one station between two times. */
  private async stopsAt(code: string, from: number, to: number): Promise<RideStopRow[]> {
    return (await this.get(
      this.url('/gtfs_ride_stops/list', {
        gtfs_stop__code: code,
        gtfs_route__operator_refs: RAIL,
        gtfs_stop__date_from: firstDay(from),
        gtfs_stop__date_to: jerusalemDay(to),
        arrival_time_from: iso(from),
        arrival_time_to: iso(to),
        limit: 1000,
      }),
    )) as RideStopRow[];
  }

  /**
   * Direct trains departing `from` between `when` and `when + windowMinutes`.
   * `from` / `to`: station codes (GTFS stop_code, e.g. 17038) or names.
   * Two small queries, one after the other (in parallel was slower in tests).
   */
  async searchTrips(from: string, to: string, when: Date, windowMinutes = 180): Promise<Trip[]> {
    const f = resolveStation(STATIONS, from);
    const d = resolveStation(STATIONS, to);
    const start = when.getTime();
    const end = start + windowMinutes * MIN;
    // Same route searched moments ago (e.g. prefetched at startup, or picker reopened): reuse it.
    const key = `${f}>${d}`;
    const hit = this.searches.get(key);
    if (hit && this.clock() - hit.at < SEARCH_CACHE_MS && Math.abs(hit.start - start) < SEARCH_CACHE_MS && hit.end >= end - SEARCH_CACHE_MS) {
      return hit.trips.filter((t) => {
        const dep = t.legs[0].stops[0].departure!;
        return dep >= start && dep <= end;
      });
    }
    const running = this.inflight.get(key);
    if (running) return running;
    const search = (async () => {
      const originRows = await this.stopsAt(f, start - 5 * MIN, end);
      // Trains leaving near the end of the window may arrive up to ~4 hours later.
      const destRows = originRows.length ? await this.stopsAt(d, start, end + 4 * 60 * MIN) : [];
      const direct = targetedTrips(originRows, destRows, f, d, start, end);
      let trips = direct;
      if (direct.length < SPARSE_DIRECT && originRows.length && destRows.length) {
        // Few or no direct trains: also look for one change. Needs the full rides on both sides (two more queries).
        const ids = (r: RideStopRow[]) => [...new Set(r.map((x) => x.gtfs_ride_id))];
        // Only the part of each ride we can use: from the origin window to the latest arrival.
        const originRides = await this.ridesById(ids(originRows), start - 5 * MIN, end + 4 * 60 * MIN);
        const destRides = await this.ridesById(ids(destRows), start - 5 * MIN, end + 4 * 60 * MIN);
        // A first train running late can miss its connection: plan with the delays known right now.
        const delaysByRide = await this.liveDelays(originRides, f);
        trips = mergeOptions(direct, transferTrips(originRides, destRides, f, d, start, end, { delaysByRide }));
      }
      this.searches.set(key, { at: this.clock(), start, end, trips });
      return trips;
    })();
    this.inflight.set(key, search);
    try {
      return await search;
    } finally {
      this.inflight.delete(key);
    }
  }

  /** Timetables of several rides in one query, cut to a time window (for the change search). */
  private async ridesById(ids: number[], from: number, to: number): Promise<Map<number, RideStopRow[]>> {
    if (ids.length === 0) return new Map();
    const rows = (await this.get(
      this.url('/gtfs_ride_stops/list', {
        gtfs_ride_ids: ids.join(','),
        arrival_time_from: iso(from),
        arrival_time_to: iso(to),
        limit: 5000,
      }),
    )) as RideStopRow[];
    // Not cached for live data: these rides are cut to the search window, and live matching needs each ride's
    // true first stop (rideRows fetches the whole ride on the first poll).
    return groupRides(rows);
  }

  /** The whole ride's timetable, cached (also used to match live GPS data). */
  private async rideRows(rideId: number, around: number): Promise<RideStopRow[]> {
    const cached = this.live.get(String(rideId));
    if (cached) return cached.ride;
    const rows = (await this.get(
      this.url('/gtfs_ride_stops/list', {
        gtfs_ride_ids: rideId,
        arrival_time_from: iso(around - 6 * 60 * MIN),
        arrival_time_to: iso(around + 6 * 60 * MIN),
        limit: 200,
      }),
    )) as RideStopRow[];
    const ride = groupRides(rows).get(rideId) ?? [];
    if (ride.length) this.live.set(String(rideId), { ride });
    return ride;
  }

  /**
   * Fill in the stations between origin and destination of a trip from searchTrips.
   * Keeps the trip id. If it fails (offline), returns the trip as it was.
   */
  async hydrate(trip: Trip): Promise<Trip> {
    try {
      const legs = await Promise.all(
        trip.legs.map(async (leg) => {
          const rideId = Number(leg.ref?.rideId);
          if (!rideId || leg.stops.length > 2) return leg;
          const ride = await this.rideRows(rideId, leg.stops[0].departure!);
          const from = leg.stops[0].stationId;
          const to = leg.stops.at(-1)!.stationId;
          const i = ride.findIndex((s) => String(s.gtfs_stop__code) === from);
          const j = ride.findIndex((s, k) => k > i && String(s.gtfs_stop__code) === to);
          if (i < 0 || j < 0) return leg;
          return { ...legFromRide(rideId, ride, i, j), trainNumber: leg.trainNumber, ref: { ...leg.ref } };
        }),
      );
      return { ...trip, legs };
    } catch {
      return trip;
    }
  }

  /** The stations between, when `hydrate` could not get them (the server was down when the train was chosen). */
  private fillStops(leg: Leg, rideId: number) {
    const ride = this.live.get(String(rideId))?.ride;
    if (!ride || leg.stops.length > 2) return;
    const i = ride.findIndex((s) => String(s.gtfs_stop__code) === leg.stops[0].stationId);
    const j = ride.findIndex((s, k) => k > i && String(s.gtfs_stop__code) === leg.stops.at(-1)!.stationId);
    if (i >= 0 && j > i + 1) leg.stops = legFromRide(rideId, ride, i, j).stops;
  }

  /** Latest available reading, retaining its original age when no GPS points replace it. */
  private async rideReading(rideId: number, lineRef: number, around: number, previous?: RideReading): Promise<RideReading | null> {
    // The whole ride's timetable (its first stop is needed to match the SIRI ride).
    await this.rideRows(rideId, around);
    const state = this.live.get(String(rideId));
    if (!state) return previous ?? null;
    // A restored trip can know more than this source's newly created cache.
    if (previous && (!state.reading || (previous.observedAt ?? -Infinity) >= (state.reading.observedAt ?? -Infinity))) {
      state.reading = previous;
    }
    const rideStart = t(state.ride[0].departure_time);
    const points = (await this.get(
      this.url('/siri_vehicle_locations/list', {
        siri_routes__operator_ref: RAIL,
        siri_routes__line_ref: lineRef,
        siri_rides__scheduled_start_time_from: iso(rideStart - 2 * MIN),
        siri_rides__scheduled_start_time_to: iso(rideStart + 2 * MIN),
        // An hour and a half of points (about one a minute), to see how long it has stood still.
        recorded_at_time_from: iso(this.clock() - 90 * MIN),
        order_by: 'recorded_at_time desc',
        limit: 100,
      }),
    )) as VehicleLocationRow[];
    const locs = points.filter((l) => !isWrongPoint(l, state.ride));
    if (!locs[0]) return state.reading ?? null;
    const atStation = locs.find((l) => stationAt(l, state.ride) >= 0);
    if (atStation) state.lastSeenAt = stationAt(atStation, state.ride);
    const reading = readLocations(locs, state.ride);
    const train = trainNumberFromJourneyRef(locs[0].siri_ride__journey_ref) || state.reading?.train || '';
    const lost = this.clock() - t(locs[0].recorded_at_time) > ORIGIN_LOST_MIN * MIN;
    if (reading.atOrigin && (reading.frozen || lost)) {
      // It should have left, but the feed never showed it moving: there is no position, only the timetable.
      state.reading = { train, delay: null, observedAt: null };
      return state.reading;
    }
    state.reading = {
      train,
      // Waiting to depart: no delay. Between stations: the delay at the last station it was seen at.
      delay: reading.delay ?? (reading.atOrigin ? 0 : lastKnownDelay(locs, state.ride) ?? state.reading?.delay ?? null),
      observedAt: reading.observedAt,
    };
    return state.reading;
  }

  /** Was the train seen at this leg's last station, or after it? undefined: it was not seen at any station. */
  private seenAtEnd(leg: Leg): boolean | undefined {
    const state = this.live.get(String(leg.ref?.rideId));
    if (state?.lastSeenAt == null) return undefined;
    const from = state.ride.findIndex((s) => String(s.gtfs_stop__code) === leg.stops[0].stationId);
    const to = state.ride.findIndex((s, k) => k > from && String(s.gtfs_stop__code) === leg.stops.at(-1)!.stationId);
    return from >= 0 && to >= 0 && state.lastSeenAt >= to;
  }

  /**
   * Known delays of first trains that are running now or about to leave, to recheck connections.
   * At most a few rides (two small queries each), so the search stays fast.
   */
  private async liveDelays(originRides: Map<number, RideStopRow[]>, from: string): Promise<Map<number, number>> {
    const now = this.clock();
    const soon = [...originRides.entries()]
      .map(([id, ride]) => ({ id, ride, at: ride.find((r) => String(r.gtfs_stop__code) === from) }))
      .filter((x) => x.at && t(x.at.departure_time) <= now + 20 * MIN && t(x.ride.at(-1)!.arrival_time) > now)
      .sort((a, b) => t(b.at!.departure_time) - t(a.at!.departure_time))
      .slice(0, 4);
    const out = new Map<number, number>();
    for (const x of soon) {
      try {
        const r = await this.rideReading(x.id, x.ride[0].gtfs_route__line_ref, t(x.at!.departure_time));
        if (r?.delay != null && r.delay > 0) out.set(x.id, r.delay);
      } catch {
        /* no live data: plan with the timetable */
      }
    }
    return out;
  }

  async fetchRealtime(trip: Trip, previous?: Realtime): Promise<Realtime> {
    const delays: Record<string, number> = {};
    const observedAtByTrain: Record<string, number | null> = {};
    // How fresh the data is, per leg: the freshness shown is that of the train you are on now.
    const observed: (number | null)[] = trip.legs.map(() => null);
    for (const [l, leg] of trip.legs.entries()) {
      const rideId = leg.ref?.rideId;
      const lineRef = leg.ref?.lineRef;
      const train = leg.trainNumber;
      const previousDelay = previous?.delays[train];
      // A position can be known without a delay.
      let reading: RideReading | null = previousDelay == null && previous?.observedAtByTrain?.[train] == null ? null : {
        train: train === `ride:${rideId}` ? '' : train,
        delay: previousDelay ?? null,
        // Only legacy snapshots lack the map. A missing entry in a new snapshot is not fresh.
        observedAt: previous?.observedAtByTrain == null
          ? previous?.fetchedAt ?? null
          : previous.observedAtByTrain[train] ?? null,
      };
      if (rideId != null && lineRef != null) {
        reading = await this.rideReading(Number(rideId), Number(lineRef), leg.stops[0].departure!, reading ?? undefined);
        this.fillStops(leg, Number(rideId));
      }
      if (!reading) continue;
      if (leg.trainNumber === `ride:${rideId}`) leg.trainNumber = reading.train || leg.trainNumber;
      if (reading.delay != null) delays[leg.trainNumber] = reading.delay;
      // How old the information really is: for frozen GPS, when the train last moved.
      observed[l] = reading.observedAt;
      observedAtByTrain[leg.trainNumber] = reading.observedAt;
    }
    // The current leg: the first one not finished yet (its arrival, with its delay, still ahead).
    const now = this.clock();
    let cur = trip.legs.findIndex((leg) => leg.stops.at(-1)!.arrival! + (delays[leg.trainNumber] ?? 0) * MIN > now);
    if (cur < 0) cur = trip.legs.length - 1;
    let fetchedAt = observed[cur];
    // Waiting for a train that is not reporting yet: then use the one before. Not once it should have left:
    // where the previous train is says nothing about this one.
    if (now < trip.legs[cur].stops[0].departure!) {
      for (let l = cur - 1; l >= 0 && fetchedAt == null; l--) fetchedAt = observed[l];
    }
    // fetchedAt = when the GPS point was recorded, not when we asked: the data is minutes old.
    // Nothing new (after a restart, or the train is gone from the feed): what was seen before still counts.
    const arrivalSeen = this.seenAtEnd(trip.legs.at(-1)!) ?? previous?.arrivalSeen;
    return { delays, fetchedAt, observedAtByTrain, ...(arrivalSeen ? { arrivalSeen } : {}) };
  }
}
