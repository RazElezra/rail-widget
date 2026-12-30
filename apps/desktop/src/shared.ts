import type { EstimateOptions, Realtime, Trip } from '@rail/core';
import type { StationInfo } from '@rail/data';

/** The alarm sounds at most this long. The card stays on screen until the user stops it. */
export const ALARM_SOUND_SECONDS = 180;

/** The arrival alarm while it rings. */
export interface Ringing {
  stationId: string;
  name: string;
  /** Minutes to the destination when it started. */
  minutes: number;
  /** Started from "Test the alarm" in Settings. */
  test?: boolean;
}

/** What the main process sends to the widget. */
export interface WidgetState {
  trip: Trip | null;
  realtime: Realtime;
  /** Confidence thresholds for this data source (its data may always be a few minutes old). */
  thresholds?: EstimateOptions;
  /** When we last got an answer from the server (epoch ms), whatever the age of the data in it. */
  checkedAt?: number | null;
  /** Set while the arrival alarm rings. Never saved to disk. */
  ringing?: Ringing | null;
}

/** A route by station codes. */
export interface Route {
  from: string;
  to: string;
}

export interface Prefs {
  lastRoute?: Route;
  favorites: Route[];
  /** UI language; unset = follow the system language. */
  lang?: 'he' | 'en';
  /** Shown as a small round train icon instead of the full widget. */
  mini?: boolean;
  /** Look of the widget: the default macOS panel, or the translucent Golden Gate style. */
  theme?: 'classic' | 'glass';
  /** Alert this many minutes before reaching the destination. 0 or unset = off. */
  alarmMinutes?: number;
}

/** Everything the UI needs from the backend: Electron main (via preload) or the browser demo. */
export interface RailBackend {
  onState(cb: (s: WidgetState) => void): void;
  requestState(): void;
  stations(): Promise<StationInfo[]>;
  /** Trains between two station codes, from an hour ago (to catch the one you are on) to 4 hours ahead. */
  search(from: string, to: string): Promise<Trip[]>;
  selectTrip(trip: Trip): Promise<void>;
  clearTrip(): Promise<void>;
  prefs(): Promise<Prefs>;
  /** Remember the route just searched (prefilled next time). */
  saveLastRoute(route: Route): Promise<void>;
  /** Add or remove a favorite route; returns the new prefs. */
  toggleFavorite(route: Route): Promise<Prefs>;
  setLang(lang: 'he' | 'en'): Promise<void>;
  /** Remember the chosen look (classic / Golden Gate glass). */
  setTheme(theme: 'classic' | 'glass'): Promise<void>;
  /** Alert this many minutes before the destination; 0 turns it off. */
  setAlarm(minutes: number): Promise<void>;
  /** Ring now, to hear and see what the alarm does. */
  testAlarm(): Promise<void>;
  /** Stop the ringing alarm. */
  stopAlarm(): Promise<void>;
  /** Shrink the window to the small train icon, or open it again. */
  setMini(mini: boolean): Promise<void>;
  /** Move the window by dragging (screen pixels since the drag started). Used by the minimized icon. */
  dragWindow(phase: 'start' | 'move' | 'end', dx: number, dy: number): void;
  hide(): void;
  /** Quit the app completely (× only hides it). */
  quit(): void;
  /** Tell the main process how tall the card is, so the window fits it. */
  resize(height: number): void;
}

declare global {
  interface Window {
    rail?: RailBackend;
  }
}
