import type { WidgetState } from './shared';

const MIN = 60_000;

/** Old successful checks are normal during idle polling; only failed requests justify a warning. */
export function pollWarningMinutes({ checkedAt, pollFailedSince }: Pick<WidgetState, 'checkedAt' | 'pollFailedSince'>, now: number): number | null {
  if (pollFailedSince == null) return null;
  const elapsed = now - (checkedAt ?? pollFailedSince);
  return elapsed > 3 * MIN ? Math.max(0, Math.round(elapsed / MIN)) : null;
}
