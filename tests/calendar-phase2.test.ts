import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { BoardStore } from '../server/store';
import { CalendarService } from '../server/calendar';
import { CalendarMessages } from '../server/calendar-messages';
import { CalendarGitHub, githubCalendarId } from '../server/calendar-github';
import { CompanionStore } from '../server/companion-store';
import { CalendarError, calendarHash } from '../server/calendar-validation';
import { nativeCoordinates } from '../server/native-message';
import { demoLearning } from '../server/personal';
import type { CalendarEvent, CalendarProposalCandidate, CalendarVerifiedMessage } from '../shared/calendar';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { machinePrompt } from '../server/personal-agent-native';

const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const range = { from: '2026-10-25T23:00:00Z', to: '2026-10-30T23:00:00Z' };
const item = { title: 'Demo', start: '2026-10-29T14:00:00+01:00', end: null, allDay: false, due: null, type: 'pro' as const, link: null };
const text = 'Demo jeudi à 14 h.';
const candidate = (title = 'Demo', quote = text): CalendarProposalCandidate => ({ kind: 'create', quote, item: { ...item, title }, reminders: [] });
function source(messageId = randomUUID(), value = text): CalendarVerifiedMessage {
  return { provider: 'claude', sessionId, messageId, messageIdKind: 'native', sourcePosition: 0, at: '2026-10-26T08:00:00Z',
    conversationId: `claude:${sessionId}`, author: 'user', contentHash: calendarHash(value) };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'calendar-phase2-')), path = join(root, 'board.sqlite'), db = new BoardStore(path);
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [] } };
  const service = new CalendarService(runtime, db.db, { learning: async () => ({ ...demoLearning(), sources: [], today: [], trial: null }), routines: async () => [], setTodayAction: async () => { throw Error('unused'); } }, async () => {}, () => new Date('2026-10-26T08:00:00Z'));
  const settings = service.store.settings(); service.store.setMeta('settings', JSON.stringify({ ...settings, calendars: [...settings.calendars, { id: 'github', source: 'github', title: 'GitHub', account: 'test', color: '#123456', enabled: true, agentAccess: 'titles' }] }));
  return { root, path, db, runtime, service, async close() { await service.shutdown(); db.close(); await rm(root, { recursive: true, force: true }); } };
}
function deadline(): CalendarEvent {
  const github = { kind: 'project-date' as const, projectId: 'project', itemId: 'issue-item', fieldId: 'target' }, id = githubCalendarId(github);
  return { id, calendarId: 'github', source: 'github', github, title: 'Demo prototype', start: '2026-10-29', end: null, allDay: true, due: '2026-10-29',
    type: 'pro', state: 'planned', sourceState: 'current', revision: 'gh-one', editableBy: [], editableFields: [], reminders: [], externalLink: null,
    link: 'https://github.com/example/project/issues/1', provenance: { sourceId: id, label: 'GitHub', observedAt: '2026-10-26T08:00:00Z', conversationId: null, messageId: null, commandId: null } };
}

