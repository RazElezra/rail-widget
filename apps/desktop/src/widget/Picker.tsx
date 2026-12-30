import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Trip } from '@rail/core';
import { CITY_EN, stationName, type StationInfo } from '@rail/data';
import type { Prefs, RailBackend, Route } from '../shared';
import { IconClose, IconMinimize, IconStar, IconSwap } from './Icons';
import { useLang, useT, type Lang } from './i18n';

/** Trains found longer ago than this are searched again. */
const REFRESH_MS = 3 * 60_000;
const norm = (s: string) => s.toLowerCase().replace(/[\s'"״׳\-–/.()]/g, '');
/** A station's name in the UI language. */
export const stLabel = (s: StationInfo, lang: Lang) => (lang === 'en' ? (s.en ?? s.name) : s.name);

/** Stations matching what was typed, in Hebrew or English. "תל אביב" or "tel aviv" -> all four Tel Aviv stations. */
export function matchStations(stations: StationInfo[], text: string, lang: Lang = 'he'): StationInfo[] {
  const n = norm(text);
  if (!n) return [];
  const names = (s: StationInfo) => [s.name, s.en].filter((k): k is string => !!k).map(norm);
  const cities = (s: StationInfo) => [s.city, s.city ? CITY_EN[s.city] : undefined].filter((k): k is string => !!k).map(norm);
  const hit = (s: StationInfo) => [...names(s), ...cities(s)].some((k) => k.includes(n));
  // Name starts with the text > city starts with it > match elsewhere. "Haifa" -> Haifa Center first.
  const rank = (s: StationInfo) => (names(s).some((k) => k.startsWith(n)) ? 2 : cities(s).some((k) => k.startsWith(n)) ? 1 : 0);
  return stations.filter(hit).sort((a, b) => rank(b) - rank(a) || stLabel(a, lang).localeCompare(stLabel(b, lang), lang));
}

function StationInput({
  label,
  stations,
  value,
  onChange,
  autoFocus,
  extra,
}: {
  extra?: ReactNode;
  label: string;
  stations: StationInfo[];
  value: StationInfo | null;
  onChange: (s: StationInfo | null) => void;
  autoFocus?: boolean;
}) {
  const lang = useLang();
  const t = useT();
  const [text, setText] = useState(value ? stLabel(value, lang) : '');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const matches = useMemo(() => matchStations(stations, text, lang).slice(0, 8), [stations, text, lang]);
  // True when the value was cleared by our own typing: keep the typed text then.
  const clearedByTyping = useRef(false);
  // Closing on blur waits a moment so a click on a suggestion still lands; cancel it if focus comes back.
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (value == null && clearedByTyping.current) {
      clearedByTyping.current = false;
      return;
    }
    // Set from outside (e.g. "swap direction", language change): show it, or empty the field.
    setText(value ? stLabel(value, lang) : '');
  }, [value, lang]);

  const choose = (s: StationInfo) => {
    onChange(s);
    setText(stLabel(s, lang));
    setOpen(false);
  };

  return (
    <div className="field">
      <div className="label-row">
        <label>{label}</label>
        {extra}
      </div>
      <input
        value={text}
        autoFocus={autoFocus}
        placeholder={t.typeStation}
        onChange={(e) => {
          if (closeTimer.current) clearTimeout(closeTimer.current);
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          if (value) {
            clearedByTyping.current = true;
            onChange(null);
          }
        }}
        onFocus={() => {
          if (closeTimer.current) clearTimeout(closeTimer.current);
          setOpen(true);
        }}
        onBlur={() => {
          closeTimer.current = setTimeout(() => setOpen(false), 150);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, matches.length - 1));
          else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
          else if (e.key === 'Enter' && matches[active]) choose(matches[active]);
        }}
      />
      {open && !value && matches.length > 0 && (
        <ul className="suggest">
          {matches.map((s, i) => (
            <li key={s.code} className={i === active ? 'active' : ''} onMouseDown={() => choose(s)}>
              {stLabel(s, lang)}
              {s.city && !stLabel(s, lang).includes(lang === 'en' ? (CITY_EN[s.city] ?? s.city) : s.city) && (
                <span className="city"> · {lang === 'en' ? (CITY_EN[s.city] ?? s.city) : s.city}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && !value && text && matches.length === 0 && stations.length > 0 && <div className="hint">{t.noStation}</div>}
    </div>
  );
}

export function Picker({
  backend,
  onSelect,
  onCancel,
  onLang,
  onMinimize,
}: {
  backend: RailBackend;
  onSelect: (trip: Trip) => void;
  onCancel?: () => void;
  onLang: (lang: Lang) => void;
  onMinimize: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(t.locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' });
  const [stations, setStations] = useState<StationInfo[]>([]);
  const [from, setFrom] = useState<StationInfo | null>(null);
  const [to, setTo] = useState<StationInfo | null>(null);
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [busy, setBusy] = useState<'stations' | 'search' | null>('stations');
  const [error, setError] = useState('');
  const [prefs, setPrefs] = useState<Prefs>({ favorites: [] });
  const searchId = useRef(0);
  const byCode = (code: string) => stations.find((s) => s.code === code) ?? null;
  const short = (code: string) => {
    const st = byCode(code);
    return st ? stLabel(st, lang) : code;
  };
  const setRoute = (r: Route) => {
    setFrom(byCode(r.from));
    setTo(byCode(r.to));
  };

  useEffect(() => {
    // Stations are bundled, so this is instant; the last route is prefilled and its search starts at once.
    Promise.all([backend.stations(), backend.prefs()])
      .then(([st, p]) => {
        setStations(st);
        setPrefs(p);
        if (p.lastRoute) {
          setFrom(st.find((s) => s.code === p.lastRoute!.from) ?? null);
          setTo(st.find((s) => s.code === p.lastRoute!.to) ?? null);
        }
      })
      .catch(() => setError(t.stationsFailed))
      .finally(() => setBusy(null));
  }, [backend]);

  // Search as soon as both stations are chosen.
  useEffect(() => {
    const id = ++searchId.current; // also drops the answer of a search for the stations chosen before
    setTrips(null);
    setError('');
    setBusy((b) => (b === 'search' ? null : b));
    if (!from || !to) return;
    if (from.code === to.code) return setError(t.sameStation);
    let searchedAt = 0;
    let running = false;
    let lastArrival = 0; // of the trains found
    const search = async () => {
      // Searching again by itself keeps the list on screen, also if it fails. With no train left to show
      // it is like a first search: "no trains" would be an old answer.
      const quiet = lastArrival > Date.now();
      searchedAt = Date.now();
      running = true;
      if (!quiet) {
        setTrips(null);
        setError('');
        setBusy('search');
      }
      try {
        const found = await backend.search(from.code, to.code);
        if (id !== searchId.current) return;
        lastArrival = Math.max(0, ...found.map((x) => x.legs.at(-1)!.stops.at(-1)!.arrival!));
        setTrips(found);
      } catch {
        if (id === searchId.current && !quiet) setError(t.searchFailed);
      } finally {
        running = false;
        if (id === searchId.current && !quiet) setBusy(null);
      }
    };
    void backend.saveLastRoute({ from: from.code, to: to.code });
    void search();
    // The list can stay open for hours (hiding the widget keeps it). Look again when the user comes back to it,
    // and while they are in it, but not all night for nobody: the server is a free public one.
    const refresh = () => {
      if (!running && Date.now() - searchedAt > REFRESH_MS) void search();
    };
    const timer = setInterval(() => document.hasFocus() && refresh(), 30_000);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [backend, from, to]);

  const now = Date.now();
  // Trains that arrived since the search are over.
  const shown = trips?.filter((x) => x.legs.at(-1)!.stops.at(-1)!.arrival! > now);
  const isFav = !!from && !!to && prefs.favorites.some((f) => f.from === from.code && f.to === to.code);
  return (
    <div className="card picker">
      <header className="drag">
        <strong>{t.whereTo}</strong>
        <span className="nodrag tools">
          {onCancel && (
            <button className="text" onClick={onCancel}>
              {t.cancel}
            </button>
          )}
          <button className="text quiet lang" onClick={() => onLang(lang === 'he' ? 'en' : 'he')} title={t.langToggleTitle} lang={lang === 'he' ? 'en' : 'he'}>
            {t.langToggle}
          </button>
          <button className="text quiet" onClick={() => backend.quit()} title={t.quitTitle}>
            {t.quit}
          </button>
          <button className="icon" onClick={onMinimize} title={t.minimize} aria-label={t.minimize}>
            <IconMinimize />
          </button>
          <button className="icon" onClick={() => backend.hide()} title={t.hide}>
            <IconClose />
          </button>
        </span>
      </header>

      {prefs.favorites.length > 0 && busy !== 'stations' && (
        <div className="favs nodrag" aria-label={t.favorites}>
          {prefs.favorites.map((f) => (
            <button
              key={`${f.from}-${f.to}`}
              className={`fav${from?.code === f.from && to?.code === f.to ? ' on' : ''}`}
              onClick={() => setRoute(f)}
            >
              <IconStar size={12} filled />
              {short(f.from)} {t.dir === 'rtl' ? '←' : '→'} {short(f.to)}
            </button>
          ))}
        </div>
      )}

      {busy === 'stations' ? (
        <div className="hint">{t.loadingStations}</div>
      ) : (
        <div className="fields nodrag">
          <StationInput label={t.from} stations={stations} value={from} onChange={setFrom} autoFocus />
          <StationInput
            label={t.to}
            stations={stations}
            value={to}
            onChange={setTo}
            extra={
              <button
                className="text quiet"
                aria-label={t.swap}
                title={t.swap}
                disabled={!from && !to}
                onClick={() => {
                  setFrom(to);
                  setTo(from);
                }}
              >
                <IconSwap size={14} />
                {t.swap}
              </button>
            }
          />
        </div>
      )}

      {from && to && from.code !== to.code && (
        <div className="fav-row nodrag">
          <button
            className={`text fav-toggle${isFav ? ' on' : ''}`}
            onClick={() => backend.toggleFavorite({ from: from.code, to: to.code }).then(setPrefs)}
          >
            <IconStar size={13} filled={isFav} />
            {isFav ? t.saved : t.saveRoute}
          </button>
        </div>
      )}

      {error && <div className="err">{error}</div>}
      {busy === 'search' && from && <div className="hint loading">{t.searching(stLabel(from, lang))}</div>}
      {!from && !to && busy === null && !error && <div className="hint">{t.pickHint}</div>}

      {shown && shown.length === 0 && <div className="hint">{t.noTrains}</div>}
      {shown && shown.length > 0 && (
        <ul className="trips nodrag">
          {shown.map((trip) => {
            const s = trip.legs[0].stops;
            const dep = s[0].departure!;
            const arr = trip.legs.at(-1)!.stops.at(-1)!.arrival!;
            const onWay = dep <= now;
            const between = Number(trip.legs[0].ref?.between ?? s.length - 2);
            return (
              <li key={trip.id}>
                <button onClick={() => onSelect(trip)}>
                  <span className="dep">{hhmm(dep)}</span>
                  <span className="info">
                    <span className="arr">{t.arrive(hhmm(arr))}</span>
                    <span className="meta">
                      {trip.legs.length > 1
                        ? t.withChange(Math.round((arr - dep) / 60_000), stationName(trip.legs[1].stops[0].stationId, trip.legs[1].stops[0].name, lang))
                        : t.duration(Math.round((arr - dep) / 60_000), between)}
                    </span>
                  </span>
                  {onWay && <span className="onway">{t.onWay}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
