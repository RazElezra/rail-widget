import type { Realtime, Trip } from '@rail/core';

/** Anything that can find trips and report delays: the rail API, GTFS files, or a fixture. */
export interface TripSource {
  /** Trips from `from` to `to` departing around `when`. */
  searchTrips(from: string, to: string, when: Date): Promise<Trip[]>;
  /** Current delays; previous must belong to this same trip and supplies fallback data. Throws when offline. */
  fetchRealtime(trip: Trip, previous?: Realtime): Promise<Realtime>;
  /** All stations, for the picker. */
  listStations(): Promise<StationInfo[]>;
  /** Fill in details a fast search left out (e.g. stations between). Must keep the trip id. */
  hydrate?(trip: Trip): Promise<Trip>;
}

export interface StationInfo {
  /** Station code (what searchTrips accepts). */
  code: string;
  name: string;
  /** City, when the station name does not say it (e.g. "השלום" is in Tel Aviv). Used for search. */
  city?: string;
  /** English name. */
  en?: string;
}
