import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CalendarService } from '../server/calendar';
import { overlaps, parisTime } from '../server/calendar-validation';
import { resolveCalendarLink, type NativeCalendarEvent } from '../server/calendar-eventkit';
import { demoLearning } from '../server/personal';
import type { CalendarItemDraft } from '../shared/calendar';
import type { TodayAction } from '../shared/personal';

const report: CalendarItemDraft = { title: 'Finish the report', start: '2026-10-26', end: null, allDay: true, due: '2026-10-28', type: 'pro', link: null };
const reminder = { at: '2026-10-26T09:00:00+01:00' };
const range = { from: '2026-10-25T23:00:00Z', to: '2026-10-26T23:00:00Z' };
const human = () => ({ conversationId: randomUUID(), turnId: randomUUID(), messageId: randomUUID(), human: true, active: true });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'board-calendar-'));
  let at = new Date('2026-10-25T21:00:00Z'), db = new DatabaseSync(join(root, 'test.sqlite'));
  const data = { ...demoLearning(), today: [], trial: null }, notifications: string[] = [];
  const sources = { learning: async () => data, routines: async () => [], setTodayAction: async () => { throw Error('not used'); } };
  const runtime = { home: root, dataDir: root, config: { sessionRoots: [] }, port: 47831, demo: false };
  const create = () => new CalendarService(runtime, db, sources, async title => { notifications.push(title); }, () => at);
  let service = create();
  return { root, runtime, sources, notifications, get service() { return service; }, get db() { return db; }, setAt: (value: string) => { at = new Date(value); },
    restart() { service.stop(); db.close(); db = new DatabaseSync(join(root, 'test.sqlite')); service = create(); return service; },
    async close() { service.stop(); db.close(); await rm(root, { recursive: true, force: true }); } };
}
function native(overrides: Partial<NativeCalendarEvent> = {}): NativeCalendarEvent {
  return { eventIdentifier: 'native-event', calendarId: 'private-calendar', externalIdentifier: 'external', occurrenceStart: null,
    title: 'Private appointment title', start: '2026-10-26T09:00:00+01:00', end: '2026-10-26T10:00:00+01:00', allDay: false, modifiedAt: null, cancelled: false, ...overrides };
}
function push(service: CalendarService, events: NativeCalendarEvent[]) {
  const { calendarIds: _, blockWords: _w, ...request } = service.eventKit.request();
  return service.eventKit.accept({ ...request, state: 'connected', calendars: [...new Set(events.map(e => e.calendarId))].map(id => ({ id, title: 'Private calendar name', account: 'Private account', color: '#012345' })), events });
}
function select(service: CalendarService, id = 'eventkit:private-calendar', access: 'busy' | 'titles' = 'busy') {
  return service.settings({ expectedVersion: service.store.settings().version, calendars: [{ id, enabled: true, agentAccess: access }] });
}

test('22h human report command resumes automatically as one planned untimed item with an independent 9h reminder and Wednesday deadline', async () => {
  const f = await fixture();
  try {
    const turn = human(), requestId = randomUUID();
    const result = f.service.authorize({ requestId, action: { kind: 'create', item: report, reminders: [reminder] } }, turn);
    assert.equal(result.status, 'authorized'); assert.equal(f.service.store.items().length, 0);
    const auto = { ...turn, turnId: randomUUID(), human: false };
    f.service.execute({ commandId: requestId }, auto);
    const before = f.service.store.items()[0];
    assert.equal(before.state, 'planned'); assert.equal(before.start, '2026-10-26'); assert.equal(before.allDay, true);
    assert.equal(before.end, null); assert.equal(before.due, '2026-10-28'); assert.equal(before.reminders[0].state, 'pending');
    assert.equal(before.reminders[0].at, '2026-10-26T08:00:00.000Z'); assert.equal(before.provenance.messageId, turn.messageId);
    f.restart(); const replay = f.service.execute({ commandId: requestId }, auto);
    assert.equal(replay.replayed, true); assert.equal(f.service.store.items().length, 1); assert.equal(f.service.store.reminders().length, 1);
    assert.throws(() => f.service.execute({ commandId: requestId }, { ...auto, conversationId: randomUUID() }), /CALENDAR_COMMAND_NOT_FOUND/);
    assert.throws(() => f.service.execute({ commandId: requestId, item: { ...report, due: '2026-10-30' } }, auto));
    assert.throws(() => f.service.authorize({ requestId, action: { kind: 'create', item: { ...report, due: '2026-10-30' }, reminders: [] } }, turn), /CALENDAR_COMMAND_CONFLICT/);
  } finally { await f.close(); }
});

