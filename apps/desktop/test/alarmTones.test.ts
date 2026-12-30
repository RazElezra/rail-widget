import { describe, expect, it } from 'vitest';
import { ALARM_SOUNDS, toAlarmSound, toAlarmVolume } from '../src/shared';
import { RATE, TONES } from '../src/widget/alarmTones';

describe('alarm sounds', () => {
  it.each(ALARM_SOUNDS)('%s: loud enough, not distorted, no long silence', (sound) => {
    const data = TONES[sound].render();
    const peak = data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeGreaterThan(0.7); // also fails on NaN
    expect(peak).toBeLessThanOrEqual(1);
    // Two rounds, to include the pause across the loop.
    let quiet = 0;
    let longest = 0;
    for (let i = 0; i < data.length * 2; i++) {
      quiet = Math.abs(data[i % data.length]) < 0.01 ? quiet + 1 : 0;
      longest = Math.max(longest, quiet);
    }
    expect(longest / RATE).toBeLessThan(0.6);
  });

  it.each(ALARM_SOUNDS)('%s: the loop does not click', (sound) => {
    const data = TONES[sound].render();
    let step = 0;
    for (let i = 1; i < data.length; i++) step = Math.max(step, Math.abs(data[i] - data[i - 1]));
    expect(Math.abs(data[0] - data[data.length - 1])).toBeLessThanOrEqual(step);
  });

  it('starts quietly, except the beep', () => {
    expect(ALARM_SOUNDS.filter((s) => TONES[s].rise === 0)).toEqual(['beep']);
  });

  it('falls back to the gentle default for a missing or unknown choice', () => {
    expect(toAlarmSound('beep')).toBe('beep');
    for (const bad of [undefined, null, 3, 'siren', 'toString']) expect(toAlarmSound(bad)).toBe('bells');
  });

  it('keeps the volume in range, never silent', () => {
    expect([20, 55, 100].map(toAlarmVolume)).toEqual([20, 55, 100]);
    expect([0, -5, 900].map(toAlarmVolume)).toEqual([20, 20, 100]);
    for (const bad of [undefined, null, '50', NaN, Infinity]) expect(toAlarmVolume(bad)).toBe(70);
  });
});
