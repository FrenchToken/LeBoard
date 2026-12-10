import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { ProjectPlansStore } from '../server/project-plans';
import { WorkProjectsStore } from '../server/work-projects';
import { LEARNING_PLAN } from '../shared/project-plan';
import { parisDayOf } from '../shared/work-board';
import { projectTool } from '../scripts/project-tools.mjs';

/*
 * #275: the store of a page's goal, NOW and plan, the one-time seed, the page view (Waiting for you, Since
 * yesterday, Used in), Start on a shared step, the add bar's notes and uploads, and board_project plan/log.
 * Synthetic data in a temp folder; nothing touches the real Board, ~/.claude or ~/.codex.
 */

const ORIGIN = 'http://127.0.0.1:47831';
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'project-plans-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } }, store);
  service.github.forView = async () => ({ tickets: [], project: {}, statuses: [], fetchedAt: new Date().toISOString(), stale: false }) as never;
  let token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) { token = randomBytes(32).toString('hex'); writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token })); }
  const app = createApi(service);
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = browser) =>
    app.request(`${ORIGIN}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = async (response: Response | Promise<Response>, status = 200) => {
    const r = await response, text = await r.text();
    assert.equal(r.status, status, text);
    return JSON.parse(text);
  };
  const transcripts = join(root, '.claude/projects/synthetic-plans');
  mkdirSync(transcripts, { recursive: true });
  const rows = new Map<string, string[]>();
  // `recorded` is what the transcript holds when it differs from the call (undefined: the same input; null: no row yet).
  const tool = (sessionId: string, input: unknown, recorded?: unknown) => {
    const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
    const path = join(transcripts, `${sessionId}.jsonl`), list = rows.get(path) ?? [];
    list.push(JSON.stringify({ type: 'assistant', uuid: `u-${randomUUID()}`, sessionId, timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: 'Synthetic.' }] } }));
    if (recorded !== null) list.push(JSON.stringify({ type: 'assistant', uuid: `u-${toolUseId}`, sessionId, timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__master_board__board_project', input: recorded === undefined ? input : recorded }] } }));
    rows.set(path, list); writeFileSync(path, list.join('\n') + '\n');
    return app.request(`${ORIGIN}/input-api/project`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: sessionId, toolUseId }, input }) });
  };
  return { root, store, service, app, call, json, tool, async close() {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

const goal = { text: 'Run the synthetic benchmark on 2 models.', proof: 'One table of scores.', due: '2026-11-20', source: 'Coach, 16 Nov' };

test('store: an empty page has revision 0; a write needs the revision read; the same content changes nothing; a stale write is refused with the current record', () => {
  const db = new DatabaseSync(':memory:');
  const plans = new ProjectPlansStore(db, () => new Date('2026-11-16T09:00:00Z'));
  assert.equal(plans.get('board:x').revision, 0);
  const first = plans.write('board:x', { goal, expectedRevision: 0 }, 'owner');
  assert.deepEqual([first.revision, first.goal?.text, first.updatedBy], [1, goal.text, 'owner']);
  assert.equal(plans.write('board:x', { goal, expectedRevision: 1 }, 'owner').revision, 1, 'the same goal twice is no new revision');
  assert.throws(() => plans.write('board:x', { now: { text: 'Late', who: 'You', minutes: 5 }, expectedRevision: 0 }, 'owner'), (error: { code: string; detail: { revision: number } }) => error.code === 'PLAN_STALE' && error.detail.revision === 1);
  const second = plans.write('board:x', { now: { text: 'Predict the score', who: 'You', minutes: 5 }, expectedRevision: 1 }, 'claude:agent');
  assert.deepEqual([second.revision, second.goal?.text, second.now?.text], [2, goal.text, 'Predict the score'], 'a field not given is kept');
  assert.equal(plans.write('board:x', { goal: null, expectedRevision: 2 }, 'owner').goal, null, 'null clears the goal');
  assert.throws(() => plans.write('board:x', { now: { text: 'x', who: 'You', minutes: 5, link: 'javascript:alert(1)' }, expectedRevision: 3 }, 'owner'));
});

test('page view: Waiting for you lists his open cards for the page; Since yesterday shows agents\' rows and his acts; Learning shows where each skill is used', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Synthetic health' }), 201);
    const parent = randomUUID();
    const caller = { sessionId: `claude:${parent}`, parent, toolUseId: 'toolu_plan_card', attribution: 'confirmed-transcript' as const };
    const card = f.service.attention.ask(caller, { requestId: randomUUID(), question: 'Grader budget: about 40 $?', context: 'The published scores use a hosted grader.' });
    const other = f.service.attention.ask({ ...caller, toolUseId: 'toolu_other' }, { requestId: randomUUID(), question: 'Unrelated question?' });
    let view = await f.json(f.call('GET', `/api/plans/${project.slug}`));
    assert.deepEqual([view.plan.revision, view.waiting.length, view.now], [0, 0, null], 'no record: empty sections, no card');
    // The plan names the card: it waits on this page until he answers.
    view = await f.json(f.call('PATCH', `/api/plans/${project.id}`, { goal, cards: [card.id], trains: [{ via: 'Rubric grading', kind: 'skill', ref: 'core:evals', label: 'Evals' }], expectedRevision: 0 }));
    assert.deepEqual(view.waiting.map((w: { id: string }) => w.id), [card.id]);
    assert.ok(!view.waiting.some((w: { id: string }) => w.id === other.id));
    assert.equal(view.waiting[0].title, 'Grader budget: about 40 $?');
    // His edit is in Since yesterday; an agent's log row too, with its result.
    const agent = randomUUID();
    await f.json(f.tool(agent, { action: 'log', project: project.slug, text: 'Morning brief installed', result: 'Installed · 5 sections', requestId: randomUUID() }));
    await f.json(f.call('POST', `/api/plans/${project.slug}/notes`, { text: 'Check the prompt format', requestId: randomUUID() }), 201);
    view = await f.json(f.call('GET', `/api/plans/${project.slug}`));
    const texts = view.since.map((s: { who: string; text: string; result: string | null }) => `${s.who}|${s.text}|${s.result ?? ''}`);
    assert.ok(texts.includes('You|Changed the goal of the week|'), texts.join('\n'));
    assert.ok(texts.includes('Agent|Morning brief installed|Installed · 5 sections'), texts.join('\n'));
    assert.ok(texts.includes('You|Note: Check the prompt format|'), texts.join('\n'));
    assert.equal(view.sinceFrom, (() => { const d = new Date(`${parisDayOf(new Date())}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })());
    assert.equal(view.notes.length, 1);
    // Answering the card takes it out of Waiting.
    f.service.attention.answer(card.id, { requestId: randomUUID(), revision: card.revision, contentHash: card.contentHash, route: 'tool-response', text: 'Yes.' });
    assert.equal((await f.json(f.call('GET', `/api/plans/${project.slug}`))).waiting.length, 0);
    // Learning: "Used in" names the project that trains the skill.
    const learning = await f.json(f.call('GET', `/api/plans/${encodeURIComponent(LEARNING_PLAN)}`));
    assert.deepEqual(learning.usedIn.map((u: { ref: string; projects: { slug: string }[] }) => [u.ref, u.projects.map(p => p.slug)]), [['core:evals', [project.slug]]]);
    // A practice card waits on Learning by itself.
    const practice = f.service.attention.ask({ ...caller, toolUseId: 'toolu_practice' }, { requestId: randomUUID(), document: {
      schema: 'board.question/1', format: 'open', purpose: 'practice', title: 'Predict the score', ask: 'What score do you predict?', why: 'Practice before the run.', accepts: { text: true } } });
    assert.ok((await f.json(f.call('GET', `/api/plans/${encodeURIComponent(LEARNING_PLAN)}`))).waiting.some((w: { id: string }) => w.id === practice.id));
    // Today's cards: one per project with a goal; Learning only once it has one.
    const cards = await f.json(f.call('GET', '/api/plans'));
    assert.deepEqual(cards.cards.map((c: { owner: string }) => c.owner), [project.id]);
  } finally { await f.close(); }
});

