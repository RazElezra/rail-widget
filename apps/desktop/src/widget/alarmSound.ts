import { ALARM_SOUND_SECONDS, type AlarmSound } from '../shared';
import { RATE, TONES } from './alarmTones';

/** Where a rising sound starts: quiet, but heard also at the lowest volume. */
const quiet = (full: number) => Math.min(full, Math.max(0.03, full * 0.15));
const PREVIEW_SECONDS = 4;

/** Percent to loudness: a curve, because equal steps in the signal do not sound equal. */
const toGain = (volume: number) => (volume / 100) ** 1.5;

/** A sample that is playing. */
export interface AlarmPreview {
  stop: () => void;
  /** Change the volume while it plays; false if it already ended. */
  setVolume: (volume: number) => boolean;
}

const SILENT: AlarmPreview = { stop: () => {}, setVolume: () => false };

/**
 * Ring until the returned function is called. The sound is made here and looped by the audio engine,
 * so it needs no file, no timers and no permission for system notifications.
 * If the computer cannot play sound, the alarm card must still show: never throws.
 */
export function startAlarmSound(sound: AlarmSound, volume: number): () => void {
  return play(sound, volume, ALARM_SOUND_SECONDS, true).stop;
}

/** A few seconds of a sound, at full rise, to choose by. */
export function previewAlarmSound(sound: AlarmSound, volume: number): AlarmPreview {
  return play(sound, volume, PREVIEW_SECONDS, false);
}

function play(sound: AlarmSound, volume: number, seconds: number, rising: boolean): AlarmPreview {
  try {
    return start(sound, volume, seconds, rising);
  } catch (err) {
    console.warn('alarm sound failed:', err);
    return SILENT;
  }
}

function start(sound: AlarmSound, volume: number, seconds: number, rising: boolean): AlarmPreview {
  const { render, rise } = TONES[sound];
  const data = render(); // before the sound device is opened
  const full = toGain(volume);
  const ctx = new AudioContext();
  let ended = false;
  const stop = () => {
    ended = true;
    if (ctx.state !== 'closed') ctx.close().catch(() => {});
  };
  const buffer = ctx.createBuffer(1, data.length, RATE);
  buffer.getChannelData(0).set(data);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  const gain = ctx.createGain();
  gain.gain.value = full;
  if (rising && rise) {
    gain.gain.setValueAtTime(quiet(full), ctx.currentTime);
    gain.gain.linearRampToValueAtTime(full, ctx.currentTime + rise);
  }
  source.connect(gain).connect(ctx.destination);
  source.start();
  source.stop(ctx.currentTime + seconds);
  source.onended = stop; // free the sound device
  ctx.resume().catch(() => {});
  return {
    stop,
    setVolume: (v) => {
      if (ended) return false;
      gain.gain.setTargetAtTime(toGain(v), ctx.currentTime, 0.03);
      source.stop(ctx.currentTime + seconds); // counted from the last change
      return true;
    },
  };
}
