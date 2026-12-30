import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, screen, Tray } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import log from 'electron-log';
import { alarmDue, alarmEta, alarmPostponed, estimatePosition, nextAction, nextPollDelay, type Realtime, type Trip } from '@rail/core';
import { FixtureSource, StrideSource, stationName, type StationInfo, type TripSource } from '@rail/data';
import { ALARM_SOUND_SECONDS, toAlarmSound, toAlarmVolume, type AlarmSound, type Prefs, type Ringing, type Route, type WidgetState } from '../shared';
import { initUpdates, installUpdate, openDownloadPage, updateState } from './updates';
import { restoreTrip } from './restore';
import { createPrefsStore } from './prefs';

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

// Tests run each launch with its own settings folder, so launches don't share the single-instance lock.
if (process.env.RAIL_USER_DATA) app.setPath('userData', process.env.RAIL_USER_DATA);

// One copy only: starting the app again shows the running copy instead of opening a second one.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
app.on('second-instance', () => showWindow());

/**
 * Started from a terminal (npm start): closing the terminal or Ctrl+C ends the app (Ctrl+Z too on macOS).
 * Without this, closing the terminal could leave the window on screen.
 */
function quitNow() {
  app.quit();
  // If something holds the quit up, don't stay half-alive.
  setTimeout(() => app.exit(0), 2000).unref();
}
// SIGBREAK is Ctrl+Break / closing the console on Windows; SIGTSTP (Ctrl+Z) exists only on macOS/Linux.
const SIGNALS: NodeJS.Signals[] = isWin ? ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGTSTP'];
for (const sig of SIGNALS) {
  try {
    process.on(sig, quitNow);
  } catch {
    /* signal not supported here */
  }
}
if (process.env.npm_lifecycle_event) {
  // Backup: if the terminal (and npm) went away without a signal reaching us, quit too.
  // Checking that the parent still exists works on Windows, which never re-parents a process.
  const parent = process.ppid;
  setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch {
      quitNow();
    }
  }, 2000).unref();
}

// Stride's data updates once a minute, so polling faster gains nothing.
const POLL_MS = 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;

// Live data from the Open Bus Stride API. RAIL_DEMO=1 uses the built-in sample trip instead.
const demo = process.env.RAIL_DEMO === '1';
const source: TripSource = demo ? new FixtureSource(3) : new StrideSource();
// Stride's GPS data is ~5-8 minutes old by the time we see it, so "live" must allow for that.
const thresholds = demo ? undefined : { liveForMinutes: 10, estimatedForMinutes: 25 };

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
/** Shown as the small round icon. */
let isMini = false;
/** UI language for the menu bar (the window gets it from prefs itself). */
let lang: 'he' | 'en' = app.getLocale().toLowerCase().startsWith('he') ? 'he' : 'en';
// Alert this many minutes before the destination (0 = off), and the trip we already alerted for.
let alarmMinutes = 0;
let alarmSound: AlarmSound = toAlarmSound(undefined);
let alarmVolume = toAlarmVolume(undefined);
let alarmFiredTripId: string | null = null;
/** The arrival on screen when that alarm rang. */
let alarmFiredEta: number | null = null;
let state: WidgetState = { trip: null, realtime: { delays: {}, fetchedAt: null }, thresholds };

const dataFile = () => path.join(app.getPath('userData'), 'current-trip.json');
const boundsFile = () => path.join(app.getPath('userData'), 'window.json');
const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');

const { read: readPrefs, update: updatePrefs } = createPrefsStore(
  async () => (await readJson<Prefs>(prefsFile())) ?? { favorites: [] },
  async (p) => {
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    await fs.writeFile(prefsFile(), JSON.stringify(p));
  },
);
const sameRoute = (a: Route, b: Route) => a.from === b.from && a.to === b.to;

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** What is saved between starts: the trip, and whether its alarm already rang. */
type SavedState = WidgetState & { alarmFiredTripId?: string | null; alarmFiredEta?: number | null };

