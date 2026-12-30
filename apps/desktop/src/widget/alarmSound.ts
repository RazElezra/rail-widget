import { ALARM_SOUND_SECONDS } from '../shared';

const RATE = 24_000;

/** One second of an alarm clock's beep: four short beeps, then a pause. */
function beepPattern(ctx: AudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, RATE, RATE);
  const data = buffer.getChannelData(0);
  const beep = 0.09;
  const gap = 0.05;
  for (let n = 0; n < 4; n++) {
    const from = Math.round(n * (beep + gap) * RATE);
    const len = Math.round(beep * RATE);
    for (let i = 0; i < len; i++) {
      const s = i / RATE;
      // Fade the edges, so the beeps do not click.
      const edge = Math.min(1, i / 120, (len - i) / 120);
      data[from + i] = edge * (0.55 * Math.sin(2 * Math.PI * 1000 * s) + 0.3 * Math.sin(2 * Math.PI * 2000 * s));
    }
  }
  return buffer;
}

/**
 * Ring until the returned function is called. The sound is made here and looped by the audio engine,
 * so it needs no file, no timers and no permission for system notifications.
 * If the computer cannot play sound, the alarm card must still show: never throws.
 */
export function startAlarmSound(): () => void {
  try {
    return ring();
  } catch (err) {
    console.warn('alarm sound failed:', err);
    return () => {};
  }
}

function ring(): () => void {
  const ctx = new AudioContext();
  const close = () => {
    if (ctx.state !== 'closed') ctx.close().catch(() => {});
  };
  const source = ctx.createBufferSource();
  source.buffer = beepPattern(ctx);
  source.loop = true;
  source.connect(ctx.destination);
  source.start();
  source.stop(ctx.currentTime + ALARM_SOUND_SECONDS);
  source.onended = close; // free the sound device
  ctx.resume().catch(() => {});
  return close;
}
