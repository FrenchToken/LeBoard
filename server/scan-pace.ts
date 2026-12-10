/** A background scan takes at most a fifth of the time: pages that poll never keep the server scanning. */
export const SCAN_FLOOR_MS = 10_000;
export const scanGap = (lastDurationMs: number) => Math.max(SCAN_FLOOR_MS, lastDurationMs * 5);
/** A page waits this long for a fresh check. Usually the check ends first, and the page is exact. Under load it answers from what is known. */
export const PAGE_WAIT_MS = 300;
export const brieflyWait = (work: Promise<unknown>) => Promise.race([work.catch(() => undefined), new Promise(done => setTimeout(done, PAGE_WAIT_MS))]).then(() => undefined);
