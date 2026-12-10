import { useSyntheticProjects, syntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { AgentNotesSchema, FEEDBACK_NO_REPLY, PageNotes } from '../server/page-notes';
import { catalogueKey } from '../shared/catalogue';
import type { NoteAuthor, PageNote } from '../shared/page-notes';
import { readFileSync } from 'node:fs';
const toolSource = readFileSync(new URL('../scripts/page-notes.mjs', import.meta.url), 'utf8');

/* #483: the maker claims a feedback with action working and one line; the feedback stays open until settle. Synthetic data only. */
const owner: NoteAuthor = { kind: 'owner' };
const agent = (name: string): NoteAuthor => ({ kind: 'agent', provider: 'claude', sessionId: `claude:${name}`, name });
const meta = { outputKind: 'blog-post' as const, madeBy: 'claude:maker-a', owner: 'board-manager' as const };
const origin = 'http://127.0.0.1:47831';

function store() {
  let now = Date.parse('2026-11-19T10:00:00.000Z');
  const notes = new PageNotes(new DatabaseSync(':memory:'), () => new Date(now).toISOString());
  const feedback = notes.create('sample-page', { requestId: randomUUID(), pageVersion: 1, kind: 'feedback', text: 'I did not understand this part.', reasons: ['unclear'] }, owner, undefined, meta);
  return { notes, feedback, tick: (minutes: number) => { now += minutes * 60_000; } };
}

test('store: a claim records who, when and the line; the feedback stays open; the same agent changes the line only', () => {
  const s = store(), maker = agent('maker-a');
  const claimed = s.notes.startFeedback(s.feedback.id, maker, '  Rewriting the second step.  ');
  assert.deepEqual(claimed.feedback?.working, { by: maker, at: '2026-11-19T10:00:00.000Z', text: 'Rewriting the second step.' });
  assert.equal(claimed.status, 'open'); assert.equal(claimed.feedback?.settle, null);
  s.tick(5);
  const again = s.notes.startFeedback(s.feedback.id, maker, 'Step two is now shorter.');
  assert.equal(again.feedback?.working?.at, '2026-11-19T10:00:00.000Z', 'the first time stays');
  assert.equal(again.feedback?.working?.text, 'Step two is now shorter.');
  assert.equal(s.notes.startFeedback(s.feedback.id, maker).feedback?.working?.text, undefined, 'no line: none kept');
});

test('store: a second agent is refused for 30 minutes, then may take it', () => {
  const s = store(), one = agent('maker-a'), two = agent('maker-b');
  s.notes.startFeedback(s.feedback.id, one, 'On it.');
  s.tick(29);
  assert.throws(() => s.notes.startFeedback(s.feedback.id, two), /FEEDBACK_ALREADY_CLAIMED/);
  s.tick(2);
  const taken = s.notes.startFeedback(s.feedback.id, two, 'Taking over.');
  assert.equal((taken.feedback?.working?.by as { sessionId: string }).sessionId, 'claude:maker-b');
  assert.equal(taken.feedback?.working?.at, '2026-11-19T10:31:00.000Z');
});

test('store: settle after a claim keeps the claim and closes the feedback; no claim after the settle; a comment is not a feedback', () => {
  const s = store(), maker = agent('maker-a');
  s.notes.startFeedback(s.feedback.id, maker, 'On it.');
  const settled = s.notes.settleFeedback(s.feedback.id, { outcome: 'no-change', text: 'Kept as it is.' }, maker);
  assert.equal(settled.feedback?.settle?.outcome, 'no-change'); assert.equal(settled.feedback?.working?.text, 'On it.');
  assert.throws(() => s.notes.startFeedback(s.feedback.id, maker, 'More.'), /FEEDBACK_ALREADY_SETTLED/);
  const comment = s.notes.create('sample-page', { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'A question.' }, owner);
  assert.throws(() => s.notes.startFeedback(comment.id, maker), /FEEDBACK_NOT_FOUND/);
});

test('schema and tool: the line is at most 240 characters; the tool words name working on a feedback', () => {
  const id = randomUUID();
  assert.ok(AgentNotesSchema.safeParse({ action: 'working', noteId: id, text: 'x'.repeat(240) }).success);
  assert.ok(!AgentNotesSchema.safeParse({ action: 'working', noteId: id, text: 'x'.repeat(241) }).success);
  assert.ok(AgentNotesSchema.safeParse({ action: 'working', noteId: id }).success);
  assert.match(toolSource, /A FEEDBACK is never sent to you\. The evening review reads it; who may claim and settle it depends on the page and output kind: the page\\?'s maker \(or its role\), the Tutor, the Board manager, or the Skills editor\./);
  assert.match(toolSource, /NOTE_NOT_FOUND \([^)]*closed a quick Ask/);
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'feedback-working-'));
  const db = new BoardStore(join(home, 'board.sqlite'));
  const service = new BoardService({ home, dataDir: join(home, 'data'), demo: true, port: 47831,
    config: { defaultsProfile: 'legacy', sessionRoots: [], projects: syntheticProjects, personal: { learningRoot: join(home, 'learning'), memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] } } } as never, db);
  const hooks = service as unknown as { sendQuestionAnswer(t: string, x: string, id: string): Promise<unknown> };
  hooks.sendQuestionAnswer = async () => ({ state: 'queued', code: null });
  const token = randomBytes(32).toString('hex');
  (service.inputCredential as unknown as { authenticate(t: string): boolean }).authenticate = candidate => candidate === token;
  const app = createApi(service);
  const tool = (body: unknown) => app.request(`${origin}/artifact-api/notes`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const post = (path: string, body: unknown) => app.request(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Master-Board-Action': 'local' }, body: JSON.stringify(body) });
  return { service, app, post, tool, async close() { await service.nativeChat.shutdown(); await service.workflowRepair.shutdown(); db.close(); rmSync(home, { recursive: true, force: true }); } };
}
const as = (id: string) => ({ provider: 'claude' as const, sessionId: id });

test('service: the maker claims, a stranger is refused, reply is refused with one sentence, settle works, an observer gets no words', async () => {
  const f = fixture(), maker = randomUUID(), stranger = randomUUID();
  try {
    const page = f.service.pages.publish({ id: 'sample-blog', title: 'Sample blog', project: 'atlas', purpose: 'explain', origin: 'work', html: '<p>A passage.</p>' } as never, { provider: 'claude', sessionId: maker, path: null });
    const note = await (await f.post(`/api/pages/${page.id}/notes`, { requestId: randomUUID(), pageVersion: 1, kind: 'feedback', text: 'Did not understand.', reasons: ['unclear'] })).json() as PageNote;
    await assert.rejects(f.service.agentPageNotes(as(stranger), { action: 'working', noteId: note.id, text: 'Me.' }), /FEEDBACK_NOT_YOURS/);
    assert.equal(f.service.pageNotes.get(note.id).feedback?.working ?? null, null, 'a refusal changes nothing');
    const claimed = await f.service.agentPageNotes(as(maker), { action: 'working', noteId: note.id, text: 'Rewriting the passage.' }) as PageNote;
    assert.equal(claimed.feedback?.working?.text, 'Rewriting the passage.'); assert.equal(claimed.status, 'open');
    // The reply refusal: the code stays, the sentence is new.
    const refused = await f.tool({ source: as(maker), input: { action: 'reply', requestId: randomUUID(), noteId: note.id, text: 'Fixed.' } });
    assert.equal(refused.status, 400, JSON.stringify(await refused.clone().json()));
    assert.deepEqual(await refused.json(), { error: FEEDBACK_NO_REPLY, code: 'NOTE_REPLY_TARGET_INVALID' });
    assert.equal(FEEDBACK_NO_REPLY, 'A feedback takes no reply: claim it with action working (one line of text), then settle it.');
    const seen = await (await f.app.request(`${origin}/api/pages/${page.id}/notes`)).json() as { notes: PageNote[] };
    assert.equal(seen.notes[0].feedback?.working?.text, 'Rewriting the passage.');
    const observed = await (await f.app.request(`${origin}/api/pages/${page.id}/notes?observer=1`)).json() as { notes: PageNote[] };
    assert.deepEqual(observed.notes[0].feedback?.working, { at: observed.notes[0].feedback!.working!.at, by: null }, 'an observer gets no label, no session id, no line');
    assert.equal((observed.notes[0].feedback?.working as { text?: string }).text, undefined); assert.ok(!JSON.stringify(observed).includes('Rewriting'));
    const settled = await f.service.agentPageNotes(as(maker), { action: 'settle', noteId: note.id, settle: { outcome: 'no-change', text: 'Rewritten.' } }) as PageNote;
    assert.equal(settled.feedback?.settle?.text, 'Rewritten.');
  } finally { await f.close(); }
});

test('service: feedback of a private page is hidden from an agent that does not own it, claim included', async () => {
  const f = fixture(), maker = randomUUID(), stranger = randomUUID();
  try {
    const page = f.service.pages.publish({ id: 'hidden-blog', title: 'Hidden blog', project: 'atlas', purpose: 'explain', origin: 'work', html: '<p>A passage.</p>' } as never, { provider: 'claude', sessionId: maker, path: null });
    f.service.catalogueFacts.merge(catalogueKey('page', page.id), { space: 'private', source: 'publish' } as never);
    const note = await (await f.post(`/api/pages/${page.id}/notes`, { requestId: randomUUID(), pageVersion: 1, kind: 'feedback', text: 'Secret words.', reasons: ['unclear'] })).json() as PageNote;
    await f.service.agentPageNotes(as(maker), { action: 'working', noteId: note.id, text: 'Private line.' });
    const read = async (id: string) => JSON.stringify(await f.service.agentPageNotes(as(id), { action: 'read', pageId: page.id }));
    assert.ok(!(await read(stranger)).includes('Private line'), 'a stranger gets nothing');
    assert.ok((await read(maker)).includes('Private line'));
    await assert.rejects(f.service.agentPageNotes(as(stranger), { action: 'working', noteId: note.id }), /FEEDBACK_NOT_YOURS/);
  } finally { await f.close(); }
});
