import { useSyntheticProjects, syntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { PageNotes } from '../server/page-notes';
import { PAGE_NOTES_CORE } from '../server/page-notes-script';
import { catalogueKey } from '../shared/catalogue';
import { isOpenFeedback, type FeedbackSnapshot, type NoteAuthor, type PageNote } from '../shared/page-notes';
import type { ArtifactManifest } from '../shared/artifacts';
import { clickableFigure, matchFigure, type FigureEntry } from '../src/lib/figureAnchor';

/*
 * #483 PR 3: who settles feedback, private pages, figure anchors in Library documents, small targets, open counts,
 * telling the owner. Synthetic data only.
 */
const owner: NoteAuthor = { kind: 'owner' };
const maker = randomUUID(), stranger = randomUUID(), tutor = randomUUID(), manager = randomUUID();
const figure = { id: 'fig-sample', index: 0, hash: 'abc123', tag: 'figure', label: 'Sample chart' };
const origin = 'http://127.0.0.1:47831';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'feedback-followups-')), bundle = join(home, 'bundle'); mkdirSync(bundle);
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'text', id: 'prose', markdown: 'A synthetic row.' }] }));
  const db = new BoardStore(join(home, 'board.sqlite'));
  const service = new BoardService({ home, dataDir: join(home, 'data'), demo: true, port: 47831,
    config: { defaultsProfile: 'legacy', sessionRoots: [], projects: syntheticProjects, personal: { learningRoot: join(home, 'learning'), memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] } } } as never, db);
  const sent: { target: string; text: string; id: string }[] = [];
  const hooks = service as unknown as { sendQuestionAnswer(t: string, x: string, id: string): Promise<unknown>; noteOwnerSession(owner: string): Promise<string | null> };
  hooks.sendQuestionAnswer = async (target, text, id) => { sent.push({ target, text, id }); return { state: 'queued', code: null }; };
  // The Tutor and the Board manager, by name; nobody else holds a role.
  hooks.noteOwnerSession = async owner => owner === 'learning' ? `claude:${tutor}` : owner === 'board' ? `claude:${manager}` : null;
  (service.cardOwners as unknown as { roleGrant(id: string): unknown }).roleGrant = (id: string) => id === tutor ? { role: { name: 'tutor', sessionIds: [`claude:${tutor}`] } } : {};
  const app = createApi(service);
  const post = (path: string, body: unknown) => app.request(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Master-Board-Action': 'local' }, body: JSON.stringify(body) });
  return { home, bundle, service, app, db, sent, post, close() { db.close(); rmSync(home, { recursive: true, force: true }); } };
}
const settle = { action: 'settle', settle: { outcome: 'no-change', text: 'Kept as it is.' } };
const feedbackBody = (extra = {}) => ({ requestId: randomUUID(), pageVersion: 1, kind: 'feedback', text: 'Too dense.', reasons: ['unclear'], ...extra });
const publish = (f: ReturnType<typeof fixture>, id: string, patch: Record<string, unknown> = {}) =>
  f.service.pages.publish({ id, title: `Sample ${id}`, project: 'atlas', purpose: 'explain', origin: 'work', html: '<p>A passage.</p>', ...patch } as never, { provider: 'claude', sessionId: maker, path: null });

test('1: only the page maker, its role, or the owner of the output kind settles feedback; others get FEEDBACK_NOT_YOURS', async () => {
  const f = fixture();
  try {
    const blog = publish(f, 'blog-page'), course = publish(f, 'course-page', { purpose: 'teach', reason: 'course' });
    const one = await (await f.post(`/api/pages/${blog.id}/notes`, feedbackBody())).json() as PageNote;
    const two = await (await f.post(`/api/pages/${course.id}/notes`, feedbackBody())).json() as PageNote;
    assert.equal(one.feedback?.owner, 'board-manager'); assert.equal(two.feedback?.owner, 'tutor');
    const as = (id: string) => ({ provider: 'claude' as const, sessionId: id });
    await assert.rejects(f.service.agentPageNotes(as(stranger), { ...settle, noteId: one.id }), /FEEDBACK_NOT_YOURS/);
    await assert.rejects(f.service.agentPageNotes(as(stranger), { ...settle, noteId: two.id }), /FEEDBACK_NOT_YOURS/);
    await assert.rejects(f.service.agentPageNotes(as(tutor), { ...settle, noteId: one.id }), /FEEDBACK_NOT_YOURS/, 'the Tutor does not settle a blog post');
    await assert.rejects(f.service.agentPageNotes(as(manager), { ...settle, noteId: two.id }), /FEEDBACK_NOT_YOURS/, 'the Board manager does not settle a course step');
    assert.equal(f.service.pageNotes.get(one.id).feedback?.settle, null, 'a refusal changes nothing');
    assert.equal(((await f.service.agentPageNotes(as(manager), { ...settle, noteId: one.id })) as PageNote).feedback?.settle?.outcome, 'no-change');
    assert.equal(((await f.service.agentPageNotes(as(tutor), { ...settle, noteId: two.id })) as PageNote).feedback?.settle?.outcome, 'no-change');
    const own = await (await f.post(`/api/pages/${blog.id}/notes`, feedbackBody())).json() as PageNote;
    assert.equal(((await f.service.agentPageNotes(as(maker), { ...settle, noteId: own.id })) as PageNote).feedback?.settle?.outcome, 'no-change', 'the maker settles its own page');
    // A settle by the same owner again is still safe.
    assert.equal(((await f.service.agentPageNotes(as(maker), { ...settle, noteId: own.id })) as PageNote).id, own.id);
  } finally { await f.service.nativeChat.shutdown(); await f.service.workflowRepair.shutdown(); f.close(); }
});

