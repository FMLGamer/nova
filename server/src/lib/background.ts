import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Work nobody is waiting on (scheduled jobs, refreshing a cached copy that is still being shown) runs "in the
 * background", so rate-limited upstreams like AniList can serve whatever someone is looking at first.
 */
const store = new AsyncLocalStorage<boolean>();

export const inBackground = <T>(fn: () => T): T => store.run(true, fn);
export const isBackground = (): boolean => store.getStore() === true;
