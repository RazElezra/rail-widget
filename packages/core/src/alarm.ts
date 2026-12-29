import type { Position, Trip } from './types.js';

const MIN = 60_000;

export interface AlarmOptions {
  /** How much earlier than the shown estimate the alert may come. Default 10 minutes. */
  maxEarlyMinutes?: number;
}

/**
 * The arrival time the "almost there" alert counts down to.
 *
 * With live data it is the estimate on screen. With older data (confidence not 'live') the train
 * may have made up time since the last reading, and an alert that comes too late can make the
 * passenger miss their stop, while one that comes early only wakes them up sooner. So we assume
 * it caught up: arrival moves earlier by the known delay, at most `maxEarlyMinutes`, and never
 * before the timetable.
 */
export function alarmEta(trip: Trip, pos: Position, opts: AlarmOptions = {}): number {
  if (pos.confidence === 'live') return pos.destinationEta;
  const last = trip.legs[trip.legs.length - 1];
  const scheduled = last.stops[last.stops.length - 1].arrival!;
  const lateBy = pos.destinationEta - scheduled;
  if (lateBy <= 0) return pos.destinationEta;
  return pos.destinationEta - Math.min(lateBy, (opts.maxEarlyMinutes ?? 10) * MIN);
}

/**
 * Whether the alert should ring now: `arrival` (see alarmEta) is at most `minutes` away, and the
 * estimate on screen (`shownArrival`) has not passed yet, since then the trip is over.
 */
export function alarmDue(arrival: number, shownArrival: number, now: number, minutes: number): boolean {
  return minutes > 0 && arrival - now <= minutes * MIN && shownArrival > now;
}

/**
 * Whether the train was delayed so much after the alert rang that it should ring again: the arrival is
 * back to more than `minutes` away, with 5 minutes to spare so small changes do not ring twice.
 */
export function alarmPostponed(arrival: number, now: number, minutes: number): boolean {
  return arrival - now > (minutes + 5) * MIN;
}