/** Writes go one after the other, so two of them never mix in the file. Each saves the newest state. */
let saving: Promise<void> = Promise.resolve();
function saveState(): Promise<void> {
  const next = saving.then(async () => {
    if (!state.trip) return fs.rm(dataFile(), { force: true });
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    const saved: SavedState = { ...state, pollFailedSince: undefined, alarmFiredTripId, alarmFiredEta };
    await fs.writeFile(dataFile(), JSON.stringify(saved));
  });
  saving = next.catch((err) => log.warn('saving the trip failed:', err));
  return next;
}

function send() {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('state', { ...state, ringing });
  updateTrayTitle();
}

/** Look at the clock this often, so the alarm is never more than a few seconds late. */
const ALARM_CHECK_MS = 5_000;
/** Keep the computer from falling asleep for the alarm only from this long before departure. */
const AWAKE_BEFORE_DEPARTURE_MS = 15 * 60_000;

/** The alarm while it rings. Kept out of `state`, which is saved to disk. */
let ringing: Ringing | null = null;
let ringingSince = 0;
/** The system notification of the alarm. Held here: Electron removes one that is garbage collected. */
let alarmNote: Notification | null = null;
let awakeId: number | null = null;
let lastLoggedMinute: number | null = null;
/** The delay is unknown or old (train just chosen, app just started, computer woke up): give it until this time. */
let waitForDelayUntil = 0;
/** A cold query to the server can take more than 20 seconds. */
const DELAY_WAIT_MS = 60_000;
/** While waiting for it, try again this soon after a failure. */
const RETRY_SOON_MS = 10_000;
/** Counts choices of a train, so a slow earlier one never replaces a newer one. */
let choice = 0;
/** The train being chosen is still loading: the previous one must not ring. */
let choosing = false;

/** Hold off idle sleep: a sleeping computer cannot ring. (Closing the lid still puts it to sleep.) */
function keepAwake(on: boolean) {
  if (on === (awakeId != null)) return;
  if (on) awakeId = powerSaveBlocker.start('prevent-app-suspension');
  else {
    powerSaveBlocker.stop(awakeId!);
    awakeId = null;
  }
  log.info(`[alarm] keep awake: ${on}`);
}

/**
 * Ring: the widget itself comes up, over everything, and beeps until the user stops it. A system
 * notification alone is not enough: Focus, notification settings or a missing permission hide it
 * without any error, and it makes one short sound.
 */
function startAlarm(r: Ringing) {
  log.info(`[alarm] ringing${r.test ? ' (test)' : `, ${r.minutes} min left`}`);
  ringing = r;
  ringingSince = Date.now();
  if (win?.isMinimized()) win.restore();
  applyWidth();
  // Without taking the keyboard from the app the user is in.
  win?.showInactive();
  keepOnTop();
  send();
  if (r.test) return;
  try {
    notifyAlarm(r);
  } catch (err) {
    log.warn('[alarm] system notification failed:', err);
  }
}

function notifyAlarm(r: Ringing) {
  if (!Notification.isSupported()) return;
  const dest = stationName(r.stationId, r.name, lang);
  alarmNote = new Notification({
    title: 'Rail Widget',
    body: lang === 'he' ? `${r.minutes === 1 ? 'עוד כדקה' : `עוד כ-${r.minutes} דק׳`} מגיעים ל${dest}` : `About ${r.minutes} min to ${dest}`,
    silent: true, // the widget is already ringing
  });
  alarmNote.on('failed', (_e, err) => log.warn('[alarm] system notification failed:', err));
  alarmNote.on('click', () => showWindow());
  alarmNote.show();
}

function stopAlarm() {
  if (!ringing) return;
  log.info('[alarm] stopped');
  ringing = null;
  alarmNote?.close();
  alarmNote = null;
  applyWidth();
  send();
}

/**
 * Ring once per trip, when the arrival (see alarmEta) is within the chosen number of minutes.
 * Rings again only if the train was then delayed by a lot.
 */
