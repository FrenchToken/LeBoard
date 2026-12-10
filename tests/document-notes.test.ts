import { useSyntheticProjects, syntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import type { ArtifactManifest } from '../shared/artifacts';
import type { AgentSession } from '../shared/contracts';
import type { MainAgentEntry } from '../shared/main-agents';
import type { NoteDelivery, PageNote } from '../shared/page-notes';

const maker = `claude:${randomUUID()}`, manager = `claude:${randomUUID()}`;
const origin = 'http://127.0.0.1:47831';
const manifest: ArtifactManifest = { schema: 'master-board.artifact/1', id: 'synthetic-notes', title: 'Synthetic document', kind: 'explanation',
  summary: 'Synthetic prose for comments.', document: 'document.json', creator: { provider: 'claude', nativeId: maker.slice(7) },
  project: 'atlas', links: [], questions: [], conceptIds: [] };

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'document-notes-')), bundle = join(home, 'bundle'); mkdirSync(bundle);
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'text', id: 'prose', markdown: 'The synthetic ledger keeps each saved row.' }] }));
  const db = new BoardStore(join(home, 'board.sqlite'));
  const service = new BoardService({ home, dataDir: join(home, 'data'), demo: true, port: 47831,
    config: { defaultsProfile: 'legacy', sessionRoots: [], projects: syntheticProjects, personal: { learningRoot: join(home, 'learning'), memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] } } } as never, db);
  const sessions = new Map<string, AgentSession>();
  const native = service.native as unknown as { reference(id: string): Promise<unknown>; references(): Promise<unknown[]> };
  native.reference = async id => sessions.has(id) ? { session: sessions.get(id) } : null;
  native.references = async () => [...sessions.values()].map(session => ({ session }));
  let entries: MainAgentEntry[] = [];
  service.mainAgents.snapshot = () => ({ version: 1, entries });
  const sent: { target: string; text: string; id: string; humanAt: string | null }[] = [];
  let result: (target: string) => { state: NoteDelivery['state']; code: string | null } = () => ({ state: 'queued', code: null });
  (service as unknown as { sendQuestionAnswer(target: string, text: string, id: string, humanAt: string | null): Promise<unknown> }).sendQuestionAnswer = async (target, text, id, humanAt) => {
    sent.push({ target, text, id, humanAt }); return result(target);
  };
  const app = createApi(service);
  const post = (path: string, body: unknown) => app.request(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Master-Board-Action': 'local' }, body: JSON.stringify(body) });
  const add = (revision: string, patch = {}) => service.addDocumentNote(manifest.id, { requestId: randomUUID(), revision, kind: 'comment', text: 'Explain the synthetic row.', askAgent: true, ...patch });
  return { home, bundle, service, app, db, sent, sessions, post, add,
    owners(next: MainAgentEntry[]) { entries = next; }, sendResult(next: typeof result) { result = next; },
    close() { db.close(); rmSync(home, { recursive: true, force: true }); } };
}
const main = (label: string, sessionId = manager, backing: MainAgentEntry['backing'] = { kind: 'session', sessionId }) =>
  ({ id: label, label, sessionId, backing, provider: sessionId.startsWith('codex:') ? 'codex' : 'claude', order: 0, removable: true } as MainAgentEntry);

