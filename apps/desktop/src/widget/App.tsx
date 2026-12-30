import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Trip } from '@rail/core';
import { toAlarmSound, toAlarmVolume, type AlarmSound, type WidgetState } from '../shared';
import { demoBackend } from './backend';
import { Picker } from './Picker';
import { Widget } from './Widget';
import { Alarm } from './Alarm';
import { Mini } from './Mini';
import { DICTS, LangContext, defaultLang, type Lang } from './i18n';

/**
 * In Electron the backend is the main process (window.rail, live data).
 * In a plain browser (npm run demo) it is a sample-data backend, see backend.ts.
 */
export function App() {
  const backend = useMemo(() => window.rail ?? demoBackend(), []);
  const [state, setState] = useState<WidgetState | null>(null);
  const [picking, setPicking] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [lang, setLangState] = useState<Lang>(defaultLang());
  const [mini, setMiniState] = useState(false);
  const [theme, setThemeState] = useState<'classic' | 'glass'>('classic');
  const [dark, setDarkState] = useState(true);
  const [alarmMinutes, setAlarmState] = useState(0);
  const [alarmSound, setAlarmSoundState] = useState<AlarmSound>(toAlarmSound(undefined));
  const [alarmVolume, setAlarmVolumeState] = useState(toAlarmVolume(undefined));
  // Id of a trip just chosen in the picker, until the backend confirms it.
  const pending = useRef<string | null>(null);

  useEffect(() => {
    // State arrives on every real-time poll. It must never close the picker by itself:
    // only clicking a train does (see choose below).
    backend.onState((s) => {
      if (pending.current) {
        // Ignore updates about the previous trip that were already on their way.
        if (s.trip?.id !== pending.current) return;
        pending.current = null;
      }
      setState(s);
    });
    backend.requestState();
    backend.prefs().then((p) => {
      if (p.lang) setLangState(p.lang);
      if (p.mini) setMiniState(true);
      if (p.theme) setThemeState(p.theme);
      setDarkState(p.dark !== false);
      if (p.alarmMinutes) setAlarmState(p.alarmMinutes);
      setAlarmSoundState(toAlarmSound(p.alarmSound));
      setAlarmVolumeState(toAlarmVolume(p.alarmVolume));
    });
    const id = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(id);
  }, [backend]);

  // Text direction and language of the whole page follow the chosen language.
  useLayoutEffect(() => {
    document.documentElement.dir = DICTS[lang].dir;
    document.documentElement.lang = lang;
  }, [lang]);
  // The Golden Gate look is a CSS skin switched on the root element.
  useLayoutEffect(() => {
    if (theme === 'glass') document.documentElement.dataset.skin = 'glass';
    else delete document.documentElement.dataset.skin;
  }, [theme]);
  // Dark is the stylesheet's default.
  useLayoutEffect(() => {
    if (dark) delete document.documentElement.dataset.mode;
    else document.documentElement.dataset.mode = 'light';
  }, [dark]);
  const setMini = (m: boolean) => {
    setMiniState(m);
    void backend.setMini(m);
  };
  const changeLang = (l: Lang) => {
    setLangState(l);
    void backend.setLang(l);
  };
  const changeTheme = (t: 'classic' | 'glass') => {
    setThemeState(t);
    void backend.setTheme(t);
  };
  const changeDark = (d: boolean) => {
    setDarkState(d);
    void backend.setDark(d);
  };
  const changeAlarm = (minutes: number) => {
    setAlarmState(minutes);
    void backend.setAlarm(minutes);
  };
  const changeAlarmSound = (sound: AlarmSound) => {
    setAlarmSoundState(sound);
    void backend.setAlarmSound(sound);
  };
  const changeAlarmVolume = (volume: number) => {
    setAlarmVolumeState(volume);
    void backend.setAlarmVolume(volume);
  };

  // Keep the window exactly as tall as the card, whenever its size changes (also for changes inside a
  // component, like opening "All stops"), not only when App re-renders.
  useLayoutEffect(() => {
    const send = () => backend.resize(document.body.scrollHeight);
    send();
    const ro = new ResizeObserver(send);
    ro.observe(document.body);
    return () => ro.disconnect();
  }, [backend]);

  const choose = async (trip: Trip) => {
    // Show the chosen train at once; the backend's state for it follows.
    pending.current = trip.id;
    setState((s) => ({ ...s, trip, realtime: { delays: {}, fetchedAt: null }, checkedAt: null, pollFailedSince: null }));
    setPicking(false);
    try {
      await backend.selectTrip(trip);
    } catch {
      pending.current = null;
    }
  };

  if (state?.ringing) {
    return (
      <LangContext.Provider value={lang}>
        <Alarm key={state.ringing.test ? 'test' : 'trip'} ringing={state.ringing} onStop={() => void backend.stopAlarm()} />
      </LangContext.Provider>
    );
  }

  if (mini) {
    return (
      <LangContext.Provider value={lang}>
        <Mini trip={state?.trip ?? null} realtime={state?.realtime ?? { delays: {}, fetchedAt: null }} thresholds={state?.thresholds} now={now} onExpand={() => setMini(false)} onDrag={(phase, dx, dy) => backend.dragWindow(phase, dx, dy)} />
      </LangContext.Provider>
    );
  }

  if (!state?.trip || picking) {
    return (
      <LangContext.Provider value={lang}>
        <Picker
          backend={backend}
          onSelect={choose}
          onCancel={state?.trip ? () => setPicking(false) : undefined}
          onLang={changeLang}
          onMinimize={() => setMini(true)}
        />
      </LangContext.Provider>
    );
  }
  return (
    <LangContext.Provider value={lang}>
    <Widget
      trip={state.trip}
      realtime={state.realtime}
      thresholds={state.thresholds}
      now={now}
      onHide={() => backend.hide()}
      onChange={() => setPicking(true)}
      onEnd={() => backend.clearTrip()}
      onQuit={() => backend.quit()}
      onMinimize={() => setMini(true)}
      checkedAt={state.checkedAt}
      pollFailedSince={state.pollFailedSince}
      theme={theme}
      onTheme={changeTheme}
      dark={dark}
      onDark={changeDark}
      alarmMinutes={alarmMinutes}
      onAlarm={changeAlarm}
      alarmSound={alarmSound}
      onAlarmSound={changeAlarmSound}
      alarmVolume={alarmVolume}
      onAlarmVolume={changeAlarmVolume}
      onTestAlarm={() => void backend.testAlarm()}
    />
    </LangContext.Provider>
  );
}
