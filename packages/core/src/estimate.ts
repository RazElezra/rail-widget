import type { Confidence, Leg, Position, PositionState, Realtime, StopRef, Trip } from './types.js';

const MIN = 60_000;

export interface EstimateOptions {
  /** Real-time data younger than this counts as live. Default 2 minutes. */
  liveForMinutes?: number;
  /** Older than this becomes 'uncertain'. Default 15 minutes. */
  estimatedForMinutes?: number;
}

interface Raw {
  state: PositionState;
  at: StopRef;
  next: StopRef;
  segmentProgress: number;
  nextEta: number;
}

const legDelayMs = (leg: Leg, delays: Record<string, number>) => (delays[leg.trainNumber] ?? 0) * MIN;

/** Find where the train is at time `now`, if each train runs `delays` minutes late. */
function locate(trip: Trip, now: number, delays: Record<string, number>): Raw {
  const legs = trip.legs;
  for (let l = 0; l < legs.length; l++) {
    const leg = legs[l];
    const d = legDelayMs(leg, delays);
    const stops = leg.stops;
    for (let s = 0; s < stops.length; s++) {
      const stop = stops[s];
      const arr = stop.arrival == null ? null : stop.arrival + d;
      const dep = stop.departure == null ? null : stop.departure + d;

      if (arr != null && now < arr) {
        // Between the previous stop and this one.
        const prev = stops[s - 1];
        const prevDep = (prev.departure ?? prev.arrival!) + d;
        const span = arr - prevDep;
        const p = span > 0 ? (now - prevDep) / span : 1;
        return { state: 'moving', at: { leg: l, stop: s - 1 }, next: { leg: l, stop: s }, segmentProgress: clamp01(p), nextEta: arr };
      }
      if (dep != null && now < dep) {
        const here = { leg: l, stop: s };
        const nextArr = stops[s + 1].arrival! + d;
        const state: PositionState = l === 0 && s === 0 ? 'before' : 'dwelling';
        return { state, at: here, next: { leg: l, stop: s + 1 }, segmentProgress: 0, nextEta: nextArr };
      }
    }
    // Past the end of this leg.
    const nextLeg = legs[l + 1];
    if (nextLeg) {
      const nd = legDelayMs(nextLeg, delays);
      const nextDep = nextLeg.stops[0].departure! + nd;
      if (now < nextDep) {
        return {
          state: 'transfer',
          at: { leg: l, stop: stops.length - 1 },
          next: { leg: l + 1, stop: 1 },
          segmentProgress: 0,
          nextEta: nextLeg.stops[1].arrival! + nd,
        };
      }
    }
  }
  const last = legs[legs.length - 1];
  const end = { leg: legs.length - 1, stop: last.stops.length - 1 };
  return { state: 'arrived', at: end, next: end, segmentProgress: 0, nextEta: last.stops[end.stop].arrival! + legDelayMs(last, delays) };
}

export function estimatePosition(trip: Trip, now: number, realtime: Realtime, opts: EstimateOptions = {}): Position {
  validateTrip(trip);
  const liveFor = opts.liveForMinutes ?? 2;
  const estFor = opts.estimatedForMinutes ?? 15;

  const staleMinutes = realtime.fetchedAt == null ? null : Math.max(0, (now - realtime.fetchedAt) / MIN);
  let confidence: Confidence;
  if (staleMinutes == null) confidence = 'estimated';
  else if (staleMinutes <= liveFor) confidence = 'live';
  else if (staleMinutes <= estFor) confidence = 'estimated';
  else confidence = 'uncertain';

  const raw = locate(trip, now, realtime.delays);

  const first = trip.legs[0];
  const last = trip.legs[trip.legs.length - 1];
  const start = first.stops[0].departure! + legDelayMs(first, realtime.delays);
  const destinationEta = last.stops[last.stops.length - 1].arrival! + legDelayMs(last, realtime.delays);
  const tripProgress = clamp01((now - start) / (destinationEta - start));

  // The feed runs many minutes behind, so the expected time can pass while the train is still on its way.
  // Only a train that was seen at the destination has arrived.
  const arrivalSeen = raw.state === 'arrived' && realtime.arrivalSeen === true;

  const pos: Position = { ...raw, confidence, staleMinutes, tripProgress, destinationEta, arrivalSeen };

  if (confidence === 'uncertain' && staleMinutes != null) {
    // While we had no signal the delay may have grown. Show the span between
    // "delay stayed the same" (furthest ahead) and "delay grew by `extra`" (furthest behind).
    const extra = Math.min(Math.max(staleMinutes / 2, 5), 30);
    const grown: Record<string, number> = {};
    for (const leg of trip.legs) grown[leg.trainNumber] = (realtime.delays[leg.trainNumber] ?? 0) + extra;
    const behind = locate(trip, now, grown);
    pos.range = { from: behind.at, to: raw.next };
  }
  return pos;
}

export function validateTrip(trip: Trip): void {
  if (trip.legs.length === 0) throw new Error('Trip has no legs');
  for (const leg of trip.legs) {
    if (leg.stops.length < 2) throw new Error(`Leg ${leg.trainNumber} needs at least 2 stops`);
    if (leg.stops[0].departure == null) throw new Error(`Leg ${leg.trainNumber}: first stop has no departure`);
    for (let i = 1; i < leg.stops.length; i++) {
      if (leg.stops[i].arrival == null) throw new Error(`Leg ${leg.trainNumber}: stop ${i} has no arrival`);
    }
    for (let i = 0; i < leg.stops.length - 1; i++) {
      if (leg.stops[i].departure == null) throw new Error(`Leg ${leg.trainNumber}: stop ${i} has no departure`);
    }
  }
}

/** Compare two stop refs: negative if a is before b. */
export function compareRef(a: StopRef, b: StopRef): number {
  return a.leg - b.leg || a.stop - b.stop;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
