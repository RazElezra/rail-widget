import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { nextPollDelay, type Trip } from '@rail/core';
import { pollWarningMinutes } from '../src/poll-health';
import { Widget } from '../src/widget/Widget';
import { DICTS, LangContext, type Lang } from '../src/widget/i18n';

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 12, 10);
const trip: Trip = {
  id: 'future-trip',
  legs: [{
    trainNumber: 'T',
    stops: [
      { stationId: 'a', name: 'Origin', arrival: null, departure: NOW + 60 * MIN },
      { stationId: 'b', name: 'Destination', arrival: NOW + 90 * MIN, departure: null },
    ],
  }],
};

describe('pollWarningMinutes', () => {
  it('does not warn between successful five-minute idle polls', () => {
    expect(nextPollDelay(trip, NOW)).toBe(5 * MIN);
    for (const minutes of [0, 3, 4, 5]) {
      expect(pollWarningMinutes({ checkedAt: NOW }, NOW + minutes * MIN)).toBeNull();
    }
  });

  it('does not warn when polling intentionally stops after arrival', () => {
    expect(nextPollDelay(trip, NOW + 111 * MIN)).toBeNull();
    expect(pollWarningMinutes({ checkedAt: NOW + 111 * MIN }, NOW + 180 * MIN)).toBeNull();
  });

  it('keeps the three-minute grace period after the last success', () => {
    const health = { checkedAt: NOW, pollFailedSince: NOW + MIN };
    expect(pollWarningMinutes(health, NOW + 3 * MIN)).toBeNull();
    expect(pollWarningMinutes(health, NOW + 3 * MIN + 1)).toBe(3);
    expect(pollWarningMinutes(health, NOW + 5 * MIN)).toBe(5);
  });

  it('does not warn about one failure after a long quiet time (idle polling, sleep)', () => {
    const health = { checkedAt: NOW - 20 * MIN, pollFailedSince: NOW };
    expect(pollWarningMinutes(health, NOW)).toBeNull();
    expect(pollWarningMinutes(health, NOW + 2 * MIN)).toBeNull();
    expect(pollWarningMinutes(health, NOW + 2 * MIN + 1)).toBe(22);
  });

  it('uses the first failure when no request has ever succeeded', () => {
    const health = { checkedAt: null, pollFailedSince: NOW };
    expect(pollWarningMinutes(health, NOW + 3 * MIN)).toBeNull();
    expect(pollWarningMinutes(health, NOW + 4 * MIN)).toBe(4);
  });

  it('clears warnings on recovery even if the previous check is old', () => {
    expect(pollWarningMinutes({ checkedAt: NOW, pollFailedSince: null }, NOW + 60 * MIN)).toBeNull();
  });

  it('treats epoch zero as a real failure timestamp', () => {
    expect(pollWarningMinutes({ pollFailedSince: 0 }, 4 * MIN)).toBe(4);
  });

  it('does not warn before a failure timestamp', () => {
    expect(pollWarningMinutes({ pollFailedSince: NOW }, NOW - MIN)).toBeNull();
  });
});

function renderWarning(checkedAt: number | null, pollFailedSince: number | null | undefined, lang: Lang = 'en', now = NOW, fetchedAt = NOW - 40 * MIN, arrivalSeen = false) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(LangContext.Provider, { value: lang },
    createElement(Widget, {
      trip, now, checkedAt, pollFailedSince,
      realtime: { delays: {}, fetchedAt, arrivalSeen },
      onHide: noop, onChange: noop, onEnd: noop, onQuit: noop, onMinimize: noop,
      theme: 'classic', onTheme: noop, dark: true, onDark: noop, alarmMinutes: 0, onAlarm: noop,
      alarmSound: 'bells', onAlarmSound: noop, alarmVolume: 70, onAlarmVolume: noop, onTestAlarm: noop,
    }),
  ));
}

describe('rendered update warning', () => {
  it('does not label healthy idle polling or stale GPS as a connection failure', () => {
    const html = renderWarning(NOW - 4 * MIN, undefined);
    expect(html).not.toContain('class="warn"');
    expect(html).toContain('No recent position');
    expect(renderWarning(NOW - 4 * MIN, undefined, 'he')).toContain('אין מיקום עדכני');
  });

  it.each<Lang>(['en', 'he'])('shows update failures in %s without claiming the internet is disconnected', (lang) => {
    const html = renderWarning(NOW - 5 * MIN, NOW - 4 * MIN, lang);
    expect(html).toContain('class="warn"');
    expect(html).toContain(DICTS[lang].offline(5));
    expect(html).toContain(DICTS[lang].offlineTitle);
    expect(html).not.toContain('No connection');
  });

  it('supports first-request failures without a previous successful check', () => {
    expect(renderWarning(null, NOW - 4 * MIN)).toContain(DICTS.en.offline(4));
  });

  it('removes the warning on recovery while leaving GPS freshness unchanged', () => {
    const html = renderWarning(NOW, null);
    expect(html).not.toContain('class="warn"');
    expect(html).toContain('No recent position');
  });
});

describe('the expected arrival time has passed', () => {
  const at = NOW + 91 * MIN;
  it.each<Lang>(['en', 'he'])('does not say "arrived" in %s when the position is old', (lang) => {
    const html = renderWarning(at, null, lang, at, at - 14 * MIN);
    expect(html).not.toContain(DICTS[lang].arrivedAt('Destination'));
    expect(html).toContain(DICTS[lang].dueAt('Destination'));
    expect(html).toContain(DICTS[lang].checkSign);
  });

  it('does not say it when the live data still shows the train on its way', () => {
    expect(renderWarning(at, null, 'en', at, at)).not.toContain(DICTS.en.arrivedAt('Destination'));
  });

  it('says it once the train was seen there', () => {
    const html = renderWarning(at, null, 'en', at, at, true);
    expect(html).toContain(DICTS.en.arrivedAt('Destination'));
    expect(html).not.toContain(DICTS.en.checkSign);
  });
});