test('Start: NOW becomes one To-dos row in progress; Learning\'s shared step starts the project\'s row, never a second one; Done ticks it', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Synthetic health' }), 201);
    await f.json(f.call('PATCH', `/api/plans/${project.slug}`, { goal, now: { text: 'Predict the score', who: 'You', minutes: 5 }, expectedRevision: 0 }));
    await f.json(f.call('PATCH', `/api/plans/${encodeURIComponent(LEARNING_PLAN)}`, { goal, now: { text: 'Predict the score', who: 'You', minutes: 5, sameAs: project.id }, expectedRevision: 0 }));
    const learnBefore = await f.json(f.call('GET', `/api/plans/${encodeURIComponent(LEARNING_PLAN)}`));
    assert.equal(learnBefore.now.sharedWith.slug, project.slug);
    const started = await f.json(f.call('POST', `/api/plans/${encodeURIComponent(LEARNING_PLAN)}/start`, { requestId: randomUUID() }));
    assert.equal(started.state, 'in-progress');
    const again = await f.json(f.call('POST', `/api/plans/${project.slug}/start`, { requestId: randomUUID() }));
    assert.equal(again.taskId, started.taskId, 'the project and Learning share one row');
    const rows = f.service.workBoard.list().filter(row => row.title === 'Predict the score');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].projectId, project.id);
    assert.equal((await f.json(f.call('GET', `/api/plans/${project.slug}`))).now.taskState, 'in-progress');
    assert.equal((await f.json(f.call('GET', `/api/plans/${encodeURIComponent(LEARNING_PLAN)}`))).now.taskState, 'in-progress');
    const done = await f.json(f.call('POST', `/api/plans/${project.slug}/done`));
    assert.equal(done.now.taskState, 'done');
    assert.equal(f.service.workBoard.list().find(row => row.id === started.taskId)!.state, 'done');
    // An observer reads, never starts.
    assert.equal((await f.call('POST', `/api/plans/${project.slug}/start`, { requestId: randomUUID() }, { ...browser, cookie: 'mb_observer=1' })).status, 403);
  } finally { await f.close(); }
});

