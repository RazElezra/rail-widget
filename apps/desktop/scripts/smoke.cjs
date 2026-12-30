// Smoke test of the real desktop app (Electron), used in CI on Windows and macOS.
// It launches the packaged app with sample data, goes through the whole flow, checks the window,
// takes screenshots, and checks that the app quits by itself when its parent process dies.
//
//   npm run pack -w apps/desktop        # build the unpacked app in apps/desktop/release
//   npm run smoke                       # or: RAIL_APP=/path/to/executable npm run smoke
//
// Screenshots go to smoke-screenshots/ (CI uploads them).
const { _electron } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const shots = path.resolve(process.env.SMOKE_SHOTS || 'smoke-screenshots');
fs.mkdirSync(shots, { recursive: true });

/** The packaged executable: RAIL_APP, or the first one electron-builder --dir produced. */
function findApp() {
  if (process.env.RAIL_APP) return process.env.RAIL_APP;
  const rel = path.join(root, 'release');
  const candidates = [
    path.join(rel, 'win-unpacked', 'Rail Widget.exe'),
    path.join(rel, 'mac-arm64', 'Rail Widget.app', 'Contents', 'MacOS', 'Rail Widget'),
    path.join(rel, 'mac', 'Rail Widget.app', 'Contents', 'MacOS', 'Rail Widget'),
    path.join(rel, 'mac-universal', 'Rail Widget.app', 'Contents', 'MacOS', 'Rail Widget'),
    path.join(rel, 'linux-unpacked', 'rail-widget'),
  ];
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) throw new Error(`No packaged app found. Run "npm run pack -w apps/desktop" first, or set RAIL_APP. Looked in:\n${candidates.join('\n')}`);
  return found;
}

/** A fresh settings folder per launch (English UI), so launches don't share the single-instance lock. */
function freshUserData(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rail-smoke-${name}-`));
  fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify({ favorites: [], lang: 'en' }));
  return dir;
}

/**
 * Linux CI only: Electron's sandbox can't start there (as root in containers, or under Ubuntu's
 * AppArmor limits on GitHub runners), so run without it. Windows and macOS keep the sandbox.
 */
const extraArgs = () => (process.platform === 'linux' ? ['--no-sandbox'] : []);

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`);
  if (!ok) failures.push(what);
};

/** Quit while events still arrive for the window that just closed: the app must not show an error dialog. */
async function closeWithLateEvents(app, logFile) {
  fs.rmSync(logFile, { force: true });
  await app.evaluate(({ app: a, screen, ipcMain, BrowserWindow }, file) => {
    const { appendFileSync } = process.getBuiltinModule('fs');
    process.on('uncaughtException', (e) => appendFileSync(file, `${e.stack}\n`));
    BrowserWindow.getAllWindows()[0].on('closed', () => {
      setImmediate(() => screen.emit('display-metrics-changed'));
      setImmediate(() => ipcMain.emit('resize', {}, 300));
      setImmediate(() => ipcMain.emit('request-state', {}));
      setImmediate(() => a.emit('second-instance'));
      setImmediate(() => appendFileSync(file, 'events sent\n'));
    });
  }, logFile);
  await app.close();
  const seen = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim() : 'no events sent';
  check(seen === 'events sent', `quits without errors${seen === 'events sent' ? '' : `: ${seen}`}`);
  fs.rmSync(logFile, { force: true });
}

