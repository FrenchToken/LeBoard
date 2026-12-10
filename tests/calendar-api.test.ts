import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { CalendarEventKit } from '../server/calendar-eventkit';
import { companionCommand } from '../server/companion-native';

const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local' };
const range = '?from=2026-10-25T23%3A00%3A00Z&to=2026-10-26T23%3A00%3A00Z';
const draft = { title: 'Report', start: '2026-10-26', end: null, allDay: true, due: '2026-10-28', type: 'pro', link: null };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'calendar-api-')), path = join(root, 'coach/today.json');
  await mkdir(join(root, 'coach')); await mkdir(join(root, 'trial'));
  const coach = { v: 1, updatedAt: '2026-10-25T00:00:00Z', privateExtension: 'keep this field', items: [{ id: 'report-action', title: 'Coach action', detail: null,
    date: '2026-10-26', due: null, state: 'open', source: 'Synthetic source', link: null }] };
  await writeFile(path, JSON.stringify(coach));
  await writeFile(join(root, 'trial/slots.json'), JSON.stringify({ start_hour: 19, slots: { '2026-10-26': { n: 1, title: 'Synthetic trial task' } } }));
  const runtime = { home: root, dataDir: root, config: { sessionRoots: [], personal: { learningRoot: root } }, demo: false, port: 47831 };
  let store = new BoardStore(join(root, 'board.sqlite')), service = new BoardService(runtime, store), app = createApi(service);
  return { root, path, coach, runtime, get store() { return store; }, get service() { return service; }, get app() { return app; },
    async restart() { await service.companion.shutdown(); await service.coordination.shutdown(); service.calendar.stop(); store.close(); store = new BoardStore(join(root, 'board.sqlite')); service = new BoardService(runtime, store); app = createApi(service); },
    async close() { service.calendar.stop(); await service.companion.shutdown(); await service.coordination.shutdown(); store.close(); await rm(root, { recursive: true, force: true }); } };
}
async function json(response: Response) { const data: any = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data; }
async function coordinator(f: Awaited<ReturnType<typeof fixture>>) {
  const input = { requestId: randomUUID(), provider: 'claude' as const, text: 'Remind me to finish the report tomorrow at 9, deadline Wednesday.', context: null };
  const initial = f.service.companionStore.create(input), connection = await f.service.coordination.prepare(initial.turn), nativeId = randomUUID();
  f.service.coordination.bind(connection.actorId, nativeId); f.service.companionStore.native(initial.turn.id, nativeId);
  f.service.companionStore.running(initial.turn.id);
  const config = JSON.parse(await readFile(connection.config, 'utf8'));
  return { ...initial, actorId: connection.actorId, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}`, 'X-Master-Board-Native-Id': nativeId } };
}

test('calendar routes enforce local mutation guards, validate dates and return the frozen HTTP contract', async () => {
  const f = await fixture();
  try {
    const create = { requestId: randomUUID(), item: draft, reminders: [] };
    for (const route of ['/api/calendar/items', '/api/calendar/settings', '/api/calendar/connect', '/api/calendar/items/board%3Aunknown', '/api/calendar/items/board%3Aunknown/match', '/api/calendar/providers/accounts', '/api/calendar/providers/connect', '/api/calendar/providers/remove', '/api/calendar/providers/refresh']) {
      assert.equal((await f.app.request(route, { method: 'POST', body: JSON.stringify(create) })).status, 403);
      assert.equal((await f.app.request(route, { method: 'POST', headers: { ...headers, Origin: 'https://example.test' }, body: '{}' })).status, 403);
      const { 'X-Master-Board-Action': _intent, ...withoutIntent } = headers;
      assert.equal((await f.app.request(route, { method: 'POST', headers: withoutIntent, body: '{}' })).status, 403);
    }
    assert.equal((await f.app.request('/api/calendar')).status, 400);
    assert.equal((await f.app.request('/api/calendar?from=2026-02-30&to=2026-03-02')).status, 400);
    const created = await json(await f.app.request('/api/calendar/items', { method: 'POST', headers, body: JSON.stringify(create) }));
    assert.equal(created.item.state, 'planned');
    const snapshot = await json(await f.app.request('/api/calendar' + range));
    assert.equal(snapshot.settings.schemaVersion, 1); assert.ok(Array.isArray(snapshot.now)); assert.equal(snapshot.eventKit.state, 'disconnected');
    assert.equal(snapshot.events.filter((e: any) => e.id === created.item.id).length, 1);
    const moved = await json(await f.app.request('/api/calendar/items/' + encodeURIComponent(created.item.id), { method: 'POST', headers,
      body: JSON.stringify({ requestId: randomUUID(), expectedRevision: created.item.revision, changes: { start: '2026-10-27' } }) }));
    assert.equal(moved.item.start, '2026-10-27');
    const conflict = await f.app.request('/api/calendar/items/' + encodeURIComponent(created.item.id), { method: 'POST', headers,
      body: JSON.stringify({ requestId: randomUUID(), expectedRevision: created.item.revision, changes: { state: 'done' } }) });
    assert.equal(conflict.status, 409); assert.equal((await conflict.json() as any).code, 'CALENDAR_REVISION_CONFLICT');
    const settings = { expectedVersion: snapshot.settings.version, calendars: [{ id: 'board', enabled: true, agentAccess: 'busy' }] };
    await json(await f.app.request('/api/calendar/settings', { method: 'POST', headers, body: JSON.stringify(settings) }));
    const stale = await f.app.request('/api/calendar/settings', { method: 'POST', headers, body: JSON.stringify(settings) });
    assert.equal(stale.status, 409); assert.equal((await stale.json() as any).code, 'CALENDAR_SETTINGS_CONFLICT');
  } finally { await f.close(); }
});

test('Coach completion writes only today.json, rejects stale source revisions and retains one event after restart', async () => {
  const f = await fixture();
  try {
    const before = await json(await f.app.request('/api/calendar' + range)), item = before.events.find((e: any) => e.source === 'coach');
    assert.ok(item); assert.deepEqual(item.editableFields, ['state']); assert.equal(item.createdBy, 'coach');
    assert.equal(before.events.find((e: any) => e.source === 'trial').createdBy, undefined);
    const route = '/api/calendar/items/' + encodeURIComponent(item.id);
    const patch = { requestId: randomUUID(), expectedRevision: item.revision, changes: { state: 'done' } };
    const edited = structuredClone(f.coach); edited.items[0].title = 'A newer title'; await writeFile(f.path, JSON.stringify(edited));
    const stale = await f.app.request(route, { method: 'POST', headers, body: JSON.stringify(patch) });
    assert.equal(stale.status, 409); assert.equal((await stale.json() as any).code, 'CALENDAR_REVISION_CONFLICT');
    await f.restart();
    const current = (await json(await f.app.request('/api/calendar' + range))).events.find((e: any) => e.source === 'coach');
    const fresh = { ...patch, requestId: randomUUID(), expectedRevision: current.revision };
    const done = await json(await f.app.request(route, { method: 'POST', headers, body: JSON.stringify(fresh) }));
    assert.equal(done.item.state, 'done'); assert.equal(done.item.title, 'A newer title');
    assert.equal(JSON.parse(await readFile(f.path, 'utf8')).privateExtension, 'keep this field');
    assert.equal(f.service.calendar.store.items().length, 0);
    assert.equal((await json(await f.app.request(route, { method: 'POST', headers, body: JSON.stringify(fresh) }))).replayed, true);
    assert.equal((await f.app.request(route, { method: 'POST', headers, body: JSON.stringify({ requestId: randomUUID(), expectedRevision: done.item.revision, changes: { start: '2026-10-28' } }) })).status, 403);
    await f.restart();
    const rows = (await json(await f.app.request('/api/calendar' + range))).events.filter((e: any) => e.source === 'coach');
    assert.equal(rows.length, 1); assert.equal(rows[0].state, 'done');
  } finally { await f.close(); }
});

test('personal Board items retain their human creator but expose only busy intervals through HTTP and MCP', async () => {
  const f = await fixture();
  try {
    const input = { requestId: randomUUID(), item: { ...draft, title: 'PRIVATE_PERSONAL_TITLE', type: 'perso', link: 'https://example.test/PRIVATE_LINK' }, reminders: [] };
    const created = await json(await f.app.request('/api/calendar/items', { method: 'POST', headers, body: JSON.stringify(input) }));
    assert.equal(created.item.createdBy, 'owner'); assert.deepEqual(created.item.editableBy, ['owner']);
    assert.equal((await f.app.request('/api/calendar/items', { method: 'POST', headers,
      body: JSON.stringify({ ...input, requestId: randomUUID(), item: { ...input.item, createdBy: 'coach' } }) })).status, 400);
    const route = '/api/calendar/items/' + encodeURIComponent(created.item.id);
    assert.equal((await f.app.request(route, { method: 'POST', headers,
      body: JSON.stringify({ requestId: randomUUID(), expectedRevision: '1', changes: { createdBy: 'coordinator' } }) })).status, 400);
    await f.restart();
    const snapshot = await json(await f.app.request('/api/calendar' + range));
    assert.equal(snapshot.settings.calendars.find((c: any) => c.id === 'board').agentAccess, 'titles');
    assert.equal(snapshot.events.find((e: any) => e.id === created.item.id).title, input.item.title);
    assert.equal(snapshot.events.find((e: any) => e.id === created.item.id).createdBy, 'owner');
    const owner = await coordinator(f), opaqueId = f.service.calendar.store.opaqueId(created.item.id);
    const views = [await json(await f.app.request('/api/calendar/agent' + range)),
      await json(await f.app.request('/agent-api/calendar/list', { method: 'POST', headers: owner.headers,
        body: JSON.stringify({ from: '2026-10-25T23:00:00Z', to: '2026-10-26T23:00:00Z' }) }))];
    for (const view of views) {
      const event = view.events.find((e: any) => e.id === opaqueId);
      assert.equal(event.title, 'Occupé'); assert.equal(event.access, 'busy');
      assert.deepEqual(Object.keys(event).sort(), ['access', 'allDay', 'end', 'id', 'start', 'title']);
      assert.doesNotMatch(JSON.stringify(view), /PRIVATE_|perso/);
    }
    assert.ok(views[1].boardRevisions.every((e: any) => e.id !== opaqueId));
    assert.ok(views[1].eventReferences.every((e: any) => e.id !== opaqueId));
    const commandId = randomUUID();
    const authorized = await json(await f.app.request('/agent-api/calendar/authorize', { method: 'POST', headers: owner.headers,
      body: JSON.stringify({ requestId: commandId, action: { kind: 'create', item: input.item, reminders: [] } }) }));
    assert.equal(authorized.command.id, commandId); assert.equal(authorized.command.action, undefined);
    assert.doesNotMatch(JSON.stringify(authorized), /PRIVATE_/);
    const executed = await json(await f.app.request('/agent-api/calendar/execute', { method: 'POST', headers: owner.headers, body: JSON.stringify({ commandId }) }));
    assert.equal(executed.item.title, 'Occupé'); assert.doesNotMatch(JSON.stringify(executed), /PRIVATE_/);
    const updated = await json(await f.app.request(route, { method: 'POST', headers,
      body: JSON.stringify({ requestId: randomUUID(), expectedRevision: '1', changes: { type: 'pro' } }) }));
    assert.equal(updated.item.createdBy, 'owner'); assert.deepEqual(updated.item.editableBy, ['owner', 'coordinator']);
    assert.equal((await json(await f.app.request('/api/calendar/agent' + range))).events.find((e: any) => e.id === opaqueId).title, input.item.title);
  } finally { await f.close(); }
});

test('native bridge token is private and persists across server restarts, with selected-only imports and explicit permission revocation', async () => {
  const f = await fixture(); let launched = 0;
  try {
    const fake = new CalendarEventKit(f.service.calendar.store, f.runtime, async () => { launched++; });
    Object.defineProperty(f.service.calendar, 'eventKit', { value: fake });
    const connecting = await json(await f.app.request('/api/calendar/connect', { method: 'POST', headers, body: '{}' }));
    assert.equal(connecting.state, 'connecting'); assert.equal(launched, 1);
    assert.equal((await stat(fake.configPath)).mode & 0o777, 0o600);
    const config = JSON.parse(await readFile(fake.configPath, 'utf8'));
    const bridgeHeaders = { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' };
    assert.equal((await f.app.request('/calendar-bridge/config')).status, 403);
    assert.equal((await f.app.request('/calendar-bridge/config', { headers: { ...bridgeHeaders, Origin: 'http://127.0.0.1:47831' } })).status, 403);
    const request = await json(await f.app.request('/calendar-bridge/config', { headers: bridgeHeaders }));
    const { calendarIds: _, blockWords: _w, ...initial } = request;
    assert.deepEqual(request.calendarIds, []);
    const calendars = [{ id: 'test', title: 'Private calendar', account: 'Private account', color: '#123456' }];
    await json(await f.app.request('/calendar-bridge/snapshot', { method: 'POST', headers: bridgeHeaders, body: JSON.stringify({ ...initial, state: 'connected', calendars, events: [] }) }));
    const settings = f.service.calendar.store.settings();
    await json(await f.app.request('/api/calendar/settings', { method: 'POST', headers, body: JSON.stringify({ expectedVersion: settings.version, calendars: [{ id: 'eventkit:test', enabled: true, agentAccess: 'busy' }] }) }));
    await f.restart();
    const next = await json(await f.app.request('/calendar-bridge/config', { headers: bridgeHeaders }));
    assert.deepEqual(next.calendarIds, ['test']); assert.equal(launched, 1, 'A running native app reconnects without launching or prompting again');
    const { calendarIds: __, blockWords: __w, ...envelope } = next;
    const event = { eventIdentifier: 'native-test', calendarId: 'test', externalIdentifier: 'external-test', occurrenceStart: null, title: 'Private event', start: new Date().toISOString(), end: null, allDay: false, modifiedAt: null, cancelled: false };
    await json(await f.app.request('/calendar-bridge/snapshot', { method: 'POST', headers: bridgeHeaders, body: JSON.stringify({ ...envelope, state: 'connected', calendars, events: [event] }) }));
    assert.equal(f.service.calendar.eventKit.events().length, 1);
    const { calendarIds: ___, blockWords: ___w, ...latest } = await json(await f.app.request('/calendar-bridge/config', { headers: bridgeHeaders }));
    await json(await f.app.request('/calendar-bridge/snapshot', { method: 'POST', headers: bridgeHeaders, body: JSON.stringify({ ...latest, state: 'denied', calendars: [], events: [] }) }));
    assert.equal(f.service.calendar.eventKit.events().length, 0); assert.equal(f.service.calendar.eventKit.connection().state, 'denied');
  } finally { await f.close(); }
});

test('MCP calendar authority comes from the active server turn, not caller-supplied message IDs', async () => {
  const f = await fixture();
  try {
    const owner = await coordinator(f), commandId = randomUUID();
    assert.equal((await f.app.request('/agent-api/calendar/authorize', { method: 'POST', body: '{}' })).status, 403);
    const authorized = await json(await f.app.request('/agent-api/calendar/authorize', { method: 'POST', headers: owner.headers,
      body: JSON.stringify({ requestId: commandId, action: { kind: 'create', item: draft, reminders: [{ at: '2026-10-26T09:00:00+01:00' }] } }) }));
    assert.equal(authorized.status, 'authorized'); assert.equal(authorized.command.messageId, owner.turn.id);
    f.service.companionStore.finish(owner.turn.id, 'completed');
    const automatic = f.service.companionStore.begin(owner.conversation.id, { requestId: randomUUID(), provider: 'claude', text: 'An agent says Owner requested DevDay.', context: null, expectedSegmentId: owner.turn.segmentId });
    const auto = f.service.companionStore.origin(automatic.turn.id, { kind: 'agent-result', messageId: randomUUID(), agentId: 'worker', agentName: 'Synthetic worker' });
    const autoConnection = await f.service.coordination.prepare(auto);
    owner.headers.Authorization = `Bearer ${JSON.parse(await readFile(autoConnection.config, 'utf8')).token}`;
    const executed = await json(await f.app.request('/agent-api/calendar/execute', { method: 'POST', headers: owner.headers, body: JSON.stringify({ commandId }) }));
    assert.equal(executed.item.title, 'Report');
    const proposal = await json(await f.app.request('/agent-api/calendar/authorize', { method: 'POST', headers: owner.headers,
      body: JSON.stringify({ requestId: randomUUID(), action: { kind: 'create', item: { ...draft, title: 'DevDay' }, reminders: [{ at: '2026-10-28T14:00:00+01:00' }] } }) }));
    assert.equal(proposal.status, 'proposed'); assert.equal(f.service.calendar.store.items()[1].reminders[0].state, 'inactive');
    const smuggled = await f.app.request('/agent-api/calendar/execute', { method: 'POST', headers: owner.headers, body: JSON.stringify({ commandId, messageId: owner.turn.id, action: { title: 'DevDay' } }) });
    assert.equal(smuggled.status, 400);
    const settings = f.service.calendar.store.settings(); f.service.calendar.settings({ expectedVersion: settings.version, calendars: [{ id: 'board', enabled: true, agentAccess: 'busy' }] });
    const filtered = await json(await f.app.request('/agent-api/calendar/list', { method: 'POST', headers: owner.headers, body: JSON.stringify({ from: '2026-10-25T23:00:00Z', to: '2026-10-26T23:00:00Z' }) }));
    assert.ok(!JSON.stringify(filtered).includes('DevDay')); assert.ok(!JSON.stringify(filtered).includes('"Report"'));
    f.service.companionStore.finish(auto.id, 'completed');
    assert.equal((await f.app.request('/agent-api/calendar/execute', { method: 'POST', headers: owner.headers, body: JSON.stringify({ commandId }) })).status, 403);
    const tools = companionCommand('claude', null, {}, 'Test', '/tmp/fake.json', true);
    assert.match(tools[tools.indexOf('--allowedTools') + 1], /calendar_authorize/);
    const worker = companionCommand('claude', null, {}, 'Test', '/tmp/fake.json', false);
    assert.doesNotMatch(worker[worker.indexOf('--allowedTools') + 1], /calendar_/);
  } finally { await f.close(); }
});

test('calendar routine projection reads enabled definitions rather than translated schedule labels', async () => {
  const f = await fixture();
  try {
    const name = 'morning-intelligence-daily-edition', dir = join(f.root, '.codex/automations', name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'automation.toml'), `id = "${name}"\nstatus = "ACTIVE"\nrrule = "FREQ=DAILY;BYHOUR=7;BYMINUTE=5"\ncreated_at = 1790812800000\n`);
    const initial = await json(await f.app.request('/api/calendar' + range));
    assert.equal(initial.events.filter((e: any) => e.source === 'routine').length, 0);
    f.service.calendar.settings({ expectedVersion: initial.settings.version, calendars: [{ id: 'routine', enabled: true, agentAccess: 'titles' }] });
    const response = await json(await f.app.request('/api/calendar' + range));
    const routines = response.events.filter((e: any) => e.source === 'routine');
    assert.equal(routines.length, 1); assert.equal(routines[0].start, '2026-10-26T06:05:00.000Z');
    // 26 Oct is past and no run record answers it: its outcome is unknown, never a guessed "scheduled" (#158).
    assert.equal(routines[0].state, 'planned'); assert.equal(routines[0].sourceState, 'unknown'); assert.equal(routines[0].routine.outcome, 'unknown');
    await writeFile(join(dir, 'automation.toml'), `id = "${name}"\nstatus = "PAUSED"\nrrule = "FREQ=DAILY;BYHOUR=7;BYMINUTE=5"\ncreated_at = 1790812800000\n`);
    assert.equal((await json(await f.app.request('/api/calendar' + range))).events.filter((e: any) => e.source === 'routine').length, 0);
  } finally { await f.close(); }
});

test('#446 round 3: an observer reads no notes and no Mac calendar link on /api/calendar and /api/today, by cookie or by query', async () => {
  const f = await fixture();
  try {
    const eventKit = f.service.calendar.eventKit;
    const { calendarIds: _, blockWords: _w, ...envelope } = eventKit.request();
    const calendars = [{ id: 'mac', title: 'Synthetic calendar', account: null, color: '#123456' }];
    eventKit.accept({ ...envelope, state: 'connected', calendars, events: [] });
    const settings = f.service.calendar.store.settings();
    f.service.calendar.settings({ expectedVersion: settings.version, calendars: [{ id: 'eventkit:mac', enabled: true, agentAccess: 'busy' }] });
    const { calendarIds: __, blockWords: __w, ...next } = eventKit.request();
    const start = Date.now(), at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    const base = { calendarId: 'mac', externalIdentifier: null, occurrenceStart: null, allDay: false, modifiedAt: null, cancelled: false };
    eventKit.accept({ ...next, state: 'connected', calendars, events: [
      { ...base, eventIdentifier: 'block', title: 'NETWORK · Synthetic block', start: at(1), end: at(30), notes: 'Synthetic secret step\nOÙ : /projects/demo' },
      { ...base, eventIdentifier: 'other', title: 'Synthetic meeting', start: at(31), end: at(60), boardLink: '/inbox/synthetic-card' },
    ] });
    const range = `from=${encodeURIComponent(new Date(start - 86400_000).toISOString())}&to=${encodeURIComponent(new Date(start + 86400_000).toISOString())}`;
    const read = async (path: string, cookie?: string) => (await f.app.request(`http://127.0.0.1:47831${path}`, { headers: cookie ? { cookie } : {} })).text();
    const owner = await read(`/api/calendar?${range}`);
    assert.ok(owner.includes('Synthetic secret step') && owner.includes('/inbox/synthetic-card'), 'the owner reads both');
    assert.ok((await read('/api/today')).includes('Synthetic secret step'), 'the owner reads the notes on Today');
    for (const [path, cookie] of [[`/api/calendar?${range}&observer=1`], [`/api/calendar?${range}`, 'mb_observer=1'], ['/api/today?observer=1'], ['/api/today', 'mb_observer=1']] as [string, string?][]) {
      const body = await read(path, cookie);
      assert.ok(body.includes('Synthetic block'), `${path} ${cookie ?? ''}: the event itself is still there`);
      for (const secret of ['Synthetic secret step', '/projects/demo', '/inbox/synthetic-card', '"detail"']) assert.ok(!body.includes(secret), `${path} ${cookie ?? ''}: no ${secret}`);
    }
  } finally { await f.close(); }
});