test('reusing the human message for DevDay or a new deadline produces only an inactive proposal', async () => {
  const f = await fixture();
  try {
    const turn = human(), commandId = randomUUID();
    f.service.authorize({ requestId: commandId, action: { kind: 'create', item: report, reminders: [reminder] } }, turn);
    f.service.execute({ commandId }, turn);
    const auto = { ...turn, human: false, turnId: randomUUID() };
    const proposal = { requestId: randomUUID(), item: { ...report, title: 'DevDay', start: '2026-10-28T14:00:00+01:00', allDay: false, type: 'inperson' }, reminders: [reminder], provenance: { messageId: turn.messageId, label: 'Suggestion' } };
    f.service.suggest(proposal, auto);
    f.setAt('2026-10-25T21:01:00Z'); assert.equal(f.service.suggest(proposal, auto).replayed, true);
    const extra = f.service.authorize({ requestId: randomUUID(), action: { kind: 'create', item: { ...report, due: '2026-10-30' }, reminders: [reminder] } }, auto);
    assert.equal(extra.status, 'proposed');
    const rows = f.service.store.items();
    assert.deepEqual(rows.map(r => r.state), ['planned', 'proposed', 'proposed']);
    assert.equal(rows[0].due, '2026-10-28');
    assert.ok(rows.slice(1).every(r => r.reminders[0].state === 'inactive'));
    const accept = f.service.update(rows[1].id, { requestId: randomUUID(), expectedRevision: rows[1].revision, changes: { state: 'planned' } });
    assert.equal((await accept).item.reminders[0].state, 'inactive', 'Accepting an item does not request a reminder');
  } finally { await f.close(); }
});

test('human updates are revision-checked, idempotent and cancel unfinished reminders on completion', async () => {
  const f = await fixture();
  try {
    const input = { requestId: randomUUID(), item: report, reminders: [reminder] }, first = f.service.create(input);
    assert.equal(f.service.create(input).replayed, true);
    const update = { requestId: randomUUID(), expectedRevision: first.item.revision, changes: { start: '2026-10-27' } };
    const moved = await f.service.update(first.item.id, update);
    assert.equal(moved.item.revision, '2'); assert.equal((await f.service.update(first.item.id, update)).replayed, true);
    await assert.rejects(f.service.update(first.item.id, { ...update, requestId: randomUUID() }), /CALENDAR_REVISION_CONFLICT/);
    await assert.rejects(f.service.update(first.item.id, { requestId: randomUUID(), expectedRevision: moved.item.revision, changes: { end: '2026-10-26' } }), /CALENDAR_INVALID_INTERVAL/);
    const done = await f.service.update(first.item.id, { requestId: randomUUID(), expectedRevision: moved.item.revision, changes: { state: 'done' } });
    assert.equal(done.item.reminders[0].state, 'cancelled');
    await assert.rejects(f.service.update('trial:slot', { requestId: randomUUID(), expectedRevision: '1', changes: { state: 'done' } }), /CALENDAR_SOURCE_READ_ONLY/);
  } finally { await f.close(); }
});