test('2: feedback on a private page is not in the list of an agent that does not own it; the maker and the owner still see it', async () => {
  const f = fixture();
  try {
    const open = publish(f, 'open-page'), hidden = publish(f, 'hidden-page');
    f.service.catalogueFacts.merge(catalogueKey('page', hidden.id), { space: 'private', source: 'publish' } as never);
    const a = await (await f.post(`/api/pages/${open.id}/notes`, feedbackBody({ text: 'Open words.' }))).json() as PageNote;
    const b = await (await f.post(`/api/pages/${hidden.id}/notes`, feedbackBody({ text: 'Hidden words.' }))).json() as PageNote;
    const read = async (id: string) => ((await f.service.agentPageNotes({ provider: 'claude', sessionId: id }, { action: 'feedback' })) as { feedback: { note: PageNote }[] }).feedback.map(item => item.note.id);
    assert.deepEqual(await read(stranger), [a.id], 'a stranger sees only the open page');
    assert.deepEqual(await read(maker), [a.id, b.id], 'its maker sees both');
    assert.deepEqual(await read(manager), [a.id, b.id], 'the owner of the kind sees both');
    const readNotes = async (id: string) => ((await f.service.agentPageNotes({ provider: 'claude', sessionId: id }, { action: 'read', pageId: hidden.id })) as { notes: PageNote[] }).notes;
    assert.ok(!JSON.stringify(await readNotes(stranger)).includes('Hidden words'), 'read: no feedback words for a non-owner');
    assert.ok(JSON.stringify(await readNotes(maker)).includes('Hidden words'), 'read: the maker sees them');
    // An observer keeps counts only (PR 486): no words, no title.
    const observed = await (await f.app.request(`${origin}/api/page-feedback?observer=1`)).json() as FeedbackSnapshot;
    assert.deepEqual(observed.items, []); assert.ok(!JSON.stringify(observed).includes('Hidden words'));
    const seen = await (await f.app.request(`${origin}/api/pages/${hidden.id}/notes?observer=1`)).json() as { notes: PageNote[] };
    assert.equal(seen.notes[0].text, '');
  } finally { await f.service.nativeChat.shutdown(); await f.service.workflowRepair.shutdown(); f.close(); }
});

test('3: a figure anchor works in a native Library document, and the lookup finds a moved figure', async () => {
  const f = fixture();
  try {
    const manifest: ArtifactManifest = { schema: 'master-board.artifact/1', id: 'synthetic-figures', title: 'Synthetic document', kind: 'explanation', summary: 'Synthetic prose.', document: 'document.json',
      creator: { provider: 'claude', nativeId: maker }, project: 'atlas', links: [], questions: [], conceptIds: [] };
    const saved = f.service.artifacts.register(manifest, f.bundle).artifact;
    const res = await f.post(`/api/artifacts/${manifest.id}/notes`, { requestId: randomUUID(), revision: saved.revision, kind: 'feedback', text: 'Axis unit missing.', reasons: ['unclear'], anchor: { figure } });
    assert.equal(res.status, 200);
    const note = await res.json() as PageNote;
    assert.equal(note.store, 'artifact'); assert.deepEqual(note.anchor?.figure, figure); assert.equal(note.feedback?.madeBy, `claude:${maker}`);
    const ask = await (await f.post(`/api/artifacts/${manifest.id}/notes`, { requestId: randomUUID(), revision: saved.revision, kind: 'comment', text: 'Why?', askAgent: false, anchor: { figure } })).json() as PageNote;
    assert.deepEqual(ask.anchor?.figure, figure);
  } finally { await f.service.nativeChat.shutdown(); await f.service.workflowRepair.shutdown(); f.close(); }
  const entry = (id: string | null, hash: string) => ({ id, hash }) as FigureEntry;
  const list = [entry(null, 'h1'), entry('fig-b', 'h2'), entry(null, 'h3')];
  assert.equal(matchFigure(list, { id: 'fig-b', index: 0, hash: 'zz', tag: 'figure', label: null }), list[1], 'the id wins');
  assert.equal(matchFigure(list, { id: null, index: 0, hash: 'h3', tag: 'figure', label: null }), list[2], 'a moved figure is found by its digest');
  assert.equal(matchFigure(list, { id: 'gone', index: 9, hash: 'none', tag: 'figure', label: null }), null, 'a figure that is gone is not guessed');
});

