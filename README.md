# Rail Widget

[![Test](https://github.com/RazElezra/rail-widget/actions/workflows/test.yml/badge.svg)](https://github.com/RazElezra/rail-widget/actions/workflows/test.yml)

A small floating widget for **macOS and Windows** that shows where you are on an Israel Railways train: which stations you are between, the next stop, when you arrive, and how late the train is. It stays on top of every window and keeps estimating your position when there is no signal.

Hebrew and English UI, switchable at any time. Free, open source, no account, nothing collected.

**🇮🇱 [מדריך בעברית: הורדה, התקנה ושימוש](README.he.md)**

![How it works: pick stations, pick a train, ride](docs/screenshots/how-it-works.png)

<sub>Hebrew UI: [docs/screenshots/he](docs/screenshots/he/how-it-works.png)</sub>

## Download

| [**⬇ Windows 10 / 11**](https://github.com/RazElezra/rail-widget/releases/latest/download/Rail-Widget.exe) | [**⬇ Mac with Apple silicon**](https://github.com/RazElezra/rail-widget/releases/latest/download/Rail-Widget-arm64.dmg) | [**⬇ Mac with Intel**](https://github.com/RazElezra/rail-widget/releases/latest/download/Rail-Widget-x64.dmg) |
|:---:|:---:|:---:|
| `Rail-Widget.exe` | `Rail-Widget-arm64.dmg` (M1 and later) | `Rail-Widget-x64.dmg` |

On a Mac it needs macOS 13 (Ventura) or newer.

These links always download the latest release. Not sure which Mac you have? Apple menu → *About This Mac* → *Chip* (Apple) or *Processor* (Intel).

## Quick start

**Option A: download the app** (nothing else to install), from the links above or the [Releases](../../releases) page.

> **One-time step for everyone:** Rail Widget is free and not signed with a paid Apple / Microsoft developer certificate, so the first time you open it, macOS or Windows shows a warning. It's expected, takes about 30 seconds, and happens only once (it may come back after an update).

*macOS*
1. Open the `.dmg` and drag **Rail Widget** to *Applications*.
2. Open Rail Widget. macOS says *"Rail Widget" Not Opened: Apple could not verify "Rail Widget" is free of malware…* (in Hebrew: *"Rail Widget" לא נפתח*).
   Click **Done** (*סיום*). **Don't** click *Move to Trash* (*העברה לפח*).
3. Open **System Settings → Privacy & Security** (*הגדרות המערכת ← פרטיות ואבטחה*), scroll down to *Security*, and next to *"Rail Widget" was blocked…* click **Open Anyway** (*פתח בכל זאת*). Confirm with your password or Touch ID.
4. Open Rail Widget again and click **Open** (*פתח*). From now on it opens normally.

On macOS 14 and older, step 3 is simpler: right-click the app → *Open* → *Open*.

Prefer the Terminal? This does steps 2–4 in one go:
```bash
xattr -dr com.apple.quarantine "/Applications/Rail Widget.app"
```
If macOS says the app **"is damaged and can't be opened"** (version 0.2.0 was not signed at all), run this first, then the command above:
```bash
codesign --force --deep --sign - "/Applications/Rail Widget.app"
```

*Windows 10 / 11*
1. Run `Rail-Widget.exe`.
2. Windows says **"Windows protected your PC"** (SmartScreen). Click **More info**, then **Run anyway**.
3. It installs in a few seconds for your user only (no admin rights needed), adds Start menu and desktop shortcuts, and starts the widget. The train icon is in the system tray next to the clock (maybe under the **^** arrow).

<details>
<summary>Why the warning, and what would remove it</summary>

macOS and Windows warn about apps from developers they don't know. Removing the warning needs a paid certificate: an Apple Developer ID with notarization (USD 99 / year) for macOS, and a code-signing certificate or the Microsoft Store for Windows. The app is open source; you can read every line of it in this repository, or run it from source (option B) and skip the warning entirely.
</details>

**Option B: run from source** (needs [Node.js](https://nodejs.org) 20 or newer: `brew install node` on macOS, `winget install OpenJS.NodeJS.LTS` on Windows)

```bash
git clone https://github.com/RazElezra/rail-widget.git && cd rail-widget
```

```bash
npm install
```

```bash
npm start
```

## Features

- **Search by station or city, in Hebrew or English.** Typing "Tel Aviv" lists all four Tel Aviv stations, including HaShalom.
- **Trains in the next few hours**, direct and with one change (e.g. Ashkelon → Haifa via Tel Aviv). Changes are offered when direct trains are rare or missing. A train that has already left is marked *On its way*.
- **Live position** from the trains' GPS, via Ministry of Transport data.
- **A large countdown** to the next stop, and a strip with every station of the trip and the train on it.
- **Delay:** "3 min late" or "On time". Times shown are the expected times, delay included.
- **No signal?** The widget keeps estimating from the timetable and the last known delay, and shows how fresh its information is: green = up to date, orange = estimated, grey = no recent position (a range of stations instead of a point).
- **Last route and favorites** are remembered; the search for your usual route is ready when you open the app.
- **Menu bar / system tray:** a train icon with the minutes until you get off (or get off to change trains), even when the widget is hidden. On Windows the minutes show in the tray icon's tooltip, and a click on the icon shows or hides the widget.
- **Always on top** of your editor, terminal and browser, also when they are maximized or full screen. Drag it anywhere; it comes back to a connected screen if you unplug a monitor.
- **Minimize to a small train icon** <img src="docs/screenshots/07-mini.png" height="28" alt="Minimized widget"> that stays out of the way and shows the minutes until your next action: departure, getting off to change trains, the next train, or getting off at your destination. Click it to open the widget; the minimize button next to × shrinks it again.

| All stops | No signal for a while | Trip with a change |
|:---:|:---:|:---:|
| ![All stops of the trip](docs/screenshots/04-all-stations.png) | ![Uncertain position after a long time without signal](docs/screenshots/05-no-signal.png) | ![Trip with a change of train](docs/screenshots/06-transfer.png) |
| *All stops* opens the full route with the train on it | After a long time without data, a range of stations replaces the dot | A *Change* row with the station, time and train number |

Screenshots are from the built-in demo (dark mode): real stations, sample times.

## Using it

1. In *Where to?* type a departure and a destination station and pick them from the list.
2. Pick a train.
3. The widget follows the train. *All stops* shows the full route; *Other trip* goes back to the picker.
4. Minimize it with the button next to × in the header: it becomes a small round icon with the minutes until you get off (or change trains). Click the icon to open it again; press and drag it to move it anywhere.
5. **Alarm:** in *Settings* (the cog) turn on *Alert before arrival* and choose how many minutes before. When the train is late, an alert set to 2 minutes may come a few minutes earlier, so you do not miss your stop. The widget comes up and rings until you press *Stop* (the sound ends by itself after 3 minutes). Under *Sound* choose bells, a melody, waves (all three start quietly and grow louder) or a loud beep; choosing one plays a little of it. The *Volume* bar sets how loud the alarm gets. *Try now* rings at once. The computer must be open and not muted.

The widget is dark; turn off *Dark mode* in *Settings* for light colors.

Switch language with the **עב / EN** button in the picker. The first time, the app follows your system language.

**Closing and updating**

- **Quit** closes the app. **×** only hides the widget; bring it back from the train icon in the menu bar.
- Started with `npm start`: closing the terminal window, **Ctrl+C** or **Ctrl+Z** closes the app too.
- Only one copy runs at a time. Before starting an updated version (after `git pull`), press *Quit*, otherwise the old copy just comes back to the front.
- Still stuck on screen for some reason? `pkill -9 -f rail-widget`
- To remove: delete the app, and optionally its settings in `~/Library/Application Support/@rail/desktop`.

### On Windows

- The train icon is in the system tray next to the clock (it may be under the **^** arrow; drag it out to keep it visible). Hover it for the countdown, click it to show or hide the widget, right-click for the menu.
- **Virtual desktops:** Windows has no way for an app to appear on all desktops by itself. Open *Task View* (Win+Tab), right-click the widget → **Show this window on all desktops**.
- To remove it: *Settings → Apps → Installed apps → Rail Widget → Uninstall*. Settings are in `%APPDATA%\@rail\desktop`.
- Stuck window? `taskkill /F /IM "Rail Widget.exe"` (or `taskkill /F /IM electron.exe` when running from source).

## Privacy

Rail Widget doesn't collect anything. No account, no analytics, no location: it never asks where you are, it works out the train's position from public train data. The only requests it makes are to the public Open Bus API (to search trains and read their positions). Your favorites, last route and settings stay on your computer.

## Where the data comes from

All data comes from the [Open Bus Stride API](https://open-bus-stride-api.hasadna.org.il/docs) by [The Public Knowledge Workshop (Hasadna)](https://www.hasadna.org.il): a free public API, no key needed, with the Ministry of Transport timetable (GTFS) and real-time feed (SIRI), including Israel Railways. English station names come from the Ministry's GTFS translations.

**Limits worth knowing**

- **GPS positions arrive about 5 to 8 minutes late.** That is how the data reaches the server; the app can't make it fresher, so it shows how old the position is.
- **The delay is an estimate:** it is measured when GPS puts the train at a station. Between stations the last known delay is kept.
- **No platform numbers.**
- **At most one change.** Changes are searched when there are fewer than 4 direct trains in the next 3 hours; that search takes a few seconds longer. Connections keep at least 5 minutes to change trains, and take into account the live delay of a first train that is already running (a late train won't be matched with a connection it will miss). On board, the widget warns when the connection gets tight.
- **The GPS feed sometimes freezes:** the server keeps repeating the last position. When a train "stands" at a station far longer than the timetable allows, the app treats the GPS as frozen: it takes the delay from when the train got there and marks the position as uncertain, instead of reporting a huge delay.

A comparison of every data source that was checked (Ministry of Transport SIRI, the Israel Railways website API, GTFS, Moovit) is in [research/REPORT.md](research/REPORT.md) (Hebrew).

## How fast is it

A search is two small queries: the trains stopping at your departure station and those stopping at your destination; trains in both are the answer. That takes about 1 to 2 seconds (a first, "cold" search can take ~10 s), compared with 13 to 63 seconds for the first version, which downloaded every stop in the country. The station list is bundled, the same search within 2 minutes is answered from memory, and the stops along the way are loaded only for the train you pick.

## Feedback and bugs

Found a bug, a wrong time, or missing a feature? [Open an issue](../../issues/new) with what you did, what you expected, and a screenshot if you can (the route and the time help a lot). Pull requests are welcome too; see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for how to run and test it.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it works inside: data flow, search queries, the position engine, confidence levels, what is stored on disk (Hebrew).
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): tests, the browser demo, browser checks, screenshots, building the app, updating the station list (Hebrew).

## Roadmap

Ideas for later, not promises. Most of them push on the thing this app is really about: knowing where the train is when there is no signal.

**Faster and more resilient data (an optional server).**
- An optional backend of my own that caches Open Bus results, so a search answers faster and the volunteer-run [Open Bus](https://open-bus-stride-api.hasadna.org.il/docs) API carries less load.
- A fallback chain: try my server first, fall back to the Open Bus API directly if it is down, and fall back to the local cache for the current trip if there is no network at all.
- Opt-in and privacy-first: the app works fully without the server, and using it would be a clear choice, since a server would see which routes are requested.

**Better position without a good signal.**
- Speed/velocity estimation, to place the train between stations instead of only at stops.
- *(Experimental, research)* Detect the current station from the Wi-Fi networks in range (stations have fairly stable access points). This would need a location permission and a database of each station's networks, and the matching would stay on the device.

**Smaller things.**
- Automatic updates, so you do not re-download each release by hand.
- Start automatically at login.
- Proper code signing (Apple notarization, Windows signing) to drop the first-launch warnings.
- Trips with more than one change.

## License

[MIT](LICENSE): free to use, copy, change and share, including commercially, as long as the copyright notice stays with the code. No warranty.

**Not affiliated with Israel Railways.** Train data comes from the Ministry of Transport via the [Open Bus Stride API](https://open-bus-stride-api.hasadna.org.il/docs) by [Hasadna](https://www.hasadna.org.il); times and positions can be late or wrong. Check the official Israel Railways app or station boards before relying on a connection.

## Status

- [x] Position engine: changes, per-train delay, three confidence levels
- [x] Floating Electron widget with a menu bar icon
- [x] Live data from Open Bus
- [x] Picker: autocomplete, favorites, last route
- [x] Fast search (about 1 to 2 s)
- [x] Hebrew and English
- [x] Downloadable apps for macOS and Windows (built by GitHub Actions)
- [x] Trips with one change in search
- [ ] GPS position between stations
- [x] Windows (installer, tray, tested in CI)
- [ ] Control from a phone
- [ ] Optional caching server, with a server → API → local-cache fallback ([Roadmap](#roadmap))
- [ ] Wi-Fi-based station detection (experimental)
- [x] Alarm before your stop: the widget comes up and rings until you stop it
- [ ] Automatic updates
- [ ] Launch at login
- [ ] Signed apps (Apple notarization, Windows signing)
- [ ] Trips with more than one change

Every push runs the [Test](../../actions/workflows/test.yml) workflow: unit tests, then the packaged desktop app on Windows and macOS, driven through the whole flow (pick stations, pick a train, all stops, minimize and drag, reopen), with screenshots of each step. On Windows it also installs the app with the real installer, runs the same test on the installed app and uninstalls it. Not covered: SmartScreen / Gatekeeper on first install, the tray icon on light and dark taskbars, and unplugging a monitor.

Made by [Raz Elezra](https://github.com/RazElezra).
