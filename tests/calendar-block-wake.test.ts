import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BLOCK_WAKE_DEFAULTS, CalendarBlockWake, insideWindow, startsWithTrackWord, type BlockEvent, type BlockWakeConfig } from '../server/calendar-block-wake';
import { CalendarService } from '../server/calendar';
import { ConfigSchema } from '../server/config';
import { BoardStore } from '../server/store';
import { PersonalAgentError, PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { NEVER_FILTERED } from '../server/wake-filter';
import { setBoardSettings } from '../shared/board-settings';
import type { PersonalEventInput } from '../shared/personal-agents';

// #343: a fake clock and fake calendar events. Generic track words only; the owner's own words live in his local config.
const ZONE = 'Europe/Paris';
/** Tuesday 17 Nov 2026, Paris time (UTC+1). */
const paris = (time: string, day = '2026-11-17') => Date.parse(`${day}T${time}:00+01:00`);
const iso = (at: number) => new Date(at).toISOString();
const block = (title: string, start: string, end: string, extra: Partial<BlockEvent> = {}, day = '2026-11-17'): BlockEvent =>
  ({ eventId: `ev-${title}-${end}-${day}`, occurrence: iso(paris(start, day)), title, start: iso(paris(start, day)), end: iso(paris(end, day)), allDay: false, cancelled: false, calendar: 'Work', ...extra });

function fixture(events: BlockEvent[], config?: BlockWakeConfig, db = new DatabaseSync(':memory:')) {
  const wakes: PersonalEventInput[] = [];
  const wake = new CalendarBlockWake({ db, config: () => config, timeZone: () => ZONE, events: () => events, enqueue: event => { wakes.push(event); } });
  /** One check per minute from `from` to `to` (Paris time), as the calendar tick does. Returns the minute of each wake. */
  const run = (from: string, to: string, day = '2026-11-17') => {
    const at: string[] = [];
    for (let now = paris(from, day); now <= paris(to, day); now += 60_000) if (wake.check(now).length) at.push(new Date(now).toLocaleTimeString('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' }));
    return at;
  };
  return { db, wake, wakes, run };
}
const blocksOf = (event: PersonalEventInput) => (event.payload as { blocks: { title: string; start: string; end: string; calendar: string }[] }).blocks;

test('#343: a block ending at 16:30 gives exactly one wake by 16:35', () => {
  const f = fixture([block('LEARN · attention maths', '15:50', '16:30')]);
  const at = f.run('16:00', '17:30');
  assert.deepEqual(at, ['16:30'], 'one wake, at the first check after the end');
  assert.equal(f.wakes.length, 1);
  assert.equal(f.wakes[0].type, 'block-ended');
  assert.equal(f.wakes[0].source, 'calendar-blocks');
  assert.deepEqual(blocksOf(f.wakes[0]), [{ title: 'LEARN · attention maths', start: iso(paris('15:50')), end: iso(paris('16:30')), calendar: 'Work' }]);
});

test('#343: two blocks ending at 16:30 and 16:38 give one wake that lists both', () => {
  const f = fixture([block('PROJECT: board', '16:00', '16:30'), block('ADMIN · invoices', '16:30', '16:38')]);
  assert.deepEqual(f.run('16:00', '17:30'), ['16:38'], 'it waits for the second end, then sends one wake');
  assert.deepEqual(blocksOf(f.wakes[0]).map(b => b.title), ['PROJECT: board', 'ADMIN · invoices']);
});

test('#343: ends more than 10 minutes apart give two wakes', () => {
  const f = fixture([block('PROJECT · a', '16:00', '16:30'), block('PROJECT · b', '16:30', '16:45')]);
  assert.deepEqual(f.run('16:00', '17:30'), ['16:30', '16:45']);
});

test('#343: no repeat on the next sync, nor after a restart (durable record per occurrence)', () => {
  const events = [block('NETWORK · coffee', '16:00', '16:30')];
  const f = fixture(events);
  assert.deepEqual(f.run('16:25', '16:35'), ['16:30']);
  assert.deepEqual(f.run('16:35', '16:45'), [], 'the next checks send nothing');
  const restarted = fixture(events, undefined, f.db);
  assert.deepEqual(restarted.run('16:31', '16:45'), [], 'a new instance on the same database sends nothing');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM calendar_block_signals').get()!.n, 1);
});

test('#343: two occurrences of one recurring event are two records', () => {
  const f = fixture([block('LEARN · drill', '09:30', '10:00', { eventId: 'rec' }), block('LEARN · drill', '14:30', '15:00', { eventId: 'rec' })]);
  assert.deepEqual(f.run('09:00', '16:00'), ['10:00', '15:00']);
});

test('#343: outside the window, on a weekend, without a track word: no wake', () => {
  assert.deepEqual(fixture([block('LEARN · late', '20:00', '20:45')]).run('20:00', '21:30'), [], 'after 20:30');
  assert.deepEqual(fixture([block('LEARN · early', '08:00', '08:50')]).run('08:00', '09:30'), [], 'before 09:00');
  assert.deepEqual(fixture([block('LEARN · saturday', '16:00', '16:30', {}, '2026-11-21')]).run('16:00', '17:00', '2026-11-21'), [], 'Saturday');
  assert.deepEqual(fixture([block('Lunch with a friend', '12:00', '13:00')]).run('12:00', '13:30'), [], 'no track word');
  assert.deepEqual(fixture([block('LEARNING plan', '12:00', '13:00')]).run('12:00', '13:30'), [], 'a longer word is not the track word');
  assert.deepEqual(fixture([block('LEARN · edge', '20:00', '20:30')]).run('20:00', '21:00'), ['20:30'], 'the window end is included');
});

