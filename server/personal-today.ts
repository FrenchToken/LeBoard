import { boardTimezone } from '../shared/board-settings';
import { join } from 'node:path';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { CoachSnapshot, PersonalSource, TodayAction, TrialSlot, TrialSnapshot } from '../shared/personal';

export const COACH_LAUNCH_LABEL = 'org.laregie.coach';

export interface PersonalFile { source: PersonalSource; text: string }
type ReadFile = (path: string, label: string, root?: string, limit?: number) => Promise<PersonalFile>;
type NextSchedule = (rule: string, at: Date, zone: string) => string | null;
const validDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const day = z.string().refine(validDay);
const stamp = z.string().datetime({ offset: true });
const short = z.string().min(1).max(1000);
const event = z.object({ date: day, slot: z.number().int().positive(), at: stamp });
const declaration = event.extend({ answer: z.string().regex(/^(start|no|done|(?:[01]?\d|2[0-3]):[0-5]\d)$/) });
const result = event.extend({ check_exit: z.number().int(), check_last_line: z.string().max(16000) });
const slotSchema = z.object({ n: z.number().int().positive(), title: short, dir: z.string().optional(), file: z.string().optional(), check: z.string().optional(), to_prepare: z.boolean().optional() });
const trialSchema = z.object({ start_hour: z.number().int().min(0).max(23).default(19), slots: z.record(day, slotSchema) });
const latest = <T extends { at: string }>(rows: T[]) => rows.reduce<T | null>((last, row) => !last || Date.parse(row.at) >= Date.parse(last.at) ? row : last, null);
const emptyAllowed = (file: PersonalFile) => file.source.available || file.source.warning === 'SOURCE_MISSING';
function jsonl<T>(file: PersonalFile, schema: z.ZodType<T>): T[] {
  if (!file.source.available) return [];
  const rows: T[] = [];
  for (const line of file.text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(schema.parse(JSON.parse(line))); }
    catch { file.source.warning = 'INVALID_JSONL'; }
  }
  return rows;
}

export function projectTrial(config: PersonalFile, answers: PersonalFile, results: PersonalFile, deliveries: PersonalFile, now: Date): TrialSnapshot | null {
  if (!config.source.available) return null;
  let parsed: z.infer<typeof trialSchema>;
  try { parsed = trialSchema.parse(JSON.parse(config.text)); }
  catch { config.source.warning = 'INVALID_TRIAL'; return null; }
  const replies = jsonl(answers, declaration), checks = jsonl(results, result), reminders = jsonl(deliveries, event);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone() }).format(now);
  const unknown = !emptyAllowed(answers) || !emptyAllowed(results) || answers.source.warning === 'INVALID_JSONL' || results.source.warning === 'INVALID_JSONL';
  const slots: TrialSlot[] = Object.entries(parsed.slots).sort(([a], [b]) => a.localeCompare(b)).map(([date, slot]) => {
    const forSlot = <T extends { date: string; slot: number }>(rows: T[]) => rows.filter(row => row.date === date && row.slot === slot.n);
    const reply = latest(forSlot(replies)), declared = latest(forSlot(replies).filter(row => row.answer !== 'done')), check = latest(forSlot(checks));
    let state: TrialSlot['state'] = date < today ? 'no-attempt-recorded' : slot.to_prepare ? 'to-prepare' : 'prepared';
    if (reply) state = reply.answer === 'start' ? 'started' : reply.answer === 'no' ? 'declined' : reply.answer === 'done' ? 'unknown' : 'postponed';
    if (check && (!reply || Date.parse(check.at) >= Date.parse(reply.at))) state = 'result-recorded';
    if (unknown) state = 'unknown';
    return {
      n: slot.n, date, title: slot.title, dir: slot.dir || null, file: slot.file || null, check: slot.check || null,
      reminders: forSlot(reminders).length,
      declared: declared ? { answer: declared.answer === 'start' ? 'start' : declared.answer === 'no' ? 'no' : 'postpone', at: declared.at, to: declared.answer.includes(':') ? declared.answer : null } : null,
      result: check ? { at: check.at, exit: check.check_exit, lastLine: check.check_last_line } : null, state,
    };
  });
  // A check, even a failed check, records activity. It does not establish personal authorship or mastery.
  return { sourceId: config.source.id, startHour: parsed.start_hour, required: 3, requiredPython: 1, total: slots.length, attempts: slots.filter(slot => slot.result).length, slots };
}

