import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { PersonalEventInput } from '../shared/personal-agents';
import { calendarHash } from './calendar-validation';

/**
 * #343: the Coach plans work blocks in his calendar, but its heartbeat is every 6 h, so a missed block was seen hours late.
 * When a block whose title starts with a track word ends, the Board wakes the Coach once with `block-ended`.
 * The Coach decides done or missed and sends any reminder. The Board only reports the end.
 */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
/** `config.json`, `personal.calendarBlockWake`. The track words are private: they live only in the local config. */
export const BlockWakeConfigSchema = z.object({
  enabled: z.boolean().optional(),
  trackWords: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  days: z.array(z.enum(WEEKDAYS)).max(7).optional(),
  from: clock.optional(), to: clock.optional(),
}).strict();
export type BlockWakeConfig = z.infer<typeof BlockWakeConfigSchema>;
/** The generic default shipped with the repository. Each owner sets his own words in the local config. */
export const BLOCK_WAKE_DEFAULTS = { enabled: true, trackWords: ['LEARN', 'PROJECT', 'NETWORK', 'ADMIN'], days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '20:30' } as const;
/** An end older than this is never signalled (the Board was off, or the bridge was late). */
export const BLOCK_END_LOOKBACK_MS = 15 * 60_000;
/** Ends within this interval of the first one go in the same wake. */
export const BLOCK_BATCH_MS = 10 * 60_000;

export interface BlockEvent { eventId: string; occurrence: string; title: string; start: string; end: string | null; allDay: boolean; cancelled: boolean; calendar: string }
export interface EndedBlock { title: string; start: string; end: string; calendar: string }

/** Upper case, no accents: "Café" and "CAFE" are the same word. */
export const foldWord = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
/** True when the title starts with a track word followed by a space, "·" or ":". */
export function startsWithTrackWord(title: string, words: readonly string[]): boolean {
  const folded = foldWord(title.trimStart());
  return words.some(word => { const w = foldWord(word.trim()); return w.length > 0 && folded.startsWith(w) && /^[\s·:]/u.test(folded.slice(w.length)); });
}

function localParts(at: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at));
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  return { day: get('weekday').toLowerCase().slice(0, 3), time: `${get('hour')}:${get('minute')}` };
}
/** The end falls on a configured day, between `from` and `to` (both included), in the Board's time zone. */
export function insideWindow(at: number, config: { days: readonly string[]; from: string; to: string }, timeZone: string): boolean {
  const { day, time } = localParts(at, timeZone);
  return config.days.includes(day) && time >= config.from && time <= config.to;
}

export interface BlockWakeDeps {
  db: DatabaseSync;
  config: () => BlockWakeConfig | undefined;
  timeZone: () => string;
  events: () => BlockEvent[];
  /** The existing personal-agent wake path. Idempotent on (source, key). */
  enqueue: (event: PersonalEventInput) => unknown;
}

export class CalendarBlockWake {
  constructor(private deps: BlockWakeDeps) {
    deps.db.exec('CREATE TABLE IF NOT EXISTS calendar_block_signals(event_id TEXT NOT NULL,occurrence TEXT NOT NULL,wake_key TEXT NOT NULL,signalled_at TEXT NOT NULL,PRIMARY KEY(event_id,occurrence))');
  }
  private settings() {
    const raw = this.deps.config() ?? {};
    return { enabled: raw.enabled ?? BLOCK_WAKE_DEFAULTS.enabled, trackWords: raw.trackWords ?? BLOCK_WAKE_DEFAULTS.trackWords,
      days: raw.days ?? BLOCK_WAKE_DEFAULTS.days, from: raw.from ?? BLOCK_WAKE_DEFAULTS.from, to: raw.to ?? BLOCK_WAKE_DEFAULTS.to };
  }
  private signalled(event: BlockEvent) {
    return Boolean(this.deps.db.prepare('SELECT 1 FROM calendar_block_signals WHERE event_id=? AND occurrence=?').get(event.eventId, event.occurrence));
  }
  /**
   * One check. Candidates are timed track blocks whose end is inside the window. The first unsent end of the last 15 min opens
   * a batch; every candidate end within 10 min of it joins. The batch is sent when its last end has passed, so blocks that end
   * close together give one wake. Returns the blocks sent, or [] when nothing is due.
   */
  check(now: number): EndedBlock[] {
    const config = this.settings();
    if (!config.enabled || !config.trackWords.length) return [];
    const zone = this.deps.timeZone();
    const candidates = this.deps.events().flatMap(event => {
      const end = event.end ? Date.parse(event.end) : NaN;
      if (event.allDay || event.cancelled || !Number.isFinite(end)) return [];
      if (!startsWithTrackWord(event.title, config.trackWords) || !insideWindow(end, config, zone)) return [];
      return [{ event, end }];
    }).sort((a, b) => a.end - b.end);
    const first = candidates.find(c => c.end <= now && now - c.end <= BLOCK_END_LOOKBACK_MS && !this.signalled(c.event));
    if (!first) return [];
    const batch = candidates.filter(c => c.end >= first.end && c.end - first.end <= BLOCK_BATCH_MS && !this.signalled(c.event));
    // A block of the batch still running: wait for it, so one wake lists them all.
    if (batch.some(c => c.end > now)) return [];
    const blocks: EndedBlock[] = batch.map(({ event }) => ({ title: event.title, start: event.start, end: event.end!, calendar: event.calendar }));
    const key = `block-ended:${calendarHash(batch.map(c => [c.event.eventId, c.event.occurrence]))}`;
    try { this.deps.enqueue({ type: 'block-ended', source: 'calendar-blocks', key, payload: { blocks } }); }
    catch (error) {
      // The same batch was already queued before a crash, with an older title: it is sent.
      if ((error as { code?: string }).code !== 'PERSONAL_EVENT_CONFLICT') throw error;
    }
    const at = new Date(now).toISOString(), insert = this.deps.db.prepare('INSERT OR IGNORE INTO calendar_block_signals VALUES(?,?,?,?)');
    this.deps.db.exec('BEGIN IMMEDIATE');
    try { for (const { event } of batch) insert.run(event.eventId, event.occurrence, key, at); this.deps.db.exec('COMMIT'); }
    catch (error) { this.deps.db.exec('ROLLBACK'); throw error; }
    return blocks;
  }
}
