import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sharedThreadEntries, threadChatText } from '../shared/comment-threads';
import { noteThreadUrl, type NoteAuthor, type PageNote } from '../shared/page-notes';
import { PageNotes } from '../server/page-notes';
import { CommentChat } from '../server/comment-chat';
import { commentSection, nativeCommentSection } from '../server/comment-section';
import { createThreadDraftStore, threadDraftKey } from '../src/lib/threadDrafts';
import { createColumnStore } from '../src/lib/columns';
import { overSixLines, referenceParts, threadKey } from '../src/lib/commentThreads';
import { createApi } from '../server/app';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { NativeChat } from '../server/native-chat';
import { NativeApps } from '../server/native-apps';
import type { AgentSession } from '../shared/contracts';

const human: NoteAuthor = { kind: 'owner' };
const agent: NoteAuthor = { kind: 'agent', provider: 'codex', sessionId: `codex:${randomUUID()}`, name: 'Sample agent' };
const words = (count: number, label = 'sample') => Array.from({ length: count }, (_, i) => `${label}${i}`).join(' ');
function fixture() {
  const db = new DatabaseSync(':memory:'), notes = new PageNotes(db, () => '2026-11-06T16:30:00Z');
  const add = (text: string, replyTo?: string, author = human, askAgent = author.kind === 'owner') => notes.create('sample-page', {
    requestId: randomUUID(), pageVersion: 3, kind: replyTo ? 'reply' : 'comment', text, replyTo, askAgent,
  }, author);
  const root = add(words(23, 'question'));
  const middle = add('Correction: the sample limit is eight. ' + words(158), root.id, agent);
  const last = add(words(152, 'latest'), root.id, agent);
  return { db, notes, add, root, middle, last };
}
function disk() {
  const rows = new Map<string, string>();
  return { rows, getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => { rows.set(key, value); }, removeItem: (key: string) => { rows.delete(key); } };
}

test('one-entry and three-entry cards have the same explicit height and preview only the question and latest reply', async () => {
  const { ThreadCard } = await import('../src/components/PageNotes');
  const { I18nProvider } = await import('../src/i18n');
  const f = fixture();
  try {
    const state = { active: null, panelOpen: false } as never;
    const render = (replies: PageNote[]) => renderToStaticMarkup(createElement(I18nProvider, null, createElement(ThreadCard, { note: f.root, replies, state })));
    const short = render([]), long = render([f.middle, f.last]);
    assert.equal(/height:(\d+)px/.exec(short)?.[1], /height:(\d+)px/.exec(long)?.[1]);
    assert.match(short, /0 replies/); assert.match(long, /2 replies/);
    assert.ok(long.includes(f.root.text)); assert.ok(long.includes(f.last.text));
    assert.ok(!long.includes(f.middle.text), 'The middle correction stays in the full thread, outside the compact preview');
  } finally { f.db.close(); }
});

test('folding depends on six rendered lines, including short text with many newlines', () => {
  assert.equal(overSixLines(6 * 25.5, 25.5), false);
  assert.equal(overSixLines(7 * 25.5, 25.5), true);
  assert.equal(overSixLines(800, 25.5), true);
  assert.equal(overSixLines(0, 0), false);
  const text = 'Compare codex@7b8d67e456 tools/src/tool_search.rs:172 and hermes-agent@ca43606920 tools/tool_search_catalog.py:145-208 with atlas_app#1147.';
  const parts = referenceParts(text);
  assert.equal(parts.map(part => part.text).join(''), text);
  assert.deepEqual(parts.filter(part => part.reference).map(part => part.text), [
    'codex@7b8d67e456 tools/src/tool_search.rs:172', 'hermes-agent@ca43606920 tools/tool_search_catalog.py:145-208', 'atlas_app#1147',
  ]);
});