async function flowTest(exe) {
  const env = { ...process.env, RAIL_DEMO: '1', RAIL_TEST: '1', RAIL_USER_DATA: freshUserData('flow') };
  delete env.npm_lifecycle_event; // the parent watch is tested separately
  const app = await _electron.launch({ executablePath: exe, args: extraArgs(), env, timeout: 60_000 });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  const shot = async (name) => {
    await page.mouse.move(1, 1);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, `${process.platform}-${name}.png`) });
  };
  /** Window state from the main process. */
  const win = () =>
    app.evaluate(() => {
      const w = globalThis.__railWin;
      const t = globalThis.__railTray;
      return {
        bounds: w.getBounds(),
        onTop: w.isAlwaysOnTop(),
        visible: w.isVisible(),
        maximizable: w.isMaximizable(),
        tray: !!t && !t.isDestroyed(),
      };
    });
  const bodyHeight = () => page.evaluate(() => document.body.scrollHeight);

  // 1. Picker
  await page.waitForSelector('.picker', { timeout: 30_000 });
  await shot('01-picker');
  let w = await win();
  check(w.visible, 'window is visible');
  check(w.onTop, 'window is always on top');
  // (Electron does not support 'maximizable' on Linux; it matters on Windows and macOS.)
  if (process.platform !== 'linux') check(!w.maximizable, 'window cannot be maximized');
  check(w.tray, 'tray icon exists');
  check(Math.abs(w.bounds.width - 300) <= 2, `full width is 300 (got ${w.bounds.width})`);

  // 2. Pick stations and a train
  await page.locator('.field input').nth(0).fill('Haifa');
  await page.locator('.suggest li').first().click();
  await page.locator('.field input').nth(1).fill('Tel Aviv');
  await page.locator('.suggest li', { hasText: 'Tel Aviv Center' }).click();
  await page.waitForSelector('.trips li', { timeout: 20_000 });
  await shot('02-trains');
  await page.locator('.trips li button').first().click();
  await page.waitForSelector('.w', { timeout: 20_000 });
  await shot('03-widget');
  check((await page.locator('.big').count()) === 1, 'widget shows the countdown');

  // 3. All stops; the window grows with its content
  await page.getByRole('button', { name: 'All stops' }).click();
  await page.waitForSelector('.stops');
  await page.waitForTimeout(600);
  await shot('04-all-stops');
  w = await win();
  const bh = await bodyHeight();
  check(Math.abs(w.bounds.height - bh) <= 4, `window height follows the content (window ${w.bounds.height}, content ${bh})`);

  // 4. Minimize to the train icon and open again
  await page.getByRole('button', { name: 'Minimize to an icon' }).click();
  await page.waitForSelector('.mini');
  await page.waitForTimeout(800);
  await shot('05-mini');
  w = await win();
  check(Math.abs(w.bounds.width - 76) <= 2, `minimized width is 76 (got ${w.bounds.width})`);
  check(w.bounds.height <= 90, `minimized height is small (got ${w.bounds.height})`);
  check(w.onTop, 'still always on top when minimized');
  check(/\d/.test(await page.locator('.bubble').innerText()), 'minimized icon shows minutes');

  // Drag the minimized icon by its middle: the window moves, and it does not open.
  // (Only "it moved" is checked: Playwright's synthetic mouse events get a screenX that follows the moving
  // window in newer Electron, so the distance adds up. With a real mouse it moves exactly with the cursor.)
  const beforeDrag = (await win()).bounds;
  const box = await page.locator('.bubble').boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(cx - 12 * i, cy + 6 * i);
  await page.mouse.up();
  await page.waitForTimeout(500);
  const after = (await win()).bounds;
  const moved = Math.hypot(after.x - beforeDrag.x, after.y - beforeDrag.y);
  check(moved >= 60, `minimized icon can be dragged (moved ${Math.round(moved)} px: ${beforeDrag.x},${beforeDrag.y} -> ${after.x},${after.y})`);
  check((await page.locator('.mini').count()) === 1, 'dragging does not open the widget');
  await shot('06-mini-dragged');

  // A click without moving opens it.
  await page.locator('.bubble').click();
  await page.waitForSelector('.w');
  await page.waitForTimeout(800);
  w = await win();
  check(Math.abs(w.bounds.width - 300) <= 2, `opened again at full width (got ${w.bounds.width})`);

  // 5. Width stays stable over several re-renders (display scaling must not make it creep)
  const before = w.bounds.width;
  await page.waitForTimeout(11_000); // two 5-second refreshes
  w = await win();
  check(w.bounds.width === before, `width is stable over time (${before} -> ${w.bounds.width})`);

  // 6. A window a little shorter than its card (Windows rounds the height with display scaling) must
  // not get a page scrollbar: it narrows the card, the text re-wraps, the height changes, and the
  // window flickers in a loop.
  // Record the narrowest the card gets, since a scrollbar can show for a moment and go again.
  const fullWidth = await page.evaluate(() => {
    const g = globalThis;
    g.__minWidth = document.body.clientWidth;
    new ResizeObserver(() => (g.__minWidth = Math.min(g.__minWidth, document.body.clientWidth))).observe(document.body);
    return document.body.clientWidth;
  });
  await app.evaluate(() => {
    const w = globalThis.__railWin;
    const b = w.getBounds();
    // (Linux ignores size changes on a non-resizable window, like setWinBounds in main.ts.)
    w.setResizable(true);
    w.setBounds({ ...b, height: b.height - 30 });
    w.setResizable(false);
  });
  await page.waitForTimeout(500);
  const minWidth = await page.evaluate(() => globalThis.__minWidth);
  check(minWidth === fullWidth, `no page scrollbar when the window is short (card width ${fullWidth}, narrowest ${minWidth})`);
  const heights = [];
  for (let i = 0; i < 10; i++) {
    heights.push((await win()).bounds.height);
    await page.waitForTimeout(150);
  }
  check(new Set(heights).size === 1, `window height is steady (${heights.join(', ')})`);

  check(errors.length === 0, `no errors in the page${errors.length ? ': ' + errors.join(' | ') : ''}`);
  await closeWithLateEvents(app, path.join(shots, 'quit-errors.log'));
}

