import type { AlarmSound } from '../shared';

export const RATE = 24_000;

/** One struck note: when it starts (s), its pitch (Hz), its loudness, and how fast it fades (s). */
interface Note {
  at: number;
  hz: number;
  gain: number;
  fade: number;
}

/**
 * Struck notes that fade out, in a loop of `seconds`. A tail that passes the end goes on at the start
 * of the loop, so nothing is cut and the loop does not click.
 * `partials`: the overtones that make it a bell or a wooden bar: [times the pitch, loudness, fade].
 */
function struck(seconds: number, attack: number, partials: [number, number, number][], notes: Note[]): Float32Array {
  const data = new Float32Array(Math.round(seconds * RATE));
  for (const { at, hz, gain, fade } of notes) {
    const from = Math.round(at * RATE);
    for (const [times, level, fadeBy] of partials) {
      const tau = fade * fadeBy;
      const len = Math.round((attack + tau * 8) * RATE);
      for (let i = 0; i < len; i++) {
        const s = i / RATE;
        data[(from + i) % data.length] += gain * level * Math.min(1, s / attack) * Math.exp(-s / tau) * Math.sin(2 * Math.PI * hz * times * s);
      }
    }
  }
  return level(data, 0.85);
}

/** Bring the loudest point to `peak`. */
function level(data: Float32Array, peak: number): Float32Array {
  const max = data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return data.map((v) => (v * peak) / max);
}

const notes = (step: number, fade: number, pitches: number[]): Note[] => pitches.map((hz, i) => ({ at: i * step, hz, gain: 1, fade }));

/** Soft bells, slowly: G5 E5 C5 E5. */
const bells = () => struck(3.2, 0.012, [[1, 1, 1], [2, 0.35, 0.6], [3, 0.12, 0.35]], notes(0.8, 0.55, [784, 659.3, 523.3, 659.3]));

/** A light tune on wooden bars: C5 E5 G5 C6, then A5 G5 E5 G5. */
const melody = () => struck(2.4, 0.005, [[1, 1, 1], [4, 0.22, 0.25]], notes(0.3, 0.2, [523.3, 659.3, 784, 1046.5, 880, 784, 659.3, 784]));

/** A chord that swells and sinks, with no strikes at all. */
function waves(): Float32Array {
  const data = new Float32Array(4 * RATE);
  // Whole numbers of cycles in 4 seconds, so the end meets the start.
  const chord = [392, 493.75, 587.25, 784];
  for (let i = 0; i < data.length; i++) {
    const s = i / RATE;
    const swell = 0.12 + 0.88 * Math.sin((Math.PI * s) / 2) ** 2;
    for (const hz of chord) data[i] += swell * Math.sin(2 * Math.PI * hz * s);
  }
  return level(data, 0.85);
}

/** An alarm clock's beep: four short beeps, then a pause. */
function beep(): Float32Array {
  const data = new Float32Array(RATE);
  const len = Math.round(0.09 * RATE);
  for (let n = 0; n < 4; n++) {
    const from = Math.round(n * 0.14 * RATE);
    for (let i = 0; i < len; i++) {
      const s = i / RATE;
      // Fade the edges, so the beeps do not click.
      const edge = Math.min(1, i / 120, (len - i) / 120);
      data[from + i] = edge * (0.55 * Math.sin(2 * Math.PI * 1000 * s) + 0.3 * Math.sin(2 * Math.PI * 2000 * s));
    }
  }
  return data;
}

/** One loop of each sound. `rise`: seconds to grow from quiet to full volume, so it does not startle. */
export const TONES: Record<AlarmSound, { render: () => Float32Array; rise: number }> = {
  bells: { render: bells, rise: 15 },
  melody: { render: melody, rise: 15 },
  waves: { render: waves, rise: 15 },
  beep: { render: beep, rise: 0 },
};
