import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PageNotes } from '../server/page-notes';
import { PAGE_NOTES_CORE } from '../server/page-notes-script';
import { noteMessage } from '../server/note-message';
import { createApi } from '../server/app';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { documentOutputKind, outputKindOwner, pageOutputKind, type FeedbackSnapshot, type NoteAuthor, type PageNote, type PageNotesSnapshot } from '../shared/page-notes';

/*
 * #483: on a passage or a figure, Ask (the existing thread) or Feedback (reasons and a note, consolidated by output
 * kind and settled by the owner of the skill). Synthetic data only.
 */
const owner: NoteAuthor = { kind: 'owner' };
const ownerSession: NoteAuthor = { kind: 'agent', provider: 'claude', sessionId: `claude:${randomUUID()}`, name: 'Sample owner' };
const figure = { id: 'fig-sample', index: 0, hash: 'abc123', tag: 'figure', label: 'Sample chart' };
const meta = { outputKind: 'course-step' as const, madeBy: 'claude:sample-maker', owner: 'tutor' as const };

test('#483 feedback is one note kind with reasons, output kind and maker; it is never sent and takes no reply', () => {
  const notes = new PageNotes(new DatabaseSync(':memory:'), () => '2026-11-19T10:00:00.000Z');
  const input = { requestId: randomUUID(), pageVersion: 3, kind: 'feedback', text: 'The axis has no unit.', reasons: ['unclear', 'wrong-picture'], anchor: { figure } };
  const saved = notes.create('sample-page', input, owner, undefined, meta);
  assert.equal(saved.kind, 'feedback');
  assert.deepEqual(saved.anchor?.figure, figure, 'a figure is the anchor');
  assert.deepEqual(saved.feedback, { reasons: ['unclear', 'wrong-picture'], outputKind: 'course-step', madeBy: 'claude:sample-maker', owner: 'tutor', settle: null });
  assert.equal(saved.pageVersion, 3); assert.equal(saved.createdAt, '2026-11-19T10:00:00.000Z'); assert.equal(saved.askAgent, false); assert.equal(saved.delivery, null);
  assert.equal(notes.create('sample-page', input, owner, undefined, meta).id, saved.id, 'a retry is safe');
  // A reason alone is enough; nothing at all is not.
  assert.equal(notes.create('sample-page', { requestId: randomUUID(), pageVersion: 3, kind: 'feedback', text: '', reasons: ['too-long'] }, owner, undefined, meta).text, '');
  assert.throws(() => notes.create('sample-page', { requestId: randomUUID(), pageVersion: 3, kind: 'feedback', text: ' ' }, owner, undefined, meta), /NOTE_TEXT_REQUIRED/);
  // Never sent, never by an agent, never without its page's kind, never on his own notes or a raw source.
  assert.throws(() => notes.create('sample-page', { ...input, requestId: randomUUID(), askAgent: true }, owner, undefined, meta), /NOTE_KIND_NOT_ALLOWED/);
  assert.throws(() => notes.create('sample-page', { ...input, requestId: randomUUID() }, ownerSession, undefined, meta), /NOTE_KIND_NOT_ALLOWED/);
  assert.throws(() => notes.create('sample-page', { ...input, requestId: randomUUID() }, owner), /NOTE_KIND_NOT_ALLOWED/);
  assert.throws(() => notes.create('sample-note', { ...input, requestId: randomUUID() }, owner, { store: 'note', revision: null }, meta), /NOTE_KIND_NOT_ALLOWED/);
  assert.throws(() => notes.create('sample-page', { requestId: randomUUID(), pageVersion: 3, kind: 'comment', text: 'x', reasons: ['wrong'] }, owner), /NOTE_KIND_NOT_ALLOWED/, 'reasons belong to feedback only');
  assert.throws(() => notes.create('sample-page', { requestId: randomUUID(), pageVersion: 3, kind: 'reply', text: 'More', replyTo: saved.id }, owner), /NOTE_REPLY_TARGET_INVALID/, 'no answer in the thread');
  assert.throws(() => notes.askAgentLater(saved.id, owner), /NOTE_KIND_NOT_ALLOWED/);
  // An Ask on a figure is the existing comment thread.
  const ask = notes.create('sample-page', { requestId: randomUUID(), pageVersion: 3, kind: 'comment', text: 'Why this shape?', anchor: { figure }, askAgent: true }, owner);
  assert.equal(ask.askAgent, true); assert.equal(ask.feedback, undefined);
});