test('reader keys never run while typing or with a modifier', () => {
  for (const key of ['Escape', 'ArrowDown', 'ArrowUp', 'o']) {
    assert.equal(threadKey(key, true), null); assert.equal(threadKey(key, false, true), null);
  }
  assert.equal(threadKey('Escape', false), 'close'); assert.equal(threadKey('ArrowDown', false), 'next');
  assert.equal(threadKey('ArrowUp', false), 'previous'); assert.equal(threadKey('o', false), 'open');
  assert.equal(threadKey('Enter', false), null);
});

test('each exact draft survives a thread switch, closing, reopening and a new store after reload', () => {
  const storage = disk(), store = createThreadDraftStore(() => storage);
  const first = threadDraftKey('page', 'sample', 'one'), second = threadDraftKey('page', 'sample', 'two');
  const text = '  Keep this exact draft.\n\nSpaces stay.  \n';
  store.write(first, text); store.write(second, 'Other thread.');
  assert.equal(store.read(first), text); assert.equal(store.read(second), 'Other thread.');
  const reloaded = createThreadDraftStore(() => storage);
  assert.equal(reloaded.read(first), text);
  reloaded.write(first, '');
  assert.equal(createThreadDraftStore(() => storage).read(first), '');
  assert.equal(reloaded.read(second), 'Other thread.');
  assert.notEqual(threadDraftKey('artifact', 'sample', 'one'), first);
  const unavailable = createThreadDraftStore(() => { throw Error('Storage unavailable'); });
  unavailable.write(first, text); assert.equal(unavailable.read(first), text);
});

test('the thread panel uses the existing column store with a remembered 560 px default and storage failure handling', () => {
  const storage = disk(), store = createColumnStore(() => storage);
  assert.equal(store.width('commentThread'), 560);
  store.setWidth('commentThread', 480);
  assert.equal(createColumnStore(() => storage).width('commentThread'), 480);
  const unavailable = createColumnStore(() => { throw Error('Storage unavailable'); });
  unavailable.setWidth('commentThread', 620); assert.equal(unavailable.width('commentThread'), 620);
});

test('chat context contains every shared entry in order, the middle correction, author, time, title, section and version', () => {
  const f = fixture();
  try {
    const kept = f.add('Synthetic kept words.', f.root.id, human, false);
    const batched = f.add('Synthetic batched words.', f.root.id, human, false);
    f.db.prepare('INSERT INTO note_batch_claims VALUES(?,?)').run(batched.id, randomUUID());
    const entries = sharedThreadEntries(f.notes.thread(f.root.id));
    assert.deepEqual(entries.map(entry => entry.id), [f.root.id, f.middle.id, f.last.id, batched.id]);
    const message = threadChatText({ title: 'Sample page', section: 'One sample step', pageVersion: 3, fromNote: { pageId: 'sample-page', noteId: f.root.id }, entries });
    assert.ok(message.indexOf(f.root.text) < message.indexOf(f.middle.text));
    assert.ok(message.indexOf(f.middle.text) < message.indexOf(f.last.text));
    assert.ok(message.includes('Correction: the sample limit is eight.')); assert.ok(!message.includes(kept.text));
    assert.match(message, /Sample page/); assert.match(message, /Section: One sample step/); assert.match(message, /Page version: 3/);
    assert.match(message, /Sample agent · 2026-11-06T16:30:00Z/); assert.ok(message.endsWith('Continue here: '));
  } finally { f.db.close(); }
});

test('the section comes from the heading before the exact passage, with inline markup and entities', () => {
  const html = '<h1>Sample page</h1><h2>First &amp; second</h2><p>A <strong>shared</strong> passage.</p><h2>Later</h2><p>Another passage.</p>';
  assert.equal(commentSection(html, { exact: 'A shared passage.' }, 'Sample page'), 'First & second');
  assert.equal(commentSection(html, { exact: 'Another passage.' }, 'Sample page'), 'Later');
  assert.equal(commentSection(html, { exact: 'Not present.' }, 'Sample page'), 'Sample page');
  assert.equal(commentSection(html, undefined, 'Sample page'), 'Sample page');
  assert.equal(nativeCommentSection({ schema: 'master-board.document/1', lang: 'en', blocks: [
    { type: 'heading', id: 'one', level: 2, text: 'Native step' },
    { type: 'text', id: 'two', markdown: 'A **shared** passage calls `sample_tool`.' },
  ] }, { exact: 'A shared passage calls sample_tool.' }, 'Sample document'), 'Native step');
});