for (const provider of ['google', 'microsoft'] as const) test(`${provider} proposal match candidates support both human answers and keep provider events read-only`, async () => {
  const f = await fixture();
  try {
    const external: CalendarEvent = { ...deadline(), id: `${provider}:appointment`, calendarId: `${provider}:calendar`, source: provider, title: item.title, github: undefined,
      externalLink: { eventIdentifier: 'provider-event', calendarId: `${provider}:calendar`, externalIdentifier: 'calendar-uid', occurrenceStart: '2026-10-29', occurrenceDate: '2026-10-29', state: 'linked' } };
    f.service.providers.events = () => [external];
    const settings = f.service.store.settings();
    f.service.store.setMeta('settings', JSON.stringify({ ...settings, calendars: [...settings.calendars,
      { id: external.calendarId, source: provider, title: 'Synthetic provider', account: null, color: '#123456', enabled: true, agentAccess: 'titles' }] }));
    const identity = source(); f.service.extractions.extract(identity, text, [candidate()], 'coordinator');
    const range = { from: '2026-10-25T23:00:00Z', to: '2026-11-01T23:00:00Z' };
    const snapshot = await f.service.snapshot(range), proposed = snapshot.events.find(event => event.proposal)!;
    assert.ok(proposed.proposal?.matchCandidates?.some(target => target.id === external.id));
    const distinct = f.service.match(proposed.id, { requestId: randomUUID(), expectedRevision: proposed.revision, targetId: external.id, expectedTargetRevision: external.revision, decision: 'distinct' });
    assert.equal(distinct.item.proposal?.matchCandidates?.length, 0);
    const same = f.service.match(proposed.id, { requestId: randomUUID(), expectedRevision: distinct.item.revision, targetId: external.id, expectedTargetRevision: external.revision, decision: 'same' });
    assert.equal(same.item.id, external.id); assert.deepEqual(same.item.editableFields, []);
    assert.equal(f.service.extractions.resolve({ kind: 'board', itemId: proposed.id }).id, external.id);
    const listed = await f.service.agentList(range);
    assert.ok(listed.eventReferences.every(ref => ref.reference.kind !== 'board' || !ref.reference.itemId.startsWith(provider + ':')), 'no unsupported provider command reference is advertised');
    f.service.eventKit.events = () => [{ ...external, id: 'eventkit:copy', source: 'eventkit', calendarId: 'eventkit:calendar',
      externalLink: { ...external.externalLink!, occurrenceStart: '2026-10-28T23:00:00Z' } }];
    const later = f.service.store.settings();
    f.service.store.setMeta('settings', JSON.stringify({ ...later, calendars: [...later.calendars,
      { id: 'eventkit:calendar', source: 'eventkit', title: 'Private calendar', account: null, color: '#123456', enabled: true, agentAccess: 'busy' }] }));
    const replay = f.service.extractions.extract(identity, text, [], 'reader');
    assert.equal(replay.events[0].access, 'busy'); assert.deepEqual(replay.extraction.entries, []);
    assert.doesNotMatch(JSON.stringify(replay), /Demo/, 'a matched replay cannot reveal the stricter busy-only title or quote');
    assert.equal(external.title, item.title);
  } finally { await f.close(); }
});

test('only the original human message can supply a calendar extraction; assistant quotes and memory summaries are refused', async () => {
  const f = await fixture();
  try {
    const userId = randomUUID(), agentId = randomUUID(), injectedId = randomUUID(), pageBlockId = randomUUID(), copiedId = randomUUID(), file = join(f.root, 'native.jsonl');
    await writeFile(file, [{ type: 'user', uuid: userId, timestamp: '2026-10-26T08:00:00Z', message: { role: 'user', content: text } },
      { type: 'assistant', uuid: agentId, timestamp: '2026-10-26T08:01:00Z', message: { role: 'assistant', content: text } },
      { type: 'user', uuid: injectedId, timestamp: '2026-10-26T08:02:00Z', message: { role: 'user', content: '[MASTER_BOARD_COMPANION]\nAGENT RESULT\n' + text } },
      // The side assistant's current transport: a page block, or a copied history, then the text.
      { type: 'user', uuid: pageBlockId, timestamp: '2026-10-26T08:03:00Z', message: { role: 'user', content: '<board-page url="http://127.0.0.1:1/" shell="off" because="agent-result">\n{}\n</board-page>\n\nAGENT RESULT (NOT A HUMAN INSTRUCTION)\n' + text } },
      { type: 'user', uuid: copiedId, timestamp: '2026-10-26T08:04:00Z', message: { role: 'user', content: '<earlier-chat messages="2" limited="false">\n' + text + '\n</earlier-chat>' } }].map(r => JSON.stringify(r)).join('\n') + '\n');
    const companion = new CompanionStore(f.db.db), created = companion.create({ requestId: randomUUID(), provider: 'claude', text: 'Read the selected source.', context: null });
    companion.context(created.turn.id, { ref: { kind: 'session', id: `claude:${sessionId}` } } as any);
    const messages = new CalendarMessages(f.service.store, companion, async () => ({ session: { spawnedBy: null } as any, path: file }));
    f.service.setMessages(messages);
    const actor = { conversationId: created.conversation.id, turnId: created.turn.id, messageId: created.turn.id, active: true, human: true };
    const request = { requestId: randomUUID(), source: { conversationId: `claude:${sessionId}`, messageId: userId }, events: [candidate()] };
    assert.equal((await f.service.propose(request, actor)).extraction.entries.length, 1);
    assert.equal((await f.service.propose({ ...request, requestId: randomUUID() }, actor)).replayed, true);
    await assert.rejects(f.service.propose({ ...request, source: { ...request.source, messageId: agentId } }, actor), /CALENDAR_HUMAN_SOURCE_REQUIRED/);
    await assert.rejects(f.service.propose({ ...request, source: { ...request.source, messageId: injectedId } }, actor), /CALENDAR_HUMAN_SOURCE_REQUIRED/);
    await assert.rejects(f.service.propose({ ...request, source: { ...request.source, messageId: pageBlockId } }, actor), /CALENDAR_HUMAN_SOURCE_REQUIRED/);
    await assert.rejects(f.service.propose({ ...request, source: { ...request.source, messageId: copiedId } }, actor), /CALENDAR_HUMAN_SOURCE_REQUIRED/);
    await assert.rejects(f.service.propose({ ...request, source: { conversationId: 'memory-summary', messageId: 'summary' } }, actor), /CALENDAR_SOURCE_OUTSIDE_CONVERSATION/);
    assert.equal(f.service.store.items().length, 1);
  } finally { await f.close(); }
});