test('#483 the owner reads open feedback by output kind and settles each one once, with rule and file or no change', () => {
  let clock = 0;
  const notes = new PageNotes(new DatabaseSync(':memory:'), () => `2026-11-19T10:0${clock++}:00.000Z`);
  const add = (pageId: string, outputKind: 'course-step' | 'blog-post', text: string) => notes.create(pageId, { requestId: randomUUID(), pageVersion: 1, kind: 'feedback', text, reasons: ['unclear'] }, owner, undefined, { outputKind, madeBy: null, owner: outputKindOwner(outputKind) });
  const one = add('sample-a', 'course-step', 'Step two skips a line.'), two = add('sample-b', 'blog-post', 'Too dense.'), three = add('sample-c', 'course-step', 'Figure too small.');
  assert.deepEqual(notes.feedback({ outputKind: 'course-step' }).map(note => note.id), [one.id, three.id]);
  assert.deepEqual(notes.feedback().map(note => note.id), [one.id, two.id, three.id]);
  assert.throws(() => notes.settleFeedback(one.id, { outcome: 'changed', text: 'Added the missing line.', rule: 'skills/cours, Steps' }, ownerSession), /file/i, 'a changed rule names its file');
  assert.throws(() => notes.settleFeedback(one.id, { outcome: 'no-change', text: 'Kept.' }, owner), /NOTE_AGENT_SESSION_REQUIRED/);
  const settle = { outcome: 'changed', text: 'Each step now shows every line.', rule: 'skills/cours, Steps', file: 'skills/cours/SKILL.md' };
  const settled = notes.settleFeedback(one.id, settle, ownerSession);
  assert.equal(settled.feedback?.settle?.rule, 'skills/cours, Steps'); assert.equal(settled.feedback?.settle?.file, 'skills/cours/SKILL.md');
  assert.equal(settled.feedback?.settle?.by.kind, 'agent');
  assert.equal(notes.settleFeedback(one.id, settle, ownerSession).feedback?.settle?.at, settled.feedback?.settle?.at, 'the same settle again changes nothing');
  assert.throws(() => notes.settleFeedback(one.id, { outcome: 'no-change', text: 'Other.' }, ownerSession), /FEEDBACK_ALREADY_SETTLED/);
  const kept = notes.settleFeedback(two.id, { outcome: 'no-change', text: 'The density is the point of this post.' }, ownerSession);
  assert.equal(kept.feedback?.settle?.rule, null);
  const comment = notes.create('sample-a', { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Ask.' }, owner);
  assert.throws(() => notes.settleFeedback(comment.id, { outcome: 'no-change', text: 'x' }, ownerSession), /FEEDBACK_NOT_FOUND/);
  assert.deepEqual(notes.feedback({ outputKind: 'course-step' }).map(note => note.id), [three.id], 'open only by default');
  assert.deepEqual(notes.feedback({ state: 'settled' }).map(note => note.id), [one.id, two.id]);
  const counts = Object.fromEntries(notes.feedbackCounts().map(row => [row.outputKind, [row.open, row.settled]]));
  assert.deepEqual(counts['course-step'], [1, 1]); assert.deepEqual(counts['blog-post'], [0, 1]); assert.deepEqual(counts.audit, [0, 0]);
});

test('#483 a page or document declares its output kind; learning kinds go to the Tutor, the rest to the Board manager', () => {
  assert.equal(pageOutputKind({ reason: 'course', purpose: 'teach', origin: 'work' }), 'course-step');
  assert.equal(pageOutputKind({ reason: 'resource', purpose: 'explain', origin: 'external' }), 'source-page');
  assert.equal(pageOutputKind({ reason: 'question', purpose: 'decide', origin: 'work' }), 'decision-page');
  assert.equal(pageOutputKind({ reason: 'asked', purpose: 'explain', origin: 'work' }), 'blog-post');
  assert.equal(pageOutputKind({ purpose: 'status' }), 'status');
  assert.equal(pageOutputKind({}), 'other');
  assert.equal(documentOutputKind('course'), 'course-step'); assert.equal(documentOutputKind('research'), 'audit'); assert.equal(documentOutputKind('demo'), 'other');
  assert.equal(outputKindOwner('course-step'), 'tutor'); assert.equal(outputKindOwner('source-page'), 'tutor'); assert.equal(outputKindOwner('blog-post'), 'board-manager');
});

test('#483 the page script finds a figure by its id, then its place and digest, then its digest alone', () => {
  const { boardHash, boardFigureMatch } = new Function(`${PAGE_NOTES_CORE}; return { boardHash, boardFigureMatch };`)();
  assert.equal(boardHash('FIGURE|a|'), boardHash('FIGURE|a|')); assert.notEqual(boardHash('FIGURE|a|'), boardHash('FIGURE|b|'));
  assert.match(boardHash('TABLE|sample rows|'), /^[a-z0-9]{1,16}$/);
  const list = [{ id: null, hash: 'h1' }, { id: 'fig-b', hash: 'h2' }, { id: null, hash: 'h3' }];
  assert.equal(boardFigureMatch(list, { id: 'fig-b', index: 0, hash: 'zz' }), 1, 'the id wins');
  assert.equal(boardFigureMatch(list, { id: null, index: 2, hash: 'h3' }), 2);
  assert.equal(boardFigureMatch(list, { id: null, index: 0, hash: 'h3' }), 2, 'a moved figure is found by its digest');
  assert.equal(boardFigureMatch(list, { id: 'gone', index: 9, hash: 'none' }), -1, 'a figure gone from the page is not guessed');
});

test('#483 an Ask on a figure tells the agent which figure', () => {
  const note = { id: randomUUID(), pageId: 'sample', store: 'page', pageVersion: 2, revision: null, anchor: { figure }, kind: 'comment', text: 'Why?', author: owner,
    createdAt: '2026-11-19T10:00:00Z', replyTo: null, status: 'open', askAgent: true, askedAt: null, delivery: null, versions: [], links: [] } as PageNote;
  const text = noteMessage({ store: 'page', id: 'sample', title: 'Sample page', url: 'http://127.0.0.1:1/artifacts/sample', latest: '2', creator: null } as never, note, [note], { to: 'claude:x', via: 'creator', owner: null } as never);
  assert.match(text, /On a figure \(figure, "Sample chart"\)/);
});

test('#538 an Ask on a label inside a figure tells the agent the label, the figure id and the state', () => {
  const part = { text: 'observation, capped: 2,000 (assumed)', prefix: 'action: 150 ', suffix: ' budget: 8,000', start: 12 };
  const note = { id: randomUUID(), pageId: 'sample', store: 'page', pageVersion: 2, revision: null, anchor: { figure: { ...figure, id: 'fig-hturn', part, state: '2' } }, kind: 'comment', text: 'Why 2,000?', author: owner,
    createdAt: '2026-11-19T10:00:00Z', replyTo: null, status: 'open', askAgent: true, askedAt: null, delivery: null, versions: [], links: [] } as PageNote;
  const text = noteMessage({ store: 'page', id: 'sample', title: 'Sample page', url: 'http://127.0.0.1:1/artifacts/sample', latest: '2', creator: null } as never, note, [note], { to: 'claude:x', via: 'creator', owner: null } as never);
  assert.match(text, /He selected the text "observation, capped: 2,000 \(assumed\)" inside figure "fig-hturn", shown at state "2"\./);
});

test('#483 his feedback on a page: stored with its kind and maker, never delivered, read and settled by an agent, counts only for an observer', async () => {
  const home = await mkdtemp(join(tmpdir(), 'page-feedback-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, demo: true, port: 0, config: { sessionRoots: [] } }, store), app = createApi(service);
  const maker = randomUUID();
  const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5176', 'X-Master-Board-Action': 'local' };
  try {
    const page = service.pages.publish({ id: 'synthetic-feedback-page', title: 'Sample course step', project: 'master-board', purpose: 'teach', origin: 'work', reason: 'course',
      html: '<h1>Sample course step</h1><p>A passage.</p><figure id="fig-sample"><svg width="10" height="10"></svg><figcaption>Sample chart</figcaption></figure>' }, { provider: 'claude', sessionId: maker, path: null });
    const body = JSON.stringify({ requestId: randomUUID(), pageVersion: 1, kind: 'feedback', text: 'The chart is too small.', reasons: ['wrong-picture'], anchor: { figure } });
    const path = `/api/pages/${page.id}/notes`;
    assert.equal((await app.request(path, { method: 'POST', headers: { ...headers, Cookie: 'mb_observer=1' }, body })).status, 403, 'an observer cannot give feedback');
    const response = await app.request(path, { method: 'POST', headers, body });
    assert.equal(response.status, 200);
    const saved = await response.json() as PageNote;
    assert.equal(saved.feedback?.outputKind, 'course-step'); assert.equal(saved.feedback?.madeBy, `claude:${maker}`); assert.equal(saved.feedback?.owner, 'tutor');
    assert.equal(saved.delivery, null, 'no message goes to any agent');
    assert.equal((await service.noteOutbox.snapshot()).items?.length ?? 0, 0, 'feedback is not a comment to send');

    // The agent reads open feedback by output kind, then settles it with the rule and file.
    const read = await service.agentPageNotes({ provider: 'claude', sessionId: maker }, { action: 'feedback', outputKind: 'course-step' }) as { feedback: { note: PageNote; page: { title: string } }[] };
    assert.deepEqual(read.feedback.map(item => [item.note.id, item.page.title]), [[saved.id, 'Sample course step']]);
    assert.equal((await service.agentPageNotes({ provider: 'claude', sessionId: maker }, { action: 'feedback', outputKind: 'blog-post' }) as { feedback: unknown[] }).feedback.length, 0);
    const settled = await service.agentPageNotes({ provider: 'claude', sessionId: maker }, { action: 'settle', noteId: saved.id, settle: { outcome: 'changed', text: 'Figures now fill the column.', rule: 'skills/montrer, Sizes', file: 'skills/montrer/SKILL.md' } }) as PageNote;
    assert.equal(settled.feedback?.settle?.file, 'skills/montrer/SKILL.md');

    // He sees the settle line under his feedback; an observer gets counts only, in the page and in the Library list.
    const mine = await (await app.request(path)).json() as PageNotesSnapshot;
    assert.equal(mine.notes[0].text, 'The chart is too small.'); assert.equal(mine.notes[0].feedback?.settle?.rule, 'skills/montrer, Sizes');
    for (const init of [{ url: `${path}?observer=1`, init: {} }, { url: path, init: { headers: { Cookie: 'mb_observer=1' } } }]) {
      const seen = await (await app.request(init.url, init.init)).json() as PageNotesSnapshot;
      assert.equal(seen.notes.filter(note => note.kind === 'feedback').length, 1, 'the count stays');
      const blank = seen.notes[0];
      assert.equal(blank.text, ''); assert.deepEqual(blank.feedback?.reasons, []); assert.equal(blank.anchor, null);
      assert.equal(blank.feedback?.settle?.text, ''); assert.equal(blank.feedback?.settle?.rule, null); assert.equal(blank.feedback?.settle?.file, null);
      assert.ok(!JSON.stringify(seen).includes('too small') && !JSON.stringify(seen).includes('dessin'), 'no words anywhere in the JSON');
    }
    const context = await (await app.request(`/api/page-notes/${saved.id}/context?observer=1`)).json() as PageNote;
    assert.equal(context.text, '');
    const list = await (await app.request('/api/page-feedback')).json() as FeedbackSnapshot;
    assert.equal(list.items.length, 1); assert.equal(list.items[0].page.title, 'Sample course step');
    assert.deepEqual(list.kinds.find(row => row.outputKind === 'course-step'), { outputKind: 'course-step', open: 0, settled: 1 });
    const observed = await (await app.request('/api/page-feedback?observer=1')).json() as FeedbackSnapshot;
    assert.deepEqual(observed.items, []); assert.equal(observed.observer, true);
    assert.deepEqual(observed.kinds.find(row => row.outputKind === 'course-step'), { outputKind: 'course-step', open: 0, settled: 1 });
    assert.ok(!JSON.stringify(observed).includes('Sample course step'), 'no page title for an observer');
  } finally { await service.nativeChat.shutdown(); await service.workflowRepair.shutdown(); store.close(); await rm(home, { recursive: true, force: true }); }
});
