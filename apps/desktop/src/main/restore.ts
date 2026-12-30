import type { WidgetState } from '../shared';

const MIN = 60_000;

/** Keep a saved trip until 30 minutes after its last known expected arrival. */
export function restoreTrip(saved: WidgetState | null, now: number): WidgetState | null {
  const lastLeg = saved?.trip?.legs.at(-1);
  const arrival = lastLeg?.stops.at(-1)?.arrival;
  if (!lastLeg || arrival == null || !Number.isFinite(arrival)) return null;
  const delay = saved?.realtime?.delays?.[lastLeg.trainNumber] ?? 0;
  const expectedArrival = arrival + (Number.isFinite(delay) ? Math.max(0, delay) * MIN : 0);
  return Number.isFinite(expectedArrival) && expectedArrival > now - 30 * MIN ? saved : null;
}
