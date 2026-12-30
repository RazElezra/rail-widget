import { useCallback, useEffect, useRef, useState } from 'react';
import { ALARM_SOUNDS, ALARM_VOLUME, toAlarmSound, type AlarmSound } from '../shared';
import { previewAlarmSound, type AlarmPreview } from './alarmSound';
import { CAREFUL_UNDER_MINUTES, compareRef, estimatePosition, type EstimateOptions, type Position, type Realtime, type StopRef, type Trip } from '@rail/core';
import { stationName } from '@rail/data';
import { pollWarningMinutes } from '../poll-health';
import { IconBell, IconClose, IconList, IconMinimize, IconPower, IconRoute, IconSettings } from './Icons';
import { useLang, useT, type T } from './i18n';

const MIN = 60_000;
const mins = (ms: number) => Math.max(0, Math.round(ms / MIN));

interface Row {
  ref: StopRef;
  name: string;
  /** Expected time (delay included). */
  time: number;
  isDest: boolean;
  transfer?: { train: string; dep: number };
}

/** One row per station; a transfer station appears once, with the next train's departure. */
function buildRows(trip: Trip, rt: Realtime, nm: (code: string, fallback: string) => string): Row[] {
  const rows: Row[] = [];
  trip.legs.forEach((leg, l) => {
    const d = (rt.delays[leg.trainNumber] ?? 0) * MIN;
    leg.stops.forEach((s, i) => {
      if (l > 0 && i === 0) return;
      const row: Row = { ref: { leg: l, stop: i }, name: nm(s.stationId, s.name), time: (s.arrival ?? s.departure)! + d, isDest: false };
      const nextLeg = trip.legs[l + 1];
      if (i === leg.stops.length - 1 && nextLeg) {
        row.transfer = { train: nextLeg.trainNumber, dep: nextLeg.stops[0].departure! + (rt.delays[nextLeg.trainNumber] ?? 0) * MIN };
      }
      rows.push(row);
    });
  });
  rows[rows.length - 1].isDest = true;
  return rows;
}

/** The one number that matters right now, and what it counts down to. */
function headline(t: T, p: Position, name: (r: StopRef) => string, now: number, departs: number, dest: string): { value: string; label: string } {
  const approx = p.range ? '~' : '';
  switch (p.state) {
    case 'before':
      return { value: String(mins(departs - now)), label: t.toDeparture(name(p.at)) };
    case 'transfer':
      return { value: String(mins(p.nextEta - now)), label: t.toAfterChange(name(p.next)) };
    case 'arrived':
      return { value: '', label: p.arrivalSeen ? t.arrivedAt(dest) : t.dueAt(dest) };
    default:
      return { value: approx + mins(p.nextEta - now), label: t.toStop(name(p.next)) };
  }
}

/** Where the train is, in words. */
function whereNow(t: T, p: Position, name: (r: StopRef) => string): string {
  if (p.state === 'arrived') return p.arrivalSeen ? '' : t.checkSign;
  if (p.range) return t.probablyBetween(name(p.range.from), name(p.range.to));
  switch (p.state) {
    case 'before':
      return t.waitingAt(name(p.at));
    case 'dwelling':
      return t.standingAt(name(p.at));
    case 'moving':
      return t.between(name(p.at), name(p.next));
    case 'transfer':
      return t.changingAt(name(p.at));
  }
}

function freshness(t: T, p: Position): string {
  if (p.staleMinutes == null) return t.scheduleOnly;
  if (p.staleMinutes < 1) return t.fresh;
  const ago = t.ago(Math.round(p.staleMinutes));
  return p.confidence === 'live' ? ago : p.confidence === 'estimated' ? t.estimated(ago) : t.noRecent;
}