function checkAlarm() {
  const trip = state.trip;
  const now = Date.now();
  // Only while there is sound: a card nobody stopped must not keep the computer awake for hours.
  const sounding = ringing != null && !ringing.test && now - ringingSince < ALARM_SOUND_SECONDS * 1000;
  if (!trip || choosing || alarmMinutes <= 0) return keepAwake(sounding);
  const p = estimatePosition(trip, now, state.realtime, state.thresholds);
  // With old data the train may have caught up, so the alert comes a little early.
  const arrival = alarmEta(trip, p, alarmMinutes);
  if (trip.id === alarmFiredTripId) {
    if (ringing || alarmFiredEta == null || !alarmPostponed(alarmFiredEta, p, now, alarmMinutes)) return keepAwake(sounding);
    log.info('[alarm] the train was delayed after the alarm: set again');
    alarmFiredTripId = null;
    void saveState().catch(() => {});
  }
  keepAwake(p.destinationEta > now && trip.legs[0].stops[0].departure! - now < AWAKE_BEFORE_DEPARTURE_MS);
  const minute = Math.ceil((arrival - now) / 60_000);
  if (minute !== lastLoggedMinute) {
    lastLoggedMinute = minute;
    log.info(`[alarm] minsLeft=${((arrival - now) / 60_000).toFixed(1)} shownMinsLeft=${((p.destinationEta - now) / 60_000).toFixed(1)} threshold=${alarmMinutes}`);
  }
  if (now < trip.legs[0].stops[0].departure!) return; // a trip shorter than the alert time: not before it starts
  // Wait for the delay, but never in the last minute.
  if (now < waitForDelayUntil && arrival - now > 60_000) return;
  if (!alarmDue(arrival, p.destinationEta, now, alarmMinutes)) return;
  const last = trip.legs.at(-1)!.stops.at(-1)!;
  startAlarm({ stationId: last.stationId, name: last.name, minutes: Math.max(1, Math.round((p.destinationEta - now) / 60_000)), sound: alarmSound, volume: alarmVolume });
  alarmFiredTripId = trip.id;
  alarmFiredEta = p.destinationEta;
  void saveState().catch(() => {}); // so it does not ring again after a restart
}

function runAlarmCheck() {
  try {
    checkAlarm();
  } catch (err) {
    log.error('[alarm] check failed:', err);
  }
}

/** The computer woke up: what we know is old, so ask for the delay now instead of at the next poll. */
function onWake() {
  failures = 0;
  waitForDelayUntil = Date.now() + DELAY_WAIT_MS;
  runAlarmCheck();
  void poll();
}

/** Show the countdown next to the menu bar icon (macOS) or in the tray icon's tooltip (Windows). */
function setTrayText(text: string) {
  if (!tray || tray.isDestroyed()) return;
  if (isMac) tray.setTitle(text ? ` ${text}` : '');
  else tray.setToolTip(text ? `Rail Widget: ${text}` : 'Rail Widget');
}

/** Minutes to the passenger's next action, e.g. "17′ להחלפה בתל אביב ההגנה". Empty when no trip. */
function updateTrayTitle() {
  if (!tray) return;
  const trip = state.trip;
  if (!trip) return setTrayText('');
  try {
    const now = Date.now();
    const p = estimatePosition(trip, now, state.realtime, state.thresholds);
    // Minutes to the passenger's next action (departure, getting off to change, next train, getting off).
    const a = nextAction(trip, p, state.realtime);
    if (a.kind === 'arrived') return setTrayText('');
    const st = trip.legs[a.at.leg].stops[a.at.stop];
    const name = stationName(st.stationId, st.name, lang);
    const he = lang === 'he';
    const label = {
      board: he ? `ליציאה` : 'to departure',
      change: he ? `להחלפה ב${name}` : `to change at ${name}`,
      nextTrain: he ? `לרכבת הבאה` : 'to next train',
      getOff: he ? `לירידה ב${name}` : `to ${name}`,
    }[a.kind];
    setTrayText(`${Math.max(0, Math.round((a.time - now) / 60_000))}′ ${label}`);
  } catch {
    setTrayText('');
  }
}

/** Window widths: the full widget, and the small round train icon. */
const FULL_WIDTH = 300;
const MINI_WIDTH = 76;