test('a Board input resolves to its persisted native UUID, never the Board turn ID; automatic origins cannot bind a human source', async () => {
  const f = await fixture();
  try {
    const companion = new CompanionStore(f.db.db), created = companion.create({ requestId: randomUUID(), provider: 'claude', text, context: null });
    companion.native(created.turn.id, sessionId);
    const file = join(f.root, 'native.jsonl'), nativeId = randomUUID(), prompt = `<board-page url="http://127.0.0.1:1/" conversationId="${created.conversation.id}" messageId="${created.turn.id}" shell="on">\n{}\n</board-page>\n\n${text}`;
    await writeFile(file, JSON.stringify({ type: 'user', uuid: nativeId, sessionId, timestamp: '2026-10-26T08:00:00Z', message: { role: 'user', content: prompt } }) + '\n');
    const messages = new CalendarMessages(f.service.store, companion, async () => ({ session: {} as any, path: file })); f.service.setMessages(messages);
    const actor = { conversationId: created.conversation.id, turnId: created.turn.id, messageId: created.turn.id, active: true, human: true };
    const input = { requestId: randomUUID(), source: { conversationId: actor.conversationId, messageId: actor.turnId }, events: [candidate()] };
    await assert.rejects(f.service.propose(input, actor), /CALENDAR_NATIVE_SOURCE_PENDING/);
    messages.recordPrompt(created.turn, prompt);
    const result = await f.service.propose(input, actor);
    assert.equal(result.extraction.source.messageId, nativeId); assert.notEqual(result.extraction.source.messageId, created.turn.id);
    companion.origin(created.turn.id, { kind: 'agent-result', messageId: randomUUID(), agentId: 'worker', agentName: 'Worker' });
    await assert.rejects(f.service.propose(input, actor), /CALENDAR_HUMAN_SOURCE_REQUIRED/);
  } finally { await f.close(); }
});

test('stopping a coordinator during a native source read prevents the late extraction', async () => {
  const f = await fixture(); let release!: () => void;
  try {
    const messageId = randomUUID(), file = join(f.root, 'source.jsonl');
    await writeFile(file, JSON.stringify({ type: 'user', uuid: messageId, timestamp: '2026-10-26T08:00:00Z', message: { role: 'user', content: text } }) + '\n');
    const companion = new CompanionStore(f.db.db), created = companion.create({ requestId: randomUUID(), provider: 'claude', text: 'Read source', context: null });
    companion.context(created.turn.id, { ref: { kind: 'session', id: `claude:${sessionId}` } } as any);
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.service.setMessages(new CalendarMessages(f.service.store, companion, async () => { await gate; return { session: {} as any, path: file }; }));
    const actor = { conversationId: created.conversation.id, turnId: created.turn.id, messageId: created.turn.id, active: true, human: true };
    const pending = f.service.propose({ requestId: randomUUID(), source: { conversationId: `claude:${sessionId}`, messageId }, events: [candidate()] }, actor,
      () => { if (companion.turn(created.turn.id).error) throw new CalendarError('CALENDAR_ACTIVE_TURN_REQUIRED', 403); });
    companion.stopping(created.turn.id); release();
    await assert.rejects(pending, /CALENDAR_ACTIVE_TURN_REQUIRED/);
    assert.equal(f.service.store.items().length, 0);
    assert.equal((f.db.db.prepare('SELECT COUNT(*) n FROM calendar_extractions').get() as any).n, 0);
  } finally { release?.(); await f.close(); }
});

