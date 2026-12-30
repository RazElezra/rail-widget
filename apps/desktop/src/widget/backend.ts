import { FixtureSource, sampleTransferTrip, sampleTrip } from '@rail/data';
import type { Trip } from '@rail/core';
import { toAlarmSound, toAlarmVolume, type Prefs, type RailBackend, type Route, type WidgetState } from '../shared';

/**
 * Browser demo backend (npm run demo): sample data, no Electron, no network.
 * URL options: ?ago=40 opens a trip that left 40 minutes ago, ?stale=20 makes its data 20 minutes old,
 * ?transfer uses a trip with a change of train. Without ?ago the picker opens.
 * ?mini starts minimized to the train icon.
 * ?delay=7 makes the first train 7 minutes late.
 * ?lang=en|he starts in that language (default: the browser's language).
 * ?tick re-sends the state every second and makes search take 2.5s, like the real app
 * (which re-sends state on every real-time poll while a slow search may be running).
 */
export function demoBackend(): RailBackend {
  const q = new URLSearchParams(location.search);
  const src = new FixtureSource(3, q.has('transfer'));
  let listener: (s: WidgetState) => void = () => {};
  let state: WidgetState = { trip: null, realtime: { delays: {}, fetchedAt: null } };
  const emit = () => listener(state);
  // Kept in memory only, so every demo page load starts the same way.
  let prefs: Prefs = {
    favorites: [],
    ...(q.get('lang') === 'en' || q.get('lang') === 'he' ? { lang: q.get('lang') as 'he' | 'en' } : {}),
    ...(q.has('mini') ? { mini: true } : {}),
    ...(q.get('theme') === 'glass' || q.get('theme') === 'classic' ? { theme: q.get('theme') as 'classic' | 'glass' } : {}),
  };
  const same = (a: Route, b: Route) => a.from === b.from && a.to === b.to;

  const select = async (trip: Trip) => {
    const rt = await src.fetchRealtime(trip);
    // ?delay=N: the first train runs N minutes late (to see a connection at risk).
    if (q.get('delay') != null) rt.delays[trip.legs[0].trainNumber] = Number(q.get('delay'));
    if (q.get('stale') != null) rt.fetchedAt = Date.now() - Number(q.get('stale')) * 60_000;
    state = { trip, realtime: rt, checkedAt: Date.now() };
    emit();
  };

  if (q.has('tick')) setInterval(emit, 1000);

  if (q.get('ago') != null) {
    src.searchTrips('', '', new Date(Date.now() - Number(q.get('ago')) * 60_000)).then(([t]) => select(t));
  }

  return {
    onState: (cb) => (listener = cb),
    requestState: emit,
    stations: () => src.listStations(),
    search: async () => {
      if (q.has('tick')) await new Promise((r) => setTimeout(r, 2500));
      const now = Date.now();
      // A few sample departures around now.
      return [-35, 10, 40, 70].map((m) => (q.has('transfer') ? sampleTransferTrip : sampleTrip)(new Date(now + m * 60_000)));
    },
    selectTrip: select,
    clearTrip: async () => {
      state = { trip: null, realtime: { delays: {}, fetchedAt: null } };
      emit();
    },
    prefs: async () => prefs,
    saveLastRoute: async (route) => {
      prefs = { ...prefs, lastRoute: route };
    },
    toggleFavorite: async (route) => {
      const exists = prefs.favorites.some((f) => same(f, route));
      prefs = { ...prefs, favorites: exists ? prefs.favorites.filter((f) => !same(f, route)) : [...prefs.favorites, route] };
      return prefs;
    },
    setLang: async (lang) => {
      prefs = { ...prefs, lang };
    },
    setTheme: async (theme) => {
      prefs = { ...prefs, theme };
    },
    setDark: async (dark) => {
      prefs = { ...prefs, dark };
    },
    setAlarm: async (minutes) => {
      prefs = { ...prefs, alarmMinutes: minutes };
    },
    setAlarmSound: async (sound) => {
      prefs = { ...prefs, alarmSound: sound };
    },
    setAlarmVolume: async (volume) => {
      prefs = { ...prefs, alarmVolume: volume };
    },
    testAlarm: async () => {
      state = { ...state, ringing: { stationId: '', name: '', minutes: 0, sound: toAlarmSound(prefs.alarmSound), volume: toAlarmVolume(prefs.alarmVolume), test: true } };
      emit();
    },
    stopAlarm: async () => {
      state = { ...state, ringing: null };
      emit();
    },
    setMini: async (mini) => {
      prefs = { ...prefs, mini };
    },
    dragWindow: () => {},
    hide: () => {},
    quit: () => {},
    resize: () => {},
  };
}