/** Remember where the window is, for the next start. */
function saveBounds() {
  if (win) fs.writeFile(boundsFile(), JSON.stringify(win.getBounds())).catch(() => {});
}

/**
 * Keep the whole window on a connected screen (monitors get unplugged, docks change, scaling changes,
 * the widget opens wider than the small icon was). A window only partly on screen is moved fully onto it.
 */
function ensureOnScreen() {
  if (!win) return;
  const b = win.getBounds();
  const areas = screen.getAllDisplays().map((d) => d.workArea);
  const touches = areas.some((a) => b.x + b.width > a.x && b.x < a.x + a.width && b.y + b.height > a.y && b.y < a.y + a.height);
  let x: number;
  let y: number;
  if (!touches) {
    const a = screen.getPrimaryDisplay().workArea;
    x = a.x + a.width - b.width - 16;
    y = a.y + 16;
  } else {
    const a = screen.getDisplayMatching(b).workArea;
    x = Math.min(Math.max(b.x, a.x), a.x + a.width - b.width);
    y = Math.min(Math.max(b.y, a.y), a.y + a.height - Math.min(b.height, a.height));
  }
  if (x === b.x && y === b.y) return;
  setWinBounds({ x, y, width: b.width, height: b.height });
  saveBounds();
}

/** Stay above other windows (re-applied after changes, which can reset it on Windows). */
function keepOnTop() {
  win?.setAlwaysOnTop(true, 'screen-saver');
}

/** Set the window's bounds. Linux ignores size changes on a non-resizable window, so lift that briefly there. */
function setWinBounds(b: Partial<Electron.Rectangle>) {
  if (!win) return;
  const linux = process.platform === 'linux';
  if (linux) win.setResizable(true);
  win.setBounds(b);
  if (linux) win.setResizable(false);
}

function showWindow() {
  if (!win) return;
  win.show();
  keepOnTop();
  win.focus();
}

/** Hide the widget. A ringing alarm stops, so it never rings with nothing on screen to stop it. */
function hideWindow() {
  stopAlarm();
  win?.hide();
}
/** Set when the app really quits. Until then closing the window only hides it: the alarm needs it. */
let quitting = false;
app.on('before-quit', () => (quitting = true));
const toggleWindow = () => (win?.isVisible() ? hideWindow() : showWindow());

async function createWindow() {
  const saved = await readJson<Electron.Rectangle>(boundsFile());
  const area = screen.getPrimaryDisplay().workArea;
  isMini = (await readPrefs()).mini === true;
  const width = isMini ? MINI_WIDTH : FULL_WIDTH;
  const height = isMini ? MINI_WIDTH : 420;

  win = new BrowserWindow({
    width,
    height,
    // Keep the saved right edge: it may have been saved while the window had the other width.
    x: saved ? saved.x + (saved.width || width) - width : area.x + area.width - width - 16,
    y: saved?.y ?? area.y + 16,
    frame: false,
    transparent: true,
    resizable: false,
    // A small floating panel: never maximize, minimize to the taskbar, go full screen or Snap.
    // (On Windows, double-clicking a drag area or dragging it to the top edge would maximize it.)
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    ...(isWin ? { thickFrame: false } : {}),
    hasShadow: !isWin,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: false,
      // The alarm rings without a click first, and also when the window was hidden.
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
    },
  });

  keepOnTop();
  // macOS: also on every Space and over full-screen apps. (Windows has no API for all virtual desktops.)
  if (!isWin) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  ensureOnScreen();

  win.on('moved', saveBounds);
  win.on('show', keepOnTop);
  // Windows shutting down or signing out sends no before-quit.
  win.on('session-end', () => (quitting = true));
  // Cmd+W / Alt+F4: same as ×.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    hideWindow();
  });
  // While quitting, events can still arrive after the window is gone; using it then would show an error dialog.
  win.on('closed', () => (win = null));
  screen.on('display-removed', ensureOnScreen);
  screen.on('display-metrics-changed', ensureOnScreen);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) await win.loadURL(devUrl);
  else await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  send();
}