test('4: a click opens the bar on a real figure only, never on a plain table or a small icon', () => {
  assert.equal(clickableFigure('table', 600, 200), false); assert.equal(clickableFigure('svg', 16, 16), false);
  assert.equal(clickableFigure('img', 200, 47), false); assert.equal(clickableFigure('figure', 320, 120), true); assert.equal(clickableFigure('img', 48, 48), true);
  const { boardClickable } = new Function(`${PAGE_NOTES_CORE}; return { boardClickable };`)();
  assert.equal(boardClickable('table', 600, 200), false); assert.equal(boardClickable('svg', 16, 16), false); assert.equal(boardClickable('svg', 40, 200), false);
  assert.equal(boardClickable('figure', 320, 120), true); assert.equal(boardClickable('img', 48, 48), true);
});

test('5: a settled or resolved feedback is not counted open, in the counts, the list and the API', async () => {
  let clock = 0;
  const notes = new PageNotes(new DatabaseSync(':memory:'), () => `2026-11-19T10:0${clock++}:00.000Z`);
  const meta = { outputKind: 'blog-post' as const, madeBy: null, owner: 'board-manager' as const };
  const add = (page: string) => notes.create(page, { requestId: randomUUID(), pageVersion: 1, kind: 'feedback', text: 'Note.', reasons: ['unclear'] }, owner, undefined, meta);
  const open = add('p1'), settled = add('p2'), resolved = add('p3');
  notes.settleFeedback(settled.id, { outcome: 'no-change', text: 'Kept.' }, { kind: 'agent', provider: 'claude', sessionId: `claude:${maker}`, name: 'Owner' });
  notes.setStatus(resolved.id, { status: 'resolved' });
  assert.deepEqual(notes.feedback().map(note => note.id), [open.id]);
  assert.deepEqual(notes.feedback({ state: 'settled' }).map(note => note.id), [settled.id, resolved.id]);
  assert.deepEqual(notes.feedbackCounts().find(row => row.outputKind === 'blog-post'), { outputKind: 'blog-post', open: 1, settled: 2 });
  assert.deepEqual(notes.list('p1').map(isOpenFeedback), [true]); assert.deepEqual(notes.list('p2').map(isOpenFeedback), [false]); assert.deepEqual(notes.list('p3').map(isOpenFeedback), [false]);
});

test('6: #606 feedback is kept for the evening review and never messages any session', async () => {
  const f = fixture();
  try {
    const course = publish(f, 'told-course', { purpose: 'teach', reason: 'course' }), blog = publish(f, 'told-blog'), hidden = publish(f, 'told-hidden', { purpose: 'teach', reason: 'course' });
    f.service.catalogueFacts.merge(catalogueKey('page', hidden.id), { space: 'private', source: 'publish' } as never);
    const settleLater = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 10)); };
    const body = feedbackBody({ text: 'Step two skips a line.' });
    const first = await (await f.post(`/api/pages/${course.id}/notes`, body)).json() as PageNote; await settleLater();
    assert.equal(first.feedback?.owner, 'tutor');
    await f.post(`/api/pages/${course.id}/notes`, body); await settleLater();
    await f.post(`/api/pages/${hidden.id}/notes`, feedbackBody()); await settleLater();
    await f.post(`/api/pages/${blog.id}/notes`, feedbackBody()); await settleLater();
    for (let i = 0; i < 8; i++) await f.post(`/api/pages/${blog.id}/notes`, feedbackBody()); await settleLater();
    assert.equal(f.sent.length, 0, 'feedback never messages any session');
    assert.equal(f.service.pageNotes.feedback({ state: 'all' }).length, 11, 'every feedback is still stored and listed');
    assert.equal((await f.service.noteOutbox.snapshot()).count, 0, 'feedback never enters the comment outbox');
  } finally { await f.service.nativeChat.shutdown(); await f.service.workflowRepair.shutdown(); f.close(); }
});