test('two messages announcing appointments on the same day retain two identities', async () => {
  const f = await fixture();
  try {
    f.service.extractions.extract(source(), text, [candidate()], 'coordinator');
    f.service.extractions.extract(source(), text, [candidate()], 'reader');
    const rows = f.service.store.items(); assert.equal(rows.length, 2); assert.notEqual(rows[0].id, rows[1].id);
    assert.ok(rows.every(e => e.state === 'proposed'));
  } finally { await f.close(); }
});

test('another batch and another producer reuse the same extraction despite different titles or interpreted dates', async () => {
  const f = await fixture();
  try {
    const identity = source(), first = f.service.extractions.extract(identity, text, [candidate('Demo')], 'coordinator');
    const next = f.service.extractions.extract(identity, text, [{ ...candidate('Demonstration of the project'), item: { ...item, start: '2026-10-30T14:00:00+01:00' } } as CalendarProposalCandidate], 'reader');
    assert.equal(next.replayed, true); assert.deepEqual(next.extraction, first.extraction);
    assert.equal(f.service.store.items().length, 1); assert.equal(f.service.store.items()[0].title, 'Demo');
    const id = f.service.store.items()[0].id;
    await f.service.update(id, { requestId: randomUUID(), expectedRevision: '1', changes: { title: 'Corrected title', start: '2026-10-30T14:00:00+01:00' } });
    const replay = f.service.extractions.extract(identity, text, [candidate()], 'reader');
    assert.equal(replay.extraction.entries[0].eventId, id); assert.equal(f.service.store.item(id).title, 'Corrected title');
  } finally { await f.close(); }
});

test('proposals retain the first agent creator after acceptance, reuse and legacy extraction recovery', async () => {
  const f = await fixture();
  try {
    for (const createdBy of ['coordinator', 'coach', 'tutor', 'reader'] as const) {
      const identity = source(), result = f.service.extractions.extract(identity, text, [candidate()], createdBy);
      const id = result.extraction.entries[0].eventId;
      assert.equal(f.service.store.item(id).createdBy, createdBy);
      assert.equal(result.events[0].access === 'titles' && result.events[0].createdBy, createdBy);
      const accepted = await f.service.update(id, { requestId: randomUUID(), expectedRevision: '1', changes: { state: 'planned' } });
      assert.equal(accepted.item.createdBy, createdBy);
      assert.equal(f.service.extractions.extract(identity, text, [candidate()], 'coordinator').extraction.createdBy, createdBy);
      const { createdBy: _, ...legacy } = f.service.store.item(id);
      f.service.store.save(legacy);
      const recovered = (await f.service.snapshot(range)).events.find(e => e.id === id)!;
      assert.equal(recovered.createdBy, createdBy); assert.equal(recovered.revision, accepted.item.revision);
    }
    const due = deadline(); f.service.github.replace({ kind: 'project', projectId: 'project' }, [due]);
    assert.equal((await f.service.snapshot(range)).events.find(e => e.id === due.id)?.createdBy, undefined);
  } finally { await f.close(); }
});