test('personal privacy covers old command receipts and blocks coordinator edits, including previously authorized commands', async () => {
  const f = await fixture();
  try {
    const turn = human(), commandId = randomUUID();
    f.service.authorize({ requestId: commandId, action: { kind: 'create', item: { ...report, title: 'PRIVATE_TITLE' }, reminders: [] } }, turn);
    const firstReceipt = f.service.execute({ commandId }, turn), original = f.service.store.items()[0];
    assert.equal(original.createdBy, 'owner'); assert.equal(firstReceipt.item?.title, 'PRIVATE_TITLE');
    const pendingId = randomUUID();
    f.service.authorize({ requestId: pendingId, action: { kind: 'update', itemId: original.id, expectedRevision: original.revision, changes: { type: 'pro' } } }, turn);
    const personal = await f.service.update(original.id, { requestId: randomUUID(), expectedRevision: original.revision, changes: { type: 'perso' } });
    f.restart();
    const authorizedReplay = f.service.authorize({ requestId: commandId, action: { kind: 'create', item: { ...report, title: 'PRIVATE_TITLE' }, reminders: [] } }, turn);
    assert.equal(authorizedReplay.status, 'authorized');
    assert.doesNotMatch(JSON.stringify(authorizedReplay), /PRIVATE_TITLE/);
    for (const access of ['titles', 'busy'] as const) {
      select(f.service, 'board', access);
      const replay = f.service.execute({ commandId }, turn);
      assert.equal(replay.replayed, true); assert.equal(replay.item?.title, 'Occupé'); assert.equal(replay.expectedRevision, null);
      assert.doesNotMatch(JSON.stringify(replay), /PRIVATE_TITLE|owner|perso/);
      assert.equal((await f.service.agentList(range)).boardRevisions.length, 0);
    }
    assert.throws(() => f.service.execute({ commandId: pendingId }, turn), /CALENDAR_PERSONAL_READ_ONLY/);
    assert.throws(() => f.service.authorize({ requestId: randomUUID(), action: { kind: 'update', itemId: original.id,
      expectedRevision: personal.item.revision, changes: { type: null } } }, turn), /CALENDAR_PERSONAL_READ_ONLY/);
    assert.equal(f.service.store.item(original.id).type, 'perso'); assert.equal(f.service.store.item(original.id).createdBy, 'owner');
  } finally { await f.close(); }
});

test('legacy items keep their IDs, revisions and unknown creator; new suggestions retain their creator after human acceptance', async () => {
  const f = await fixture();
  try {
    const request = { requestId: randomUUID(), item: report, reminders: [] }, original = f.service.create(request).item;
    const { createdBy: _, ...legacy } = original;
    f.service.store.save(legacy);
    const settings = f.service.store.settings(); f.restart();
    assert.deepEqual(f.service.store.item(original.id), legacy); assert.deepEqual(f.service.store.settings(), settings);
    const updated = await f.service.update(original.id, { requestId: randomUUID(), expectedRevision: '1', changes: { type: 'perso' } });
    assert.equal(updated.item.id, original.id); assert.equal(updated.item.revision, '2'); assert.equal(updated.item.createdBy, undefined);
    f.service.suggest({ requestId: randomUUID(), item: report, reminders: [], provenance: { messageId: null, label: 'Suggestion' } }, human());
    const proposal = f.service.store.items().find(e => e.state === 'proposed')!;
    assert.equal(proposal.createdBy, 'coordinator');
    const accepted = await f.service.update(proposal.id, { requestId: randomUUID(), expectedRevision: proposal.revision, changes: { state: 'planned' } });
    assert.equal(accepted.item.createdBy, 'coordinator');
    f.restart(); assert.equal(f.service.store.item(proposal.id).createdBy, 'coordinator');
  } finally { await f.close(); }
});

test('three agent reminders per Paris day, while human-requested reminders remain uncapped', async () => {
  const f = await fixture();
  try {
    const times = [0, 1, 2, 3].map(n => ({ at: `2026-10-26T09:00:0${n}+01:00` }));
    f.service.suggest({ requestId: randomUUID(), item: report, reminders: times, provenance: { messageId: null, label: 'Verified new fact' } }, human());
    const item = f.service.store.items()[0];
    await f.service.update(item.id, { requestId: randomUUID(), expectedRevision: item.revision, changes: { state: 'planned' }, reminders: times });
    f.service.create({ requestId: randomUUID(), item: { ...report, title: 'Human reminder' }, reminders: [reminder] });
    f.service.start(); f.setAt('2026-10-26T07:59:59Z'); await f.service.tick();
    f.setAt('2026-10-26T08:00:04Z'); await f.service.tick(); await f.service.tick();
    assert.equal(f.notifications.length, 4); assert.equal(f.notifications.filter(t => t === 'Human reminder').length, 1);
    const active = f.service.store.reminders().filter(r => r.state !== 'cancelled');
    assert.equal(active.filter(r => r.state === 'limited').length, 1); assert.equal(active.filter(r => r.state === 'delivered').length, 4);
    f.restart(); f.service.start(); await f.service.tick(); assert.equal(f.notifications.length, 4);
  } finally { await f.close(); }
});

