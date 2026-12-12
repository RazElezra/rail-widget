import { describe, expect, it } from 'vitest';
import type { Prefs } from '../src/shared';
import { createPrefsStore } from '../src/main/prefs';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function memoryStore() {
  let saved: Prefs = { favorites: [], lang: 'en', mini: false };
  return createPrefsStore(
    async () => structuredClone(saved),
    async (p) => { saved = structuredClone(p); },
  );
}

describe('preference transactions', () => {
  it('preserves simultaneous changes to different fields', async () => {
    const store = memoryStore();
    const [mini, lang] = await Promise.all([
      store.update((p) => ({ ...p, mini: true })),
      store.update((p) => ({ ...p, lang: 'he' })),
    ]);
    expect(mini).toEqual({ favorites: [], lang: 'en', mini: true });
    expect(lang).toEqual({ favorites: [], lang: 'he', mini: true });
    expect(await store.read()).toEqual(lang);
  });

  it('applies concurrent favorite toggles to the latest list', async () => {
    const store = memoryStore();
    const route = { from: '17016', to: '17038' };
    const toggle = (p: Prefs): Prefs => ({
      ...p,
      favorites: p.favorites.length ? [] : [route],
    });
    const [added, removed] = await Promise.all([store.update(toggle), store.update(toggle)]);
    expect(added.favorites).toEqual([route]);
    expect(removed.favorites).toEqual([]);
    expect((await store.read()).favorites).toEqual([]);
  });

  it('queues reads and later mutations behind an in-progress write', async () => {
    const started = deferred();
    const release = deferred();
    let saved: Prefs = { favorites: [] };
    let reads = 0;
    let writes = 0;
    const store = createPrefsStore(
      async () => {
        reads++;
        return structuredClone(saved);
      },
      async (p) => {
        writes++;
        if (writes === 1) {
          started.resolve();
          await release.promise;
        }
        saved = structuredClone(p);
      },
    );
    const first = store.update((p) => ({ ...p, mini: true }));
    await started.promise;
    let readFinished = false;
    const between = store.read().then((p) => { readFinished = true; return p; });
    const second = store.update((p) => ({ ...p, lang: 'he' }));
    await Promise.resolve();
    expect(readFinished).toBe(false);
    expect(reads).toBe(1);
    expect(writes).toBe(1);
    release.resolve();
    const [, snapshot] = await Promise.all([first, between, second]);
    expect(snapshot).toEqual({ favorites: [], mini: true });
    expect(await store.read()).toEqual({ favorites: [], mini: true, lang: 'he' });
    expect(writes).toBe(2);
  });

  it('reports a failed write but continues processing already queued updates', async () => {
    const failure = new Error('write failed');
    let saved: Prefs = { favorites: [] };
    let writes = 0;
    const store = createPrefsStore(
      async () => structuredClone(saved),
      async (p) => {
        if (++writes === 1) throw failure;
        saved = structuredClone(p);
      },
    );
    const failed = store.update((p) => ({ ...p, mini: true }));
    const recovered = store.update((p) => ({ ...p, lang: 'he' }));
    await expect(failed).rejects.toBe(failure);
    expect(await recovered).toEqual({ favorites: [], lang: 'he' });
    expect(await store.read()).toEqual({ favorites: [], lang: 'he' });
  });

  it('recovers after a failed read or mutation', async () => {
    const failure = new Error('read failed');
    let reads = 0;
    let writes = 0;
    const store = createPrefsStore(
      async () => {
        if (++reads === 1) throw failure;
        return { favorites: [] };
      },
      async () => { writes++; },
    );
    await expect(store.read()).rejects.toBe(failure);
    const mutationError = new Error('mutation failed');
    await expect(store.update(() => { throw mutationError; })).rejects.toBe(mutationError);
    expect(writes).toBe(0);
    expect(await store.update((p) => ({ ...p, mini: true }))).toEqual({ favorites: [], mini: true });
    expect(writes).toBe(1);
  });
});