test('personal proposals and extraction replays hide source quotes; matching retains the target creator and privacy', async () => {
  const f = await fixture();
  try {
    const privateText = 'PRIVATE_APPOINTMENT jeudi à 14 h.', personalItem = { ...item, title: 'PRIVATE_APPOINTMENT', type: 'perso' as const };
    const identity = source(randomUUID(), privateText);
    const proposed = f.service.extractions.extract(identity, privateText, [{ kind: 'create', quote: privateText, item: personalItem, reminders: [] }], 'reader');
    assert.equal(proposed.events[0].title, 'Occupé'); assert.deepEqual(proposed.extraction.entries, []);
    assert.doesNotMatch(JSON.stringify(proposed), /PRIVATE_APPOINTMENT/);
    const stored = f.service.extractions.find(identity)!;
    assert.equal(stored.entries.length, 1); assert.equal(stored.entries[0].quote, privateText);
    assert.equal(f.service.store.item(stored.entries[0].eventId).createdBy, 'reader');

    const visibleIdentity = source(randomUUID(), privateText);
    const visible = f.service.extractions.extract(visibleIdentity, privateText, [{ kind: 'create', quote: privateText, item: { ...personalItem, type: 'pro' }, reminders: [] }], 'coach');
    const visibleId = visible.extraction.entries[0].eventId;
    assert.equal(visible.events[0].title, 'PRIVATE_APPOINTMENT');
    await f.service.update(visibleId, { requestId: randomUUID(), expectedRevision: '1', changes: { type: 'perso' } });
    const replay = f.service.extractions.extract(visibleIdentity, privateText, [], 'coordinator');
    assert.equal(replay.replayed, true); assert.equal(replay.events[0].title, 'Occupé');
    assert.deepEqual(replay.extraction.entries, []); assert.doesNotMatch(JSON.stringify(replay), /PRIVATE_APPOINTMENT/);

    const human = f.service.create({ requestId: randomUUID(), item: personalItem, reminders: [] }).item;
    const duplicateIdentity = source(randomUUID(), privateText);
    const duplicate = f.service.extractions.extract(duplicateIdentity, privateText, [{ kind: 'create', quote: privateText, item: { ...personalItem, type: 'pro' }, reminders: [] }], 'tutor');
    const duplicateId = duplicate.extraction.entries[0].eventId;
    const matched = f.service.match(duplicateId, { requestId: randomUUID(), expectedRevision: '1', targetId: human.id, expectedTargetRevision: human.revision, decision: 'same' });
    assert.equal(matched.item.createdBy, 'owner'); assert.equal(matched.item.type, 'perso');
    const matchedReplay = f.service.extractions.extract(duplicateIdentity, privateText, [], 'reader');
    assert.equal(matchedReplay.events[0].title, 'Occupé'); assert.deepEqual(matchedReplay.extraction.entries, []);
    assert.doesNotMatch(JSON.stringify(matchedReplay), /PRIVATE_APPOINTMENT/);

    for (const kind of ['reference', 'change'] as const) {
      const forbidden = source(randomUUID(), privateText);
      assert.throws(() => f.service.extractions.extract(forbidden, privateText, [{ kind, quote: privateText, reference: { kind: 'board', itemId: human.id },
        ...(kind === 'change' ? { expectedRevision: human.revision, item: { ...personalItem, type: 'pro' }, reminders: [] } : {}) } as CalendarProposalCandidate], 'coordinator'), /CALENDAR_PERSONAL_READ_ONLY/);
      assert.equal(f.service.extractions.find(forbidden), null);
    }
  } finally { await f.close(); }
});

test('one message can produce two appointments in source order; an empty extraction is also durable', async () => {
  const f = await fixture();
  try {
    const value = "Démo jeudi 14 h. zephyr jeudi 9 h.";
    const result = f.service.extractions.extract(source(randomUUID(), value), value, [candidate('Demo', 'Démo jeudi 14 h.'),
      { ...candidate("zephyr", "zephyr jeudi 9 h."), item: { ...item, title: "zephyr", start: '2026-10-29T09:00:00+01:00' } } as CalendarProposalCandidate], 'coordinator');
    assert.deepEqual(result.extraction.entries.map(e => e.ordinal), [1, 2]);
    assert.ok(result.extraction.entries[0].id.endsWith('#1')); assert.ok(result.extraction.entries[1].id.endsWith('#2'));
    const empty = source(); f.service.extractions.extract(empty, text, [], 'reader');
    assert.equal(f.service.extractions.extract(empty, text, [candidate()], 'coordinator').extraction.entries.length, 0);
    assert.equal(f.service.store.items().length, 2);
  } finally { await f.close(); }
});