/**
 * The arrival alarm, from a real countdown: a trip that reaches the alert time while the app runs, with
 * the widget minimized AND hidden. It must come up by itself, beep, and go quiet when stopped.
 */
async function alarmTest(exe) {
  const ud = freshUserData('alarm');
  fs.writeFileSync(path.join(ud, 'prefs.json'), JSON.stringify({ favorites: [], lang: 'en', mini: true, alarmMinutes: 2 }));
  // The sample source reports 3 minutes late, so this arrives LEAD + 2 minutes from now, leaving
  // time for a slow computer to start the app.
  const now = Date.now();
  const LEAD = 35_000;
  const arrival = now + LEAD + 2 * 60_000 - 3 * 60_000;
  const trip = {
    id: 'alarm-test',
    legs: [{ trainNumber: 'SAMPLE-1', stops: [
      { stationId: '17034', name: 'Herzliya', arrival: null, departure: arrival - 20 * 60_000 },
      { stationId: '17038', name: 'Tel Aviv Center', arrival, departure: null },
    ] }],
  };
  fs.writeFileSync(path.join(ud, 'current-trip.json'), JSON.stringify({ trip, realtime: { delays: { 'SAMPLE-1': 3 }, fetchedAt: now } }));
  const env = { ...process.env, RAIL_DEMO: '1', RAIL_TEST: '1', RAIL_USER_DATA: ud };
  delete env.npm_lifecycle_event;
  const app = await _electron.launch({ executablePath: exe, args: extraArgs(), env, timeout: 60_000 });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  await page.waitForSelector('.mini', { timeout: 30_000 });
  const win = () => app.evaluate(() => {
    const w = globalThis.__railWin;
    return { visible: w.isVisible(), width: w.getBounds().width, onTop: w.isAlwaysOnTop(), audible: w.webContents.isCurrentlyAudible() };
  });
  /** Wait until the page makes sound (or stops); the browser reports it with a small delay. */
  const audible = async (want) => {
    for (let i = 0; i < 40; i++) {
      if ((await win()).audible === want) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  };
  // The icon at the bottom of the screen, where the taller alarm would not fit. Then closed like Cmd+W / Alt+F4.
  await app.evaluate(({ screen }) => {
    const w = globalThis.__railWin;
    const a = screen.getPrimaryDisplay().workArea;
    w.setPosition(a.x + a.width - 90, a.y + a.height - 78);
    w.close();
  });
  await page.waitForTimeout(300);
  let w = await win();
  check(!w.visible && !w.audible && (await page.locator('.alarm').count()) === 0, 'alarm: hidden and quiet before its time');

  await page.waitForSelector('.alarm', { state: 'attached', timeout: 60_000 });
  const late = (Date.now() - (now + LEAD)) / 1000;
  check(late > -1 && late < 8, `alarm: rings on time (${late.toFixed(1)} s after the exact moment)`);
  check(await audible(true), 'alarm: makes sound');
  w = await win();
  check(w.visible && w.onTop, 'alarm: the hidden widget comes up, on top');
  check(Math.abs(w.width - 300) <= 2, `alarm: opens at full width from the small icon (got ${w.width})`);
  const place = await app.evaluate(({ screen }) => ({ b: globalThis.__railWin.getBounds(), a: screen.getPrimaryDisplay().workArea }));
  check(place.b.height > 120 && place.b.y >= place.a.y && place.b.y + place.b.height <= place.a.y + place.a.height + 1, `alarm: fully on screen, with Stop, from the bottom edge (window y ${place.b.y} height ${place.b.height}, screen ends at ${place.a.y + place.a.height})`);
  check(/Tel Aviv/.test(await page.locator('.alarm').innerText()), 'alarm: names the destination');
  await page.screenshot({ path: path.join(shots, `${process.platform}-07-alarm.png`) });
  await page.waitForTimeout(6_000);
  check((await win()).audible, 'alarm: keeps ringing until stopped');

  await page.locator('.alarm-stop').click();
  await page.waitForSelector('.mini');
  check(await audible(false), 'alarm: quiet after Stop');
  await page.waitForTimeout(7_000); // more than one check of the clock
  w = await win();
  check((await page.locator('.alarm').count()) === 0 && Math.abs(w.width - 76) <= 2, 'alarm: back to the small icon, and rings once per trip');

  // "Try now" in Settings
  await page.locator('.bubble').click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(shots, `${process.platform}-08-alarm-settings.png`) });
  // Dark unless switched off, whatever the computer uses (Playwright asks for light).
  const scheme = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  check((await scheme()) === 'dark', 'settings: dark by default');
  await page.getByLabel('Dark mode').click();
  check((await scheme()) === 'light', 'settings: light when dark mode is off');
  await page.screenshot({ path: path.join(shots, `${process.platform}-09-light-settings.png`) });
  check(JSON.parse(fs.readFileSync(path.join(ud, 'prefs.json'), 'utf8')).dark === false, 'settings: light is saved');
  // Choosing a sound plays a little of it by itself, and is remembered.
  await page.getByLabel('Sound').selectOption('melody');
  check(await audible(true), 'alarm: choosing a sound plays it');
  check(await audible(false), 'alarm: the sample ends by itself');
  // The quietest volume must still be heard.
  await page.getByLabel('Volume').fill('20');
  check(await audible(true), 'alarm: moving the volume plays the sound');
  // Moved again near the end of the sample: it goes on from there.
  await page.waitForTimeout(2_500);
  await page.getByLabel('Volume').fill('30');
  await page.waitForTimeout(2_500);
  check((await win()).audible, 'alarm: the sample goes on while the volume changes');
  await page.getByLabel('Volume').fill('20');
  check(await audible(false), 'alarm: that sample ends too');
  check(JSON.parse(fs.readFileSync(path.join(ud, 'prefs.json'), 'utf8')).alarmVolume === 20, 'alarm: the volume is saved');
  check(JSON.parse(fs.readFileSync(path.join(ud, 'prefs.json'), 'utf8')).alarmSound === 'melody', 'alarm: the chosen sound is saved');
  await page.getByRole('button', { name: 'Try now' }).click();
  await page.waitForSelector('.alarm');
  check(await audible(true), 'alarm: "Try now" rings');
  await page.locator('.alarm-stop').click();
  check(await audible(false), 'alarm: the test stops too');
  check(errors.length === 0, `alarm: no errors in the page${errors.length ? ': ' + errors.join(' | ') : ''}`);
  await app.close();

  // Started again before the train arrives: it already rang.
  const again = await _electron.launch({ executablePath: exe, args: extraArgs(), env, timeout: 60_000 });
  const page2 = await again.firstWindow();
  await page2.waitForSelector('.mini, .card', { timeout: 30_000 });
  await page2.waitForTimeout(7_000);
  check((await page2.evaluate(() => getComputedStyle(document.documentElement).colorScheme)) === 'light', 'settings: still light after a restart');
  check(Date.now() < arrival + 3 * 60_000 && (await page2.locator('.alarm').count()) === 0, 'alarm: does not ring again after a restart');
  await again.close();
}

