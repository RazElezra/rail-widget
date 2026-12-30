import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Realtime, Trip } from '@rail/core';
import type { WidgetState } from '../src/shared';
import { pollWarningMinutes } from '../src/poll-health';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  send: vi.fn(),
  fetchRealtime: vi.fn(),
  writeFile: vi.fn(),
  logError: vi.fn(),
  power: new Map<string, () => void>(),
  restored: null as WidgetState | null,
}));

vi.mock('node:fs', () => ({
  promises: {
    mkdir: vi.fn().mockResolvedValue(undefined),
    writeFile: mocks.writeFile,
    rm: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn(async (file: string) => {
      if (file.endsWith('current-trip.json') && mocks.restored) return JSON.stringify(mocks.restored);
      throw new Error('no saved file');
    }),
  },
}));
vi.mock('@rail/data', () => ({
  StrideSource: class { fetchRealtime = mocks.fetchRealtime; },
  FixtureSource: class { fetchRealtime = mocks.fetchRealtime; },
  stationName: (_code: string, fallback: string) => fallback,
}));
vi.mock('../src/main/updates', () => ({
  initUpdates: vi.fn(), installUpdate: vi.fn(), openDownloadPage: vi.fn(), updateState: () => 'none',
}));
vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: mocks.logError } })); // not the real log file
vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true, on: vi.fn(), getLocale: () => 'en',
    getPath: () => '/fake-user-data', getVersion: () => '0.3.1', whenReady: () => Promise.resolve(),
    setAppUserModelId: vi.fn(), setPath: vi.fn(), dock: { hide: vi.fn() },
  },
  ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => mocks.handlers.set(name, fn), on: vi.fn() },
  BrowserWindow: class {
    webContents = { send: mocks.send, isDestroyed: () => false };
    isDestroyed() { return false; }
    isMinimized() { return false; }
    showInactive() {}
    setBounds() {}
    getBounds() { return { x: 0, y: 0, width: 300, height: 420 }; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    on() {}
    async loadFile() {}
  },
  screen: {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    on: vi.fn(),
  },
  Tray: class {
    isDestroyed() { return false; }
    setToolTip() {}
    setTitle() {}
    setContextMenu() {}
    on() {}
  },
  nativeImage: { createFromPath: () => ({ setTemplateImage: vi.fn() }) },
  Menu: { buildFromTemplate: vi.fn() },
  Notification: { isSupported: () => false },
  powerMonitor: { on: (name: string, fn: () => void) => mocks.power.set(name, fn) },
  powerSaveBlocker: { start: () => 1, stop: vi.fn(), isStarted: () => true },
}));

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 12, 10);
function trip(departure = NOW - 5 * MIN): Trip {
  return {
    id: `trip-${departure}`,
    legs: [{
      trainNumber: 'T',
      stops: [
        { stationId: 'a', name: 'Origin', arrival: null, departure },
        { stationId: 'b', name: 'Destination', arrival: departure + 90 * MIN, departure: null },
      ],
    }],
  };
}
const latest = (): WidgetState => mocks.send.mock.calls.at(-1)![1];
let startup: WidgetState;
let startupCall: unknown[];
let checkAlarmClock: () => void;
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.writeFile.mockResolvedValue(undefined);
  mocks.restored = {
    trip: trip(), realtime: { delays: { T: 3 }, fetchedAt: NOW - 20 * MIN },
    checkedAt: NOW - 10 * MIN, pollFailedSince: NOW - 5 * MIN,
  };
  // Leave the first startup poll pending so a success cannot hide a missing startup reset.
  mocks.fetchRealtime.mockImplementation(() => new Promise(() => {}));
  const intervals = vi.spyOn(globalThis, 'setInterval');
  await import('../src/main/main');
  await vi.waitFor(() => expect(mocks.fetchRealtime).toHaveBeenCalledTimes(1));
  startup = latest();
  startupCall = mocks.fetchRealtime.mock.calls[0];
  checkAlarmClock = intervals.mock.calls.find(([, ms]) => ms === 5_000)![0] as () => void;
  intervals.mockRestore();
});
beforeEach(() => {
  vi.clearAllTimers();
  vi.setSystemTime(NOW);
  mocks.send.mockClear();
  mocks.writeFile.mockReset().mockResolvedValue(undefined);
  mocks.fetchRealtime.mockReset().mockResolvedValue({ delays: { T: 0 }, fetchedAt: NOW });
});
afterAll(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  warn.mockRestore();
});

