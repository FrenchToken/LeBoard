import { useSyntheticProjects, syntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { FeedbackReviewRoutine, boundPayload, feedbackReviewItem } from '../server/feedback-review';
import type { FeedbackReviewItem, FeedbackReviewPayload } from '../shared/feedback-review';
import type { PageNote } from '../shared/page-notes';

/*
 * #607: the evening review of his passage feedback. Synthetic pages and words, temporary folders, a fake clock.
 */
process.env.MASTER_BOARD_NO_JOBS = '1';
const uuid = () => randomUUID();
const origin = 'http://127.0.0.1:47831';
// 27/11/2026 23:31 Paris (CET, UTC+1) and the next nights.
const NIGHT = Date.parse('2026-11-27T22:31:00Z'), DAY = 86400_000;

function fixture(editor: string | null) {
  const root = mkdtempSync(join(tmpdir(), 'feedback-review-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  if (editor) { mkdirSync(join(root, 'learning', 'editor'), { recursive: true }); writeFileSync(join(root, 'learning', 'editor', '.session-id'), editor + '\n'); }
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: join(root, 'data'), port: 47831, demo: true,
    config: { defaultsProfile: 'legacy', sessionRoots: [], projects: syntheticProjects, personal: { learningRoot: join(root, 'learning'), memoryRoot: join(root, 'memory'), agentsEnabled: false, liveRoles: [] } } } as never, store);
  const app = createApi(service);
  const sent: string[] = [];
  (service as unknown as { sendQuestionAnswer(t: string, x: string, id: string): Promise<unknown> }).sendQuestionAnswer = async (_t, _x, id) => { sent.push(id); return { state: 'queued', code: null }; };
  const post = (path: string, body: unknown) => app.request(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Master-Board-Action': 'local' }, body: JSON.stringify(body) });
  const maker = uuid();
  let now = NIGHT;
  service.feedbackReviews.setClock(() => now);
  const items = (include: string[]) => (service as unknown as { feedbackReviewItems(include: string[]): Promise<FeedbackReviewItem[]> }).feedbackReviewItems(include);
  const routine = (editorReady = true, notify?: () => void) => new FeedbackReviewRoutine(service.feedbackReviews, { enabled: () => true, editorReady: () => editorReady, items, now: () => now, notify });
  // The service's own routine is off in a demo fixture; Today's « no run » check reads whether it is on.
  (service.feedbackReviewRoutine as unknown as { options: { enabled: () => boolean } }).options.enabled = () => true;
  const feedback = async (pageId: string, text: string, exact = 'A passage.', patch: Record<string, unknown> = {}) => {
    if (!service.pages.list().some(page => page.id === pageId))
      service.pages.publish({ id: pageId, title: `Sample ${pageId}`, project: 'atlas', purpose: 'teach', reason: 'course', origin: 'work', html: '<p>A passage. Another passage.</p>', ...patch } as never, { provider: 'claude', sessionId: maker, path: null });
    const res = await post(`/api/pages/${pageId}/notes`, { requestId: uuid(), pageVersion: 1, kind: 'feedback', text, reasons: ['too-long'], anchor: { selector: { exact } } });
    assert.equal(res.status, 200, await res.clone().text());
    return await res.json() as PageNote;
  };
  const events = () => store.db.prepare("SELECT id,payload FROM personal_agent_events WHERE role='editor' AND type='feedback-review' ORDER BY rowid").all() as { id: string; payload: string }[];
  const payload = (row: { payload: string }) => JSON.parse(row.payload).payload as FeedbackReviewPayload;
  const agent = (sessionId: string, input: unknown) => service.agentPageNotes({ provider: 'claude', sessionId }, input);
  return { service, app, sent, feedback, routine, events, payload, agent, setNow: (at: number) => { now = at; },
    async close() {
      service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
      await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown(), service.feedbackReviewRoutine.shutdown(), service.nativeChat.shutdown(), service.workflowRepair.shutdown()]);
      store.close(); rmSync(root, { recursive: true, force: true });
    } };
}