test('document note APIs keep exact revisions, separate page ids, preserve threads and enforce local writes', async () => {
  const f = fixture();
  try {
    const page = f.service.pages.publish({ id: manifest.id, title: 'Synthetic page', html: '<p>A separate page.</p>', project: 'atlas', purpose: 'explain', origin: 'work' }, { provider: 'claude', sessionId: maker.slice(7), path: null });
    const first = f.service.artifacts.register(manifest, f.bundle).artifact;
    const current = f.service.artifacts.register({ ...manifest, title: 'Revised synthetic document' }, f.bundle).artifact;
    const input = { requestId: randomUUID(), revision: first.revision, kind: 'comment', text: 'Synthetic kept comment.', askAgent: false, anchor: { selector: { exact: 'saved row', prefix: 'each ' } } };
    const response = await f.post(`/api/artifacts/${manifest.id}/notes`, input); assert.equal(response.status, 200);
    const note = await response.json() as PageNote;
    assert.equal(note.store, 'artifact'); assert.equal(note.revision, first.revision); assert.equal(note.pageVersion, 1);
    assert.equal((await f.post(`/api/artifacts/${manifest.id}/notes`, input)).status, 200);
    await f.service.addPageNote(page.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Synthetic page comment.' });
    const get = async (store: string) => (await (await f.app.request(`${origin}/api/${store}/${manifest.id}/notes`)).json() as { notes: PageNote[] }).notes;
    assert.deepEqual((await get('artifacts')).map(n => n.id), [note.id]);
    assert.equal((await get('pages')).length, 1); assert.notEqual((await get('pages'))[0].id, note.id);
    const invalid = await f.post(`/api/artifacts/${manifest.id}/notes`, { ...input, requestId: randomUUID(), revision: '0'.repeat(64) });
    assert.equal(invalid.status, 404); assert.equal(f.service.pageNotes.list(manifest.id, 'artifact').length, 1);
    const denied = await f.app.request(`${origin}/api/artifacts/${manifest.id}/notes`, { method: 'POST', headers: { Origin: 'null', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' }, body: JSON.stringify(input) });
    assert.equal(denied.status, 403);
    const send = await f.post(`/api/page-notes/${note.id}/send`, {}); assert.equal(send.status, 200);
    assert.equal(f.sent.length, 1); assert.equal(f.sent[0].target, maker);
    assert.ok(f.sent[0].text.includes(`?read=1&revision=${first.revision}#note-${note.id}`), 'the exact revision preserves the catalogue URL query');
    assert.ok(f.sent[0].text.includes(first.revision)); assert.ok(f.sent[0].text.includes('"prefix":"each "'));
    await f.post(`/api/page-notes/${note.id}/send`, {}); assert.equal(f.sent.length, 1, 'late Send is idempotent');
    const reply = await f.service.agentPageNotes({ provider: 'claude', sessionId: maker.slice(7) }, { action: 'reply', requestId: randomUUID(), noteId: note.id, text: 'Synthetic answer.' }) as PageNote;
    assert.equal(reply.store, 'artifact'); assert.equal(reply.revision, current.revision);
    assert.equal(f.service.pageNotes.thread(note.id).length, 2);
    assert.equal(f.service.pageNotes.awaiting(maker).length, 0);
    const read = await f.service.agentPageNotes({ provider: 'claude', sessionId: maker.slice(7) }, { action: 'read', pageId: manifest.id, store: 'artifact' }) as { notes: PageNote[] };
    assert.equal(read.notes.length, 2);
    assert.equal((await f.post(`/api/page-notes/${note.id}`, { text: 'Edited synthetic question.' })).status, 200);
    assert.deepEqual(f.service.pageNotes.get(note.id).versions.map(v => v.text), [input.text]);
    assert.equal((await f.post(`/api/page-notes/${note.id}/status`, { status: 'resolved' })).status, 200);
    assert.equal(f.service.pageNotes.get(note.id).status, 'resolved');
  } finally { f.close(); }
});

test('a missing creator falls back only after a definite refusal, and tells the owner why', async () => {
  const f = fixture();
  try {
    const doc = f.service.artifacts.register(manifest, f.bundle).artifact;
    f.owners([main('atlas manager')]);
    f.sendResult(to => to === maker ? { state: 'blocked', code: 'NATIVE_HISTORY_UNAVAILABLE' } : { state: 'queued', code: null });
    const note = await f.add(doc.revision);
    assert.deepEqual(f.sent.map(s => s.target), [maker, manager]);
    assert.equal(note.delivery?.via, 'owner'); assert.equal(note.delivery?.owner, 'atlas');
    assert.ok(f.sent[1].text.includes('owner of atlas pages')); assert.ok(f.sent[1].text.includes(note.id));
    // A deleted Codex creator: its queue refuses with "thread not found" (Sol, PR 66). The owner gets it, once.
    f.sent.length = 0;
    f.sendResult(to => to === maker ? { state: 'blocked', code: 'ANSWER_QUEUE_THREAD_GONE' } : { state: 'queued', code: null });
    const gone = await f.add(doc.revision);
    assert.deepEqual(f.sent.map(s => s.target), [maker, manager]); assert.equal(gone.delivery?.via, 'owner');
    // Any other refusal may pass: it stays blocked on the creator, with no second destination.
    f.sent.length = 0;
    f.sendResult(() => ({ state: 'blocked', code: 'ANSWER_QUEUE_UNAVAILABLE' }));
    assert.equal((await f.add(doc.revision)).delivery?.state, 'blocked'); assert.equal(f.sent.length, 1);
    f.sent.length = 0;
    f.sendResult(() => ({ state: 'uncertain', code: 'SEND_PENDING' }));
    assert.equal((await f.add(doc.revision)).delivery?.state, 'uncertain'); assert.equal(f.sent.length, 1, 'uncertainty never triggers a second destination');
    f.sent.length = 0; f.sendResult(() => { throw Error('Synthetic transport failure'); });
    assert.equal((await f.add(doc.revision)).delivery?.state, 'uncertain'); assert.equal(f.sent.length, 1);
  } finally { f.close(); }
});

test('unknown creators route to the Tutor and Board manager, while an absent owner stays blocked and can be retried', async () => {
  const f = fixture();
  try {
    for (const [project, label, backing] of [
      ['learning', 'Tutor', { kind: 'role', role: 'tutor' }], ['master-board', 'Boardmanager', { kind: 'session', sessionId: manager }],
    ] as const) {
      const doc = f.service.artifacts.register({ ...manifest, project, creator: null }, f.bundle).artifact;
      f.owners([]);
      const blocked = await f.add(doc.revision);
      assert.equal(blocked.delivery?.state, 'blocked'); assert.equal(blocked.delivery?.code, 'NOTE_OWNER_NOT_FOUND');
      assert.equal(f.service.pageNotes.get(blocked.id).text, 'Explain the synthetic row.');
      f.owners([main(label, manager, backing)]);
      const sent = await f.service.sendPageNote(blocked.id);
      assert.equal(sent.delivery?.via, 'owner'); assert.equal(sent.delivery?.to, manager);
    }
    assert.equal(f.sent.length, 2);
  } finally { f.close(); }
});

test('a migrated Harness document without project or creator keeps the atlas manager as its owner', async () => {
  // Sol, PR 117: the old "harness" space routed such a document to the atlas manager. The library now files it under atlas by a
  // migration fact; the manifest still says nothing. The note must follow the library's project, not the empty manifest.
  const f = fixture();
  try {
    const { project: _declared, ...unfiled } = manifest;
    const doc = f.service.artifacts.register({ ...unfiled, title: 'Harness compaction notes', creator: null } as never, f.bundle).artifact;
    f.service.catalogueFacts.merge(`artifact:${manifest.id}`, { project: 'atlas', purpose: 'explain', topics: ['compaction'], source: 'migration' });
    assert.equal((await f.service.catalogue.entry(`artifact:${manifest.id}`))?.project, 'atlas');
    f.owners([main('atlas manager')]);
    const sent = await f.add(doc.revision);
    assert.equal(sent.delivery?.via, 'owner'); assert.equal(sent.delivery?.to, manager);
    assert.deepEqual(f.sent.map(s => s.target), [manager]);
  } finally { f.close(); }
});

test('a private document never falls back to a project owner, including a failed classification', async () => {
  const f = fixture();
  try {
    const doc = f.service.artifacts.register({ ...manifest, project: 'career' }, f.bundle).artifact;
    f.owners([main('atlas manager'), main('Boardmanager')]);
    f.sendResult(() => ({ state: 'blocked', code: 'NATIVE_HISTORY_UNAVAILABLE' }));
    const note = await f.add(doc.revision); assert.equal(note.delivery?.state, 'blocked');
    assert.deepEqual(f.sent.map(s => s.target), [maker]);
    f.sent.length = 0;
    const filed = f.service.artifacts.register(manifest, f.bundle).artifact;
    f.service.catalogueFacts.merge(`artifact:${manifest.id}`, { space: 'private', source: 'owner' });
    assert.equal((await f.add(filed.revision)).delivery?.state, 'blocked');
    assert.deepEqual(f.sent.map(s => s.target), [maker], 'a private filing overrides the public project');
    f.sent.length = 0;
    f.service.catalogue.entry = async () => { throw Error('Synthetic filing failure'); };
    assert.equal((await f.add(doc.revision)).delivery?.state, 'blocked'); assert.equal(f.sent.length, 0);
  } finally { f.close(); }
});

test('recovery never replays a Codex owner and keeps the original time for a Claude owner', async () => {
  const f = fixture();
  try {
    const doc = f.service.artifacts.register({ ...manifest, creator: null }, f.bundle).artifact;
    const input = { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Synthetic interrupted note.', askAgent: true };
    const note = f.service.pageNotes.create(doc.id, input, { kind: 'owner' }, { store: 'artifact', revision: doc.revision });
    f.owners([main('atlas manager', `codex:${randomUUID()}`)]);
    await f.service.resumePageNotes(); assert.equal(f.sent.length, 0);
    assert.equal(f.service.pageNotes.get(note.id).delivery?.state, 'uncertain');
    const next = f.service.pageNotes.create(doc.id, { ...input, requestId: randomUUID() }, { kind: 'owner' }, { store: 'artifact', revision: doc.revision });
    f.owners([main('atlas manager')]); await f.service.resumePageNotes();
    assert.equal(f.sent.length, 1); assert.equal(f.sent[0].humanAt, next.createdAt);
    await f.service.resumePageNotes(); assert.equal(f.sent.length, 1);
  } finally { f.close(); }
});

test('long thread context stays within the chat limit and preserves his full new comment', async () => {
  const f = fixture();
  try {
    const doc = f.service.artifacts.register(manifest, f.bundle).artifact;
    const root = await f.add(doc.revision, { text: 'a'.repeat(8000), askAgent: false, anchor: { selector: { exact: 'a'.repeat(2000) } } });
    for (let i = 0; i < 6; i++) await f.add(doc.revision, { kind: 'reply', replyTo: root.id, text: 'b'.repeat(8000), askAgent: false });
    const last = await f.add(doc.revision, { kind: 'reply', replyTo: root.id, text: 'c'.repeat(8000) });
    assert.equal(last.delivery?.state, 'queued');
    assert.ok(f.sent[0].text.length <= 32_000);
    assert.ok(f.sent[0].text.includes(`Owner: ${'c'.repeat(8000)}`));
  } finally { f.close(); }
});

test('an unverified main-agent binding cannot become a document owner', async () => {
  const f = fixture();
  try {
    const doc = f.service.artifacts.register({ ...manifest, project: 'master-board', creator: null }, f.bundle).artifact;
    f.owners([{ ...main('Boardmanager'), unavailableReason: 'MAIN_AGENT_DESKTOP_IDENTITY_CHANGED' }]);
    assert.equal((await f.add(doc.revision)).delivery?.state, 'blocked');
    assert.equal(f.sent.length, 0);
    const atlas = f.service.artifacts.register({ ...manifest, creator: null }, f.bundle).artifact;
    f.owners([{ ...main('atlas manager'), unavailableReason: 'MAIN_AGENT_DESKTOP_IDENTITY_CHANGED' }]);
    f.sessions.set(manager, { id: manager, title: 'atlas manager', lastActivityAt: '2026-11-05T00:00:00Z' } as AgentSession);
    assert.equal((await f.add(atlas.revision)).delivery?.state, 'blocked', 'discovery cannot bypass an unverified binding');
    assert.equal(f.sent.length, 0);
  } finally { f.close(); }
});

test('a crash keeps its original owner and message, even if the owner changes before recovery', async () => {
  const f = fixture();
  const setDelivery = f.service.pageNotes.setDelivery.bind(f.service.pageNotes);
  try {
    const doc = f.service.artifacts.register({ ...manifest, creator: null }, f.bundle).artifact;
    const codex = `codex:${randomUUID()}`;
    f.owners([main('atlas manager', codex)]);
    f.service.pageNotes.setDelivery = () => { throw Error('Synthetic crash after transport admission'); };
    await assert.rejects(f.add(doc.revision), /Synthetic crash/);
    const interrupted = f.service.pageNotes.undelivered()[0];
    assert.equal(f.service.pageNotes.sendAttempt(interrupted.id)?.to, codex);
    f.service.pageNotes.setDelivery = setDelivery;
    f.owners([main('atlas manager')]);
    await f.service.resumePageNotes();
    assert.equal(f.sent.length, 1, 'a changed Claude owner never gets a possible earlier Codex send');
    assert.equal(f.service.pageNotes.get(interrupted.id).delivery?.to, codex);
    assert.equal(f.service.pageNotes.get(interrupted.id).delivery?.state, 'uncertain');

    f.service.pageNotes.setDelivery = () => { throw Error('Synthetic crash after transport admission'); };
    await assert.rejects(f.add(doc.revision), /Synthetic crash/);
    const pending = f.service.pageNotes.undelivered()[0], original = f.sent[1];
    f.service.pageNotes.edit(pending.id, { text: 'Synthetic edit after the interrupted Send.' }, { kind: 'owner' });
    f.owners([main('atlas manager', `claude:${randomUUID()}`)]);
    f.service.pageNotes.setDelivery = setDelivery;
    await f.service.resumePageNotes();
    assert.deepEqual(f.sent[2], original, 'the existing transport sees the same request, destination, text and human action time');
    assert.equal(f.service.pageNotes.get(pending.id).delivery?.to, manager);
  } finally { f.service.pageNotes.setDelivery = setDelivery; f.close(); }
});

test('recovery of a late Send uses its recent click, even when the comment was kept for days', async () => {
  const f = fixture();
  const setDelivery = f.service.pageNotes.setDelivery.bind(f.service.pageNotes);
  try {
    const doc = f.service.artifacts.register(manifest, f.bundle).artifact;
    const kept = await f.add(doc.revision, { askAgent: false });
    const old = new Date(Date.now() - 72 * 3_600_000).toISOString();
    f.db.db.prepare('UPDATE page_notes SET created_at=? WHERE id=?').run(old, kept.id);
    f.service.pageNotes.setDelivery = () => { throw Error('Synthetic crash after late Send'); };
    await assert.rejects(f.service.sendPageNote(kept.id), /Synthetic crash/);
    const clicked = f.service.pageNotes.get(kept.id).askedAt;
    assert.notEqual(clicked, old);
    f.service.pageNotes.setDelivery = setDelivery;
    await f.service.resumePageNotes();
    assert.equal(f.service.pageNotes.get(kept.id).delivery?.state, 'queued');
    assert.equal(f.sent[1].humanAt, clicked);
    assert.deepEqual(f.sent[1], f.sent[0]);
  } finally { f.service.pageNotes.setDelivery = setDelivery; f.close(); }
});

test('a thread that began on a career revision never leaves through a later public revision', async () => {
  const f = fixture();
  try {
    const other = `claude:${randomUUID()}`;
    const r1 = f.service.artifacts.register({ ...manifest, project: 'career' }, f.bundle).artifact;
    const root = await f.add(r1.revision, { askAgent: false, text: 'Synthetic private root.' });
    const r2 = f.service.artifacts.register({ ...manifest, title: 'Synthetic public revision', creator: { provider: 'claude', nativeId: other.slice(7) } }, f.bundle).artifact;
    const reply = await f.add(r2.revision, { askAgent: false, kind: 'reply', replyTo: root.id, text: 'Synthetic public reply.' });
    const snapshot = await f.service.noteOutbox.snapshot(); assert.equal(snapshot.count, 0);
    await f.service.noteOutbox.send(randomUUID()); assert.equal(f.sent.length, 0, 'the outbox sends nothing from the thread');
    const later = await f.add(r2.revision, { kind: 'reply', replyTo: root.id, text: 'Synthetic reply sent now.' });
    assert.equal(later.delivery?.state, 'blocked'); assert.equal(later.delivery?.code, 'NOTE_THREAD_PRIVATE');
    assert.equal(f.sent.length, 0, 'Send now never carries the private root to the new author');
    const own = await f.add(r1.revision, { text: "Synthetic zephyr comment sent now." });
    assert.deepEqual(f.sent.map(s => s.target), [maker], "a comment on the zephyr revision goes to that revision's creator only");
    assert.notEqual(own.delivery?.to, other); void reply;
  } finally { f.close(); }
});