test('concurrent sends share one admission, while a changed packet or stale preview is refused', async () => {
  const f = fixture(); let sends = 0, release!: (value: { turnId: string }) => void;
  const gate = new Promise<{ turnId: string }>(resolve => { release = resolve; });
  const target = 'codex:' + randomUUID();
  const stable = new CommentChat(f.db, f.notes, { place: async () => ({ title: 'Sample page', section: 'Sample step', target: { sessionId: target, name: 'Sample agent' } }),
    send: async () => { sends++; return gate; } });
  try {
    const preview = await stable.preview(f.root.id), input = { requestId: randomUUID(), expectedRevision: preview.revision, continuation: 'One message.' };
    const one = stable.send(f.root.id, input), two = stable.send(f.root.id, input);
    assert.equal(one, two);
    assert.throws(() => stable.send(f.root.id, { ...input, continuation: 'Changed.' }), /NOTE_REQUEST_CONFLICT/);
    await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(sends, 1);
    release({ turnId: randomUUID() }); assert.deepEqual(await one, await two);
    const old = await stable.preview(f.root.id); f.add('A newly shared correction.', f.root.id);
    await assert.rejects(stable.send(f.root.id, { requestId: randomUUID(), expectedRevision: old.revision, continuation: 'Stale draft.' }), /NOTE_CHAT_CHANGED/);
    assert.equal(sends, 1);
  } finally { f.db.close(); }
});

test('opening and cancelling a chat draft writes no packet, turn or continuation', async () => {
  const f = fixture(); let sends = 0;
  const chat = new CommentChat(f.db, f.notes, { place: async () => ({ title: 'Sample page', section: 'Sample step', target: { sessionId: agent.kind === 'agent' ? agent.sessionId : '', name: 'Sample agent' } }),
    send: async () => { sends++; return { turnId: randomUUID() }; } });
  try {
    const before = f.db.prepare('SELECT COUNT(*) AS n FROM note_chat_sends').get();
    await chat.preview(f.root.id); await chat.preview(f.root.id);
    assert.deepEqual(f.db.prepare('SELECT COUNT(*) AS n FROM note_chat_sends').get(), before);
    assert.equal(sends, 0); assert.equal(f.notes.get(f.root.id).continuedInChat, null); assert.equal(chat.receipt(f.root.id), null);
  } finally { f.db.close(); }
});

