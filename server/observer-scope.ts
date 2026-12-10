import { AsyncLocalStorage } from 'node:async_hooks';

/*
 * #441: an observer's read (`?observer=1` or its cookie) runs inside this scope. Code that a GET reaches and that would
 * write (a card closed as `source-resolved`, a cache refreshed from a source) asks `readingAsObserver()` and skips the
 * write: an observer looks, it never changes the Board, not even a write the owner's next read would make.
 */
const scope = new AsyncLocalStorage<true>();

export const asObserver = <T>(run: () => T): T => scope.run(true, run);
export const readingAsObserver = (): boolean => scope.getStore() === true;