/**
 * The window opens fully on screen, even when its saved place is not: the small icon parked at the right
 * edge and the app then started at full width (it opened half off the screen), or a screen that is gone.
 */
async function placementTest(exe) {
  const cases = [
    ['icon parked at the right edge', (a) => ({ x: a.x + a.width - 76 - 4, y: a.y + 120, width: 76, height: 76 })],
    ['a screen that is gone', (a) => ({ x: a.x + a.width + 3000, y: a.y + 50, width: 300, height: 420 })],
  ];
  for (const [what, place] of cases) {
    const ud = freshUserData('place');
    // The work area of the main screen, from a first launch (one at a time: the same settings folder is locked).
    const env = { ...process.env, RAIL_DEMO: '1', RAIL_TEST: '1', RAIL_USER_DATA: ud };
    delete env.npm_lifecycle_event;
    let app = await _electron.launch({ executablePath: exe, args: extraArgs(), env, timeout: 60_000 });
    await app.firstWindow();
    const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
    await app.close();
    fs.writeFileSync(path.join(ud, 'window.json'), JSON.stringify(place(area)));
    app = await _electron.launch({ executablePath: exe, args: extraArgs(), env, timeout: 60_000 });
    const page = await app.firstWindow();
    await page.waitForSelector('.card', { timeout: 30_000 });
    await page.waitForTimeout(500);
    const b = await app.evaluate(() => globalThis.__railWin.getBounds());
    const inside = b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width;
    check(inside, `window opens fully on screen: ${what} (window ${b.x},${b.y} ${b.width}x${b.height}, screen ${area.x},${area.y} ${area.width}x${area.height})`);
    await app.close();
  }
}