test('#343: an all-day, cancelled or open-ended event, or an end older than 15 minutes, gives no wake', () => {
  assert.deepEqual(fixture([block('LEARN · a', '16:00', '16:30', { allDay: true })]).run('16:00', '17:00'), []);
  assert.deepEqual(fixture([block('LEARN · a', '16:00', '16:30', { cancelled: true })]).run('16:00', '17:00'), []);
  assert.deepEqual(fixture([block('LEARN · a', '16:00', '16:30', { end: null })]).run('16:00', '17:00'), []);
  assert.deepEqual(fixture([block('LEARN · a', '16:00', '16:30')]).run('16:46', '17:30'), [], 'the Board was off at the end');
});

test('#343: track words ignore case and accents; the config sets words, days and hours', () => {
  assert.equal(startsWithTrackWord('café · call', ['CAFE']), true);
  assert.equal(startsWithTrackWord('  Learn: x', ['LEARN']), true);
  assert.equal(startsWithTrackWord('LEARN', ['LEARN']), false, 'the word alone has no separator');
  assert.equal(insideWindow(paris('16:30', '2026-11-21'), { days: ['sat'], from: '10:00', to: '17:00' }, ZONE), true);
  const f = fixture([block('Café · call', '16:00', '16:30', {}, '2026-11-21')], { trackWords: ['CAFE'], days: ['sat'], from: '10:00', to: '17:00' });
  assert.deepEqual(f.run('16:00', '17:00', '2026-11-21'), ['16:30']);
  assert.deepEqual(fixture([block('LEARN · a', '16:00', '16:30')], { enabled: false }).run('16:00', '17:00'), [], 'disabled');
  assert.deepEqual(BLOCK_WAKE_DEFAULTS.days, ['mon', 'tue', 'wed', 'thu', 'fri']);
  assert.ok(ConfigSchema.safeParse({ sessionRoots: [], personal: { calendarBlockWake: { trackWords: ['X'], days: ['mon'], from: '09:00', to: '20:30' } } }).success);
  assert.equal(ConfigSchema.safeParse({ sessionRoots: [], personal: { calendarBlockWake: { days: ['monday'] } } }).success, false);
});

test('#343: a failed enqueue records nothing, so the next check sends it', () => {
  const db = new DatabaseSync(':memory:'), events = [block('LEARN · a', '16:00', '16:30')];
  let fail = true; const sent: PersonalEventInput[] = [];
  const wake = new CalendarBlockWake({ db, config: () => undefined, timeZone: () => ZONE, events: () => events, enqueue: event => { if (fail) throw new PersonalAgentError('PERSONAL_ROLE_NOT_FOUND', 404); sent.push(event); } });
  assert.throws(() => wake.check(paris('16:30')));
  fail = false;
  assert.equal(wake.check(paris('16:31')).length, 1);
  assert.equal(sent.length, 1);
});

test('#343: the calendar tick reads the Mac calendar snapshot and queues one block-ended event for the Coach; a Desktop-held Coach waits', async () => {
  setBoardSettings({ owner: '', timezone: ZONE, projects: null });
  const root = mkdtempSync(join(tmpdir(), 'block-wake-'));
  let now = paris('16:29'), calls = 0, desktop = true;
  const store = new BoardStore(join(root, 'b.sqlite'));
  const roles = new PersonalAgentRuntime(store.db, [{ role: 'coach', directory: root, nativeId: randomUUID(), resume: true }],
    (async (input: { nativeId: string }) => { calls++; return { nativeId: input.nativeId, text: 'Done' }; }) as never,
    { enabled: true, autoPump: false, oneThread: true, now: () => now, assertUnowned: async () => { if (desktop) { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = 'desktop'; throw error; } } });
  const calendar = new CalendarService({ demo: false, dataDir: root, home: root, port: 47831, config: { sessionRoots: [] } }, store.db,
    { learning: async () => { throw Error('unused'); }, routines: async () => [], setTodayAction: async () => { throw Error('unused'); } }, async () => {}, () => new Date(now));
  try {
    calendar.setBlockWake(event => roles.enqueue('coach', event));
    calendar.store.setMeta('eventkit-snapshot', JSON.stringify({ state: 'connected', settingsVersion: 1, from: iso(paris('00:00')), to: iso(paris('23:59')),
      calendars: [{ id: 'cal-1', title: 'Work', account: null, color: '#336699' }],
      events: [{ eventIdentifier: 'native-1', calendarId: 'cal-1', externalIdentifier: null, occurrenceStart: null, title: 'PROJECT · board review',
        start: iso(paris('16:00')), end: iso(paris('16:30')), allDay: false, modifiedAt: null, cancelled: false }] }));
    const queued = () => store.db.prepare("SELECT state,payload FROM personal_agent_events WHERE type='block-ended'").all() as { state: string; payload: string }[];
    await calendar.tick();
    assert.equal(queued().length, 0, 'before the end');
    for (const minute of [1, 2, 3]) { now = paris('16:29') + minute * 60_000; await calendar.tick(); }
    assert.equal(queued().length, 1, 'one event, no repeat');
    assert.deepEqual(JSON.parse(queued()[0].payload).payload.blocks, [{ title: 'PROJECT · board review', start: iso(paris('16:00')), end: iso(paris('16:30')), calendar: 'Work' }]);
    assert.ok(NEVER_FILTERED.has('block-ended'), 'the triage never drops it');
    await roles.pump('coach');
    assert.equal(calls, 0, 'Desktop holds the Coach: the automatic wake waits, his chat stays open');
    assert.equal(queued()[0].state, 'queued');
    desktop = false; now += 10 * 60_000;
    await roles.pump('coach');
    assert.equal(calls, 1, 'the thread is free: one Coach turn');
  } finally { await roles.shutdown(); calendar.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