function createTray() {
  let icon;
  if (isMac) {
    // Template image: black on transparent, macOS recolours it for light/dark menu bars.
    icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'trayTemplate.png'));
    icon.setTemplateImage(true);
  } else {
    // Windows/Linux: a coloured icon that reads on both light and dark taskbars.
    icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', isWin ? 'tray.ico' : 'tray.png'));
  }
  tray = new Tray(icon);
  tray.setToolTip('Rail Widget');
  // On Windows a left click does nothing by default: make it show / hide the widget.
  if (!isMac) tray.on('click', toggleWindow);
  setInterval(updateTrayTitle, 30_000);
  updateTrayTitle();
  buildTrayMenu();
  if (process.env.RAIL_TEST === '1') (globalThis as Record<string, unknown>).__railTray = tray;
}

function buildTrayMenu() {
  const he = lang === 'he';
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: `Rail Widget ${app.getVersion()}`, enabled: false },
    { type: 'separator' },
    { label: he ? 'הצג / הסתר' : 'Show / hide', click: toggleWindow },
  ];
  const update = updateState();
  if (update === 'downloaded') {
    items.push({ type: 'separator' }, { label: he ? 'התקן עדכון והפעל מחדש' : 'Install update and restart', click: () => installUpdate() });
  } else if (update === 'available') {
    items.push({ type: 'separator' }, { label: he ? 'הורד גרסה חדשה' : 'Download the new version', click: () => openDownloadPage() });
  }
  items.push({ type: 'separator' }, { label: he ? 'יציאה' : 'Quit', role: 'quit' });
  if (tray && !tray.isDestroyed()) tray.setContextMenu(Menu.buildFromTemplate(items));
}

/** Poll for delays. On failure keep the last known data and back off; the widget keeps estimating. */
let pollTimer: NodeJS.Timeout | null = null;
let failures = 0;
let pollRun = 0;
async function poll() {
  const run = ++pollRun; // a newer poll takes over the schedule from one still waiting for its answer
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  const trip = state.trip;
  if (!trip) return; // nothing to follow; select-trip starts polling again
  let rt: Realtime;
  try {
    rt = await source.fetchRealtime(trip, state.realtime);
  } catch (err) {
    if (run !== pollRun || state.trip !== trip) return;
    let wait = RETRY_SOON_MS;
    // Just woke up or started: the network may need a few seconds, and the alarm is waiting for this.
    if (Date.now() >= waitForDelayUntil) {
      failures++;
      wait = Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS);
    }
    state = { ...state, pollFailedSince: state.pollFailedSince ?? Date.now() };
    send();
    console.warn(`realtime fetch failed (${failures}), retry in ${wait / 1000}s:`, err);
    pollTimer = setTimeout(poll, wait);
    return;
  }
  // A newer poll started meanwhile (its answer counts), or another trip was chosen.
  if (run !== pollRun || state.trip !== trip) return;
  failures = 0;
  state = { ...state, realtime: rt, checkedAt: Date.now(), pollFailedSince: null };
  waitForDelayUntil = 0;
  runAlarmCheck();
  send();
  // A disk error is not a failed server request and must not show a connection warning.
  // saveState logs it.
  await saveState().catch(() => {});
  if (run !== pollRun || state.trip !== trip) return;
  // Rarely while departure is far away; stop once the trip is over.
  const lastTrain = trip.legs[trip.legs.length - 1].trainNumber;
  const wait = nextPollDelay(trip, Date.now(), rt.delays[lastTrain] ?? 0, { activeMs: POLL_MS });
  if (wait != null) pollTimer = setTimeout(poll, wait);
}

/** Search the last route in the background at startup, so the prefilled picker shows trains at once. */
async function prewarm() {
  if (state.trip) return;
  const route = (await readPrefs()).lastRoute;
  if (!route) return;
  try {
    await source.searchTrips(route.from, route.to, new Date(Date.now() - 60 * 60_000));
  } catch {
    /* the picker's own search will retry */
  }
}