test('a reminder missed during shutdown or sleep stays visible and is never re-emitted', async () => {
  const f = await fixture();
  try {
    f.service.create({ requestId: randomUUID(), item: report, reminders: [reminder] });
    f.setAt('2026-10-26T08:00:01Z'); f.restart(); f.service.start(); await f.service.tick();
    const snapshot = await f.service.snapshot(range);
    assert.equal(snapshot.now[0].state, 'missed'); assert.equal(f.notifications.length, 0);
    f.restart(); f.service.start(); await f.service.tick(); assert.equal(f.notifications.length, 0);
  } finally { await f.close(); }
});

test('failed notification claims survive a crash without claiming delivery or retrying', async () => {
  const f = await fixture();
  try {
    f.service.create({ requestId: randomUUID(), item: report, reminders: [reminder] });
    f.setAt('2026-10-26T08:00:00Z');
    assert.equal(f.service.store.claimReminders(new Date('2026-10-26T08:00:00Z')).length, 1);
    f.restart(); f.service.start(); await f.service.tick();
    assert.equal(f.service.store.reminders()[0].state, 'failed'); assert.equal(f.service.store.reminders()[0].deliveredAt, null);
    assert.equal(f.notifications.length, 0);
  } finally { await f.close(); }
});

test('fake EventKit is opt-in and busy agent projections contain no private strings or external identifiers', async () => {
  const f = await fixture();
  try {
    const { calendarIds: _, blockWords: _w, ...request } = f.service.eventKit.request();
    f.service.eventKit.accept({ ...request, state: 'connected', calendars: [{ id: 'private-calendar', title: 'Private calendar name', account: 'Private account', color: '#012345' }], events: [] });
    const calendar = f.service.store.settings().calendars.find(c => c.source === 'eventkit')!;
    assert.equal(calendar.enabled, false); assert.equal(calendar.agentAccess, 'busy');
    assert.throws(() => push(f.service, [native()]), /EVENTKIT_UNSELECTED_CALENDAR/);
    select(f.service); push(f.service, [native()]);
    const user = await f.service.snapshot(range), agent = await f.service.agentSnapshot(range);
    assert.equal(user.events[0].createdBy, undefined, 'Calendar ownership does not identify the original event creator');
    assert.equal(user.events[0].title, 'Private appointment title'); assert.equal(agent.events[0].title, 'Occupé');
    assert.deepEqual(Object.keys(agent.events[0]).sort(), ['access', 'allDay', 'end', 'id', 'start', 'title']);
    for (const secret of ['Private', 'private-calendar', 'external', 'native-event']) assert.ok(!JSON.stringify(agent).includes(secret));
    const stable = agent.events[0].id; f.restart(); assert.equal((await f.service.agentSnapshot(range)).events[0].id, stable);
    select(f.service, calendar.id, 'titles'); assert.equal((await f.service.agentSnapshot(range)).events[0].title, 'Private appointment title');
    assert.ok(!JSON.stringify(await f.service.agentSnapshot(range)).includes('Private account'));
  } finally { await f.close(); }
});

test('settings conflicts and stale native responses cannot re-enable a deselected calendar', async () => {
  const f = await fixture();
  try {
    const { calendarIds: _, blockWords: _w, ...request } = f.service.eventKit.request();
    f.service.eventKit.accept({ ...request, state: 'connected', calendars: [{ id: 'private-calendar', title: 'Private calendar name', account: null, color: '#012345' }], events: [] });
    const settings = select(f.service); const { calendarIds: __, blockWords: __w, ...selected } = f.service.eventKit.request();
    push(f.service, [native()]);
    const current = f.service.store.settings();
    f.service.settings({ expectedVersion: current.version, calendars: [{ id: 'eventkit:private-calendar', enabled: false, agentAccess: 'busy' }] });
    assert.throws(() => f.service.settings({ expectedVersion: settings.version, calendars: [] }), /CALENDAR_SETTINGS_CONFLICT/);
    assert.throws(() => f.service.eventKit.accept({ ...selected, state: 'connected', calendars: [{ id: 'private-calendar', title: 'Private calendar name', account: null, color: '#012345' }], events: [native()] }), /CALENDAR_SETTINGS_CONFLICT/);
    assert.equal((await f.service.snapshot(range)).events.length, 0); assert.equal((await f.service.agentSnapshot(range)).events.length, 0);
  } finally { await f.close(); }
});