test('Send records one continuation, retries a lost receipt with the same packet and links both ways', async () => {
  const f = fixture(), turnId = randomUUID(), target = agent.kind === 'agent' ? agent.sessionId : '';
  const sent: { requestId: string; text: string; fromNote: unknown }[] = [];
  let lose = true;
  const chat = new CommentChat(f.db, f.notes, { place: async () => ({ title: 'Sample page', section: 'Sample step', target: { sessionId: target, name: 'Sample agent' } }),
    send: async (_target, input) => { sent.push(input); if (lose) { lose = false; throw Error('Synthetic lost acknowledgement'); } return { turnId }; } });
  try {
    const preview = await chat.preview(f.root.id), input = { requestId: randomUUID(), expectedRevision: preview.revision, continuation: 'Compare the sample settings.' };
    await assert.rejects(chat.send(f.root.id, input), /lost acknowledgement/);
    assert.equal(f.notes.get(f.root.id).continuedInChat, null);
    f.add('A later shared note.', f.root.id);
    const receipt = await chat.send(f.root.id, input);
    assert.deepEqual(sent[0], sent[1], 'A retry never rebuilds context or loses the middle correction');
    assert.notEqual(sent[0].requestId, f.root.id); assert.ok(sent[0].text.includes(f.middle.text));
    assert.deepEqual(sent[0].fromNote, { pageId: f.root.pageId, noteId: f.root.id });
    assert.deepEqual(await chat.send(f.root.id, input), receipt); assert.equal(sent.length, 2);
    assert.deepEqual(f.notes.get(f.root.id).continuedInChat, { turnId, at: receipt.at });
    assert.ok(receipt.url.endsWith(`#turn-${turnId}`)); assert.ok(noteThreadUrl(receipt.fromNote).endsWith(`#note-${f.root.id}`));
    assert.deepEqual(chat.receipt(f.root.id), receipt);
    const messages = [{ id: 'native-user', role: 'user' as const, text: sent[0].text.trim(), createdAt: receipt.at }];
    assert.deepEqual(chat.decorate(target, messages)[0].fromNote, receipt.fromNote);
    assert.equal(chat.decorate(target, messages)[0].chatTurnId, turnId);
    assert.equal(chat.decorate('codex:' + randomUUID(), messages)[0].fromNote, undefined);
    const reopened = new PageNotes(f.db); assert.deepEqual(reopened.get(f.root.id).continuedInChat, f.notes.get(f.root.id).continuedInChat);
    assert.throws(() => chat.send(f.root.id, { ...input, continuation: 'Different words' }), /NOTE_REQUEST_CONFLICT/);
    assert.throws(() => chat.send(f.root.id, { ...input, requestId: f.root.id }), /NOTE_REQUEST_CONFLICT/);
    assert.equal(f.notes.thread(f.root.id).length, 4, 'Chat replies never become comments');
  } finally { f.db.close(); }
});