async function select(chosen = trip()) {
  await mocks.handlers.get('select-trip')!(null, chosen);
  await vi.advanceTimersByTimeAsync(0);
}

describe('poll request health', () => {
  it('resets saved failure metadata at startup without discarding the saved GPS reading', () => {
    expect(startup.pollFailedSince).toBeNull();
    expect(startup.realtime).toEqual(mocks.restored!.realtime);
    expect(startupCall).toEqual([mocks.restored!.trip, mocks.restored!.realtime]);
  });

  it('stays healthy throughout normal five-minute idle polling', async () => {
    await select(trip(NOW + 60 * MIN));
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(mocks.fetchRealtime).toHaveBeenCalledTimes(1);
    expect(pollWarningMinutes(latest(), Date.now())).toBeNull();
    await vi.advanceTimersByTimeAsync(MIN);
    expect(mocks.fetchRealtime).toHaveBeenCalledTimes(2);
    expect(latest().pollFailedSince).toBeNull();
  });

  it.each<Realtime>([
    { delays: { T: 0 }, fetchedAt: NOW - 40 * MIN },
    { delays: {}, fetchedAt: null },
  ])('publishes failures, retains the streak and recovers even with old or absent GPS (%j)', async (recovered) => {
    await select();
    const good = latest();
    mocks.fetchRealtime.mockRejectedValue(new Error('server unavailable'));
    await vi.advanceTimersByTimeAsync(MIN);
    expect(latest().pollFailedSince).toBe(NOW + MIN);
    expect(latest().checkedAt).toBe(NOW);
    expect(latest().realtime).toBe(good.realtime);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(latest().pollFailedSince).toBe(NOW + MIN);
    expect(pollWarningMinutes(latest(), Date.now())).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(pollWarningMinutes(latest(), Date.now())).toBe(3);
    mocks.fetchRealtime.mockResolvedValue(recovered);
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(latest().pollFailedSince).toBeNull();
    expect(latest().checkedAt).toBe(NOW + 7 * MIN);
    expect(latest().realtime).toEqual(recovered);
    expect(pollWarningMinutes(latest(), Date.now())).toBeNull();
  });

  it('warns about sustained failures before any request has succeeded', async () => {
    mocks.fetchRealtime.mockRejectedValue(new Error('offline'));
    await select();
    expect(latest().checkedAt).toBeNull();
    expect(latest().pollFailedSince).toBe(NOW);
    await vi.advanceTimersByTimeAsync(3 * MIN + 1);
    expect(pollWarningMinutes(latest(), Date.now())).toBe(3);
  });

  it('does not misclassify a failed save as a failed request or apply network backoff', async () => {
    await select();
    mocks.writeFile.mockRejectedValue(new Error('disk full'));
    await vi.advanceTimersByTimeAsync(MIN);
    expect(latest().pollFailedSince).toBeNull();
    expect(latest().checkedAt).toBe(NOW + MIN);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(mocks.fetchRealtime).toHaveBeenCalledTimes(3);
  });

  it('ignores an old trip’s failed request after a different trip is selected', async () => {
    let reject!: (error: Error) => void;
    mocks.fetchRealtime.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    await select();
    await select(trip(NOW + MIN));
    reject(new Error('old request failed'));
    await vi.advanceTimersByTimeAsync(0);
    expect(latest().pollFailedSince).toBeNull();
    expect(latest().trip!.id).toBe(trip(NOW + MIN).id);
  });

  it('does not persist request-failure metadata', async () => {
    await select();
    for (const [, json] of mocks.writeFile.mock.calls) {
      expect(JSON.parse(json)).not.toHaveProperty('pollFailedSince');
    }
  });

  it('clears a failed streak on a new selection before its first response', async () => {
    mocks.fetchRealtime.mockRejectedValue(new Error('offline'));
    await select();
    expect(latest().pollFailedSince).toBe(NOW);
    mocks.fetchRealtime.mockImplementation(() => new Promise(() => {}));
    await select(trip(NOW + MIN));
    expect(latest().pollFailedSince).toBeNull();
    expect(latest().checkedAt).toBeNull();
  });

  it('does not invent failures after polling intentionally stops', async () => {
    await select(trip(NOW - 120 * MIN));
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(mocks.fetchRealtime).toHaveBeenCalledTimes(1);
    expect(pollWarningMinutes(latest(), Date.now())).toBeNull();
  });

  it('hands the last reading to the source, which keeps it when GPS data is missing', async () => {
    const chosen = trip();
    await select(chosen);
    const reading = latest().realtime;
    await vi.advanceTimersByTimeAsync(MIN);
    expect(mocks.fetchRealtime).toHaveBeenLastCalledWith(chosen, reading);
  });

  describe('with the arrival alarm on', () => {
    beforeEach(() => mocks.handlers.get('set-alarm')!(null, 5));
    afterEach(async () => {
      await mocks.handlers.get('stop-alarm')!();
      await mocks.handlers.get('set-alarm')!(null, 0);
    });

    /** Minutes from NOW until the alarm rings, looking at the clock every 5 seconds like the app. */
    async function ringsAfter(limitMinutes: number) {
      for (let s = 0; s < limitMinutes * 60; s += 5) {
        await vi.advanceTimersByTimeAsync(5_000);
        checkAlarmClock();
        if ((latest() as WidgetState & { ringing?: unknown }).ringing) return (Date.now() - NOW) / MIN;
      }
      return null;
    }

    it('rings by the timetable when the server stopped answering after a long delay', async () => {
      mocks.fetchRealtime.mockResolvedValueOnce({ delays: { T: 15 }, fetchedAt: NOW - 2 * MIN }).mockRejectedValue(new Error('offline'));
      await select(trip(NOW - 60 * MIN)); // timetable: 30 minutes from now
      expect(await ringsAfter(45)).toBeCloseTo(25, 1);
      expect(latest().realtime.delays.T).toBe(15);
      expect(pollWarningMinutes(latest(), Date.now())).not.toBeNull();
      expect(mocks.logError).not.toHaveBeenCalled();
    });

    it('rings although the server never answered', async () => {
      mocks.fetchRealtime.mockRejectedValue(new Error('offline'));
      await select(trip(NOW - 60 * MIN));
      expect(await ringsAfter(45)).toBeCloseTo(25, 1);
    });
  });

  it('retries every 10 seconds after waking up without a network, with no warning yet', async () => {
    await select();
    mocks.fetchRealtime.mockClear().mockRejectedValue(new Error('no network yet'));
    mocks.power.get('resume')!();
    await vi.advanceTimersByTimeAsync(35_000);
    expect(mocks.fetchRealtime).toHaveBeenCalledTimes(4);
    expect(pollWarningMinutes(latest(), Date.now())).toBeNull();
    mocks.fetchRealtime.mockResolvedValue({ delays: { T: 1 }, fetchedAt: NOW });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(latest().pollFailedSince).toBeNull();
  });

  it('follows a chosen trip although saving it failed', async () => {
    mocks.writeFile.mockRejectedValue(new Error('disk full'));
    await select(trip(NOW - 10 * MIN));
    expect(latest().trip!.id).toBe(trip(NOW - 10 * MIN).id);
    expect(mocks.fetchRealtime).toHaveBeenCalledTimes(1);
  });

  it('stops polling a trip cleared while its reading was being saved', async () => {
    await select();
    let saved!: () => void;
    mocks.writeFile.mockReturnValueOnce(new Promise<void>((done) => { saved = done; }));
    await vi.advanceTimersByTimeAsync(MIN);
    const cleared = mocks.handlers.get('clear-trip')!();
    saved();
    await cleared;
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(mocks.fetchRealtime).toHaveBeenCalledTimes(2);
  });
});