async function loadTrip() {
  // Restore the trip saved before a restart, if it has not ended yet. Otherwise the widget opens the picker.
  const restored = restoreTrip(await readJson<WidgetState>(dataFile()), Date.now());
  if (!restored) return;
  const { alarmFiredTripId: fired, alarmFiredEta: firedEta, ...saved } = restored as SavedState;
  state = { ...saved, thresholds, pollFailedSince: null };
  alarmFiredTripId = fired ?? null;
  alarmFiredEta = firedEta ?? null;
  waitForDelayUntil = Date.now() + DELAY_WAIT_MS; // the saved delay may be old
}

let stationsCache: StationInfo[] | null = null;
ipcMain.handle('stations', async () => (stationsCache ??= await source.listStations()));
ipcMain.handle('search', async (_e, from: string, to: string) => {
  // From an hour ago, so the train you are already on shows up too.
  const trips = await source.searchTrips(from, to, new Date(Date.now() - 60 * 60_000));
  const now = Date.now();
  return trips.filter((t) => (t.legs.at(-1)!.stops.at(-1)!.arrival ?? 0) > now);
});
ipcMain.handle('select-trip', async (_e, chosen: Trip) => {
  // Search returns trips with just origin and destination; fill in the stations between.
  // hydrate keeps the trip id (the widget waits for that id), and returns the trip as-is if offline.
  const mine = ++choice;
  stopAlarm();
  choosing = true;
  let trip = chosen;
  try {
    if (source.hydrate) trip = await source.hydrate(chosen);
  } finally {
    if (mine === choice) choosing = false;
  }
  if (mine !== choice) return; // another train was chosen, or the trip ended, in the meantime
  failures = 0;
  state = { trip, realtime: { delays: {}, fetchedAt: null }, thresholds, checkedAt: null, pollFailedSince: null };
  alarmFiredTripId = null; // choosing a train, also the same one again, sets the alarm for it
  waitForDelayUntil = Date.now() + DELAY_WAIT_MS;
  await saveState().catch(() => {}); // logged there; the trip must still be followed
  send();
  void poll(); // get live data right away
});
ipcMain.handle('prefs', () => readPrefs());
ipcMain.handle('save-last-route', async (_e, route: Route) => {
  await updatePrefs((p) => ({ ...p, lastRoute: route }));
});
ipcMain.handle('toggle-favorite', async (_e, route: Route) => updatePrefs((p) => {
  const exists = p.favorites.some((f) => sameRoute(f, route));
  return { ...p, favorites: exists ? p.favorites.filter((f) => !sameRoute(f, route)) : [...p.favorites, route].slice(-6) };
}));
ipcMain.on('quit', () => app.quit());

/** The ringing alarm needs the full width, also when the widget is minimized. */
const windowWidth = () => (isMini && !ringing ? MINI_WIDTH : FULL_WIDTH);

