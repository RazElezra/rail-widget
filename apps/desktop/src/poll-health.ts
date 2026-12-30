import type { WidgetState } from './shared';

const MIN = 60_000;

/**
 * Old successful checks are normal during idle polling; only failed requests justify a warning, and only
 * when they go on: one failure, or the network coming back after sleep, is not worth a warning.
 */
export function pollWarningMinutes({ checkedAt, pollFailedSince }: Pick<WidgetState, 'checkedAt' | 'pollFailedSince'>, now: number): number | null {
  if (pollFailedSince == null || now - pollFailedSince <= 2 * MIN) return null;
  const elapsed = now - (checkedAt ?? pollFailedSince);
  return elapsed > 3 * MIN ? Math.max(0, Math.round(elapsed / MIN)) : null;
}
