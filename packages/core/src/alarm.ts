import type { Position, Trip } from './types.js';

const MIN = 60_000;

/** An alert set to fewer minutes than this leaves no room for a wrong estimate, so it stays careful. */
export const CAREFUL_UNDER_MINUTES = 5;

/**
 * The arrival time the "almost there" alert, set to `minutes` before arrival, counts down to.
 *
 * With live data it is the estimate on screen. With older data (confidence not 'live') the train may
 * have made up time since the last reading, and an alert that comes too late can make the passenger
 * miss their stop. So arrival moves earlier by the known delay, never before the timetable, and:
 * - at most 1 minute, so the alert comes about when the screen says it should (30 Dec, train 662:
 *   set to 5 minutes, it rang when the screen said 7);
 * - at most 10 minutes for an alert under CAREFUL_UNDER_MINUTES: with 1 minute, one in nine alerts set
 *   to 2 minutes would ring after the arrival (all trains of 29 Dec);
 * - no limit when the delay was last seen long ago ('uncertain'): it may be gone completely.
 */
export function alarmEta(trip: Trip, pos: Position, minutes: number): number {
  if (pos.confidence === 'live') return pos.destinationEta;
  const last = trip.legs[trip.legs.length - 1];
  const scheduled = last.stops[last.stops.length - 1].arrival!;
  const lateBy = pos.destinationEta - scheduled;
  if (lateBy <= 0) return pos.destinationEta;
  const maxEarly = pos.confidence === 'uncertain' ? Infinity : minutes < CAREFUL_UNDER_MINUTES ? 10 : 1;
  return pos.destinationEta - Math.min(lateBy, maxEarly * MIN);
}

/**
 * Whether the alert should ring now: `arrival` (see alarmEta) is at most `minutes` away, and the
 * estimate on screen (`shownArrival`) has not passed yet, since then the trip is over.
 */
export function alarmDue(arrival: number, shownArrival: number, now: number, minutes: number): boolean {
  return minutes > 0 && arrival - now <= minutes * MIN && shownArrival > now;
}

/**
 * Whether the train was delayed so much after the alert rang that it should ring again. `rangFor` is the
 * arrival on screen when it rang. Only live data counts, and only an arrival that really moved: alarmEta
 * also jumps when the data just gets older or newer, and that must not ring again.
 */
export function alarmPostponed(rangFor: number, pos: Position, now: number, minutes: number): boolean {
  const spare = 5 * MIN; // small changes do not ring twice
  return pos.confidence === 'live' && pos.destinationEta - rangFor > spare && pos.destinationEta - now > minutes * MIN + spare;
}