test('an observer cannot send or record continuedInChat; an accepted local send uses the addressed native agent', async () => {
  const home = await mkdtemp(join(tmpdir(), 'comment-route-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, demo: true, port: 0, config: { sessionRoots: [] } }, store);
  const app = createApi(service), nativeId = randomUUID(), target = `codex:${nativeId}`;
  const page = service.pages.publish({ id: 'synthetic-thread-route', title: 'Sample discussion', project: 'master-board', purpose: 'explain', origin: 'work', html: '<h1>Sample discussion</h1><h2>Sample section</h2><p>A passage.</p>' }, { provider: 'codex', sessionId: nativeId, path: null });
  const root = service.pageNotes.create(page.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Sample question.', askAgent: true, anchor: { selector: { exact: 'A passage.' } } }, human);
  let sends = 0; const turnId = randomUUID();
  service.nativeChat.accept = async (to, raw) => { sends++; assert.equal(to, target); assert.notEqual((raw as { requestId: string }).requestId, root.id); return { requestId: (raw as { requestId: string }).requestId, turnId }; };
  const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5176', 'X-Master-Board-Action': 'local' };
  try {
    const preview = await service.commentChat.preview(root.id);
    assert.equal(preview.section, 'Sample section');
    const body = JSON.stringify({ requestId: randomUUID(), expectedRevision: preview.revision, continuation: 'Keep going.' });
    const path = `/api/companion/note-threads/${root.id}/send`;
    assert.equal((await app.request(path, { method: 'POST', headers: { ...headers, Cookie: 'mb_observer=1' }, body })).status, 403);
    assert.equal((await app.request(path, { method: 'POST', headers: { ...headers, Origin: 'https://example.test' }, body })).status, 403);
    assert.equal(sends, 0); assert.equal(service.pageNotes.get(root.id).continuedInChat, null);
    assert.equal((await app.request(path, { method: 'POST', headers, body })).status, 202);
    assert.equal((await app.request(path, { method: 'POST', headers, body })).status, 202); assert.equal(sends, 1);
    assert.equal(service.pageNotes.get(root.id).continuedInChat?.turnId, turnId);
  } finally { await service.nativeChat.shutdown(); await service.workflowRepair.shutdown(); store.close(); await rm(home, { recursive: true, force: true }); }
});

test('a queued continuation reserves its real native turn and preserves fromNote across acceptance, execution and retry', async () => {
  const home = await mkdtemp(join(tmpdir(), 'comment-native-')), path = join(home, 'sample.jsonl'), db = new DatabaseSync(':memory:');
  await writeFile(path, '{"type":"user","text":"Sample history"}\n');
  const nativeId = randomUUID(), id = `codex:${nativeId}`;
  const session = { id, nativeId, provider: 'codex', directory: home, title: 'Sample agent', spawnedBy: null } as AgentSession;
  let finish!: () => void;
  const chat = new NativeChat(db, { home, dataDir: home, demo: false, port: 0, config: { sessionRoots: [] } }, new NativeApps(home, true), {
    reference: async () => ({ session, path }), settings: async () => ({ sandbox: 'read-only' }),
    owner: async () => ({ owner: 'none', reason: null, pids: [] }), retained: () => {}, blocked: () => false,
    openTerminal: async () => { throw Error('No app or real process in this test'); },
  }, async input => new Promise(resolve => { finish = () => resolve({ status: 'completed' }); input.signal.addEventListener('abort', () => resolve({ status: 'interrupted' }), { once: true }); }));
  try {
    await chat.accept(id, { requestId: randomUUID(), text: 'The agent is already working.' });
    for (let i = 0; i < 100 && (await chat.snapshot(id)).turn?.status !== 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal((await chat.snapshot(id)).turn?.status, 'running');
    const input = { requestId: randomUUID(), text: 'Sample complete thread.', fromNote: { pageId: 'sample', noteId: randomUUID() } };
    const receipt = await chat.accept(id, input);
    assert.ok(receipt.turnId); assert.deepEqual(await chat.accept(id, input), receipt);
    const queued = (await chat.snapshot(id)).queue.find(item => item.id === input.requestId);
    assert.equal(queued?.turnId, receipt.turnId); assert.deepEqual(queued?.fromNote, input.fromNote); assert.equal(queued?.canSendNow, false);
    finish();
    for (let i = 0; i < 100; i++) {
      const state = await chat.snapshot(id);
      if (state.turn?.id === receipt.turnId && state.turn.status === 'running') break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const turn = (await chat.snapshot(id)).turn;
    assert.equal(turn?.id, receipt.turnId); assert.deepEqual(turn?.fromNote, input.fromNote);
    assert.deepEqual(await chat.accept(id, input), receipt); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM native_chat_turns').get()?.n, 2);
    finish();
  } finally { await chat.shutdown(); db.close(); await rm(home, { recursive: true, force: true }); }
});

test('Notes comments use their own store, revision and browser mutation guard', async () => {
  const home = await mkdtemp(join(tmpdir(), 'note-comment-route-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, demo: true, port: 0, config: { sessionRoots: [] } }, store), app = createApi(service);
  const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5176', 'X-Master-Board-Action': 'local' };
  try {
    const note = service.notes.create({ requestId: randomUUID(), text: 'Sample saved note.' });
    const path = `/api/notes/${note.id}/comments`, input = { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Sample note discussion.', askAgent: false };
    const body = JSON.stringify(input);
    assert.equal((await app.request(path, { method: 'POST', headers: { ...headers, Cookie: 'mb_observer=1' }, body })).status, 403);
    const response = await app.request(path, { method: 'POST', headers, body }); assert.equal(response.status, 200);
    const saved = await response.json() as PageNote; assert.equal(saved.store, 'note');
    assert.equal((await (await app.request(path, { method: 'POST', headers, body })).json() as PageNote).id, saved.id);
    service.pageNotes.create(note.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Separate page discussion.' }, human);
    const snapshot = await (await app.request(path)).json() as { notes: PageNote[] };
    assert.deepEqual(snapshot.notes.map(entry => entry.id), [saved.id]);
    assert.equal((await app.request(path, { method: 'POST', headers, body: JSON.stringify({ ...input, requestId: randomUUID(), pageVersion: 99 }) })).status, 409);
  } finally { await service.nativeChat.shutdown(); await service.workflowRepair.shutdown(); store.close(); await rm(home, { recursive: true, force: true }); }
});
