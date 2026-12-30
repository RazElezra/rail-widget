import type { Prefs } from '../shared';

/** Serialize complete preference transactions, including reads during a direct file write. */
export function createPrefsStore(read: () => Promise<Prefs>, write: (prefs: Prefs) => Promise<void>) {
  let pending: Promise<void> = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    // Report errors to the caller without leaving the queue rejected.
    pending = result.then(() => {}, () => {});
    return result;
  }

  return {
    read: () => enqueue(read),
    update: (change: (current: Prefs) => Prefs) => enqueue(async () => {
      const next = change(await read());
      await write(next);
      return next;
    }),
  };
}