test('phone 9h to 10h change keeps one event across two syncs and a server restart; recurrence instances retain their occurrence key', async () => {
  const f = await fixture();
  try {
    const { calendarIds: _, blockWords: _w, ...request } = f.service.eventKit.request();
    f.service.eventKit.accept({ ...request, state: 'connected', calendars: [{ id: 'private-calendar', title: 'Private calendar name', account: 'Private account', color: '#012345' }], events: [] });
    select(f.service); push(f.service, [native()]); const id = (await f.service.snapshot(range)).events[0].id;
    const moved = native({ start: '2026-10-26T10:00:00+01:00', end: '2026-10-26T11:00:00+01:00' });
    push(f.service, [moved]); push(f.service, [moved]); f.restart();
    const rows = (await f.service.snapshot(range)).events;
    assert.equal(rows.length, 1); assert.equal(rows[0].id, id); assert.equal(rows[0].start, moved.start); assert.equal(rows[0].editableBy.length, 0);
    assert.equal(f.service.store.items().length, 0); assert.equal(f.service.store.reminders().length, 0);
    const original = native({ occurrenceStart: '2026-10-26T08:00:00Z' });
    push(f.service, [original]); const occurrenceId = (await f.service.snapshot(range)).events[0].id;
    push(f.service, [{ ...original, start: moved.start, end: moved.end }]);
    assert.equal((await f.service.snapshot(range)).events[0].id, occurrenceId);
  } finally { await f.close(); }
});

test('ambiguous external identifiers never attach an arbitrary copy and a calendar move removes agent edit rights', () => {
  const link = { eventIdentifier: 'lost-id', externalIdentifier: 'shared', calendarId: 'master', occurrenceStart: '2026-10-26T08:00:00Z', state: 'linked' as const };
  const a = native({ eventIdentifier: 'copy-a', calendarId: 'master', externalIdentifier: 'shared' });
  const b = native({ eventIdentifier: 'copy-b', calendarId: 'other', externalIdentifier: 'shared' });
  assert.equal(resolveCalendarLink(link, [a, b], 'master').state, 'needs-review');
  assert.equal(resolveCalendarLink(link, [a], 'master').event?.eventIdentifier, 'copy-a');
  const moved = resolveCalendarLink({ ...link, eventIdentifier: 'copy-b' }, [b], 'master');
  assert.equal(moved.state, 'linked'); assert.equal(moved.agentEditable, false);
  assert.equal(resolveCalendarLink(link, [], 'master').state, 'missing');
});

test('date-only intervals use Paris midnight, validate durations and handle clock changes', () => {
  assert.equal(parisTime('2026-10-26', '09:00'), '2026-10-26T08:00:00.000Z');
  assert.equal(parisTime('2026-03-29', '02:30'), null);
  assert.equal(parisTime('2026-10-25', '02:30'), '2026-10-25T00:30:00.000Z');
  assert.equal(overlaps({ start: '2026-10-26', end: null, allDay: true }, '2026-10-25T23:00:00Z', '2026-10-26T00:00:00Z'), true);
  assert.equal(overlaps({ start: '2026-10-26', end: null, allDay: true }, '2026-10-26T23:00:00Z', '2026-10-27T00:00:00Z'), false);
});