test('two real SQLite writers racing with different interpretations produce one extraction and one item', async () => {
  const f = await fixture();
  try {
    const src = source(), child = join(f.root, 'writer.mjs');
    const module = (name: string) => JSON.stringify(new URL(`../server/${name}.ts`, import.meta.url).href);
    await writeFile(child, `import {BoardStore} from ${module('store')};import {CalendarService} from ${module('calendar')};const db=new BoardStore(process.argv[2]);const c=new CalendarService({home:'/synthetic',dataDir:'/synthetic',demo:false,port:1234,config:{sessionRoots:[]}},db.db,{learning:async()=>{throw Error('unused')},routines:async()=>[],setTodayAction:async()=>{}});const r=c.extractions.extract(${JSON.stringify(src)},${JSON.stringify(text)},[{kind:'create',quote:${JSON.stringify(text)},item:{...${JSON.stringify(item)},title:process.argv[3]},reminders:[]}],'reader');console.log(JSON.stringify(r.extraction.entries));db.close();`);
    // Resolved like any import, so a worktree under the main checkout finds its node_modules (not only a folder that has its own).
    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const outcomes = await Promise.all(['Demo', 'Demonstration'].map(title => promisify(execFile)(process.execPath, ['--import', loader, child, f.path, title])));
    assert.equal(outcomes[0].stdout.trim(), outcomes[1].stdout.trim()); assert.equal(f.service.store.items().length, 1);
    assert.equal((f.db.db.prepare('SELECT COUNT(*) n FROM calendar_extractions').get() as any).n, 1);
  } finally { await f.close(); }
});

test('a GitHub deadline and a meeting for the same issue on the same day remain distinct; explicit identity adds provenance only', async () => {
  const f = await fixture();
  try {
    const due = deadline(); f.service.github.replace({ kind: 'project', projectId: 'project' }, [due]);
    f.service.extractions.extract(source(), text, [{ ...candidate(), item: { ...item, link: due.link } } as CalendarProposalCandidate], 'coordinator');
    const view = await f.service.snapshot(range);
    assert.equal(view.events.length, 2);
    assert.equal(view.events.find(e => e.source === 'board')!.proposal?.matchCandidates?.[0].id, due.id);
    const explicit = f.service.extractions.extract(source(), text, [{ kind: 'reference', quote: text, reference: { kind: 'github', identity: due.github! } }], 'reader');
    assert.equal(explicit.extraction.entries[0].eventId, due.id); assert.equal((await f.service.snapshot(range)).events.length, 2);
    const github = (await f.service.snapshot(range)).events.find(e => e.id === due.id)!;
    assert.equal(github.additionalProvenance?.length, 1); assert.equal(github.provenance.label, 'GitHub'); assert.equal(github.start, due.start);
    const tools = await f.service.agentList(range);
    assert.ok(tools.eventReferences.some(e => e.reference.kind === 'github'));
    const settings = f.service.store.settings(); f.service.settings({ expectedVersion: settings.version, calendars: [{ id: 'github', enabled: true, agentAccess: 'busy' }] });
    assert.ok((await f.service.agentList(range)).eventReferences.every(e => e.reference.kind !== 'github'));
  } finally { await f.close(); }
});

test('matching titles suggest a comparison, without merging; human same/distinct decisions are revision-checked and replayable', async () => {
  const f = await fixture();
  try {
    const existing = f.service.create({ requestId: randomUUID(), item, reminders: [] }).item;
    f.service.extractions.extract(source(), text, [candidate()], 'reader');
    const proposed = f.service.store.items().find(e => e.proposal)!;
    assert.equal((await f.service.snapshot(range)).events.length, 2);
    const no = { requestId: randomUUID(), expectedRevision: proposed.revision, targetId: existing.id, expectedTargetRevision: existing.revision, decision: 'distinct' };
    const distinct = f.service.match(proposed.id, no); assert.equal(distinct.item.proposal?.matchCandidates?.length, 0);
    assert.equal(f.service.match(proposed.id, no).replayed, true);
    assert.throws(() => f.service.match(proposed.id, { ...no, requestId: randomUUID(), decision: 'same' }), /CALENDAR_REVISION_CONFLICT/);
    const same = { ...no, requestId: randomUUID(), expectedRevision: distinct.item.revision, decision: 'same' };
    assert.equal(f.service.match(proposed.id, same).item.id, existing.id);
    assert.equal(f.service.match(proposed.id, same).replayed, true);
    assert.equal((await f.service.snapshot(range)).events.length, 1);
    assert.equal((await f.service.snapshot(range)).events[0].additionalProvenance?.length, 1);
    assert.equal(f.service.store.item(existing.id).start, item.start);
  } finally { await f.close(); }
});

