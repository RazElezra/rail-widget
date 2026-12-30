/** A stop on one train's run. Times are epoch milliseconds, as scheduled (without delay). */
export interface Stop {
  stationId: string;
  name: string;
  /** Scheduled arrival. null for the first stop of a leg. */
  arrival: number | null;
  /** Scheduled departure. null for the last stop of a leg. */
  departure: number | null;
  platform?: string;
  /** Station coordinates, when the data source provides them. */
  lat?: number;
  lon?: number;
}

/** One train ride: from the station you board to the station you get off. */
export interface Leg {
  trainNumber: string;
  /** Ordered stops, first = boarding station, last = alighting station. At least 2. */
  stops: Stop[];
  /** Data-source specific ids used to find this train's real-time data. */
  ref?: Record<string, string | number>;
}

/** A whole journey, possibly with transfers between trains. */
export interface Trip {
  id: string;
  legs: Leg[];
}

/** Real-time info we last managed to fetch. */
export interface Realtime {
  /** Delay in minutes per train number. Missing train = assume on time. */
  delays: Record<string, number>;
  /** Observation time for the relevant train (epoch ms). null = no observation, schedule only. */
  fetchedAt: number | null;
  /** GPS observation times per train number. Optional for older saved readings and other sources. */
  observedAtByTrain?: Record<string, number | null>;
  /** The last train was seen at the destination, or after it. Missing = not seen there. */
  arrivalSeen?: boolean;
}

export type Confidence = 'live' | 'estimated' | 'uncertain';

export type PositionState =
  | 'before' // first train has not left yet
  | 'dwelling' // standing at a station
  | 'moving' // between two stations
  | 'transfer' // between two legs, waiting for the next train
  | 'arrived'; // reached the destination

export interface StopRef {
  leg: number;
  stop: number;
}

export interface Position {
  state: PositionState;
  confidence: Confidence;
  /** Minutes since the last real-time update; null if there never was one. */
  staleMinutes: number | null;
  /** Last stop passed or the stop we are standing at. */
  at: StopRef;
  /** Next stop ahead (equal to `at` when arrived). */
  next: StopRef;
  /** 0..1 progress from `at` to `next` (0 when dwelling). */
  segmentProgress: number;
  /** 0..1 progress over the whole trip, by time. */
  tripProgress: number;
  /** Expected arrival at `next` (epoch ms, delay included). */
  nextEta: number;
  /** Expected arrival at the final destination (epoch ms, delay included). */
  destinationEta: number;
  /** The live data really covers the arrival. False: `arrived` is only what the timetable and the last known delay say. */
  arrivalSeen: boolean;
  /**
   * Only when confidence is 'uncertain': the range of stops the train is
   * probably between (earliest .. latest), instead of a single point.
   */
  range?: { from: StopRef; to: StopRef };
}