test('one event for N items: six feedbacks on three pages queue exactly one event with six items, sent to the Skills editor only', async () => {
  const editor = uuid(), f = fixture(editor);
  try {
    const notes = [await f.feedback('p-long-1', 'long'), await f.feedback('p-long-2', 'long'), await f.feedback('p-long-3', 'trop long'),
      await f.feedback('p-harness', 'harnais ?'), await f.feedback('p-harness', 'harnais ?', 'Another passage.'), await f.feedback('p-colour', 'couleur')];
    assert.deepEqual(f.sent, [], 'a feedback reaches no session during the day');
    const run = await f.routine().tick();
    assert.equal(run?.outcome, 'running');
    const rows = f.events();
    assert.equal(rows.length, 1);
    const event = f.payload(rows[0]);
    assert.equal(event.day, '2026-11-27');
    assert.deepEqual(event.counts, { feedback: 6, ratings: 0 });
    assert.deepEqual(event.items.map(item => item.noteId), notes.map(note => note.id));
    const first = event.items[0];
    assert.equal(first.kind, 'feedback'); assert.equal(first.quote, 'A passage.'); assert.equal(first.words, 'long');
    assert.equal(first.page.title, 'Sample p-long-1'); assert.match(first.page.url, /\/artifacts\/p-long-1#note-/);
    assert.equal(first.version.number, 1); assert.deepEqual(first.reasons, ['too-long']);
    assert.match(event.instruction, /^Evening review of 2026-11-27: 0 ratings and 6 passage feedbacks are new since the last review\./);
    assert.match(event.instruction, /board_page_notes action review/);
  } finally { await f.close(); }
});

test('idempotent: a second run the same night queues nothing; a reviewed item is never queued again; a new item goes the next night', async () => {
  const editor = uuid(), f = fixture(editor);
  try {
    const a = await f.feedback('p-a', 'long'), b = await f.feedback('p-b', 'harnais ?');
    await f.routine().tick();
    f.setNow(NIGHT + 10 * 60_000);
    assert.equal((await f.routine().tick())?.outcome ?? null, null, 'the night is already claimed');
    assert.equal(f.events().length, 1);
    // The editor settles each feedback, then writes one line per cause.
    for (const note of [a, b]) await f.agent(editor, { action: 'settle', noteId: note.id, settle: { outcome: 'no-change', text: 'One case only.' } });
    const review = { action: 'review', day: '2026-11-27', causes: [
      { line: 'Pages trop longues (1 retour) → exemple ajouté', outcome: 'example', link: 'http://127.0.0.1:47831/artifacts/p-a', noteIds: [a.id] },
      { line: 'Mot « harnais » non défini (1 retour) → pas de changement : un seul cas', outcome: 'no-change', link: null, noteIds: [b.id] }] };
    assert.equal(((await f.agent(editor, review)) as { outcome: string }).outcome, 'done');
    assert.deepEqual((await f.agent(editor, review) as { outcome: string }).outcome, 'done', 'the same review again is safe');
    // The next night: a and b are reviewed; only the new item goes.
    const c = await f.feedback('p-c', 'couleur');
    f.setNow(NIGHT + DAY);
    await f.routine().tick();
    const rows = f.events();
    assert.equal(rows.length, 2);
    assert.deepEqual(f.payload(rows[1]).items.map(item => item.noteId), [c.id]);
    // Today, the morning after the 27th, shows the 27th's lines.
    f.setNow(NIGHT + 9 * 3600_000);
    const today = f.service.feedbackReviews.today()!;
    assert.equal(today.state, 'reviewed');
    assert.deepEqual(today.causes.map(cause => [cause.outcome, cause.count, cause.link]), [['example', 1, 'http://127.0.0.1:47831/artifacts/p-a'], ['no-change', 1, null]]);
    const api = await (await f.app.request(`${origin}/api/feedback-review/today`)).json() as { review: { state: string; causes: unknown[] } };
    assert.equal(api.review.state, 'reviewed'); assert.equal(api.review.causes.length, 2);
  } finally { await f.close(); }
});

test('the review is checked: only the editor writes it, every item in one cause, each feedback settled first, a link unless no change', async () => {
  const editor = uuid(), f = fixture(editor);
  try {
    const a = await f.feedback('p-a', 'long'), b = await f.feedback('p-b', 'long', 'A passage.', { purpose: 'decide', reason: undefined });
    assert.equal(b.feedback?.owner, 'board-manager');
    await assert.rejects(f.agent(editor, { action: 'settle', noteId: b.id, settle: { outcome: 'no-change', text: 'x' } }), /FEEDBACK_NOT_YOURS/, 'before the review, not the editor\'s');
    await f.routine().tick();
    const cause = (noteIds: string[], extra: Record<string, unknown> = {}) => ({ line: 'Trop long (2 retours) → ticket', outcome: 'ticket', link: 'http://127.0.0.1:47831/work/1', noteIds, ...extra });
    const review = (causes: unknown[]) => ({ action: 'review', day: '2026-11-27', causes });
    await assert.rejects(f.agent(uuid(), review([cause([a.id, b.id])])), /FEEDBACK_REVIEW_NOT_YOURS|Only the Skills editor/);
    await assert.rejects(f.agent(editor, review([cause([a.id])])), (e: { code?: string }) => e.code === 'FEEDBACK_REVIEW_ITEM_MISSING');
    await assert.rejects(f.agent(editor, review([cause([a.id, b.id], { link: null })])), (e: { code?: string }) => e.code === 'FEEDBACK_REVIEW_LINK_REQUIRED');
    await assert.rejects(f.agent(editor, review([cause([a.id, b.id])])), (e: { code?: string }) => e.code === 'FEEDBACK_REVIEW_UNSETTLED');
    // The evening review lets the editor settle a feedback whose owner is another role (here a decision page's, the Board manager's).
    for (const note of [a, b]) await f.agent(editor, { action: 'settle', noteId: note.id, settle: { outcome: 'changed', text: 'Shorter step pages.', rule: 'cours § 3', file: 'skills/cours/SKILL.md' } });
    assert.equal(((await f.agent(editor, review([cause([a.id, b.id])]))) as { outcome: string }).outcome, 'done');
    await assert.rejects(f.agent(editor, { action: 'review', day: '2026-11-26', causes: [cause([a.id])] }), (e: { code?: string }) => e.code === 'FEEDBACK_REVIEW_NOT_FOUND');
  } finally { await f.close(); }
});

test('missing editor: the night queues nothing, Today says « not reviewed » with the items that wait, and the next night sends them', async () => {
  // The editor's session is off on the first night (editorReady false), back on the second.
  const f = fixture(uuid());
  try {
    const a = await f.feedback('p-a', 'long'), b = await f.feedback('p-b', 'harnais ?');
    const run = await f.routine(false).tick();
    assert.equal(run?.outcome, 'failed'); assert.equal(run?.cause, 'EDITOR_MISSING');
    assert.equal(f.events().length, 0);
    f.setNow(NIGHT + 9 * 3600_000);
    assert.deepEqual(f.service.feedbackReviews.today(), { day: '2026-11-27', state: 'not-reviewed', causes: [], waiting: 2 });
    // The next night, with an editor, the same two items go.
    f.setNow(NIGHT + DAY);
    const night2 = await f.routine(true).tick();
    assert.equal(night2?.outcome, 'running');
    assert.deepEqual(f.payload(f.events()[0]).items.map(item => item.noteId), [a.id, b.id]);
  } finally { await f.close(); }
});

test('an editor that never writes the review: the night reads « not reviewed » next morning and its items go again the next night', async () => {
  const editor = uuid(), f = fixture(editor);
  try {
    const a = await f.feedback('p-a', 'long');
    await f.routine().tick();
    f.setNow(NIGHT + 9 * 3600_000);
    assert.equal(f.service.feedbackReviews.today()?.state, 'not-reviewed');
    f.setNow(NIGHT + DAY);
    await f.routine().tick();
    assert.equal(f.events().length, 2);
    assert.deepEqual(f.payload(f.events()[1]).items.map(item => item.noteId), [a.id]);
  } finally { await f.close(); }
});

test('a quiet night: no feedback, no event, nothing on Today; /workflows lists the routine with its last run', async () => {
  const f = fixture(uuid());
  try {
    const run = await f.routine().tick();
    assert.equal(run?.outcome, 'empty');
    assert.equal(f.events().length, 0);
    f.setNow(NIGHT + 9 * 3600_000);
    assert.equal(f.service.feedbackReviews.today(), null);
    const list = await f.service.workflows.list();
    const routine = list.routines.find(r => r.id === 'feedback-review');
    assert.ok(routine, 'listed');
    assert.equal(routine!.text?.fr.title, 'Revue des retours');
    assert.equal(routine!.lastRun?.outcome, 'complete');
  } finally { await f.close(); }
});

test('settled but never reviewed: the next night sends those items again, so every item ends in a summary', async () => {
  const editor = uuid(), f = fixture(editor);
  try {
    const a = await f.feedback('p-a', 'long'), b = await f.feedback('p-b', 'harnais ?');
    await f.routine().tick();
    for (const note of [a, b]) await f.agent(editor, { action: 'settle', noteId: note.id, settle: { outcome: 'no-change', text: 'One case only.' } });
    // No review call. The next morning Today says the two wait, and the next night really sends them, settled as they are.
    f.setNow(NIGHT + 9 * 3600_000);
    assert.deepEqual(f.service.feedbackReviews.today(), { day: '2026-11-27', state: 'not-reviewed', causes: [], waiting: 2 });
    const c = await f.feedback('p-c', 'couleur');
    f.setNow(NIGHT + DAY);
    await f.routine().tick();
    const second = f.payload(f.events()[1]);
    assert.deepEqual(second.items.map(item => item.noteId).sort(), [a.id, b.id, c.id].sort());
    await f.agent(editor, { action: 'settle', noteId: c.id, settle: { outcome: 'no-change', text: 'One case only.' } });
    await f.agent(editor, { action: 'review', day: '2026-11-28', causes: [{ line: 'Trois cas isolés (3 retours) → pas de changement', outcome: 'no-change', link: null, noteIds: [a.id, b.id, c.id] }] });
    // Summarized now: the third night sends nothing.
    f.setNow(NIGHT + 2 * DAY);
    assert.equal((await f.routine().tick())?.outcome, 'empty');
    assert.equal(f.events().length, 2);
  } finally { await f.close(); }
});

test('a night the Mac slept through (no run at all): Today says « not reviewed » with the open items; never on the first morning after install', async () => {
  const f = fixture(uuid());
  try {
    await f.feedback('p-a', 'long');
    // First morning after install: no earlier night exists, so nothing shows.
    f.setNow(NIGHT - DAY + 9 * 3600_000);
    assert.equal(await f.service.feedbackReviewToday(), null);
    // The 27th runs (editor off: its item waits); the 28th never runs (asleep past the catch-up window); a new item arrives.
    f.setNow(NIGHT);
    assert.equal((await f.routine(false).tick())?.cause, 'EDITOR_MISSING');
    f.setNow(NIGHT + DAY + 9 * 3600_000);
    await f.feedback('p-b', 'harnais ?');
    assert.deepEqual(await f.service.feedbackReviewToday(), { day: '2026-11-28', state: 'not-reviewed', causes: [], waiting: 2 });
    const api = await (await f.app.request(`${origin}/api/feedback-review/today`)).json() as { review: { state: string; waiting: number } };
    assert.deepEqual([api.review.state, api.review.waiting], ['not-reviewed', 2]);
  } finally { await f.close(); }
});

test('a wake that fails after the event is committed leaves the night queued, not failed', async () => {
  const f = fixture(uuid());
  try {
    await f.feedback('p-a', 'long');
    const run = await f.routine(true, () => { throw new Error('wake failed'); }).tick();
    assert.equal(run?.outcome, 'running');
    assert.equal(f.events().length, 1);
  } finally { await f.close(); }
});

test('the event stays bounded: items that do not fit wait for the next night', () => {
  const item = (n: number) => feedbackReviewItem({ noteId: randomUUID(), page: { id: `p${n}`, store: 'page', title: 'T', url: 'http://x/' }, version: { number: 1, revision: null },
    quote: 'q'.repeat(600), figure: null, words: 'w'.repeat(1500), reasons: [], outputKind: 'other', madeBy: null, at: '2026-11-27T10:00:00Z' });
  const payload = boundPayload('2026-11-27', Array.from({ length: 40 }, (_, n) => item(n)));
  assert.ok(payload.items.length > 5 && payload.items.length < 40);
  assert.equal(payload.omitted, 40 - payload.items.length);
  assert.equal(payload.counts.feedback, payload.items.length);
});