test('add bar: a photo and a file are stored in the Board\'s folder and linked; a wrong image is refused; only a linked upload is served', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Synthetic health' }), 201);
    const photo = await f.json(f.call('POST', `/api/work/projects/${project.id}/uploads`, { kind: 'photo', name: 'board.png', mediaType: 'image/png', data: PNG.toString('base64'), title: 'Whiteboard: run protocol', requestId: randomUUID() }), 201);
    assert.equal(photo.kind, 'file'); assert.equal(photo.addedBy, 'owner'); assert.equal(photo.title, 'Whiteboard: run protocol');
    assert.ok(photo.ref.startsWith(join(f.root, 'project-files')) && existsSync(photo.ref));
    assert.deepEqual(readFileSync(photo.ref), PNG);
    const file = await f.json(f.call('POST', `/api/work/projects/${project.slug}/uploads`, { kind: 'file', name: '../../subset.jsonl', mediaType: 'application/json', data: Buffer.from('{"a":1}\n').toString('base64'), requestId: randomUUID() }), 201);
    assert.ok(!file.ref.includes('..'), 'no path from the name');
    assert.equal((await f.json(f.call('POST', `/api/work/projects/${project.id}/uploads`, { kind: 'photo', name: 'x.png', mediaType: 'image/png', data: Buffer.from('not an image').toString('base64'), requestId: randomUUID() }), 400)).code, 'PROJECT_UPLOAD_NOT_IMAGE');
    const home = await f.json(f.call('GET', `/api/work/projects/${project.slug}/home`));
    const shown = home.files.find((item: { linkId: string }) => item.linkId === photo.linkId);
    const served = await f.call('GET', shown.upload);
    assert.equal(served.status, 200); assert.equal(served.headers.get('content-type'), 'image/png');
    const download = await f.call('GET', home.files.find((item: { linkId: string }) => item.linkId === file.linkId).upload);
    assert.match(download.headers.get('content-disposition') ?? '', /attachment/);
    assert.equal((await f.call('GET', `/api/work/projects/${project.id}/uploads/${randomUUID()}-other.png`)).status, 404);
  } finally { await f.close(); }
});

