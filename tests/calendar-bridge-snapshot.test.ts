import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createApi } from '../server/app';
import { CalendarStore } from '../server/calendar-store';
import { CalendarEventKit } from '../server/calendar-eventkit';
import type { BoardService } from '../server/service';

// #330: generic fixtures only. Titles are synthetic; the real bridge app is never opened.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'calendar-snapshot-'));
  const store = new CalendarStore(new DatabaseSync(':memory:'), () => new Date('2026-11-17T16:00:00Z'));
  const eventKit = new CalendarEventKit(store, { home: root, dataDir: root, demo: false, port: 47831, config: { sessionRoots: [] } }, async () => {}, async () => null);
  const app = createApi({ calendar: { eventKit }, runtime: { demo: false } } as unknown as BoardService);
  const token = store.meta('bridge-token')!;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Host: '127.0.0.1:47831' };
  const envelope = () => { const { calendarIds: _ids, blockWords: _idsw, ...rest } = eventKit.request(); return rest; };
  const post = (body: unknown) => app.request('http://127.0.0.1:47831/calendar-bridge/snapshot', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  /** Discover the calendars, then select them, as the owner does in the Board. */
  const select = (calendars: { id: string }[]) => {
    eventKit.accept({ ...envelope(), state: 'connected', calendars: calendars.map(c => ({ title: 'Calendar', account: null, color: '#123456', ...c })), events: [] });
    const settings = store.settings();
    store.updateSettings({ expectedVersion: settings.version, calendars: calendars.map(c => ({ id: `eventkit:${c.id}`, enabled: true, agentAccess: 'busy' as const })) });
  };
  return { store, eventKit, app, post, envelope, select, close: () => rmSync(root, { recursive: true, force: true }) };
}
const calendar = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: 'Calendar', account: 'Account', color: '#336699', ...extra });
const timed = (i: number, extra: Record<string, unknown> = {}) => {
  const start = Date.parse('2026-11-16T08:00:00Z') + i * 15 * 60_000;
  return { eventIdentifier: `event-${i}`, calendarId: 'work', externalIdentifier: `external-${i}`, occurrenceStart: null, title: `Event ${i}`,
    start: new Date(start).toISOString(), end: new Date(start + 30 * 60_000).toISOString(), allDay: false, modifiedAt: null, cancelled: false, ...extra };
};
const allDay = (id: string, start: string, end: string | null, extra: Record<string, unknown> = {}) => ({ eventIdentifier: id, calendarId: 'work', externalIdentifier: null,
  occurrenceStart: null, title: 'All day', start, end, allDay: true, modifiedAt: null, cancelled: false, occurrenceDate: start, ...extra });

test('#330: a one-day all-day event whose end equals its start is refused with field paths, never values', async () => {
  const f = fixture();
  try {
    f.select([calendar('work')]);
    const response = await f.post({ ...f.envelope(), state: 'connected', calendars: [calendar('work')],
      events: [timed(0), allDay('holiday', '2026-11-20', '2026-11-20', { title: 'Synthetic secret title' })] });
    assert.equal(response.status, 400);
    const text = await response.text();
    assert.ok(!text.includes('Synthetic secret title') && !text.includes('2026-11-20'), 'the error body quotes no value');
    const body = JSON.parse(text);
    assert.equal(body.code, 'EVENTKIT_SNAPSHOT_INVALID');
    assert.deepEqual(body.issues, [{ path: 'events.1', code: 'custom' }]);
    assert.deepEqual(f.eventKit.events(), [], 'the refused snapshot is not stored');
  } finally { f.close(); }
});

test('#330: all-day events with an exclusive end day (one day, several days, open end) connect', async () => {
  const f = fixture();
  try {
    f.select([calendar('work')]);
    const response = await f.post({ ...f.envelope(), state: 'connected', calendars: [calendar('work')],
      events: [allDay('one', '2026-11-20', '2026-11-21'), allDay('three', '2026-11-18', '2026-11-21'), allDay('open', '2026-11-22', null)] });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(f.eventKit.connection().state, 'connected');
    assert.deepEqual(f.eventKit.events().map(e => [e.start, e.end, e.allDay]), [['2026-11-20', '2026-11-21', true], ['2026-11-18', '2026-11-21', true], ['2026-11-22', null, true]]);
  } finally { f.close(); }
});

test('#330: many events, recurring occurrences, long titles and odd calendars fit the schema and the body limit', async () => {
  const f = fixture();
  try {
    const odd = [calendar('work'), calendar('empty-title', { title: '' }), calendar('no-account', { account: null }), calendar('long', { title: 'e\u0301'.repeat(500), account: '𝄞'.repeat(1000) })];
    f.select(odd);
    // A recurring event: one identifier, distinct occurrence starts.
    const recurring = Array.from({ length: 300 }, (_, i) => timed(i, { eventIdentifier: 'weekly', occurrenceStart: timed(i).start }));
    const many = Array.from({ length: 9000 }, (_, i) => timed(1000 + i, { calendarId: i % 2 ? 'no-account' : 'empty-title' }));
    const long = Array.from({ length: 200 }, (_, i) => timed(20_000 + i, { title: '👍🏽'.repeat(500), calendarId: 'long' }));
    const events = [...recurring, ...many, ...long, allDay('day', '2026-11-20', '2026-11-21'), timed(30_000, { end: null }), timed(30_001, { cancelled: true })];
    const body = JSON.stringify({ ...f.envelope(), state: 'connected', calendars: odd, events });
    assert.ok(body.length < 8 * 1024 * 1024, 'the fixture is under the 8 MB limit');
    const response = await f.post(body);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(f.eventKit.events().length, events.length);
  } finally { f.close(); }
});

test('#330: a title over 1000 code points is refused by path, and an oversized body has its own code', async () => {
  const f = fixture();
  try {
    f.select([calendar('work')]);
    const tooLong = await f.post({ ...f.envelope(), state: 'connected', calendars: [calendar('work')], events: [timed(0, { title: '👍🏽'.repeat(501) })] });
    assert.equal(tooLong.status, 400);
    assert.deepEqual((await tooLong.json()).issues, [{ path: 'events.0.title', code: 'too_big' }]);
    const huge = await f.post({ ...f.envelope(), state: 'connected', calendars: [calendar('work')], events: [], padding: 'x'.repeat(8 * 1024 * 1024) });
    assert.equal(huge.status, 413);
    assert.equal((await huge.json()).code, 'EVENTKIT_SNAPSHOT_TOO_LARGE');
  } finally { f.close(); }
});

test('#446: event notes up to 2000 code points connect; longer notes are refused by path, never by value', async () => {
  const f = fixture();
  try {
    f.select([calendar('work')]);
    const ok = await f.post({ ...f.envelope(), state: 'connected', calendars: [calendar('work')], events: [timed(0, { title: 'NETWORK · Synthetic block', notes: '👍🏽'.repeat(1000) }), timed(1)] });
    assert.equal(ok.status, 200, await ok.clone().text());
    assert.deepEqual(f.eventKit.events().map(event => event.detail?.length ?? 0), ['👍🏽'.repeat(1000).length, 0]);
    const tooLong = await f.post({ ...f.envelope(), state: 'connected', calendars: [calendar('work')], events: [timed(0, { title: 'NETWORK · Synthetic block', notes: 'Synthetic note '.repeat(200) })] });
    assert.equal(tooLong.status, 400);
    const body = await tooLong.text();
    assert.deepEqual(JSON.parse(body).issues, [{ path: 'events.0.notes', code: 'too_big' }]);
    assert.ok(!body.includes('Synthetic note'));
  } finally { f.close(); }
});