test('a Coach request fingerprint is reserved before invoking the external writer', async () => {
  const f = await fixture();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pendingRequestId = randomUUID(); let writes = 0;
  f.sources.setTodayAction = async () => { writes++; await gate; throw Error('synthetic interrupted writer'); };
  try {
    const first = f.service.update('coach:one', { requestId: pendingRequestId, expectedRevision: 'original', changes: { state: 'done' } });
    const failed = assert.rejects(first, /synthetic interrupted writer/);
    await assert.rejects(f.service.update('coach:two', { requestId: pendingRequestId, expectedRevision: 'original', changes: { state: 'planned' } }), /CALENDAR_REQUEST_CONFLICT/);
    assert.throws(() => f.service.create({ requestId: pendingRequestId, item: report, reminders: [] }), /CALENDAR_REQUEST_CONFLICT/);
    assert.equal(writes, 1); release(); await failed;
    f.restart();
    await assert.rejects(f.service.update('coach:two', { requestId: pendingRequestId, expectedRevision: 'original', changes: { state: 'done' } }), /CALENDAR_REQUEST_CONFLICT/);
  } finally { release(); await f.close(); }
});

test('the coordinator can revise a visible board item using the filtered list revision', async () => {
  const f = await fixture();
  try {
    f.service.create({ requestId: randomUUID(), item: report, reminders: [] });
    const view = await f.service.agentList(range), target = view.boardRevisions[0], turn = human(), requestId = randomUUID();
    assert.equal(target.id, view.events[0].id);
    f.service.authorize({ requestId, action: { kind: 'update', itemId: target.id, expectedRevision: target.revision, changes: { due: '2026-10-29' } } }, turn);
    f.service.execute({ commandId: requestId }, { ...turn, human: false });
    assert.equal(f.service.store.items()[0].due, '2026-10-29');
    assert.equal(f.service.store.items().length, 1);
  } finally { await f.close(); }
});

test('mixed timestamp offsets sort by the actual event time', async () => {
  const f = await fixture();
  try {
    f.service.create({ requestId: randomUUID(), item: { ...report, title: 'Later', start: '2026-10-26T08:00:00Z', allDay: false }, reminders: [] });
    f.service.create({ requestId: randomUUID(), item: { ...report, title: 'Earlier', start: '2026-10-26T08:30:00+01:00', allDay: false }, reminders: [] });
    assert.deepEqual((await f.service.snapshot(range)).events.map(e => e.title), ['Earlier', 'Later']);
  } finally { await f.close(); }
});

test('routine visibility defaults off only for new settings and preserves an existing choice across restarts', async () => {
  const f = await fixture();
  try {
    const initial = f.service.store.settings();
    assert.equal(initial.calendars.find(c => c.id === 'routine')?.enabled, false);
    const chosen = f.service.settings({ expectedVersion: initial.version, calendars: [{ id: 'routine', enabled: true, agentAccess: 'titles' }] });
    f.restart();
    assert.deepEqual(f.service.store.settings(), chosen);
    assert.equal(f.service.store.settings().calendars.find(c => c.id === 'routine')?.enabled, true);
  } finally { await f.close(); }
});

test('generated routine occurrences identify the system as their creator', async () => {
  const f = await fixture();
  try {
    const service = new CalendarService(f.runtime, f.db, { ...f.sources,
      routines: async () => [{ id: 'synthetic', title: 'Synthetic routine', activeSince: '2026-10-01T00:00:00Z', rules: ['FREQ=DAILY;BYHOUR=8;BYMINUTE=0'] }] }, async () => {});
    select(service, 'routine', 'titles');
    const events = (await service.snapshot(range)).events.filter(e => e.source === 'routine');
    assert.equal(events.length, 1); assert.equal(events[0].createdBy, 'system');
  } finally { await f.close(); }
});

test('calendar notices occur once per source and cause, retaining different causes and sources', async () => {
  const f = await fixture();
  try {
    const data = await f.sources.learning(), source = data.sources[0];
    data.sources = [
      { ...source, id: 'answers', label: 'Trial declarations', warning: 'INVALID_JSONL' },
      { ...source, id: 'results', label: 'Trial check results', warning: 'INVALID_JSONL' },
      { ...source, id: 'deliveries', label: 'Trial reminders', warning: 'SOURCE_MISSING' },
      { ...source, id: 'coach', label: 'Coach dated actions', warning: 'INVALID_JSONL' },
    ];
    const snapshot = await f.service.snapshot(range);
    assert.deepEqual(snapshot.notices, [
      { source: 'trial', code: 'INVALID_JSONL' },
      { source: 'trial', code: 'SOURCE_MISSING' },
      { source: 'coach', code: 'INVALID_JSONL' },
    ]);
  } finally { await f.close(); }
});

