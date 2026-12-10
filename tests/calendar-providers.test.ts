import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CalendarStore } from '../server/calendar-store';
import { CalendarProviders } from '../server/calendar-providers';
import { CalendarService } from '../server/calendar';
import { endpointUrl } from '../server/mail-provider';
import { googleCalendarEvent, graphCalendarEvent, calendarCopiesForAgent } from '../server/calendar-provider-events';
import { MemorySecrets, fakeHosts, signIn, until } from './mail-helpers';
import { demoLearning } from '../server/personal';
import { CalendarEventKit, EventKitSnapshotSchema } from '../server/calendar-eventkit';
import { calendarOccurrenceIdentity } from '../shared/calendar-occurrence';

const range = { from: '2026-11-02T00:00:00Z', to: '2026-11-09T00:00:00Z' };
const gEvent = () => ({ id: 'g-event', summary: 'Project meeting', start: { dateTime: '2026-11-06T14:00:00+01:00' }, end: { dateTime: '2026-11-06T15:00:00+01:00' }, iCalUID: 'google-uid', htmlLink: 'https://calendar.google.com/calendar/event?eid=test' });

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'calendar-providers-')), secrets = new MemorySecrets();
  const state = { identity: 'work@example.test', microsoftIdentity: 'personal@example.test', subject: 'google-subject', events: [gEvent()] as Record<string, any>[], changes: [] as Record<string, any>[], expire: false, failPage: false, paginated: false, graphDay: false, forgedPage: false, calls: [] as { method: string; path: string; query: string; auth: string }[] };
  const codes = new Map<string, { email: string; challenge: string; microsoft: boolean; subject: string }>();
  const tokenProfiles = new Map<string, { email: string; microsoft: boolean; subject: string }>();
  let holdRefresh = false, releaseRefresh: (() => void) | null = null;
  let base = '';
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://local'), chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      state.calls.push({ method: req.method!, path: url.pathname, query: url.search, auth: req.headers.authorization ?? '' });
      const send = (value: unknown, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
      if (url.pathname.endsWith('/auth') || url.pathname.endsWith('/authorize')) {
        const code = randomUUID(), microsoft = url.pathname.endsWith('/authorize');
        codes.set(code, { email: microsoft ? state.microsoftIdentity : state.identity, challenge: url.searchParams.get('code_challenge')!, microsoft, subject: state.subject });
        res.statusCode = 302; res.setHeader('Location', `${url.searchParams.get('redirect_uri')}/?code=${code}&state=${url.searchParams.get('state')}`); res.end(); return;
      }
      if (url.pathname.endsWith('/token')) {
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        if (form.get('grant_type') === 'refresh_token') {
          const profile = tokenProfiles.get(form.get('refresh_token')!);
          if (!profile) return send({}, 401);
          const token = randomUUID(); tokenProfiles.set(token, profile);
          const complete = () => send({ access_token: token, refresh_token: 'rotated-refresh', expires_in: 3600 });
          if (holdRefresh) { releaseRefresh = complete; return; }
          return complete();
        }
        const code = codes.get(form.get('code')!);
        if (!code || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== code.challenge) return send({}, 400);
        const access = randomUUID(), refresh = randomUUID(); tokenProfiles.set(access, code); tokenProfiles.set(refresh, code);
        return send({ access_token: access, refresh_token: refresh, expires_in: 3600 });
      }
      const profile = tokenProfiles.get((req.headers.authorization ?? '').replace('Bearer ', ''));
      if (!profile) return send({}, 401);
      if (url.pathname === '/oauth2/v3/userinfo') return send({ sub: profile.subject, email: profile.email, email_verified: true });
      if (url.pathname === '/v1.0/me') return send({ id: 'microsoft-subject', mail: profile.email });
      if (url.pathname === '/calendar/v3/users/me/calendarList') return send({ items: [{ id: 'primary', summary: 'Work', backgroundColor: '#4285f4' }] });
      if (url.pathname === '/v1.0/me/calendars') return send({ value: [{ id: 'personal', name: 'Personal', hexColor: '#0078d4' }] });
      if (url.pathname.endsWith('/calendarView')) {
        // Graph calendarView does not support selecting these fields. See its official query-parameter contract.
        if (/(?:^|,)(?:createdDateTime|lastModifiedDateTime)(?:,|$)/.test(url.searchParams.get('$select') ?? '')) return send({ error: { code: 'ErrorInvalidProperty' } }, 400);
        if (state.forgedPage) return send({ value: [], '@odata.nextLink': `${base}/v1.0/me/messages?secret=do-not-read` });
        if (state.graphDay) return send({ value: [{ id: 'm-day', subject: 'Whole day', isAllDay: true, originalStartTimeZone: 'Romance Standard Time', start: { dateTime: '2026-11-05T23:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-11-06T23:00:00', timeZone: 'UTC' } }] });
        return send({ value: [{ id: 'm-event', subject: 'Personal appointment', start: { dateTime: '2026-11-06T15:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-11-06T16:00:00.0000000', timeZone: 'UTC' }, iCalUId: 'ms-uid' }] });
      }
      if (url.pathname === '/v1.0/me/calendars/personal/events/m-day') {
        assert.match(String(req.headers.prefer), /Romance Standard Time/);
        return send({ id: 'm-day', isAllDay: true, start: { dateTime: '2026-11-06T00:00:00' }, end: { dateTime: '2026-11-07T00:00:00' } });
      }
      if (url.pathname === '/calendar/v3/calendars/primary/events') {
        if (state.expire && url.searchParams.has('syncToken')) { state.expire = false; return send({}, 410); }
        if (state.failPage) return url.searchParams.get('pageToken') ? send({}, 500) : send({ items: [{ ...gEvent(), summary: 'Uncommitted partial change' }], nextPageToken: 'next' });
        if (url.searchParams.has('syncToken')) return send({ items: state.changes.splice(0), nextSyncToken: 'sync-next' });
        if (state.paginated) return url.searchParams.has('pageToken') ? send({ items: state.events.slice(1), nextSyncToken: 'sync-pages' }) : send({ items: state.events.slice(0, 1), nextPageToken: 'second' });
        return send({ items: state.events, nextSyncToken: 'sync-first' });
      }
      return send({}, 404);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const db = new DatabaseSync(join(root, 'calendar.sqlite')), store = new CalendarStore(db, () => new Date('2026-11-06T10:00:00Z'));
  let providers = new CalendarProviders(store, false, { secrets, hosts: fakeHosts(base), pollSeconds: 60 });
  async function connect(kind: 'google' | 'outlook' | 'microsoft365' = 'google', expectedEmail = kind === 'google' ? 'work@example.test' : 'personal@example.test', override: { clientId?: string; tenant?: string } = {}) {
    const url = await providers.connect(kind, { clientId: 'calendar-client', clientSecret: 'client-secret-canary', expectedEmail,
      ...(kind === 'microsoft365' ? { tenant: '11111111-1111-4111-8111-111111111111' } : {}), ...override });
    await signIn(url);
    await until(() => providers.view().connect.state !== 'waiting' && !providers.view().refreshing, 'sign-in and discovery');
    return new URL(url);
  }
  const select = () => store.updateSettings({ expectedVersion: store.settings().version, calendars: store.settings().calendars.filter(c => ['google', 'microsoft'].includes(c.source)).map(c => ({ id: c.id, enabled: true, agentAccess: 'busy' })) });
  return { root, db, store, state, secrets, base, connect, select, get providers() { return providers; },
    holdRefresh() { holdRefresh = true; }, get refreshWaiting() { return releaseRefresh !== null; }, releaseRefresh() { releaseRefresh?.(); releaseRefresh = null; },
    async restart() { await providers.shutdown(); providers = new CalendarProviders(store, false, { secrets, hosts: fakeHosts(base) }); },
    async close() { await providers.shutdown(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('Google and Microsoft sign-in has separate read grants; new calendars remain disabled and busy-only', async () => {
  const f = await fixture();
  try {
    const google = await f.connect();
    assert.match(google.searchParams.get('scope')!, /calendar\.events\.readonly/);
    assert.doesNotMatch(google.searchParams.get('scope')!, /gmail|calendar\.events(?:\s|$)/);
    const microsoft = await f.connect('outlook');
    assert.match(microsoft.searchParams.get('scope')!, /Calendars.ReadBasic/);
    assert.doesNotMatch(microsoft.searchParams.get('scope')!, /Mail.Read|ReadWrite/);
    assert.equal(f.providers.view().accounts.length, 2);
    assert.ok(f.store.settings().calendars.filter(c => ['google', 'microsoft'].includes(c.source)).every(c => !c.enabled && c.agentAccess === 'busy'));
    assert.equal(f.providers.events().length, 0, 'consent does not select a calendar');
    f.select(); await f.providers.sync(range, true);
    assert.deepEqual(f.providers.events().map(e => [e.title, e.start]).sort(), [['Personal appointment', '2026-11-06T15:00:00.000Z'], ['Project meeting', '2026-11-06T13:00:00.000Z']]);
    assert.ok(f.providers.events().every(e => e.editableBy.length === 0 && e.editableFields.length === 0));
    const meta = JSON.stringify(f.db.prepare('SELECT * FROM calendar_meta').all());
    assert.doesNotMatch(meta, /client-secret-canary|refresh-/);
    assert.ok(f.state.calls.every(c => c.method === 'GET' || c.path.endsWith('/token')));
  } finally { await f.close(); }
});

test('a different signed-in identity is rejected before any calendar list/event is fetched', async () => {
  const f = await fixture();
  try {
    f.state.identity = 'another@example.test'; await f.connect();
    assert.deepEqual(f.providers.view().connect, { state: 'failed', code: 'CALENDAR_IDENTITY_MISMATCH' });
    assert.equal(f.providers.view().accounts.length, 0);
    assert.equal(f.state.calls.some(c => c.path.includes('/calendar/')), false);
    assert.equal([...f.secrets.values.keys()].filter(k => k.startsWith('refresh-')).length, 0);
  } finally { await f.close(); }
});

test('Google changes/cancellations use stable IDs, and an expired token rebuilds without duplicates', async () => {
  const f = await fixture();
  try {
    await f.connect(); f.select(); await f.providers.sync(range, true);
    const id = f.providers.events()[0].id;
    f.state.changes = [{ ...gEvent(), start: { dateTime: '2026-11-06T14:30:00+01:00' } }];
    await f.providers.sync(range, true);
    assert.equal(f.providers.events()[0].id, id); assert.equal(f.providers.events()[0].start, '2026-11-06T13:30:00.000Z');
    const delta = f.state.calls.find(c => c.path.endsWith('/primary/events') && c.query.includes('syncToken'))!;
    assert.doesNotMatch(delta.query, /timeMin|timeMax/);
    f.state.changes = [{ id: 'g-event', status: 'cancelled' }]; await f.providers.sync(range, true); assert.equal(f.providers.events().length, 0);
    f.state.expire = true; f.state.events = [gEvent()]; await f.providers.sync(range, true);
    assert.equal(f.providers.events().length, 1); assert.equal(f.providers.events()[0].id, id);
    await f.restart(); await f.providers.sync(range, true); assert.equal(f.providers.events().length, 1);
  } finally { await f.close(); }
});

test('a failed later page retains the complete previous calendar and reports stale state', async () => {
  const f = await fixture();
  try {
    await f.connect(); f.select(); await f.providers.sync(range, true);
    const before = f.providers.events(); f.state.failPage = true;
    await f.providers.sync(range, true);
    assert.deepEqual(f.providers.events(), before);
    assert.equal(f.providers.view().accounts[0].state, 'stale');
  } finally { await f.close(); }
});

test('Graph continuation cannot read a mail endpoint; a failure preserves its previous view', async () => {
  const f = await fixture();
  try {
    await f.connect('outlook'); f.select(); await f.providers.sync(range, true); const before = f.providers.events();
    f.state.forgedPage = true; await f.providers.sync(range, true);
    assert.deepEqual(f.providers.events(), before);
    assert.equal(f.state.calls.some(c => c.path === '/v1.0/me/messages'), false);
    assert.equal(f.providers.view().accounts[0].state, 'stale');
    assert.equal(endpointUrl({ kind: 'graphCalendarView', calendarId: 'a', ...range, next: 'https://graph.microsoft.com.evil.test/v1.0/me/calendars/a/calendarView' }, fakeHosts(f.base)), null);
  } finally { await f.close(); }
});

test('disconnect removes its definitions/cache/tokens, and reconnect preserves selection and identity', async () => {
  const f = await fixture();
  try {
    await f.connect(); f.select(); await f.providers.sync(range, true);
    const id = f.providers.view().accounts[0].id, eventId = f.providers.events()[0].id;
    await f.connect(); assert.equal(f.providers.view().accounts[0].id, id); await f.providers.sync(range, true); assert.equal(f.providers.events()[0].id, eventId);
    assert.equal([...f.secrets.values.keys()].filter(k => k.startsWith('refresh-')).length, 1);
    f.state.subject = 'different-owner'; await f.connect();
    assert.deepEqual(f.providers.view().connect, { state: 'failed', code: 'CALENDAR_IDENTITY_MISMATCH' });
    assert.equal(f.providers.view().accounts[0].id, id);
    await f.providers.remove(id);
    assert.equal(f.providers.events().length, 0); assert.equal(f.providers.view().accounts.length, 0);
    assert.equal([...f.secrets.values.keys()].filter(k => k.startsWith('refresh-')).length, 0);
  } finally { await f.close(); }
});

test('provider calendars inherit the agent busy-only privacy projection, including hidden account identities', async () => {
  const f = await fixture();
  try {
    await f.connect(); f.select(); await f.providers.sync(range, true);
    const data = { ...demoLearning(), today: [], trial: null };
    const service = new CalendarService({ demo: false, dataDir: f.root, home: f.root, port: 47831, config: { sessionRoots: [] } }, f.db,
      { learning: async () => data, routines: async () => [], setTodayAction: async () => {} }, async () => {}, () => new Date('2026-11-06T10:00:00Z'), { secrets: f.secrets, hosts: fakeHosts(f.base) });
    try {
      const snapshot = await service.agentSnapshot(range), shown = JSON.stringify(snapshot);
      assert.equal(snapshot.events.length, 1); assert.equal(snapshot.events[0].title, 'Occupé');
      assert.doesNotMatch(shown, /Project meeting|work@example|Google|primary|google-uid/);
    } finally { await service.shutdown(); }
  } finally { await f.close(); }
});

test('all-day civil dates survive UTC boundary changes; timed DST offsets remain exact', () => {
  const source = { source: 'google' as const, accountId: 'a', calendarId: 'g', observedAt: '2026-11-06T10:00:00Z' };
  const day = googleCalendarEvent({ id: 'day', start: { date: '2026-10-25' }, end: { date: '2026-10-26' } }, source)!;
  assert.equal(day.start, '2026-10-25'); assert.equal(day.end, '2026-10-26');
  const early = googleCalendarEvent({ id: 'early', start: { dateTime: '2026-10-25T02:30:00+02:00' }, end: { dateTime: '2026-10-25T03:30:00+01:00' } }, source)!;
  assert.equal(early.start, '2026-10-25T00:30:00.000Z'); assert.equal(early.end, '2026-10-25T02:30:00.000Z');
  const ms = graphCalendarEvent({ id: 'day', isAllDay: true, start: { dateTime: '2026-10-24T22:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-10-25T23:00:00', timeZone: 'UTC' } }, { ...source, source: 'microsoft' },
    { id: 'day', isAllDay: true, start: { dateTime: '2026-10-25T00:00:00', timeZone: 'Romance Standard Time' }, end: { dateTime: '2026-10-26T00:00:00', timeZone: 'Romance Standard Time' } })!;
  assert.equal(ms.start, '2026-10-25'); assert.equal(ms.end, '2026-10-26');
  assert.throws(() => graphCalendarEvent({ id: 'bad', start: { dateTime: '2026-10-25T02:30:00', timeZone: 'Pacific Standard Time' }, end: { dateTime: '2026-10-25T03:30:00', timeZone: 'Pacific Standard Time' } }, { ...source, source: 'microsoft' }), /TIME_INVALID/);
});

test('all pages and recurring exceptions are retained; cancelling one occurrence leaves the other', async () => {
  const f = await fixture();
  try {
    await f.connect(); f.select(); f.state.paginated = true;
    f.state.events = [
      { ...gEvent(), id: 'series-friday', iCalUID: 'shared-series', originalStartTime: { dateTime: '2026-11-06T14:00:00+01:00' }, start: { dateTime: '2026-11-06T15:00:00+01:00' }, end: { dateTime: '2026-11-06T16:00:00+01:00' } },
      { ...gEvent(), id: 'series-saturday', iCalUID: 'shared-series', originalStartTime: { dateTime: '2026-11-07T14:00:00+01:00' }, start: { dateTime: '2026-11-07T14:00:00+01:00' }, end: { dateTime: '2026-11-07T15:00:00+01:00' } },
    ];
    await f.providers.sync(range, true); assert.equal(f.providers.events().length, 2);
    assert.ok(f.state.calls.some(c => c.query.includes('pageToken=second')));
    const moved = f.providers.events().find(e => e.start === '2026-11-06T14:00:00.000Z')!;
    assert.equal(moved.externalLink?.occurrenceStart, '2026-11-06T13:00:00.000Z');
    f.state.changes = [{ id: 'series-friday', status: 'cancelled' }]; await f.providers.sync(range, true);
    assert.equal(f.providers.events().length, 1); assert.equal(f.providers.events()[0].start, '2026-11-07T13:00:00.000Z');
  } finally { await f.close(); }
});

test('Graph all-day lookup uses the original zone, so the displayed date never follows the UTC day', async () => {
  const f = await fixture();
  try {
    await f.connect('outlook'); f.select(); f.state.graphDay = true; await f.providers.sync(range, true);
    const event = f.providers.events()[0];
    assert.equal(event.allDay, true); assert.equal(event.start, '2026-11-06'); assert.equal(event.end, '2026-11-07');
  } finally { await f.close(); }
});

test('agent deduplication requires exact external occurrence identity and preserves the stricter privacy choice', () => {
  const item = googleCalendarEvent(gEvent(), { source: 'google', accountId: 'a', calendarId: 'google:a:one', observedAt: '' })!;
  const duplicate = { ...item, id: 'eventkit:copy', source: 'eventkit' as const, calendarId: 'eventkit:one', externalLink: { ...item.externalLink!, occurrenceStart: '2026-11-06T14:00:00+01:00' } };
  const sameTitleOnly = { ...duplicate, id: 'eventkit:other', externalLink: { ...duplicate.externalLink, externalIdentifier: 'another-provider-uid' } };
  const definitions = [
    { id: item.calendarId, source: 'google' as const, title: 'Work', color: '#111111', account: 'work@example.test', enabled: true, agentAccess: 'titles' as const },
    { id: duplicate.calendarId, source: 'eventkit' as const, title: 'Mac', color: '#111111', account: null, enabled: true, agentAccess: 'busy' as const },
  ];
  const result = calendarCopiesForAgent([item, duplicate, sameTitleOnly], definitions);
  assert.deepEqual(result.events.map(e => e.id), [item.id, sameTitleOnly.id]); assert.ok(result.busy.has(item.id));
});

test('disconnect fences a late token rotation and starts no read after the account is removed', async () => {
  const f = await fixture();
  try {
    await f.connect(); const id = f.providers.view().accounts[0].id;
    await f.restart(); f.holdRefresh(); const first = f.state.calls.length;
    const sync = f.providers.sync(range, true);
    await until(() => f.refreshWaiting, 'token refresh waiting at the provider');
    await f.providers.remove(id);
    assert.equal(f.providers.view().accounts.length, 0);
    f.releaseRefresh(); await sync;
    assert.equal([...f.secrets.values.keys()].filter(k => k.startsWith('refresh-')).length, 0);
    assert.equal(f.state.calls.slice(first).filter(c => c.method === 'GET').length, 0);
  } finally { f.releaseRefresh(); await f.close(); }
});

test('native all-day original civil dates match providers without changing legacy event IDs', async () => {
  const f = await fixture();
  try {
    const raw = { eventIdentifier: 'native-series', calendarId: 'native-cal', externalIdentifier: 'all-day-series', occurrenceStart: '2026-11-05T23:00:00Z',
      title: 'Moved all-day appointment', start: '2026-11-08', end: '2026-11-09', allDay: true, modifiedAt: null, cancelled: false };
    const snapshot = { state: 'connected', settingsVersion: f.store.settings().version, ...range, calendars: [], events: [raw] };
    f.store.setMeta('eventkit-snapshot', JSON.stringify(snapshot));
    const bridge = new CalendarEventKit(f.store, { home: f.root, dataDir: f.root, demo: false, port: 47831, config: { sessionRoots: [] } });
    const old = bridge.events()[0];
    f.store.setMeta('eventkit-snapshot', JSON.stringify(EventKitSnapshotSchema.parse({ ...snapshot, events: [{ ...raw, occurrenceDate: '2026-11-06' }] })));
    const current = bridge.events()[0]; assert.equal(current.id, old.id);
    const direct = googleCalendarEvent({ id: 'g-day', iCalUID: 'all-day-series', start: { date: '2026-11-08' }, end: { date: '2026-11-09' }, originalStartTime: { date: '2026-11-06' } },
      { source: 'google', accountId: 'a', calendarId: 'g', observedAt: '' })!;
    assert.equal(calendarOccurrenceIdentity(direct), calendarOccurrenceIdentity(current));
    const definitions = [{ id: 'g', source: 'google' as const, title: 'Direct', account: null, color: '#111111', enabled: true, agentAccess: 'titles' as const },
      { id: current.calendarId, source: 'eventkit' as const, title: 'Mac', account: null, color: '#111111', enabled: true, agentAccess: 'busy' as const }];
    const projected = calendarCopiesForAgent([direct, current], definitions);
    assert.equal(projected.events.length, 1); assert.ok(projected.busy.has(direct.id));
    const legacy = calendarCopiesForAgent([direct, old], definitions);
    assert.equal(legacy.events.length, 2, 'a legacy UTC stamp alone proves no civil occurrence');
    assert.ok(legacy.busy.has(direct.id), 'legacy ambiguity cannot widen privacy');
    assert.equal(calendarOccurrenceIdentity({ ...direct, externalLink: { ...direct.externalLink!, occurrenceDate: '2026-99-99' } }), null);
  } finally { await f.close(); }
});

test('moved Microsoft all-day exceptions retain the original civil date across Windows zones and DST', () => {
  const source = { source: 'microsoft' as const, accountId: 'a', calendarId: 'm', observedAt: '' };
  const day = { id: 'moved', isAllDay: true, start: { dateTime: '2026-11-08T00:00:00' }, end: { dateTime: '2026-11-09T00:00:00' } };
  for (const [zone, original, date] of [
    ['Romance Standard Time', '2026-10-24T22:00:00Z', '2026-10-25'],
    ['Romance Standard Time', '2026-11-05T23:00:00Z', '2026-11-06'],
    ['Hawaiian Standard Time', '2026-11-06T10:00:00Z', '2026-11-06'],
    ['Line Islands Standard Time', '2026-11-05T10:00:00Z', '2026-11-06'],
    ['Europe/Paris', '2026-11-05T23:00:00Z', '2026-11-06'],
  ]) {
    const moved = graphCalendarEvent({ ...day, originalStart: original, originalStartTimeZone: zone }, source, day)!;
    assert.equal(moved.start, '2026-11-08'); assert.equal(moved.externalLink?.occurrenceDate, date, zone);
    assert.equal(moved.externalLink?.occurrenceStart, date);
  }
  assert.throws(() => graphCalendarEvent({ ...day, originalStart: '2026-11-06T00:00:00Z', originalStartTimeZone: 'unknown/custom-zone' }, source, day), /TIME_INVALID/);
});

test('a second Microsoft organization can override the reused application and tenant without removing the first', async () => {
  const f = await fixture();
  try {
    f.state.microsoftIdentity = 'first@company.test';
    const first = await f.connect('microsoft365', 'first@company.test');
    assert.match(first.pathname, /11111111-1111-4111-8111-111111111111/);
    assert.ok(f.providers.view().reusable.includes('microsoft365'));
    f.state.microsoftIdentity = 'second@another.test';
    const second = await f.connect('microsoft365', 'second@another.test', { clientId: 'another-client', tenant: '22222222-2222-4222-8222-222222222222' });
    assert.match(second.pathname, /22222222-2222-4222-8222-222222222222/);
    assert.equal(second.searchParams.get('client_id'), 'another-client');
    assert.deepEqual(f.providers.view().accounts.map(account => account.email).sort(), ['first@company.test', 'second@another.test']);
  } finally { await f.close(); }
});

test('unchanged discoveries across two provider accounts and EventKit keep the settings version and order', () => {
  const root = mkdtempSync(join(tmpdir(), 'calendar-order-'));
  try {
    const store = new CalendarStore(new DatabaseSync(join(root, 'calendar.sqlite')));
    const one = [{ id: 'google:a:1', source: 'google' as const, title: 'Work', color: '#111111', account: 'a' }];
    const two = [{ id: 'microsoft:b:1', source: 'microsoft' as const, title: 'Personal', color: '#222222', account: 'b' }, { id: 'microsoft:b:2', source: 'microsoft' as const, title: 'Family', color: '#333333', account: 'b' }];
    const kit = [{ id: 'eventkit:x', source: 'eventkit' as const, title: 'Mac', color: '#444444', account: null }];
    const sync = () => { store.discover(one, 'google:a:'); store.discover(two, 'microsoft:b:'); store.discover(kit); };
    sync();
    const { version, calendars } = store.settings();
    for (let n = 0; n < 3; n++) sync();
    assert.equal(store.settings().version, version, 'no version change for an unchanged sync');
    assert.deepEqual(store.settings().calendars.map(c => c.id), calendars.map(c => c.id));
    store.discover([...two, { id: 'microsoft:b:0', source: 'microsoft' as const, title: 'New', color: '#555555', account: 'b' }], 'microsoft:b:');
    const ids = store.settings().calendars.map(c => c.id);
    assert.equal(store.settings().version, version + 1, 'a real change still counts once');
    assert.deepEqual(ids.slice(ids.indexOf('google:a:1'), ids.indexOf('google:a:1') + 5), ['google:a:1', 'microsoft:b:0', 'microsoft:b:1', 'microsoft:b:2', 'eventkit:x'], 'the changed account stays in its place');
    assert.equal(store.settings().calendars.find(c => c.id === 'microsoft:b:0')?.enabled, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a revoked grant shows sign-in-required, keeps the last good events, and works while EventKit stays offline', async () => {
  const f = await fixture();
  try {
    const bridge = new CalendarEventKit(f.store, { home: f.root, dataDir: f.root, demo: false, port: 47831, config: { sessionRoots: [] } });
    f.store.setMeta('eventkit-connection', JSON.stringify({ ...bridge.connection(), state: 'connected' }));
    f.store.setMeta('eventkit-heartbeat', '2026-11-04T10:00:00Z');
    assert.equal(bridge.connection().error, 'EVENTKIT_BRIDGE_OFFLINE');
    await f.connect(); f.select(); await f.providers.sync(range, true);
    assert.deepEqual(f.providers.events().map(e => e.title), ['Project meeting'], 'direct providers do not need the EventKit bridge');
    assert.equal(bridge.connection().error, 'EVENTKIT_BRIDGE_OFFLINE', 'the bridge error is still reported as it is');
    const syncedAt = f.providers.view().accounts[0].lastSyncedAt;
    for (const key of f.secrets.values.keys()) if (key.startsWith('refresh-')) f.secrets.values.set(key, 'revoked-grant');
    await f.restart(); await f.providers.sync(range, true);
    const account = f.providers.view().accounts[0];
    assert.equal(account.state, 'sign-in-needed');
    assert.equal(account.error, 'CALENDAR_PROVIDER_SIGN_IN_REQUIRED');
    assert.equal(account.lastSyncedAt, syncedAt, 'the last good time stays visible');
    assert.deepEqual(f.providers.events().map(e => e.title), ['Project meeting'], 'the last good events stay');
  } finally { await f.close(); }
});
