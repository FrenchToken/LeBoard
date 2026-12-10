import { execFile } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

/** sleepMs is a measured total when exact sleep boundaries are unavailable. */
export interface SleepPeriod { start: number; end: number; sleepMs?: number }
export type SleepReader = () => Promise<readonly SleepPeriod[] | null>;
export interface SleepClock { wallMs: number; continuousMs: number; awakeMs: number; uncertaintyMs: number }
export type SleepTracker = SleepReader & { start(): void; stop(): Promise<void> };
const MINUTE = 60_000;
const RETAIN_MS = 35 * 86_400_000;
const MAX_PERIODS = 4096;
export const SLEEP_CLOCK_TIMEOUT_MS = 1000;

function validClock(value: unknown): value is SleepClock {
  const v = value as SleepClock | null;
  return !!v && [v.wallMs, v.continuousMs, v.awakeMs, v.uncertaintyMs].every(n => Number.isFinite(n) && n >= 0)
    && v.uncertaintyMs <= 100 && v.continuousMs + v.uncertaintyMs >= v.awakeMs;
}

/** Native clocks are system-wide. Node's hrtime uses the sleep-inclusive clock on current macOS runtimes. */
export function readSleepClock(): Promise<SleepClock> {
  return new Promise((resolve, reject) => {
    execFile('python3', ['-B', fileURLToPath(new URL('../scripts/sleep-clock.py', import.meta.url))],
      { timeout: SLEEP_CLOCK_TIMEOUT_MS, maxBuffer: 2048 }, (error, stdout) => {
        if (error) { reject(error); return; }
        try {
          const value: unknown = JSON.parse(stdout);
          if (!validClock(value)) throw Error('SLEEP_CLOCK_UNAVAILABLE');
          resolve(value);
        } catch (error) { reject(error); }
      });
  });
}

/** Unknown placement is conservative: count at least the sleep that must overlap the query. */
export function awakeWindow(start: number, end: number, periods: readonly SleepPeriod[] | null) {
  const wallMs = Math.max(0, end - start);
  let sleepMs = 0, cursor = start;
  for (const period of [...periods ?? []].sort((a, b) => a.start - b.start)) {
    if (!Number.isFinite(period.start) || !Number.isFinite(period.end)) continue;
    const span = period.end - period.start, total = period.sleepMs ?? span;
    if (span <= 0 || !Number.isFinite(total) || total < 0 || total > span) continue;
    const from = Math.max(cursor, period.start), to = Math.min(end, period.end);
    if (to > from) {
      sleepMs += Math.max(0, total - (span - (to - from)));
      cursor = to;
    }
  }
  return { wallMs, sleepMs, awakeMs: Math.max(0, wallMs - sleepMs) };
}

interface Checkpoint { schema: 1; clock: SleepClock; periods: SleepPeriod[] }
function checkpoint(raw: string): Checkpoint | null {
  try {
    const v = JSON.parse(raw) as Checkpoint;
    if (v.schema !== 1 || !validClock(v.clock) || !Array.isArray(v.periods) || v.periods.length > MAX_PERIODS) return null;
    let end = -Infinity;
    for (const p of v.periods) {
      if (![p.start, p.end, p.sleepMs].every(n => typeof n === 'number' && Number.isFinite(n))
        || p.start < end || p.end <= p.start || p.end > v.clock.wallMs || p.sleepMs! < 0 || p.sleepMs! > p.end - p.start) return null;
      end = p.end;
    }
    return v;
  } catch { return null; }
}

/** Persist one bounded checkpoint before returning evidence. No history scan or native job is started. */
export function createSleepReader(options: {
  db?: DatabaseSync; read?: () => Promise<SleepClock>; now?: () => number; platform?: string;
  every?: (callback: () => void, ms: number) => () => void;
} = {}): SleepTracker {
  const now = options.now ?? Date.now, supported = (options.platform ?? process.platform) === 'darwin';
  let state: Checkpoint | null = null, at: number | null = null, pending: Promise<readonly SleepPeriod[] | null> | null = null;
  let cancel: (() => void) | undefined, stopped = false;
  if (supported && options.db) {
    options.db.exec('CREATE TABLE IF NOT EXISTS workflow_sleep_clock(id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL)');
    const row = options.db.prepare('SELECT payload FROM workflow_sleep_clock WHERE id=1 AND length(payload)<=1000000').get() as { payload: string } | undefined;
    if (row) state = checkpoint(row.payload);
  }
  const evidence = () => state?.periods.length ? state.periods : null;
  const read = async () => {
    if (!supported || stopped) return null;
    if (pending) return pending;
    const current = now();
    if (at !== null && current >= at && current - at < MINUTE) return evidence();
    at = current;
    pending = (async () => {
      try {
        const clock = await (options.read ?? readSleepClock)();
        if (!validClock(clock)) return evidence();
        const old = state?.clock;
        let periods = state?.periods ?? [];
        if (old) {
          const wall = clock.wallMs - old.wallMs, continuous = clock.continuousMs - old.continuousMs, awake = clock.awakeMs - old.awakeMs;
          // A reboot or wall-clock adjustment invalidates the gap. Never classify it as sleep.
          if (wall < 0 || continuous < 0 || awake < 0 || Math.abs(wall - continuous) > 2000 || awake > continuous + clock.uncertaintyMs + old.uncertaintyMs) periods = [];
          else {
            const sleepMs = Math.min(wall, Math.max(0, continuous - awake - clock.uncertaintyMs - old.uncertaintyMs));
            if (sleepMs >= 1) periods = [...periods, { start: old.wallMs, end: clock.wallMs, sleepMs }];
          }
        }
        const next: Checkpoint = { schema: 1, clock, periods: periods.filter(p => p.end >= clock.wallMs - RETAIN_MS).slice(-MAX_PERIODS) };
        options.db?.prepare('INSERT INTO workflow_sleep_clock VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(JSON.stringify(next));
        state = next;
      } catch { /* Keep confirmed intervals. Unknown time still counts as awake. */ }
      return evidence();
    })().finally(() => { pending = null; });
    return pending;
  };
  return Object.assign(read, {
    start() {
      if (!supported || stopped || cancel) return;
      void read();
      const every = options.every ?? ((callback: () => void, ms: number) => {
        const timer = setInterval(callback, ms).unref(); return () => clearInterval(timer);
      });
      cancel = every(() => { void read(); }, MINUTE);
    },
    async stop() { stopped = true; cancel?.(); cancel = undefined; await pending; },
  });
}