test('a referenced change remains a proposal; accepting it checks the target revision and cannot write GitHub', async () => {
  const f = await fixture();
  try {
    const original = f.service.create({ requestId: randomUUID(), item, reminders: [] }).item;
    f.service.extractions.extract(source(), text, [{ kind: 'change', quote: text, reference: { kind: 'board', itemId: original.id }, expectedRevision: original.revision,
      item: { ...item, start: '2026-10-30T14:00:00+01:00' }, reminders: [] }], 'reader');
    const proposal = f.service.store.items().find(e => e.proposal)!;
    assert.equal(f.service.store.item(original.id).start, item.start);
    const input = { requestId: randomUUID(), expectedRevision: proposal.revision, changes: { state: 'planned' } };
    assert.equal((await f.service.update(proposal.id, input)).item.id, original.id);
    assert.equal(f.service.store.item(original.id).start, '2026-10-30T14:00:00+01:00');
    assert.equal((await f.service.update(proposal.id, input)).replayed, true);
    const due = deadline(); f.service.github.replace({ kind: 'project', projectId: 'project' }, [due]);
    const proposed = f.service.extractions.extract(source(), text, [{ kind: 'change', quote: text, reference: { kind: 'github', identity: due.github! }, expectedRevision: due.revision,
      item: { ...item, start: '2026-10-30' , allDay: true }, reminders: [] }], 'coordinator');
    await assert.rejects(f.service.update(proposed.extraction.entries[0].eventId, { requestId: randomUUID(), expectedRevision: '1', changes: { state: 'planned' } }), /CALENDAR_SOURCE_READ_ONLY/);
    assert.equal(f.service.github.events()[0].start, due.start);
  } finally { await f.close(); }
});

test('GitHub dates keep their source identity when moved, disappear after a successful deletion, and survive a failed sync', async () => {
  const f = await fixture();
  try {
    let date: string | null = '2026-10-29', failed = false, textOnly = false, partial = false, startDate: string | null = null;
    const runtime = { ...f.runtime, config: { sessionRoots: [], github: { owner: 'example', project: 1, repository: 'example/project' } } };
    const calls: string[][] = [];
    const run = async (_: string, args: string[]) => {
      calls.push(args); if (failed) throw Error('offline');
      if (args[0] === 'project') return { id: 'project' };
      if (args[1] !== 'graphql') return [{ number: 7, title: 'Release', html_url: 'https://github.com/example/project/milestone/7', due_on: date ? `${date}T00:00:00Z` : null, state: 'open' }];
      return { ...(partial ? { errors: [{ message: 'Synthetic partial response' }] } : {}), data: { node: { id: 'project', title: 'Project', url: 'https://github.com/orgs/example/projects/1', items: { totalCount: 1,
        pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: 'issue-item', content: { title: 'Demo', url: 'https://github.com/example/project/issues/1', state: 'OPEN', repository: { nameWithOwner: 'example/project' } },
          target: textOnly ? { __typename: 'ProjectV2ItemFieldTextValue', text: 'Tomorrow', field: { id: 'text', dataType: 'TEXT' } } : { __typename: 'ProjectV2ItemFieldDateValue', date, field: { id: 'target', dataType: 'DATE' } },
          start: startDate ? { __typename: 'ProjectV2ItemFieldDateValue', date: startDate, field: { id: 'start', dataType: 'DATE' } } : null }] } } } };
    };
    const github = new CalendarGitHub(f.service.store, runtime, undefined, run);
    await github.sync(true); const ids = github.events().map(e => e.id); assert.equal(ids.length, 2);
    date = '2026-10-30'; await github.sync(true); assert.deepEqual(github.events().map(e => e.id), ids); assert.ok(github.events().every(e => e.start === date));
    failed = true; await github.sync(true); assert.equal(github.events().length, 2); assert.ok(github.snapshot().scopes.every(s => s.state === 'stale'));
    const reopened = new CalendarGitHub(f.service.store, runtime, undefined, run); assert.deepEqual(reopened.events(), github.events());
    failed = false; partial = true; date = null; await github.sync(true);
    assert.equal(github.events().length, 1); assert.equal(github.events()[0].sourceState, 'stale', 'Partial project data cannot remove its old date');
    partial = false;
    failed = false; date = null; await github.sync(true); assert.equal(github.events().length, 0); assert.ok(github.snapshot().scopes.every(s => s.state === 'current'));
    textOnly = true; await github.sync(true); assert.equal(github.events().length, 0);
    startDate = '2026-10-28'; await github.sync(true);
    assert.equal(github.events().length, 1); assert.equal(github.events()[0].github?.kind, 'project-date');
    assert.equal((github.events()[0].github as any).fieldId, 'start');
    assert.equal(github.events()[0].due, null, 'A start date is not an invented deadline');
    assert.ok(calls.every(args => !args.join(' ').includes('mutation') && !args.includes('item-edit')));
    await github.shutdown(); await reopened.shutdown();
  } finally { await f.close(); }
});

