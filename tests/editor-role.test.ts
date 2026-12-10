import { useSyntheticProjects, syntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { ConfigSchema } from '../server/config';
import { PersonalAgentRuntime, PersonalRoleSchema, enqueuePersonalEventInTransaction, EDITOR_EVENT_TYPES, type PersonalAgentDriver } from '../server/personal-agent-runtime';
import { bindExistingRoleConversation } from '../server/personal-agent-binding';
import { RoleInbox } from '../server/role-inbox';
import { sendBriefToRole } from '../server/news-pipeline';
import { ownsCard } from '../server/card-owner';
import { PERSONAL_ROLES, PERSONAL_ROLE_LABEL, isScheduledRole } from '../shared/personal-agents';
import { outputKindOwner, type PageNote } from '../shared/page-notes';
import { cardOwnerFixture } from './card-owner-fixture';

/*
 * #500: the Skills editor, a third personal role. Synthetic data only: temporary folders and in-memory databases.
 */
process.env.MASTER_BOARD_NO_JOBS = '1';
const uuid = () => randomUUID();

test('role parsing: the editor is a role, with its words; config lists it as a live role only when asked; a stranger is refused', () => {
  assert.deepEqual([...PERSONAL_ROLES], ['coach', 'tutor', 'editor']);
  assert.equal(PersonalRoleSchema.parse('editor'), 'editor');
  assert.throws(() => PersonalRoleSchema.parse('reader'));
  assert.deepEqual(PERSONAL_ROLE_LABEL, { coach: 'Coach', tutor: 'Tutor', editor: 'Skills editor' });
  assert.equal(isScheduledRole('coach'), true); assert.equal(isScheduledRole('tutor'), false); assert.equal(isScheduledRole('editor'), false, 'no wake job');
  const base = { sessionRoots: [] };
  assert.equal(ConfigSchema.parse({ ...base, personal: {} }).personal?.liveRoles, undefined, 'default unchanged');
  assert.deepEqual(ConfigSchema.parse({ ...base, personal: { liveRoles: ['editor'] } }).personal?.liveRoles, ['editor']);
  assert.throws(() => ConfigSchema.parse({ ...base, personal: { liveRoles: ['reader'] } }));
  assert.ok(ConfigSchema.parse({ ...base, personal: { agentSettings: { editor: { model: 'claude-opus-5-5' } } } }));
});

test('no wake job: the timer queues a heartbeat for the Coach only; the editor has no next wake; it takes only its own event types', () => {
  const store = new BoardStore(':memory:');
  const driver: PersonalAgentDriver = async input => ({ nativeId: input.nativeId, text: 'x' });
  const runtime = new PersonalAgentRuntime(store.db, PERSONAL_ROLES.map(role => ({ role, directory: `/synthetic/${role}` })), driver, { enabled: true, autoPump: false });
  try {
    runtime.tick();
    const heartbeats = (role: string) => (store.db.prepare("SELECT COUNT(*) n FROM personal_agent_events WHERE role=? AND type='heartbeat'").get(role) as { n: number }).n;
    assert.equal(heartbeats('coach'), 1); assert.equal(heartbeats('tutor'), 0); assert.equal(heartbeats('editor'), 0);
    assert.notEqual(runtime.snapshot('coach').nextWakeAt, null);
    assert.equal(runtime.snapshot('editor').nextWakeAt, null);
    assert.equal(runtime.snapshot('editor').role, 'editor');
    // The editor receives messages and answers; the evidence, brief and reader events of the other roles are refused.
    for (const type of ['agent-message', 'decision-answer'] as const) assert.ok(runtime.enqueue('editor', { type, source: 's', key: type, payload: {} }));
    for (const type of ['evidence', 'morning-brief-items', 'night-block', 'reader-observations', 'heartbeat', 'plan-overdue', 'mail-waiting'] as const)
      assert.throws(() => runtime.enqueue('editor', { type, source: 's', key: type, payload: {} }), /PERSONAL_EVENT_NOT_FOR_ROLE/, type);
    // #607: the evening review of his feedback is the editor's own event.
    assert.deepEqual([...EDITOR_EVENT_TYPES].sort(), ['agent-message', 'compact', 'decision-answer', 'feedback-review', 'human-message', 'work-answer']);
  } finally { store.close(); }
});

test('closed door: evidence and the morning brief never reach the editor', () => {
  const db = new DatabaseSync(':memory:');
  const store = new BoardStore(':memory:');
  try {
    const runtime = new PersonalAgentRuntime(store.db, PERSONAL_ROLES.map(role => ({ role, directory: `/synthetic/${role}` })), (async input => ({ nativeId: input.nativeId, text: 'x' })) as PersonalAgentDriver, { enabled: false });
    void runtime;
    const inbox = new RoleInbox(store.db);
    const practice = { version: 1, figure: 'fig-a', questionHash: 'k1', question: 'Which one?', options: ['A', 'B'], chosen: [0], correct: true, hints: 0, revealed: false };
    assert.equal(inbox.recordPractice('synthetic-page', practice).recorded, true);
    const count = (role: string, type: string) => (store.db.prepare('SELECT COUNT(*) n FROM personal_agent_events WHERE role=? AND type=?').get(role, type) as { n: number }).n;
    assert.equal(count('tutor', 'evidence'), 1); assert.equal(count('editor', 'evidence'), 0, 'a figure answer is the Tutor\'s evidence');
    assert.throws(() => enqueuePersonalEventInTransaction(store.db, 'editor', { type: 'evidence', source: 'page-practice', key: 'k', payload: {} }), /PERSONAL_EVENT_NOT_FOR_ROLE/);
    // The morning brief: a role that is not the Tutor or the Coach is skipped, not treated as the Coach.
    const edition = { brief: { stories: [{ id: 's1', itemIds: ['i1'] }], headlines: ['s1'] }, items: [{ id: 'i1', url: 'https://example.test/a', title: 'A' }], date: '2026-11-19', id: 'e1', attempt: 1 };
    const result = sendBriefToRole({ db: store.db, linkedUrls: () => [] } as never, edition as never, 'editor' as never);
    assert.deepEqual(result, { state: 'skipped', eventId: null, items: 0, reason: 'role-has-no-brief' });
    assert.equal(count('editor', 'morning-brief-items'), 0);
  } finally { db.close(); store.close(); }
});

/** A Board with the editor's folder (and session id) in a synthetic learning root, or without it. */
function serviceFixture(editor: string | null) {
  const root = mkdtempSync(join(tmpdir(), 'editor-role-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  if (editor) { mkdirSync(join(root, 'learning', 'editor'), { recursive: true }); writeFileSync(join(root, 'learning', 'editor', '.session-id'), editor + '\n'); }
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: join(root, 'data'), port: 47831, demo: true,
    config: { defaultsProfile: 'legacy', sessionRoots: [], projects: syntheticProjects, personal: { learningRoot: join(root, 'learning'), memoryRoot: join(root, 'memory'), agentsEnabled: false, liveRoles: [] } } } as never, store);
  const token = ((service.inputCredential as unknown as { token: Buffer }).token).toString('hex');
  const app = createApi(service);
  const project = join(root, '.claude/projects/synthetic-learning-editor');
  mkdirSync(project, { recursive: true });
  const logCall = (sessionId: string, toolUseId: string, tool: string, input: unknown) => {
    writeFileSync(join(project, `${sessionId}.jsonl`), JSON.stringify({ type: 'assistant', uuid: `u-${toolUseId}`, sessionId, timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__master_board__${tool}`, input }] } }) + '\n');
  };
  const tool = (path: string, name: string, sessionId: string, input: unknown) => {
    const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
    logCall(sessionId, toolUseId, name, input);
    return app.request(`http://127.0.0.1:47831/input-api/${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: sessionId, toolUseId }, input }) });
  };
  return { root, store, service, app, tool, async close() {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown(), service.nativeChat.shutdown(), service.workflowRepair.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

test('without an editor folder the Board is as before: two roles, no editor row, no editor settings', async () => {
  const f = serviceFixture(null);
  try {
    assert.equal(f.service.personalAgents.hasRole('editor'), false);
    assert.deepEqual(f.service.personalAgents.all().map(a => a.role), ['coach', 'tutor']);
    assert.deepEqual(f.service.mainAgents.snapshot().entries.filter(e => e.backing.kind === 'role').map(e => e.label), ['Coach', 'Tutor']);
    assert.throws(() => f.service.workflowSettings.get('editor'), /WORKFLOW_NOT_FOUND/);
    assert.deepEqual(f.service.workflowSettings.snapshot().entries.map(e => e.id), ['reader', 'coach', 'tutor']);
  } finally { await f.close(); }
});

test('with an editor folder: a third row, « Skills editor », manual schedule, its own session, no wake', async () => {
  const id = uuid(), f = serviceFixture(id);
  try {
    assert.equal(f.service.personalAgents.hasRole('editor'), true);
    assert.equal(f.service.personalAgents.snapshot('editor').nativeId, id);
    assert.equal(f.service.personalAgents.roleOf(id), 'editor');
    const roles = f.service.mainAgents.snapshot().entries.filter(e => e.backing.kind === 'role');
    assert.deepEqual(roles.map(e => [e.label, e.backing.kind === 'role' ? e.backing.role : null, e.sessionId]), [['Coach', 'coach', roles[0].sessionId], ['Tutor', 'tutor', roles[1].sessionId], ['Skills editor', 'editor', `claude:${id}`]]);
    const entry = f.service.workflowSettings.get('editor');
    assert.equal(entry.label, 'Skills editor'); assert.equal(entry.settings.schedule.kind, 'manual');
    assert.equal(f.service.personalAgents.snapshot('editor').nextWakeAt, null);
  } finally { await f.close(); }
});

test('closed doors: night block, brief link and practice posting refuse the editor with their own codes', async () => {
  const id = uuid(), f = serviceFixture(id);
  try {
    const night = await f.tool('night-block', 'board_night_block', id, { action: 'read' });
    assert.equal(night.status, 403); assert.match(await night.text(), /NIGHT_BLOCK_TUTOR_ONLY/);
    const brief = await f.tool('brief-link', 'board_brief_link', id, { action: 'note', date: '2026-11-19', notes: [] });
    assert.equal(brief.status, 403); assert.match(await brief.text(), /BRIEF_LINK_ROLE_ONLY/);
    const practice = { document: { schema: 'board.question/1', format: 'open', purpose: 'practice', title: 'Score one answer', ask: 'Which score, and why?', accepts: { text: true } } };
    const ask = await f.tool('ask', 'board_ask_human', id, { requestId: uuid(), ...practice });
    assert.equal(ask.status, 403); assert.equal((await ask.json() as { code: string }).code, 'PRACTICE_TUTOR_ONLY');
  } finally { await f.close(); }
});

test('session follow: the editor\'s cards and tasks go to its next session; the old session, another role and a stranger keep none', async () => {
  const A = uuid(), B = uuid(), C = uuid(), f = cardOwnerFixture({ editorSession: A });
  try {
    const coach = f.service.personalAgents.snapshot('coach').nativeId, tutor = f.service.personalAgents.snapshot('tutor').nativeId;
    assert.equal(f.service.personalAgents.roleOf(A), 'editor');
    const card = f.service.attention.ask(f.caller(A), { requestId: randomUUID(), question: 'Which synthetic skill wording?' });
    bindExistingRoleConversation(f.service.personalAgents.db, { requestId: randomUUID(), role: 'editor', expectedNativeId: A, nativeId: B, source: 'provider-continuation', anyMode: true });
    assert.equal(f.service.personalAgents.holderOf(B), 'editor'); assert.equal(f.service.personalAgents.holderOf(A), null);
    const owns = (nativeId: string) => ownsCard({ sessionId: `claude:${nativeId}`, ...f.service.cardOwners.roleGrant(nativeId) }, card.asker.sessionId, card.id);
    assert.equal(owns(B), true, 'the new session of the role');
    assert.equal(owns(A), false, 'the released session');
    assert.equal(owns(coach), false); assert.equal(owns(tutor), false); assert.equal(owns(C), false);
    // A task of the role: the new session closes it.
    const MINE = { owner: 'me', why: 'A synthetic reason.', doneWhen: 'A synthetic check.' };
    await f.request('project', A, { action: 'create', title: 'Sample skills', requestId: randomUUID() });
    const task = (await f.request('project', A, { action: 'add_task', project: 'sample-skills', requestId: randomUUID(), title: 'Synthetic editor task', ...MINE })).body.task;
    const state = (nativeId: string) => f.request('project', nativeId, { action: 'task_state', project: 'sample-skills', task: task.id, state: 'done', result: 'Done.', proof: ['/artifacts/synthetic'] });
    assert.equal((await state(A)).body.code, 'TASK_NOT_YOURS'); assert.equal((await state(coach)).body.code, 'TASK_NOT_YOURS'); assert.equal((await state(C)).body.code, 'TASK_NOT_YOURS');
    assert.equal((await state(B)).status, 200);
  } finally { await f.close(); }
});

const origin = 'http://127.0.0.1:47831';
async function feedbackFixture(editor: string | null) {
  const f = serviceFixture(editor), maker = uuid(), manager = uuid();
  const sent: { target: string; id: string }[] = [];
  const hooks = f.service as unknown as { sendQuestionAnswer(t: string, x: string, id: string): Promise<unknown>; noteOwnerSession(owner: string): Promise<string | null> };
  hooks.sendQuestionAnswer = async (target, _text, id) => { sent.push({ target, id }); return { state: 'queued', code: null }; };
  const real = hooks.noteOwnerSession.bind(f.service);
  hooks.noteOwnerSession = async owner => owner === 'board' ? `claude:${manager}` : real(owner);
  const post = (path: string, body: unknown) => f.app.request(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Master-Board-Action': 'local' }, body: JSON.stringify(body) });
  const publish = (id: string, patch: Record<string, unknown>, by: string = maker) => f.service.pages.publish({ id, title: `Sample ${id}`, project: 'atlas', purpose: 'explain', origin: 'work', html: '<p>A passage.</p>', ...patch } as never, { provider: 'claude', sessionId: by, path: null });
  const feedback = async (id: string, patch: Record<string, unknown>, by: string = maker) => {
    publish(id, patch, by);
    const note = await (await post(`/api/pages/${id}/notes`, { requestId: uuid(), pageVersion: 1, kind: 'feedback', text: 'Too dense.', reasons: ['unclear'] })).json() as PageNote;
    for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 10));
    return note;
  };
  const texts = new Map<string, string>(); const prior = hooks.sendQuestionAnswer; hooks.sendQuestionAnswer = async (t, x, id) => { texts.set(`${t}|${id}`, x); return prior(t, x, id); };
  return { ...f, sent, feedback, manager, texts };
}
const KINDS = { 'course-step': { purpose: 'teach', reason: 'course' }, 'blog-post': { purpose: 'explain' }, 'source-page': { reason: 'resource' }, 'decision-page': { purpose: 'decide' }, debrief: { outputKind: 'debrief' }, video: { outputKind: 'video' }, 'practice-question': { outputKind: 'practice-question' } } as const;

test('#606 feedback ownership with an editor session: course step, blog post and source page belong to the editor; no live messages are sent', async () => {
  const id = uuid(), f = await feedbackFixture(id);
  try {
    const notes = new Map<string, PageNote>();
    for (const [kind, patch] of Object.entries(KINDS)) notes.set(kind, await f.feedback(`fb-${kind}`, patch));
    for (const kind of ['course-step', 'blog-post', 'source-page']) assert.equal(notes.get(kind)!.feedback?.owner, 'editor', kind);
    assert.equal(notes.get('decision-page')!.feedback?.owner, 'board-manager');
    assert.deepEqual(f.sent, [], 'feedback sends no live message to any session');
    // The editor settles its feedback; the Tutor does not.
    const settle = { action: 'settle', noteId: notes.get('course-step')!.id, settle: { outcome: 'no-change', text: 'Kept as it is.' } };
    await assert.rejects(f.service.agentPageNotes({ provider: 'claude', sessionId: f.service.personalAgents.snapshot('tutor').nativeId }, settle), /FEEDBACK_NOT_YOURS/);
    assert.equal(((await f.service.agentPageNotes({ provider: 'claude', sessionId: id }, settle)) as PageNote).feedback?.settle?.outcome, 'no-change');
  } finally { await f.close(); }
});

test('#606 feedback ownership without an editor session: Tutor and Board manager own their kinds; no live messages are sent', async () => {
  const f = await feedbackFixture(null);
  try {
    const course = await f.feedback('fb-course', KINDS['course-step']), blog = await f.feedback('fb-blog', KINDS['blog-post']), source = await f.feedback('fb-source', KINDS['source-page']);
    assert.deepEqual([course, blog, source].map(n => n.feedback?.owner), ['tutor', 'board-manager', 'tutor']);
    assert.deepEqual(f.sent, [], 'feedback sends no live message to any session');
  } finally { await f.close(); }
});

test('outputKindOwner: with an editor session a content kind is the editor\'s; without one nothing changes', () => {
  for (const kind of ['course-step', 'blog-post', 'source-page'] as const) assert.equal(outputKindOwner(kind, true), 'editor');
  for (const kind of ['decision-page', 'audit', 'status', 'other'] as const) assert.equal(outputKindOwner(kind, true), 'board-manager');
  assert.equal(outputKindOwner('course-step'), 'tutor'); assert.equal(outputKindOwner('source-page'), 'tutor'); assert.equal(outputKindOwner('blog-post'), 'board-manager');
});

test('#606 feedback owner editor with no editor session now: no message sent, Tutor may still settle it', async () => {
  const id = uuid(), f = await feedbackFixture(id);
  try {
    const tutorId = f.service.personalAgents.snapshot('tutor').nativeId;
    const note = await f.feedback('fb-fallback', KINDS['course-step']);
    assert.equal(note.feedback?.owner, 'editor');
    assert.deepEqual(f.sent, [], 'feedback sends no message to any session');
    (f.service as unknown as { roleSession(r: string): string | null }).roleSession = (r: string) => r === 'tutor' ? `claude:${tutorId}` : null;
    const settle = { action: 'settle', noteId: note.id, settle: { outcome: 'no-change', text: 'Kept as it is.' } };
    assert.equal(((await f.service.agentPageNotes({ provider: 'claude', sessionId: tutorId }, settle)) as PageNote).feedback?.settle?.outcome, 'no-change');
  } finally { await f.close(); }
});

test('#606 feedback on a course step, blog post, decision page, private page or debrief sends no session message; maker and owner can still settle', async () => {
  const id = uuid(), f = await feedbackFixture(id);
  try {
    const tutorId = f.service.personalAgents.snapshot('tutor').nativeId;
    const managerId = uuid();
    (f.service as unknown as { roleSession(r: string): string | null }).roleSession = r => r === 'tutor' ? `claude:${tutorId}` : r === 'editor' ? `claude:${id}` : null;
    const course = await f.feedback('fb-tutor-made', KINDS['course-step'], tutorId);
    const blog = await f.feedback('fb-editor-made', KINDS['blog-post'], id);
    const decision = await f.feedback('fb-decision', KINDS['decision-page'], managerId);
    const priv = await f.feedback('fb-private', { ...KINDS['course-step'], project: 'career' }, tutorId);
    const debrief = await f.feedback('fb-debrief', KINDS.debrief, tutorId);
    assert.equal(debrief.feedback?.outputKind, 'debrief');
    assert.equal(debrief.feedback?.owner, 'editor');
    assert.equal(blog.feedback?.owner, 'editor');
    assert.equal(decision.feedback?.owner, 'board-manager');
    assert.equal(priv.feedback?.outputKind, 'course-step');
    assert.deepEqual(f.sent, [], 'no feedback triggers a live message to maker or editor');
    const settle = { action: 'settle', noteId: course.id, settle: { outcome: 'no-change', text: 'Kept.' } };
    assert.equal(((await f.service.agentPageNotes({ provider: 'claude', sessionId: tutorId }, settle)) as PageNote).feedback?.settle?.outcome, 'no-change');
  } finally { await f.close(); }
  const g = await feedbackFixture(null);
  try {
    const video = await g.feedback('fb-video', KINDS.video), practice = await g.feedback('fb-practice', KINDS['practice-question']);
    assert.deepEqual([video, practice].map(n => n.feedback?.owner), ['tutor', 'tutor']);
    assert.deepEqual(g.sent, []);
  } finally { await g.close(); }
});