test('a timed Coach action sits in the grid at its hour with its detail; an untimed one stays all day', async () => {
  const f = await fixture();
  try {
    const base = { detail: 'Invented context.', due: null, state: 'open' as const, link: "https://zephyr/x", source: 'Invented source', sourceId: 'coach-src', revision: 'a'.repeat(64) };
    ((await f.sources.learning()).today as TodayAction[]).push(
      { ...base, id: 'timed', title: 'Timed', date: '2026-10-26', start: '2026-10-26T10:00:00+01:00', end: '2026-10-26T10:15:00+01:00' },
      { ...base, id: 'open-ended', title: 'No end', date: '2026-10-26', start: '2026-10-26T14:00:00+01:00', end: null },
      { ...base, id: 'whole-day', title: 'Whole day', date: '2026-10-26' });
    const events = (await f.service.snapshot(range)).events.filter(event => event.source === 'coach');
    const by = (id: string) => events.find(event => event.id === `coach:${id}`)!;
    assert.equal(by('timed').allDay, false); assert.equal(by('timed').start, '2026-10-26T10:00:00+01:00'); assert.equal(by('timed').end, '2026-10-26T10:15:00+01:00');
    assert.equal(by('open-ended').allDay, false); assert.equal(Date.parse(by('open-ended').end!) - Date.parse(by('open-ended').start), 30 * 60_000);
    assert.equal(by('whole-day').allDay, true); assert.equal(by('whole-day').start, '2026-10-26'); assert.equal(by('whole-day').end, null);
    assert.equal(by('timed').detail, 'Invented context.'); assert.equal(by('timed').link, "https://zephyr/x"); assert.equal(by('timed').createdBy, 'coach');
    assert.equal(by('timed').provenance.label, 'Invented source');
  } finally { await f.close(); }
});

test('a Coach action with its end before its start stays visible all day, with a notice naming it; the rest of the file is kept', async () => {
  const f = await fixture();
  try {
    const base = { detail: null, due: null, state: 'open' as const, link: null, source: 'Invented source', sourceId: 'coach-src', revision: 'b'.repeat(64) };
    ((await f.sources.learning()).today as TodayAction[]).push(
      { ...base, id: 'valid', title: 'Valid', date: '2026-10-26', start: '2026-10-26T10:00:00+01:00', end: '2026-10-26T10:30:00+01:00' },
      { ...base, id: 'backwards', title: 'Backwards', date: '2026-10-26', start: null, end: null, timeIgnored: 'END_BEFORE_START' });
    const snapshot = await f.service.snapshot(range);
    const coach = snapshot.events.filter(event => event.source === 'coach');
    assert.deepEqual(coach.map(event => [event.id, event.allDay]).sort(), [['coach:backwards', true], ['coach:valid', false]]);
    assert.deepEqual(snapshot.notices.filter(notice => notice.code === 'COACH_TIME_IGNORED'), [{ source: 'coach', code: 'COACH_TIME_IGNORED', itemId: 'backwards' }]);
  } finally { await f.close(); }
});

test('Today reads the calendar without starting a GitHub sync or writing its cache', async () => {
  const f = await fixture();
  try {
    let syncs = 0;
    f.service.github.sync = async () => { syncs++; throw Error('A read must not sync'); };
    const before = f.db.prepare('SELECT total_changes() n').get()!.n;
    await f.service.snapshot(range, { refresh: false });
    assert.equal(syncs, 0);
    assert.equal(f.db.prepare('SELECT total_changes() n').get()!.n, before);
  } finally { await f.close(); }
});