function applyMini(mini: boolean) {
  isMini = mini;
  applyWidth();
}
function applyWidth() {
  if (!win) return;
  const b = win.getBounds();
  const width = windowWidth();
  if (b.width !== width) {
    // Keep the right edge where it is (the widget usually sits at the right of the screen).
    setWinBounds({ x: b.x + b.width - width, y: b.y, width, height: b.height });
  }
  keepOnTop();
  ensureOnScreen();
  saveBounds();
}
ipcMain.handle('set-mini', async (_e, mini: boolean) => {
  applyMini(mini);
  await updatePrefs((p) => ({ ...p, mini }));
});
ipcMain.handle('set-lang', async (_e, l: 'he' | 'en') => {
  lang = l;
  await updatePrefs((p) => ({ ...p, lang: l }));
  buildTrayMenu();
  updateTrayTitle();
});
ipcMain.handle('set-theme', async (_e, theme: 'classic' | 'glass') => {
  await updatePrefs((p) => ({ ...p, theme }));
});
ipcMain.handle('set-dark', async (_e, dark: boolean) => {
  await updatePrefs((p) => ({ ...p, dark }));
});
const validMinutes = (m: unknown) => (typeof m === 'number' && Number.isFinite(m) && m > 0 ? Math.round(m) : 0);
ipcMain.handle('set-alarm', async (_e, minutes: number) => {
  const nextAlarmMinutes = validMinutes(minutes);
  alarmMinutes = nextAlarmMinutes;
  alarmFiredTripId = null; // let it fire for the current trip under the new setting
  await updatePrefs((p) => ({ ...p, alarmMinutes: nextAlarmMinutes }));
  if (!nextAlarmMinutes) stopAlarm();
  void saveState().catch(() => {});
  runAlarmCheck();
});
ipcMain.handle('set-alarm-sound', async (_e, sound: unknown) => {
  const next = toAlarmSound(sound);
  alarmSound = next;
  await updatePrefs((p) => ({ ...p, alarmSound: next }));
});
ipcMain.handle('set-alarm-volume', async (_e, volume: unknown) => {
  const next = toAlarmVolume(volume);
  alarmVolume = next;
  await updatePrefs((p) => ({ ...p, alarmVolume: next }));
});
ipcMain.handle('test-alarm', () => startAlarm({ stationId: '', name: '', minutes: 0, sound: alarmSound, volume: alarmVolume, test: true }));
ipcMain.handle('stop-alarm', stopAlarm);
ipcMain.handle('clear-trip', async () => {
  choice++;
  choosing = false;
  stopAlarm();
  state = { trip: null, realtime: { delays: {}, fetchedAt: null }, thresholds };
  runAlarmCheck(); // lets the computer sleep again
  await saveState();
  send();
});
ipcMain.on('request-state', send);
ipcMain.on('hide', hideWindow);

// Dragging the minimized icon. Done in code rather than with a CSS drag region, which is only a thin
// ring around a small circle and does not always work in a transparent window on Windows.
let dragFrom: { x: number; y: number } | null = null;
ipcMain.on('drag-window', (_e, phase: 'start' | 'move' | 'end', dx: number, dy: number) => {
  if (!win) return;
  if (phase === 'start') {
    const [x, y] = win.getPosition();
    dragFrom = { x, y };
    return;
  }
  if (!dragFrom || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
  win.setPosition(Math.round(dragFrom.x + dx), Math.round(dragFrom.y + dy));
  if (phase === 'end') {
    dragFrom = null;
    ensureOnScreen();
    saveBounds();
  }
});
ipcMain.on('resize', (_e, height: number) => {
  if (!win || !Number.isFinite(height)) return;
  const h = Math.min(Math.max(Math.ceil(height), 60), 900);
  const [w, cur] = win.getSize();
  // Width comes from the mode, not from the window: with display scaling (125%, 150%) Windows rounds
  // the bounds, and reusing them on every resize would make the width creep.
  const width = windowWidth();
  if (w === width && Math.abs(cur - h) <= 1) return;
  setWinBounds({ width, height: h });
  // The alarm opens taller than the small icon was: at the bottom of the screen, Stop would be cut off.
  if (ringing) ensureOnScreen();
});

app.whenReady().then(async () => {
  // Windows shows toast notifications only for a known app id; harmless elsewhere.
  app.setAppUserModelId('com.github.razel12.railwidget');
  if (isMac) app.dock?.hide();
  await loadTrip();
  const startupPrefs = await readPrefs();
  lang = startupPrefs.lang ?? lang;
  alarmMinutes = validMinutes(startupPrefs.alarmMinutes);
  alarmSound = toAlarmSound(startupPrefs.alarmSound);
  alarmVolume = toAlarmVolume(startupPrefs.alarmVolume);
  await createWindow();
  createTray();
  if (process.env.RAIL_TEST === '1') (globalThis as Record<string, unknown>).__railWin = win;
  setInterval(runAlarmCheck, ALARM_CHECK_MS);
  powerMonitor.on('resume', onWake);
  runAlarmCheck();
  initUpdates({ onChange: buildTrayMenu, he: () => lang === 'he' });
  void poll();
  void prewarm();
}).catch((err) => {
  // Quitting before the page has loaded makes the load fail; that is fine.
  if (!quitting) log.error('startup failed:', err);
});

app.on('window-all-closed', () => {
  /* keep running in the menu bar */
});