test('Codex fallback identity uses original UTF-8 byte position, independent of batch index', () => {
  const row = { type: 'response_item', timestamp: '2026-10-26T08:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } };
  const id = nativeCoordinates('codex', sessionId, row, 183);
  assert.equal(id.messageId, `sha256:${calendarHash(['codex', sessionId, row.timestamp, 183])}`);
  assert.notEqual(nativeCoordinates('codex', sessionId, row, 184).messageId, id.messageId);
  assert.equal(nativeCoordinates('codex', sessionId, { ...row, payload: { ...row.payload, id: 'native-message' } }, 184).messageId, 'native-message');
  assert.throws(() => nativeCoordinates('claude', sessionId, row, 183), /CALENDAR_NATIVE_ID_MISSING/);
});

test('Coach and Tutor proposals verify their own human event and exact native transport, including injected user-role envelopes', async () => {
  const f = await fixture();
  const agents = new PersonalAgentRuntime(f.db.db, [{ role: 'coach', directory: f.root }, { role: 'tutor', directory: f.root }], async () => { throw Error('disabled'); }, { enabled: false });
  try {
    const event = agents.humanMessage('coach', { requestId: randomUUID(), text });
    const nativeId = agents.snapshot('coach').nativeId, file = join(f.root, 'role.jsonl'), messageId = randomUUID();
    const prompt = machinePrompt('Human event ' + JSON.stringify(event));
    await writeFile(file, JSON.stringify({ type: 'user', turnOrigin: 'task_notification', uuid: messageId, sessionId: nativeId, timestamp: '2026-10-26T08:00:00Z',
      message: { role: 'user', content: prompt } }) + '\n');
    const messages = new CalendarMessages(f.service.store, new CompanionStore(f.db.db), async () => ({ session: {} as any, path: file }));
    f.service.setMessages(messages);
    messages.recordPersonalPrompt(event, 'coach', nativeId, prompt);
    const request = { requestId: randomUUID(), source: { conversationId: `claude:${nativeId}`, messageId: event.id }, events: [candidate()] };
    const receipt = await f.service.proposePersonal(request, 'coach', nativeId);
    assert.equal(receipt.extraction.source.messageId, messageId); assert.equal(receipt.extraction.createdBy, 'coach');
    await assert.rejects(f.service.proposePersonal(request, 'tutor', nativeId), /CALENDAR_HUMAN_SOURCE_REQUIRED/);
    const automatic = agents.enqueue('coach', { type: 'evidence', source: 'agent', key: randomUUID(), payload: { text } });
    await assert.rejects(f.service.proposePersonal({ ...request, source: { ...request.source, messageId: automatic.id } }, 'coach', nativeId), /CALENDAR_HUMAN_SOURCE_REQUIRED/);
  } finally { await agents.shutdown(); await f.close(); }
});
