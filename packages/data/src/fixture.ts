import type { Realtime, Stop, Trip } from '@rail/core';
import type { StationInfo, TripSource } from './source.js';
import { STATIONS } from './stations.js';

/**
 * Sample Haifa -> Tel Aviv trip for development. Real stations (codes as in stations.ts),
 * made-up times relative to `start`. Not a real timetable.
 */
export function sampleTrip(start: Date): Trip {
  const base = start.getTime();
  const at = (min: number) => base + min * 60_000;
  const s = (id: string, name: string, arr: number | null, dep: number | null): Stop => ({
    stationId: id,
    name,
    arrival: arr == null ? null : at(arr),
    departure: dep == null ? null : at(dep),
  });
  return {
    id: `sample-haifa-tlv-${base}`,
    legs: [
      {
        trainNumber: 'SAMPLE-1',
        stops: [
          s('17016', 'חיפה מרכז', null, 0),
          s('17020', 'חוף הכרמל', 8, 9),
          s('17024', 'בנימינה', 28, 29),
          s('17030', 'נתניה', 47, 48),
          s('17034', 'הרצליה', 59, 60),
          s('17038', 'תל אביב מרכז', 69, null),
        ],
      },
    ],
  };
}

/** Sample trip with a transfer: Netanya -> Tel Aviv, change to a train to Jerusalem. Made-up times. */
export function sampleTransferTrip(start: Date): Trip {
  const base = start.getTime();
  const at = (min: number | null) => (min == null ? null : base + min * 60_000);
  const s = (id: string, name: string, arr: number | null, dep: number | null): Stop => ({ stationId: id, name, arrival: at(arr), departure: at(dep) });
  return {
    id: `sample-transfer-${base}`,
    legs: [
      { trainNumber: 'SAMPLE-A', stops: [s('17030', 'נתניה', null, 0), s('17034', 'הרצליה', 11, 12), s('17104', 'תל אביב ההגנה', 24, null)] },
      { trainNumber: 'SAMPLE-B', stops: [s('17104', 'תל אביב ההגנה', null, 32), s('17090', 'נתב״ג', 42, 43), s('17118', 'ירושלים/יצחק נבון', 67, null)] },
    ],
  };
}

export class FixtureSource implements TripSource {
  constructor(private delayMinutes = 3, private withTransfer = false) {}
  async searchTrips(_from: string, _to: string, when: Date): Promise<Trip[]> {
    return [this.withTransfer ? sampleTransferTrip(when) : sampleTrip(when)];
  }
  async listStations(): Promise<StationInfo[]> {
    return STATIONS;
  }

  async fetchRealtime(trip: Trip): Promise<Realtime> {
    const delays: Record<string, number> = {};
    for (const leg of trip.legs) delays[leg.trainNumber] = this.delayMinutes;
    const over = Date.now() >= trip.legs.at(-1)!.stops.at(-1)!.arrival! + this.delayMinutes * 60_000;
    return { delays, fetchedAt: Date.now(), ...(over ? { arrivalSeen: true } : {}) };
  }
}