/** Launch the app from a middle process (like npm), kill that process, and expect the app to quit by itself. */
async function parentDeathTest(exe) {
  const userData = freshUserData('parent');
  const middle = spawn(
    process.execPath,
    [
      '-e',
      `const c = require('child_process').spawn(process.argv[1], process.argv.slice(2), { stdio: 'ignore', env: process.env });
       console.log('PID ' + c.pid); setInterval(() => {}, 1000);`,
      exe,
      ...extraArgs(),
    ],
    { env: { ...process.env, RAIL_DEMO: '1', RAIL_USER_DATA: userData, npm_lifecycle_event: 'start' }, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const pid = await new Promise((resolve, reject) => {
    middle.stdout.on('data', (d) => {
      const m = /PID (\d+)/.exec(String(d));
      if (m) resolve(Number(m[1]));
    });
    setTimeout(() => reject(new Error('middle process did not report the app PID')), 15_000);
  });
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  await new Promise((r) => setTimeout(r, 8_000)); // let the app start
  check(alive(), 'app started from a parent process');
  middle.kill('SIGKILL');
  let gone = false;
  for (let i = 0; i < 30 && !gone; i++) {
    await new Promise((r) => setTimeout(r, 500));
    gone = !alive();
  }
  check(gone, 'app quits by itself when its parent process (the terminal / npm) dies');
  if (!gone) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

(async () => {
  const exe = findApp();
  console.log(`Testing ${exe} on ${process.platform}\n`);
  const tests = { flow: flowTest, alarm: alarmTest, placement: placementTest, parent: parentDeathTest };
  // SMOKE_ONLY=alarm runs one part.
  const only = process.env.SMOKE_ONLY;
  if (only && !tests[only]) throw new Error(`SMOKE_ONLY must be one of: ${Object.keys(tests).join(', ')}`);
  for (const [name, test] of Object.entries(tests)) {
    if (only && only !== name) continue;
    try {
      await test(exe);
    } catch (e) {
      check(false, `${name} test crashed: ${e.message}`);
    }
  }
  console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll checks passed');
  process.exit(failures.length ? 1 : 0);
})();