test('board_project plan: an agent writes the page against the plan revision; @learning takes get, plan and log only', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Synthetic health' }), 201);
    const agent = randomUUID();
    const written = await f.json(f.tool(agent, { action: 'plan', project: project.slug, goal, milestones: [{ id: 'run', date: '2026-11-20', text: 'Run', state: 'planned', goal: true }], expectedPlanRevision: 0 }));
    assert.equal(written.plan.plan.revision, 1);
    assert.equal(written.plan.plan.updatedBy, `claude:${agent}`);
    assert.equal((await f.json(f.tool(agent, { action: 'plan', project: project.slug, goal: null, expectedPlanRevision: 0 }), 409)).code, 'PLAN_STALE');
    const got = await f.json(f.tool(agent, { action: 'get', project: project.slug }));
    assert.equal(got.plan.plan.goal.text, goal.text, 'get returns the plan beside the home');
    const learn = await f.json(f.tool(agent, { action: 'plan', project: LEARNING_PLAN, goal, now: { text: 'Same step', who: 'You', minutes: 5, sameAs: project.id }, expectedPlanRevision: 0 }));
    assert.match(learn.url, /\/apprendre\/progres$/);
    assert.equal((await f.json(f.tool(agent, { action: 'plan', project: LEARNING_PLAN, now: { text: 'x', who: 'You', minutes: 5, sameAs: 'no-such' }, expectedPlanRevision: 1 }), 400)).code, 'PLAN_SAME_AS_UNKNOWN');
    assert.equal((await f.json(f.tool(agent, { action: 'body', project: LEARNING_PLAN, body: 'x', expectedRevision: 1 }), 400)).code, 'PLAN_LEARNING_ACTION');
    const actions = (projectTool.inputSchema.oneOf as { properties: { action: { const: string } } }[]).map(variant => variant.properties.action.const);
    assert.ok(actions.includes('plan') && actions.includes('log'));
  } finally { await f.close(); }
});

test('#296 stale tool list: plan with now as a JSON string and expectedPlanRevision "1" is applied; bad JSON is refused; a string field keeps its JSON text', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Synthetic health' }), 201);
    const agent = randomUUID();
    assert.equal((await f.json(f.tool(agent, { action: 'plan', project: project.slug, goal, expectedPlanRevision: 0 }))).plan.plan.revision, 1);
    // The 16 Nov call of a session that loaded its tools before the install: the transcript holds these same strings.
    const stale = await f.json(f.tool(agent, { action: 'plan', project: project.slug, now: JSON.stringify({ text: 'Predict the score', who: 'You', minutes: '5' }), expectedPlanRevision: '1' }));
    assert.equal(stale.plan.plan.revision, 2);
    assert.deepEqual([stale.plan.plan.now.text, stale.plan.plan.now.minutes, stale.plan.plan.goal.text], ['Predict the score', 5, goal.text]);
    const refused = await f.json(f.tool(agent, { action: 'plan', project: project.slug, now: '{"text": "Predict", oops', expectedPlanRevision: '2' }), 400);
    assert.equal(refused.code, 'INVALID_INPUT');
    assert.match(refused.error, /expected object, received string/);
    const literal = await f.json(f.tool(agent, { action: 'plan', project: project.slug, now: { text: '{"a":1}', who: 'You', minutes: 5 }, expectedPlanRevision: 2 }));
    assert.equal(literal.plan.plan.now.text, '{"a":1}', 'a string field that holds JSON stays a string');
    assert.equal((await f.json(f.tool(agent, { action: 'get', project: project.slug }))).plan.plan.revision, 3);
  } finally { await f.close(); }
});