test('#446: only a Coach block keeps its notes; any other event keeps its Board link at most, and nothing reaches an agent or the block signal', async () => {
  const f = await fixture();
  try {
    const { calendarIds: _, blockWords, ...request } = f.service.eventKit.request();
    assert.deepEqual(blockWords, ['LEARN', 'PROJECT', 'NETWORK', 'ADMIN'], 'the bridge learns the #343 track words');
    f.service.eventKit.accept({ ...request, state: 'connected', calendars: [{ id: 'private-calendar', title: 'Private calendar name', account: null, color: '#012345' }], events: [] });
    select(f.service, 'eventkit:private-calendar', 'titles');
    const notes = 'Private step one\nOÙ : /projects/demo-project';
    const hour = (h: number) => ({ start: `2026-10-26T${String(h).padStart(2, "0")}:00:00+01:00`, end: `2026-10-26T${String(h).padStart(2, "0")}:30:00+01:00` });
    push(f.service, [
      native({ title: 'NETWORK · Synthetic block', notes, ...hour(9) }),
      native({ eventIdentifier: 'no-notes', title: 'LEARN · Synthetic block', ...hour(10) }),
      // Another event: a bridge that sends its notes anyway has them dropped; only a well-formed Board link is kept.
      native({ eventIdentifier: 'meeting', title: 'Private meeting', notes: 'Private meeting notes\nOÙ : /inbox/demo', boardLink: '/inbox/demo', ...hour(11) }),
      native({ eventIdentifier: 'outside', title: 'Private outside', boardLink: 'https://example.com/x', ...hour(12) }),
      native({ eventIdentifier: 'ticket', title: 'Private ticket', boardLink: 'demo-owner/demo-repo#12', ...hour(13) }),
      // Round 3: a backslash path leaves the Board in a browser (`/\x` reads as `//x`): dropped.
      native({ eventIdentifier: 'escape', title: 'Private escape', boardLink: '/\\evil.com', ...hour(14) }),
    ]);
    const user = await f.service.snapshot(range);
    assert.deepEqual(user.events.map(event => [event.title, event.detail ?? null, event.link]), [
      ['NETWORK · Synthetic block', notes, null], ['LEARN · Synthetic block', null, null], ['Private meeting', null, '/inbox/demo'],
      ['Private outside', null, null], ['Private ticket', null, 'demo-owner/demo-repo#12'], ['Private escape', null, null]]);
    const raw = await f.service.snapshot(range).then(JSON.stringify);
    assert.ok(!raw.includes('Private meeting notes'), 'a non-Board event\'s other notes never reach /api/calendar');
    assert.ok(!f.service.store.meta('eventkit-snapshot')!.includes('Private meeting notes'), 'nor the stored snapshot');
    const agent = JSON.stringify(await f.service.agentSnapshot(range));
    for (const secret of ['Private step one', 'OÙ', 'demo-project', '/inbox/demo', 'demo-repo']) assert.ok(!agent.includes(secret), `the agent view has no "${secret}"`);
    select(f.service, 'eventkit:private-calendar', 'busy');
    assert.ok(!JSON.stringify(await f.service.agentSnapshot(range)).includes('Private step one'));
    assert.ok(!JSON.stringify(f.service.eventKit.blockEvents()).includes('Private step one'), 'the block-ended signal carries no notes');
  } finally { await f.close(); }
});

test('#446 round 3: only the exact UPPER CASE track word then « · » is a Coach block; look-alike titles send no notes', async () => {
  const f = await fixture();
  try {
    const { calendarIds: _, blockWords: _w, ...request } = f.service.eventKit.request();
    f.service.eventKit.accept({ ...request, state: 'connected', calendars: [{ id: 'private-calendar', title: 'Private calendar name', account: null, color: '#012345' }], events: [] });
    select(f.service, 'eventkit:private-calendar', 'titles');
    const titles = ['NETWORK · Écrire à deux contacts', 'Project review – cabinet', 'Admin: RDV banque', 'network drinks', 'Learn French'];
    push(f.service, titles.map((title, i) => native({ eventIdentifier: `e${i}`, title, notes: `Synthetic note ${i}`,
      start: `2026-10-26T1${i}:00:00+01:00`, end: `2026-10-26T1${i}:30:00+01:00` })));
    const user = await f.service.snapshot(range);
    assert.deepEqual(user.events.map(event => [event.title, event.detail ?? null]), titles.map((title, i) => [title, i === 0 ? 'Synthetic note 0' : null]));
  } finally { await f.close(); }
});
