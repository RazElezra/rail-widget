import { useRef } from 'react';
import { estimatePosition, nextAction, type EstimateOptions, type Realtime, type Trip } from '@rail/core';
import { stationName } from '@rail/data';
import { IconTrain } from './Icons';
import { useLang, useT } from './i18n';

const MIN = 60_000;

/**
 * The widget minimized: a small round train button that stays out of the way.
 * With a trip it shows the minutes to the passenger's next action: departure, getting off to change,
 * the next train after a change, or getting off at the destination (not just the next stop). The ring around it drags the window;
 * a click on the button opens the full widget.
 */
export function Mini({
  trip,
  realtime,
  thresholds,
  now,
  onExpand,
  onDrag,
}: {
  trip: Trip | null;
  realtime: Realtime;
  thresholds?: EstimateOptions;
  now: number;
  onExpand: () => void;
  onDrag: (phase: 'start' | 'move' | 'end', dx: number, dy: number) => void;
}) {
  // Press and move: drag the window. Press and release without moving: open the widget.
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const DRAG_THRESHOLD = 4;
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.screenX, y: e.screenY, moved: false };
    onDrag('start', 0, 0);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.screenX - d.x;
    const dy = e.screenY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    d.moved = true;
    onDrag('move', dx, dy);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) onDrag('end', e.screenX - d.x, e.screenY - d.y);
    else onExpand();
  };
  const t = useT();
  const lang = useLang();
  let minutes: number | null = null;
  let tip = t.expand;
  let conf = 'live';
  if (trip) {
    const p = estimatePosition(trip, now, realtime, thresholds);
    conf = p.confidence === 'live' ? 'live' : p.confidence === 'estimated' ? 'est' : 'unc';
    const a = nextAction(trip, p, realtime);
    const st = trip.legs[a.at.leg].stops[a.at.stop];
    const name = stationName(st.stationId, st.name, lang);
    if (a.kind === 'arrived') {
      tip = p.arrivalSeen ? t.arrivedAt(name) : `${t.dueAt(name)}. ${t.checkSign}`;
    } else {
      minutes = Math.max(0, Math.round((a.time - now) / MIN));
      const label = { board: t.toDeparture, change: t.toChangeAt, nextTrain: t.toNextTrain, getOff: t.toGetOffAt }[a.kind](name);
      tip = `${minutes} ${label}`;
    }
  }
  return (
    <div className="mini" title={tip}>
      <button
        className={`bubble ${conf}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onExpand()}
        aria-label={`${t.expand}: ${tip}`}
      >
        {minutes != null ? (
          <>
            <span className="mins">{minutes}</span>
            <span className="unit-s">{t.min}</span>
          </>
        ) : (
          <IconTrain size={24} />
        )}
      </button>
    </div>
  );
}