test('#328 a Learn path in now.link is applied (/apprendre/progres, /learn); a bad link is INVALID_INPUT; a caller refusal says not-found or mismatch', async () => {
  const f = fixture(), wait = process.env.MASTER_BOARD_PROOF_WAIT_MS;
  process.env.MASTER_BOARD_PROOF_WAIT_MS = '300';
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Synthetic learn link' }), 201);
    const agent = randomUUID();
    const now = (link: unknown) => ({ text: 'Open the Learning overview', who: 'You', minutes: 5, link });
    const progress = await f.json(f.tool(agent, { action: 'plan', project: project.slug, now: now('/apprendre/progres'), expectedPlanRevision: 0 }));
    assert.deepEqual([progress.plan.plan.revision, progress.plan.plan.now.link], [1, '/apprendre/progres']);
    const learn = await f.json(f.tool(agent, { action: 'plan', project: '@learning', now: now('/learn'), expectedPlanRevision: 0 }));
    assert.deepEqual([learn.plan.plan.revision, learn.plan.plan.now.link], [1, '/learn']);
    // A stale tool list sends now as a JSON string: the same link still passes the caller proof.
    const stale = await f.json(f.tool(agent, { action: 'plan', project: '@learning', now: JSON.stringify(now('/apprendre/progres')), expectedPlanRevision: '1' }));
    assert.deepEqual([stale.plan.plan.revision, stale.plan.plan.now.link], [2, '/apprendre/progres']);
    for (const link of ['apprendre/progres', 'javascript:alert(1)', '//evil.example/x']) {
      const refused = await f.json(f.tool(agent, { action: 'plan', project: project.slug, now: now(link), expectedPlanRevision: 1 }), 400);
      assert.equal(refused.code, 'INVALID_INPUT', link);
      assert.match(refused.error, /PLAN_LINK_INVALID/);
    }
    // No row yet: not-found, the helper may repeat. A row with other arguments: mismatch, nothing applied.
    const missing = await f.json(f.tool(agent, { action: 'plan', project: project.slug, now: now('/learn'), expectedPlanRevision: 1 }, null), 403);
    assert.deepEqual([missing.code, missing.evidence], ['UNCONFIRMED_CALLER', 'not-found']);
    assert.match(missing.hint, /Repeat the same call once/);
    const other = await f.json(f.tool(agent, { action: 'plan', project: project.slug, now: now('/learn'), expectedPlanRevision: 1 },
      { action: 'plan', project: project.slug, now: now('/artifacts/x'), expectedPlanRevision: 1 }), 403);
    assert.deepEqual([other.code, other.evidence], ['UNCONFIRMED_CALLER', 'mismatch']);
    assert.match(other.hint, /other arguments/);
    assert.equal((await f.json(f.tool(agent, { action: 'get', project: project.slug }))).plan.plan.revision, 1, 'no refused call changed the plan');
  } finally {
    if (wait === undefined) delete process.env.MASTER_BOARD_PROOF_WAIT_MS; else process.env.MASTER_BOARD_PROOF_WAIT_MS = wait;
    await f.close();
  }
});

test('#450 projectGoal: board_project plan stores « But du projet » beside the goal of the week; PATCH edits it and logs one row; old records read null', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Synthetic project goal' }), 201);
    const agent = randomUUID();
    assert.equal((await f.json(f.call('GET', `/api/plans/${project.slug}`))).plan.projectGoal, null, 'a record without it reads null');
    const projectGoal = { text: 'A synthetic evaluation harness that scores three local models every night.', due: '2026-12-20', source: 'Coach, 18 Nov' };
    const written = await f.json(f.tool(agent, { action: 'plan', project: project.slug, projectGoal, goal, expectedPlanRevision: 0 }));
    assert.deepEqual(written.plan.plan.projectGoal, projectGoal);
    assert.equal(written.plan.plan.goal.text, goal.text, 'the goal of the week stays its own field');
    assert.equal((await f.json(f.tool(agent, { action: 'plan', project: project.slug, projectGoal: { text: '' }, expectedPlanRevision: 1 }), 400)).code, 'INVALID_INPUT', 'an empty text is refused');
    const edited = await f.json(f.call('PATCH', `/api/plans/${project.slug}`, { projectGoal: { text: 'The harness, and a page that compares the three models.', due: null }, expectedRevision: 1 }));
    assert.deepEqual([edited.plan.projectGoal.text, edited.plan.projectGoal.due, edited.plan.revision], ['The harness, and a page that compares the three models.', null, 2]);
    assert.ok(edited.since.some((row: { text: string }) => row.text === 'Changed the project goal'), 'his edit logs one row');
    assert.equal((await f.json(f.call('PATCH', `/api/plans/${project.slug}`, { projectGoal: null, expectedRevision: 2 }))).plan.projectGoal, null, 'null clears it');
    const schema = (projectTool.inputSchema.oneOf as { properties: Record<string, { properties?: Record<string, unknown> }> }[]).find(variant => (variant.properties.action as unknown as { const: string }).const === 'plan')!;
    assert.deepEqual(Object.keys(schema.properties.projectGoal.properties!), ['text', 'due', 'source'], 'the tool list names the field');
  } finally { await f.close(); }
});