export function Widget({
  trip,
  realtime,
  thresholds,
  now,
  onHide,
  onChange,
  onEnd,
  onQuit,
  onMinimize,
  checkedAt,
  pollFailedSince,
  theme,
  onTheme,
  dark,
  onDark,
  alarmMinutes,
  onAlarm,
  alarmSound,
  onAlarmSound,
  alarmVolume,
  onAlarmVolume,
  onTestAlarm,
}: {
  trip: Trip;
  realtime: Realtime;
  thresholds?: EstimateOptions;
  now: number;
  onHide: () => void;
  onChange: () => void;
  onEnd: () => void;
  onQuit: () => void;
  onMinimize: () => void;
  checkedAt?: number | null;
  pollFailedSince?: number | null;
  theme: 'classic' | 'glass';
  onTheme: (theme: 'classic' | 'glass') => void;
  dark: boolean;
  onDark: (dark: boolean) => void;
  alarmMinutes: number;
  onAlarm: (minutes: number) => void;
  alarmSound: AlarmSound;
  onAlarmSound: (sound: AlarmSound) => void;
  alarmVolume: number;
  onAlarmVolume: (volume: number) => void;
  onTestAlarm: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  // Choosing a sound or a volume plays a little of it; the next choice, or the alarm itself, cuts it off.
  const preview = useRef<AlarmPreview | null>(null);
  useEffect(() => () => preview.current?.stop(), []);
  useEffect(() => {
    if (!showSettings || alarmMinutes === 0) preview.current?.stop();
  }, [showSettings, alarmMinutes]);
  const hide = () => {
    preview.current?.stop();
    onHide();
  };
  const chooseSound = (sound: AlarmSound) => {
    preview.current?.stop();
    preview.current = previewAlarmSound(sound, alarmVolume);
    onAlarmSound(sound);
  };
  const chooseVolume = (volume: number) => {
    // While the bar moves, the sample that is playing follows it instead of starting over.
    if (!preview.current?.setVolume(volume)) preview.current = previewAlarmSound(alarmSound, volume);
    onAlarmVolume(volume);
  };
  const t = useT();
  const lang = useLang();
  const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(t.locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' });
  const nm = (code: string, fallback: string) => stationName(code, fallback, lang);
  const p = estimatePosition(trip, now, realtime, thresholds);
  const stop = (r: StopRef) => trip.legs[r.leg].stops[r.stop];
  const name = (r: StopRef) => nm(stop(r).stationId, stop(r).name);
  const first = trip.legs[0].stops[0];
  const lastLeg = trip.legs[trip.legs.length - 1];
  const last = lastLeg.stops[lastLeg.stops.length - 1];
  const firstDelay = realtime.delays[trip.legs[0].trainNumber] ?? 0;
  const departs = first.departure! + firstDelay * MIN;
  const conf = p.confidence === 'live' ? 'live' : p.confidence === 'estimated' ? 'est' : 'unc';

  const curTrain = trip.legs[p.next.leg].trainNumber;
  const delay = curTrain in realtime.delays ? realtime.delays[curTrain] : null;
  const nextIsDest = p.next.leg === trip.legs.length - 1 && p.next.stop === lastLeg.stops.length - 1;
  const xferLeg = trip.legs.findIndex((_, l) => l > 0 && l > p.at.leg);
  const xfer = xferLeg > 0 ? { at: trip.legs[xferLeg].stops[0], train: trip.legs[xferLeg].trainNumber } : null;
  const xferDep = xfer ? xfer.at.departure! + (realtime.delays[xfer.train] ?? 0) * MIN : 0;
  const lastName = nm(last.stationId, last.name);
  const head = headline(t, p, name, now, departs, lastName);
  // Is the change still reachable with the delays known now? (expected arrival vs. next train's departure)
  let changeSlack: number | null = null;
  if (xfer && xferLeg > 0 && p.state !== 'transfer') {
    const prev = trip.legs[xferLeg - 1];
    const arriveAt = prev.stops.at(-1)!.arrival! + (realtime.delays[prev.trainNumber] ?? 0) * MIN;
    changeSlack = Math.round((xferDep - arriveAt) / MIN);
  }

  const rows = buildRows(trip, realtime, nm);
  // The first stop of a later leg is the transfer station, shown as the last row of the previous leg.
  const norm = (r: StopRef): StopRef => (r.leg > 0 && r.stop === 0 ? { leg: r.leg - 1, stop: trip.legs[r.leg - 1].stops.length - 1 } : r);
  const at = norm(p.at);
  const range = p.range && { from: norm(p.range.from), to: norm(p.range.to) };
  const inRange = (r: StopRef) => range != null && compareRef(r, range.from) >= 0 && compareRef(r, range.to) <= 0;

  // Line strip: every station placed by its time along the trip, origin on the right.
  const t0 = departs;
  const t1 = p.destinationEta;
  const frac = (t: number) => Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  const rangeFrac = range && { a: frac(rows.find((r) => compareRef(r.ref, range.from) === 0)?.time ?? t0), b: frac(rows.find((r) => compareRef(r.ref, range.to) === 0)?.time ?? t1) };

  const late = delay != null && delay > 0;
  // A long list scrolls inside the card: open it where the train is.
  const showHere = useCallback((list: HTMLOListElement | null) => {
    const here = list && Array.from(list.querySelectorAll<HTMLElement>('li.done')).at(-1);
    if (here) list.scrollTop = here.offsetTop - list.offsetTop - 40;
  }, []);
  const warningMinutes = pollWarningMinutes({ checkedAt, pollFailedSince }, now);
  return (
    <div className="card w">
      <header className="drag">
        <span className="route">
          {nm(first.stationId, first.name)} <span className="arrow">{t.dir === 'rtl' ? '←' : '→'}</span> {lastName}
        </span>
        <span className="nodrag tools">
          <button className="icon" onClick={() => setShowSettings((s) => !s)} aria-pressed={showSettings} title={t.settings} aria-label={t.settings}>
            <IconSettings />
          </button>
          <button className="icon" onClick={onMinimize} title={t.minimize} aria-label={t.minimize}>
            <IconMinimize />
          </button>
          <button className="icon" onClick={hide} title={t.hide} aria-label={t.hide}>
            <IconClose />
          </button>
        </span>
      </header>

      {showSettings && (
        <div className="settings nodrag">
          <label className="srow">
            <span>{t.darkMode}</span>
            <input type="checkbox" className="switch" checked={dark} onChange={(e) => onDark(e.target.checked)} />
          </label>
          <label className="srow">
            <span>{t.goldenGate}</span>
            <input type="checkbox" className="switch" checked={theme === 'glass'} onChange={(e) => onTheme(e.target.checked ? 'glass' : 'classic')} />
          </label>
          <label className="srow">
            <span>{t.alarm}</span>
            <input type="checkbox" className="switch" checked={alarmMinutes > 0} onChange={(e) => onAlarm(e.target.checked ? 5 : 0)} />
          </label>
          {alarmMinutes > 0 && (
            <label className="srow">
              <span>{t.alarmBefore}</span>
              <select className="sel" value={alarmMinutes} onChange={(e) => onAlarm(Number(e.target.value))}>
                {[2, 5, 10, 15, 20].map((m) => (
                  <option key={m} value={m}>
                    {t.minutesOpt(m)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {alarmMinutes > 0 && alarmMinutes < CAREFUL_UNDER_MINUTES && <div className="hint">{t.alarmCareful}</div>}
          {alarmMinutes > 0 && (
            <label className="srow">
              <span>{t.alarmSound}</span>
              <select className="sel" value={alarmSound} onChange={(e) => chooseSound(toAlarmSound(e.target.value))}>
                {ALARM_SOUNDS.map((s) => (
                  <option key={s} value={s}>
                    {t.alarmSounds[s]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {alarmMinutes > 0 && (
            <label className="srow">
              <span>{t.alarmVolume}</span>
              <input
                type="range"
                className="volume"
                min={ALARM_VOLUME.min}
                max={ALARM_VOLUME.max}
                step={ALARM_VOLUME.step}
                value={alarmVolume}
                aria-valuetext={`${alarmVolume}%`}
                onChange={(e) => chooseVolume(Number(e.target.value))}
              />
            </label>
          )}
          {alarmMinutes > 0 && (
            <div className="srow">
              <span>{t.alarmTest}</span>
              <button className="text" onClick={onTestAlarm}>
                {t.alarmTry}
              </button>
            </div>
          )}
        </div>
      )}

      <div className="hero">
        {head.value && <span className={`big ${conf}`}>{head.value}</span>}
        <span className={head.value ? 'unit' : 'unit done'}>{head.label}</span>
      </div>
      {whereNow(t, p, name) && <div className="where">{whereNow(t, p, name)}</div>}

      <div className={`strip ${conf}`} aria-hidden>
        <div className="rail" />
        <div className="rail passed" style={{ width: `${p.tripProgress * 100}%` }} />
        {rangeFrac && <div className="span" style={{ insetInlineStart: `${rangeFrac.a * 100}%`, width: `${(rangeFrac.b - rangeFrac.a) * 100}%` }} />}
        {rows.map((r) => (
          <i
            key={`${r.ref.leg}-${r.ref.stop}`}
            className={`tick${compareRef(r.ref, at) <= 0 ? ' on' : ''}${r.transfer ? ' x' : ''}`}
            style={{ insetInlineStart: `${frac(r.time) * 100}%` }}
          />
        ))}
        {!range && p.state !== 'arrived' && <b className="train" style={{ insetInlineStart: `${p.tripProgress * 100}%` }} />}
      </div>

      <dl className="legs">
        {p.state !== 'arrived' && !nextIsDest && (
          <div>
            <dt>{t.next}</dt>
            <dd className="st">{name(p.next)}</dd>
            <dd className="tm">{hhmm(p.nextEta)}</dd>
          </div>
        )}
        {xfer && p.state !== 'transfer' && (
          <div>
            <dt>{t.change}</dt>
            <dd className="st">
              {nm(xfer.at.stationId, xfer.at.name)}
              {/^\d+$/.test(xfer.train) && <small> {t.train(xfer.train)}</small>}
            </dd>
            <dd className="tm">{hhmm(xferDep)}</dd>
          </div>
        )}
        <div className="dest">
          <dt>{t.dest}</dt>
          <dd className="st">
            {lastName}
            {alarmMinutes > 0 && <IconBell size={12} title={t.alarmSet(alarmMinutes)} />}
          </dd>
          <dd className="tm">{hhmm(p.destinationEta)}</dd>
        </div>
      </dl>

      {changeSlack != null && changeSlack < 3 && (
        <div className="risk">{changeSlack < 1 ? t.connectionMissed : t.connectionRisk(changeSlack)}</div>
      )}

      <div className="status">
        <span className={`delay ${delay == null ? 'none' : late ? 'late' : 'ok'}`}>
          {delay == null ? t.noDelay : late ? t.late(delay) : t.onTime}
        </span>
        <span className={`fresh ${conf}`}>
          <i />
          {freshness(t, p)}
        </span>
        {/^\d+$/.test(curTrain) && <span className="muted">{t.train(curTrain)}</span>}
        {warningMinutes != null && (
          <span className="warn" title={t.offlineTitle}>
            {t.offline(warningMinutes)}
          </span>
        )}
      </div>

      {expanded && (
        <ol className="stops" ref={showHere}>
          {rows.map((row) => {
            const passed = compareRef(row.ref, at) <= 0;
            const here = compareRef(row.ref, at) === 0 && p.state !== 'arrived' && !range;
            return (
              <li key={`${row.ref.leg}-${row.ref.stop}`} className={[passed ? 'done' : '', row.isDest ? 'dest' : '', inRange(row.ref) ? 'range' : ''].join(' ')}>
                <span className="name">
                  {row.name}
                  {row.transfer && (
                    <small>{t.changeTo(/^\d+$/.test(row.transfer.train) ? row.transfer.train : '', hhmm(row.transfer.dep))}</small>
                  )}
                </span>
                <span className="t">{hhmm(row.time)}</span>
                {here && <b className="train" style={{ top: `calc(${p.segmentProgress * 100}% + 1px)` }} />}
              </li>
            );
          })}
        </ol>
      )}

      <nav className="bar nodrag">
        <button onClick={() => setExpanded((e) => !e)} aria-pressed={expanded}>
          <IconList />
          {expanded ? t.hideStations : t.allStations}
        </button>
        <button onClick={onChange}>
          <IconRoute />
          {t.otherTrip}
        </button>
        {p.state === 'arrived' && <button onClick={onEnd}>{t.end}</button>}
        <button className="quiet" onClick={onQuit} title={t.quitTitle}>
          <IconPower />
          {t.quit}
        </button>
      </nav>
    </div>
  );
}