/** Only daily Hour/Minute definitions are supported; do not invent times for other launchd rules. */
export function launchDailySchedule(xml: string): string[] {
  const raw = xml.match(/<key>StartCalendarInterval<\/key>\s*(<array>[\s\S]*?<\/array>|<dict>[\s\S]*?<\/dict>)/)?.[1];
  if (!raw) return [];
  const schedules: string[] = [];
  for (const match of raw.matchAll(/<dict>([\s\S]*?)<\/dict>/g)) {
    const body = match[1], keys = [...body.matchAll(/<key>([^<]+)<\/key>/g)].map(row => row[1]);
    if (keys.some(key => !['Hour', 'Minute'].includes(key))) return [];
    const hour = body.match(/<key>Hour<\/key>\s*<integer>(\d+)<\/integer>/)?.[1];
    const minute = body.match(/<key>Minute<\/key>\s*<integer>(\d+)<\/integer>/)?.[1];
    // An absent Hour/Minute is a wildcard in launchd, not midnight or zero minutes.
    if (hour === undefined || minute === undefined || +hour > 23 || +minute > 59) return [];
    schedules.push(`${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`);
  }
  return [...new Set(schedules)].sort();
}
export function nextDailySchedule(schedule: string[], now: Date, next: NextSchedule): string | null {
  return schedule.map(time => next(`FREQ=DAILY;BYHOUR=${Number(time.slice(0, 2))};BYMINUTE=${Number(time.slice(3))}`, now, boardTimezone()))
    .filter((at): at is string => at !== null).sort()[0] ?? null;
}
export function coachLastRun(log: string): CoachSnapshot['lastRun'] {
  let last: CoachSnapshot['lastRun'] = null;
  for (const line of log.split('\n')) {
    const match = line.match(/^at=(\S+)\s+mode=(\S+)\s+exit=(-?\d+)(?:\s|$)/);
    if (!match || !stamp.safeParse(match[1]).success || !Number.isSafeInteger(Number(match[3]))) continue;
    const session = line.match(/(?:^|\s)session=([a-f0-9-]{36})(?:\s|$)/i)?.[1] ?? null;
    last = { at: match[1], mode: match[2], exit: Number(match[3]), session };
  }
  return last;
}
const safeLink = (value: string) => {
  if (/^\/(?!\/)/.test(value)) return !/[\\\r\n]/.test(value);
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; }
  catch { return false; }
};
export const todaySchema = z.object({
  v: z.literal(1), updatedAt: stamp,
  items: z.array(z.object({
    id: z.string().min(1).max(160), title: short, detail: z.string().max(8000).nullable(), date: day,
    // A link that is not http(s) or a Board path (a `file://` draft, a `javascript:` URL) is judged per item (linkOf).
    due: stamp.nullable(), state: z.enum(['open', 'done', 'dropped']), link: z.string().max(2000).nullable(), source: short,
    // Optional time slot. Without `start` the action stays a whole-day item. A bad slot is judged per item (timeSlot).
    start: stamp.nullable().optional(), end: stamp.nullable().optional(),
  })).max(100),
});
/**
 * One action's time slot. An end before its start, or an end without a start, never hides the action or the rest
 * of the file: its times are dropped (it shows all day) and `timeIgnored` says why, so the calendar can name it.
 */
export function timeSlot(start: string | null | undefined, end: string | null | undefined): Pick<TodayAction, 'start' | 'end' | 'timeIgnored'> {
  if (!start) return end ? { start: null, end: null, timeIgnored: 'END_WITHOUT_START' } : { start: null, end: null };
  if (end && Date.parse(end) < Date.parse(start)) return { start: null, end: null, timeIgnored: 'END_BEFORE_START' };
  return { start, end: end ?? null };
}
/**
 * One action's link. A link the page must not open (`file://`, `javascript:`, credentials in the URL) never hides the
 * action or the rest of the file (3/11: one `file://` draft link emptied the whole plan): the link is dropped and
 * `linkIgnored` says why.
 */
export function linkOf(link: string | null): Pick<TodayAction, 'link' | 'linkIgnored'> {
  return link === null || safeLink(link) ? { link } : { link: null, linkIgnored: 'UNSAFE_LINK' };
}
export function projectToday(file: PersonalFile): TodayAction[] {
  if (!file.source.available) return [];
  try {
    const parsed = todaySchema.parse(JSON.parse(file.text));
    if (new Set(parsed.items.map(item => item.id)).size !== parsed.items.length) throw Error('DUPLICATE_ID');
    const revision = createHash('sha256').update(file.text).digest('hex');
    return parsed.items.map(item => ({ ...item, ...timeSlot(item.start, item.end), ...linkOf(item.link), sourceId: file.source.id, revision }));
  } catch { file.source.warning = 'INVALID_TODAY'; return []; }
}
export async function readToday(read: ReadFile, root: string, home: string, now: Date, next: NextSchedule, trial: PersonalFile) {
  const launchRoot = join(home, 'Library', 'LaunchAgents'), logs = join(home, 'Library', 'Logs');
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone() }).format(now);
  const [answers, results, deliveries, plist, log, journal, todayFile] = await Promise.all([
    read(join(root, 'trial', 'answers.jsonl'), 'Trial declarations', root),
    read(join(root, 'trial', 'results.jsonl'), 'Trial check results', root),
    read(join(root, 'trial', 'deliveries.jsonl'), 'Trial reminders', root),
    read(join(launchRoot, COACH_LAUNCH_LABEL + '.plist'), 'Coach schedule', launchRoot),
    read(join(logs, 'coach.log'), 'Coach run receipts', logs),
    read(join(root, 'coach', 'journal', `${date}.md`), 'Coach daily journal', root),
    read(join(root, 'coach', 'today.json'), 'Coach dated actions', root),
  ]);
  const schedule = launchDailySchedule(plist.text);
  const coach: CoachSnapshot = {
    schedule, nextAt: /<key>Disabled<\/key>\s*<true/.test(plist.text) ? null : nextDailySchedule(schedule, now, next), lastRun: coachLastRun(log.text),
    journal: journal.source.available ? { date, sourceId: journal.source.id } : null,
    sourceIds: [plist, log, journal].map(record => record.source.id),
  };
  return { trial: projectTrial(trial, answers, results, deliveries, now), coach, today: projectToday(todayFile) };
}
