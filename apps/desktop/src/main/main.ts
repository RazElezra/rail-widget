import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, screen, Tray } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import log from 'electron-log';
import { alarmEta, estimatePosition, nextAction, nextPollDelay, type Realtime, type Trip } from '@rail/core';
import { FixtureSource, StrideSource, stationName, type StationInfo, type TripSource } from '@rail/data';
import type { Prefs, Route, WidgetState } from '../shared';
import { initUpdates, installUpdate, openDownloadPage, updateState } from './updates';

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
let alarmFiredTripId: string | null = null;
let state: WidgetState = { trip: null, realtime: { delays: {}, fetchedAt: null }, thresholds };

const dataFile = () => path.join(app.getPath('userData'), 'current-trip.json');
const boundsFile = () => path.join(app.getPath('userData'), 'window.json');
const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');

async function readPrefs(): Promise<Prefs> {
  return (await readJson<Prefs>(prefsFile())) ?? { favorites: [] };
}
async function writePrefs(p: Prefs) {
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await fs.writeFile(prefsFile(), JSON.stringify(p));
}
const sameRoute = (a: Route, b: Route) => a.from === b.from && a.to === b.to;

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function saveState() {
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await fs.writeFile(dataFile(), JSON.stringify({ ...state, pollFailedSince: undefined }));
}

function send() {
  win?.webContents.send('state', state);
  updateTrayTitle();
}

/**
 * Fire the "almost there" alert once, when `arrival` (see alarmEta) is within the chosen number of
 * minutes. `shownArrival` is the estimate on screen: once that has passed too, the trip is over.
 */
function maybeAlarm(trip: Trip, arrival: number, shownArrival: number, now: number) {
  if (alarmMinutes <= 0 || trip.id === alarmFiredTripId) return;
  const minsLeft = (arrival - now) / 60_000;
  log.info(`[alarm] minsLeft=${minsLeft.toFixed(1)} shownMinsLeft=${((shownArrival - now) / 60_000).toFixed(1)} threshold=${alarmMinutes}`);
  if (minsLeft > alarmMinutes || shownArrival <= now) return;
  alarmFiredTripId = trip.id;
  if (!Notification.isSupported()) {
    log.warn('[alarm] notifications not supported, cannot alert');
    return;
  }
  log.info('[alarm] firing notification');
  const last = trip.legs[trip.legs.length - 1].stops.at(-1)!;
  const dest = stationName(last.stationId, last.name, lang);
  const mins = Math.max(1, Math.round(minsLeft));
  new Notification({
    title: 'Rail Widget',
    body: lang === 'he' ? `עוד כ-${mins} דק׳ מגיעים ל${dest}` : `About ${mins} min to ${dest}`,
    silent: false,
  }).show();
}

/** Show the countdown next to the menu bar icon (macOS) or in the tray icon's tooltip (Windows). */
function setTrayText(text: string) {
  if (!tray) return;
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
    // With old data the alert assumes the train caught up, so it never comes too late.
    maybeAlarm(trip, alarmEta(trip, p), p.destinationEta, now);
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
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: false },
  });

  keepOnTop();
  // macOS: also on every Space and over full-screen apps. (Windows has no API for all virtual desktops.)
  if (!isWin) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  ensureOnScreen();

  win.on('moved', saveBounds);
  win.on('show', keepOnTop);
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
  if (!isMac) tray.on('click', () => (win?.isVisible() ? win.hide() : showWindow()));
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
    { label: he ? 'הצג / הסתר' : 'Show / hide', click: () => (win?.isVisible() ? win.hide() : showWindow()) },
  ];
  const update = updateState();
  if (update === 'downloaded') {
    items.push({ type: 'separator' }, { label: he ? 'התקן עדכון והפעל מחדש' : 'Install update and restart', click: () => installUpdate() });
  } else if (update === 'available') {
    items.push({ type: 'separator' }, { label: he ? 'הורד גרסה חדשה' : 'Download the new version', click: () => openDownloadPage() });
  }
  items.push({ type: 'separator' }, { label: he ? 'יציאה' : 'Quit', role: 'quit' });
  tray?.setContextMenu(Menu.buildFromTemplate(items));
}

