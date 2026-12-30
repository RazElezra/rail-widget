import { useEffect } from 'react';
import { stationName } from '@rail/data';
import type { Ringing } from '../shared';
import { startAlarmSound } from './alarmSound';
import { IconBell } from './Icons';
import { useLang, useT } from './i18n';

/** The alarm while it rings. It takes over the widget (also when minimized) until the user stops it. */
export function Alarm({ ringing, onStop }: { ringing: Ringing; onStop: () => void }) {
  const t = useT();
  const lang = useLang();
  useEffect(() => startAlarmSound(ringing.sound, ringing.volume), [ringing.sound, ringing.volume]);
  return (
    <div className="card alarm" role="alertdialog" aria-labelledby="alarm-title">
      <span className="alarm-bell">
        <IconBell size={34} />
      </span>
      <strong id="alarm-title">{ringing.test ? t.alarmTestTitle : t.alarmTitle(stationName(ringing.stationId, ringing.name, lang))}</strong>
      <span className="alarm-sub">{ringing.test ? t.alarmTestBody : t.alarmIn(ringing.minutes)}</span>
      <button className="alarm-stop nodrag" onClick={onStop} autoFocus>
        {t.alarmStop}
      </button>
    </div>
  );
}
