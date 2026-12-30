import type { Trip } from './types.js';

const MIN = 60_000;

export interface PollPlan {
  /** Normal interval while the train is running. */
  activeMs?: number;
  /** Interval while departure is still far away. */
  idleMs?: number;
  /** Departure further than this counts as "far". */
  farMinutes?: number;
  /** Keep polling this long after the expected arrival, then stop. The feed runs up to 16 minutes behind. */
  graceMinutes?: number;
}

/**
 * How long to wait before the next real-time request, or null to stop.
 * Fewer requests when nothing can change yet (departure far away) or any more (trip over).
 * `delayMinutes` is the last known delay of the final train, so a late train keeps being polled.
 */
export function nextPollDelay(trip: Trip, now: number, delayMinutes = 0, plan: PollPlan = {}): number | null {
  const active = plan.activeMs ?? MIN;
  const idle = plan.idleMs ?? 5 * MIN;
  const far = (plan.farMinutes ?? 15) * MIN;
  const grace = (plan.graceMinutes ?? 20) * MIN;
  const departure = trip.legs[0].stops[0].departure!;
  const lastLeg = trip.legs[trip.legs.length - 1];
  const arrival = lastLeg.stops[lastLeg.stops.length - 1].arrival! + Math.max(0, delayMinutes) * MIN;
  if (now > arrival + grace) return null;
  if (departure - now > far) return Math.min(idle, departure - far - now + active);
  return active;
}