/** Poll for delays. On failure keep the last known data and back off; the widget keeps estimating. */
let pollTimer: NodeJS.Timeout | null = null;
let failures = 0;
async function poll() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  const trip = state.trip;
  if (!trip) return; // nothing to follow; select-trip starts polling again
  let rt: Realtime;
  try {
    rt = await source.fetchRealtime(trip);
  } catch (err) {
    if (state.trip !== trip) return;
    failures++;
    const wait = Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS);
    state = { ...state, pollFailedSince: state.pollFailedSince ?? Date.now() };
    send();
    console.warn(`realtime fetch failed (${failures}), retry in ${wait / 1000}s:`, err);
    pollTimer = setTimeout(poll, wait);
    return;
  }
  if (state.trip !== trip) return;
  failures = 0;
  state = { ...state, realtime: rt, checkedAt: Date.now(), pollFailedSince: null };
  send();
  // A disk error is not a failed server request and must not show a connection warning.
  try {
    await saveState();
  } catch (err) {
    console.warn('saving trip failed:', err);
  }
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
  const saved = await readJson<WidgetState>(dataFile());
  const last = saved?.trip?.legs.at(-1)?.stops.at(-1)?.arrival;
  if (saved?.trip && last && last > Date.now() - 30 * 60_000) state = { ...saved, thresholds, pollFailedSince: null };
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
  const trip = source.hydrate ? await source.hydrate(chosen) : chosen;
  failures = 0;
  state = { trip, realtime: { delays: {}, fetchedAt: null }, thresholds, checkedAt: null, pollFailedSince: null };
  await saveState();
  send();
  void poll(); // get live data right away
});
ipcMain.handle('prefs', () => readPrefs());
ipcMain.handle('save-last-route', async (_e, route: Route) => writePrefs({ ...(await readPrefs()), lastRoute: route }));
ipcMain.handle('toggle-favorite', async (_e, route: Route) => {
  const p = await readPrefs();
  const exists = p.favorites.some((f) => sameRoute(f, route));
  const next = { ...p, favorites: exists ? p.favorites.filter((f) => !sameRoute(f, route)) : [...p.favorites, route].slice(-6) };
  await writePrefs(next);
  return next;
});
ipcMain.on('quit', () => app.quit());

function applyMini(mini: boolean) {
  isMini = mini;
  if (!win) return;
  const b = win.getBounds();
  const width = mini ? MINI_WIDTH : FULL_WIDTH;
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
  await writePrefs({ ...(await readPrefs()), mini });
});
ipcMain.handle('set-lang', async (_e, l: 'he' | 'en') => {
  lang = l;
  await writePrefs({ ...(await readPrefs()), lang: l });
  buildTrayMenu();
  updateTrayTitle();
});
ipcMain.handle('set-theme', async (_e, theme: 'classic' | 'glass') => {
  await writePrefs({ ...(await readPrefs()), theme });
});
ipcMain.handle('set-alarm', async (_e, minutes: number) => {
  alarmMinutes = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 0;
  alarmFiredTripId = null; // let it fire for the current trip under the new setting
  await writePrefs({ ...(await readPrefs()), alarmMinutes });
  updateTrayTitle();
});
ipcMain.handle('clear-trip', async () => {
  state = { trip: null, realtime: { delays: {}, fetchedAt: null }, thresholds };
  await fs.rm(dataFile(), { force: true });
  send();
});
ipcMain.on('request-state', send);
ipcMain.on('hide', () => win?.hide());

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
  const width = isMini ? MINI_WIDTH : FULL_WIDTH;
  if (w === width && Math.abs(cur - h) <= 1) return;
  setWinBounds({ width, height: h });
});

app.whenReady().then(async () => {
  // Windows shows toast notifications only for a known app id; harmless elsewhere.
  app.setAppUserModelId('com.github.razel12.railwidget');
  if (isMac) app.dock?.hide();
  await loadTrip();
  const startupPrefs = await readPrefs();
  lang = startupPrefs.lang ?? lang;
  alarmMinutes = startupPrefs.alarmMinutes ?? 0;
  await createWindow();
  createTray();
  if (process.env.RAIL_TEST === '1') (globalThis as Record<string, unknown>).__railWin = win;
  initUpdates({ onChange: buildTrayMenu, he: () => lang === 'he' });
  void poll();
  void prewarm();
});

app.on('window-all-closed', () => {
  /* keep running in the menu bar */
});
