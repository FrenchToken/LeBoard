import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Hono } from 'hono';
import { BoardStore } from '../server/store';
import type { BoardService } from '../server/service';
import {
  CUSTOM_WORKFLOW_TEMPLATES,
  WORKFLOW_AGENT_OPTIONS,
  computeNextRunIso,
  findWorkflowAgent,
  formatScheduleSummary,
  parseNaturalWorkflowPrompt,
} from '../shared/custom-workflows';
import {
  CUSTOM_WORKFLOW_GET_ROUTES,
  CustomWorkflowStore,
  registerCustomWorkflowRoutes,
} from '../server/custom-workflows';
import type { WorkflowGraph } from '../shared/workflow-graph';
import { I18nProvider } from '../src/i18n';
import { WorkflowsHome } from '../src/components/WorkflowPage';
import { WorkflowBuilderDrawer } from '../src/components/WorkflowBuilderDrawer';
import { TodayCommandStrip, intelRadarTakeaway, normalizeEveningBlockPayload } from '../src/components/TodayBrief';
import { normalizeWorkflowLogsPayload } from '../src/components/WorkflowList';
import { TodayPrivacyProvider } from '../src/lib/todayPrivacy';

const localizedMarkup = (element: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(createElement(I18nProvider, { children: element }));

function mockService(store: BoardStore, tenantUserId?: string): BoardService {
  return {
    store,
    runtime: {
      tenant: Boolean(tenantUserId),
      config: { owner: tenantUserId ?? '' },
      dataDir: tenantUserId ? `/tmp/tenant-${tenantUserId}` : '/tmp/local',
    },
  } as unknown as BoardService;
}

function withObserverLocation(enabled: boolean, fn: () => void) {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).window = {
    location: {
      pathname: '/workflows',
      search: enabled ? '?observer=1' : '',
      origin: 'http://127.0.0.1:47831',
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  (globalThis as Record<string, unknown>).document = {
    cookie: enabled ? 'mb_observer=1' : '',
  };
  try {
    fn();
  } finally {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDocument;
  }
}

test('natural-language parser understands French morning radar prompt', () => {
  const parsed = parseNaturalWorkflowPrompt(
    'Chaque matin à 8h résume HN, Product Hunt et les papiers HF avec des insights lancement produit',
  );
  assert.equal(parsed.schedule.cadence, 'daily');
  assert.equal(parsed.schedule.timeOfDay, '08:00');
  assert.equal(parsed.schedule.summary, 'Every day at 08:00');
  assert.equal(parsed.category, 'intelligence');
  assert.equal(parsed.autoRepairOnError, true);
  assert.ok(parsed.sources.some((s) => s.kind === 'hn'));
  assert.ok(parsed.sources.some((s) => s.kind === 'ph'));
  assert.ok(parsed.sources.some((s) => s.kind === 'hf'));
  assert.ok(parsed.sources.some((s) => s.kind === 'yc'));
  assert.equal(parsed.confidence, 'high');
  assert.match(parsed.prompt, /Sources to inspect:/);
});

test('natural-language parser understands continuous English prompt, subreddits, URLs, and agent picks', () => {
  const continuous = parseNaturalWorkflowPrompt(
    'Every 45 min scan r/LocalLLaMA and arXiv cs.AI using Codex Luna for breaking releases',
  );
  assert.equal(continuous.schedule.cadence, 'every_45m');
  assert.equal(continuous.agentId, 'codex-luna');
  assert.ok(continuous.sources.some((s) => s.kind === 'reddit' && s.label === 'r/LocalLLaMA'));
  assert.ok(continuous.sources.some((s) => s.kind === 'arxiv'));

  const weekly = parseNaturalWorkflowPrompt(
    'Every Monday at 9:30am check https://example.com/feed with Claude Opus no auto-debug',
  );
  assert.equal(weekly.schedule.cadence, 'weekly');
  assert.equal(weekly.schedule.dayOfWeek, 1);
  assert.equal(weekly.schedule.timeOfDay, '09:30');
  assert.equal(weekly.agentId, 'claude-opus');
  assert.equal(weekly.autoRepairOnError, false);
  assert.ok(weekly.sources.some((s) => s.kind === 'url' && s.value === 'https://example.com/feed'));

  const learning = parseNaturalWorkflowPrompt(
    'Tous les soirs à 18h30 quiz sur mes vidéos YouTube, chats et commits avec Tutor',
  );
  assert.equal(learning.category, 'learning');
  assert.equal(learning.schedule.timeOfDay, '18:30');
  assert.equal(learning.agentId, 'role-tutor');
  assert.ok(learning.sources.some((s) => s.kind === 'youtube'));
  assert.ok(learning.sources.some((s) => s.kind === 'chats'));
  assert.ok(learning.sources.some((s) => s.kind === 'git'));
});

test('curated templates & schedule helpers are complete and valid', () => {
  assert.equal(CUSTOM_WORKFLOW_TEMPLATES.length, 5);
  const ids = new Set(CUSTOM_WORKFLOW_TEMPLATES.map((t) => t.id));
  assert.equal(ids.size, 5);
  for (const tpl of CUSTOM_WORKFLOW_TEMPLATES) {
    assert.ok(tpl.title.en && tpl.title.fr);
    assert.ok(tpl.prompt.en && tpl.prompt.fr);
    assert.equal(tpl.autoRepairOnError, true);
    assert.equal(findWorkflowAgent(tpl.agentId).id, tpl.agentId);
  }
  assert.ok(WORKFLOW_AGENT_OPTIONS.length >= 6);
  assert.equal(formatScheduleSummary('weekdays', '7:45'), 'Weekdays at 07:45');
  assert.equal(computeNextRunIso({ cadence: 'manual', timeOfDay: '08:00' }), null);
  assert.ok(computeNextRunIso({ cadence: 'every_45m', timeOfDay: '08:00' }, new Date('2026-12-07T10:00:00Z')));
});

test('SQLite store handles CRUD and strict tenant isolation', (t) => {
  const boardStore = new BoardStore(':memory:');
  t.after(() => boardStore.close());

  const tenantA = new CustomWorkflowStore(boardStore.db, { tenantId: 'tenant-a' });
  const tenantB = new CustomWorkflowStore(boardStore.db, { tenantId: 'tenant-b' });

  const created = tenantA.create({
    title: 'Startup Radar',
    purpose: 'Track daily launches',
    category: 'intelligence',
    prompt: 'Summarize top 5 product launches.',
    sources: [{ kind: 'ph', label: 'Product Hunt', value: 'ph:daily' }],
    schedule: { cadence: 'daily', timeOfDay: '07:45' },
    agentId: 'claude-sonnet',
    autoRepairOnError: true,
    repairAgentId: 'claude-opus',
  });

  assert.equal(created.title, 'Startup Radar');
  assert.equal(created.agentLabel, 'Claude Sonnet');
  assert.equal(created.enabled, true);
  assert.equal(created.status, 'idle');

  // Strict tenant isolation
  assert.equal(tenantA.list().workflows.length, 1);
  assert.equal(tenantB.list().workflows.length, 0);
  assert.equal(tenantB.get(created.id), null);

  // Update & pause
  const paused = tenantA.update(created.id, { enabled: false, agentId: 'gemini-neon' });
  assert.equal(paused.enabled, false);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.agentLabel, 'Gemini 4 Neon');
  assert.equal(paused.nextRunAt, null);

  // Delete
  assert.equal(tenantB.delete(created.id), false);
  assert.equal(tenantA.delete(created.id), true);
  assert.equal(tenantA.list().workflows.length, 0);
});

test('execution records success, auto-hands off failures to repair agent, and enforces cooldown dedup', async (t) => {
  const boardStore = new BoardStore(':memory:');
  t.after(() => boardStore.close());

  let mode: 'ok' | 'fail' = 'ok';
  let dispatchCount = 0;
  let nowMs = Date.parse('2026-12-07T08:00:00Z');

  const store = new CustomWorkflowStore(boardStore.db, {
    tenantId: 'local',
    clock: () => new Date(nowMs),
    executor: async () => {
      nowMs += 1500;
      if (mode === 'ok') {
        return {
          ok: true,
          summary: 'Collected 5 actionable items.',
          outputPreview: 'Top item: Synthetic launch takeaway',
          threadId: 'thread-run-1',
        };
      }
      return {
        ok: false,
        summary: 'Feed request failed.',
        errorCode: 'FEED_TIMEOUT',
        errorMessage: 'Upstream feed timed out after 8s',
        logsTail: 'GET /feed -> ETIMEDOUT\nstack: line 42',
      };
    },
    repairDispatcher: async ({ workflow, errorCode }) => {
      dispatchCount += 1;
      return {
        threadId: `repair-thread-${dispatchCount}`,
        message: `Handed off ${workflow.title} (${errorCode}) to repair agent.`,
      };
    },
  });

  const wf = store.create({
    title: 'AI Watch',
    prompt: 'Monitor AI papers every 45 min.',
    schedule: { cadence: 'every_45m' },
    agentId: 'codex-luna',
    autoRepairOnError: true,
    repairAgentId: 'claude-opus',
  });

  // 1. Successful run
  const okRes = await store.runWorkflow(wf.id);
  assert.equal(okRes.run.status, 'ok');
  assert.equal(okRes.workflow.status, 'ok');
  assert.equal(okRes.repair, null);
  assert.equal(dispatchCount, 0);

  // 2. Failing run #1 -> immediately auto-hands off to repair agent
  mode = 'fail';
  const fail1 = await store.runWorkflow(wf.id);
  assert.equal(fail1.repair?.mode, 'dispatched');
  assert.equal(fail1.repair?.threadId, 'repair-thread-1');
  assert.equal(fail1.workflow.status, 'repairing');
  assert.equal(fail1.workflow.activeRepairThreadId, 'repair-thread-1');
  assert.equal(dispatchCount, 1);

  // 3. Failing run #2 -> second attempt within window succeeds
  const fail2 = await store.runWorkflow(wf.id);
  assert.equal(fail2.repair?.mode, 'dispatched');
  assert.equal(dispatchCount, 2);

  // 4. Failing run #3 with same errorCode -> cooldown prevents infinite loop!
  const fail3 = await store.runWorkflow(wf.id);
  assert.equal(fail3.repair?.mode, 'cooldown');
  assert.equal(dispatchCount, 2);

  // 5. Workflow with autoRepairOnError = false does NOT auto-dispatch, but manual repair returns quotePayload
  const manualWf = store.create({
    title: 'Manual Debug Only',
    prompt: 'Run check.',
    schedule: { cadence: 'manual' },
    agentId: 'claude-haiku',
    autoRepairOnError: false,
  });
  const manualFail = await store.runWorkflow(manualWf.id);
  assert.equal(manualFail.repair, null);
  assert.equal(manualFail.workflow.status, 'failed');
  assert.equal(dispatchCount, 2);
});

test('HTTP routes enforce observer mode and support full create/run/repair flow', async (t) => {
  const boardStore = new BoardStore(':memory:');
  t.after(() => boardStore.close());

  assert.deepEqual(Object.keys(CUSTOM_WORKFLOW_GET_ROUTES).sort(), [
    '/api/custom-workflows',
    '/api/custom-workflows/:id',
    '/api/custom-workflows/:id/runs',
    '/api/custom-workflows/templates',
  ]);

  const app = new Hono();
  registerCustomWorkflowRoutes(app, mockService(boardStore));

  // Observer GET works
  const obsList = await app.request('/api/custom-workflows?observer=1');
  assert.equal(obsList.status, 200);
  const obsJson = (await obsList.json()) as { templates: unknown[]; workflows: unknown[] };
  assert.equal(obsJson.templates.length, 5);
  assert.equal(obsJson.workflows.length, 0);

  // Observer POST is strictly refused (403)
  const obsPost = await app.request('/api/custom-workflows?observer=1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
    body: JSON.stringify({
      title: 'Blocked',
      prompt: 'Should fail',
      schedule: { cadence: 'daily', timeOfDay: '08:00' },
      agentId: 'claude-sonnet',
    }),
  });
  assert.equal(obsPost.status, 403);

  // Missing action header is refused (403)
  const noHeader = await app.request('/api/custom-workflows', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Blocked',
      prompt: 'Should fail',
      schedule: { cadence: 'daily', timeOfDay: '08:00' },
      agentId: 'claude-sonnet',
    }),
  });
  assert.equal(noHeader.status, 403);

  // Owner parse + create + run + repair works
  const parseRes = await app.request('/api/custom-workflows/parse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
    body: JSON.stringify({ text: 'Every day at 08:00 summarize HN and Product Hunt' }),
  });
  assert.equal(parseRes.status, 200);

  const createRes = await app.request('/api/custom-workflows', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
    body: JSON.stringify({
      title: 'Daily Launch Radar',
      prompt: 'Summarize Product Hunt and Show HN.',
      schedule: { cadence: 'daily', timeOfDay: '08:00' },
      agentId: 'claude-sonnet',
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { id: string };

  const runRes = await app.request(`/api/custom-workflows/${created.id}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
    body: JSON.stringify({ trigger: 'manual' }),
  });
  assert.equal(runRes.status, 200);
  const ran = (await runRes.json()) as { run: { status: string } };
  assert.equal(ran.run.status, 'ok');

  const repairRes = await app.request(`/api/custom-workflows/${created.id}/repair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
    body: JSON.stringify({ note: 'Investigate rate limit' }),
  });
  assert.equal(repairRes.status, 200);
  const repairJson = (await repairRes.json()) as { ok: boolean; mode: string; quotePayload: { prompt: string } };
  assert.equal(repairJson.ok, true);
  assert.equal(repairJson.mode, 'quoted');
  assert.match(repairJson.quotePayload.prompt, /Daily Launch Radar/);
});

test('UI SSR: Workflows 2.0 Studio, Builder Drawer & Today Daily Command Strip render cleanly and hide mutations in observer mode', () => {
  const graph: WorkflowGraph = {
    observedAt: '2026-12-07T08:00:00Z',
    workflows: [
      {
        id: 'morning-brief',
        title: 'Morning brief',
        purpose: 'Collect daily tech & startup news.',
        status: 'failed',
        described: true,
        trigger: 'Every day at 07:45',
        lastRunAt: '2026-12-07T07:45:00Z',
        reason: 'COURSE_MODEL_FAILED',
        note: null,
        stepIds: [],
        runs: [{ at: '2026-12-07T07:45:00Z', result: 'failed', document: false }],
        where: ['board'],
        routineId: 'morning-brief',
      },
      {
        id: 'work-recall',
        title: 'Work recall',
        purpose: 'Recap yesterday commits and threads.',
        status: 'ok',
        described: true,
        trigger: 'Every day at 08:00',
        lastRunAt: '2026-12-07T08:00:00Z',
        reason: null,
        note: null,
        stepIds: [],
        runs: [{ at: '2026-12-07T08:00:00Z', result: 'ok', document: true }],
        where: ['board'],
        routineId: 'work-recall',
      },
    ],
    steps: [],
    stores: [],
    edges: [],
    links: [],
    blocked: [],
    coverage: ['2 workflows observed.'],
    registryErrors: [],
    data: {},
  };

  // Owner mode renders full controls
  withObserverLocation(false, () => {
    const wfHtml = localizedMarkup(
      createElement(WorkflowsHome, {
        graph,
        tab: 'list',
        focus: null,
        only: null,
        loading: false,
        onRefresh: () => undefined,
      }),
    );
    assert.match(wfHtml, /data-testid="new-workflow-btn"/);
    assert.match(wfHtml, /data-testid="workflow-health-metrics"/);
    assert.match(wfHtml, /data-testid="workflow-fix-btn-morning-brief"/);
    assert.match(wfHtml, /data-testid="workflow-run-btn-morning-brief"/);
    assert.match(wfHtml, /Custom &amp; Templates/);

    const drawerHtml = localizedMarkup(
      createElement(WorkflowBuilderDrawer, {
        open: true,
        editing: null,
        onClose: () => undefined,
        onSaved: () => undefined,
      }),
    );
    assert.match(drawerHtml, /data-testid="workflow-nl-input"/);
    assert.match(drawerHtml, /data-testid="workflow-template-strip"/);
    assert.match(drawerHtml, /data-testid="workflow-autorepair-switch"/);
    assert.match(drawerHtml, /Claude Opus 5\.5/);
    assert.match(drawerHtml, /Gemini 4 Neon/);

    const todayHtml = localizedMarkup(
      createElement(TodayPrivacyProvider, {
        children: createElement(TodayCommandStrip, {
          doneCount: 3,
          activeAgentCount: 2,
        }),
      }),
    );
    assert.match(todayHtml, /data-testid="today-morning-brief-card"/);
    assert.match(todayHtml, /data-testid="today-yesterday-recall-card"/);
    assert.match(todayHtml, /data-testid="today-evening-quiz-card"/);
    assert.match(todayHtml, /data-testid="today-refresh-brief-btn"/);
    assert.match(todayHtml, /data-testid="today-generate-recall-btn"/);
    assert.match(todayHtml, /href="\/apprendre"/);
  });

  // Observer mode hides ALL mutation controls & drawer
  withObserverLocation(true, () => {
    const wfObsHtml = localizedMarkup(
      createElement(WorkflowsHome, {
        graph,
        tab: 'list',
        focus: null,
        only: null,
        loading: false,
        onRefresh: () => undefined,
      }),
    );
    assert.doesNotMatch(wfObsHtml, /data-testid="new-workflow-btn"/);
    assert.doesNotMatch(wfObsHtml, /data-testid="workflow-fix-btn-morning-brief"/);
    assert.doesNotMatch(wfObsHtml, /data-testid="workflow-run-btn-morning-brief"/);

    const drawerObsHtml = localizedMarkup(
      createElement(WorkflowBuilderDrawer, {
        open: true,
        editing: null,
        onClose: () => undefined,
        onSaved: () => undefined,
      }),
    );
    assert.equal(drawerObsHtml, '');

    const todayObsHtml = localizedMarkup(
      createElement(TodayPrivacyProvider, {
        children: createElement(TodayCommandStrip, {
          doneCount: 3,
          activeAgentCount: 2,
        }),
      }),
    );
    assert.match(todayObsHtml, /data-testid="today-morning-brief-card"/);
    assert.match(todayObsHtml, /data-testid="today-yesterday-recall-card"/);
    assert.match(todayObsHtml, /data-testid="today-evening-quiz-card"/);
    assert.doesNotMatch(todayObsHtml, /data-testid="today-refresh-brief-btn"/);
    assert.doesNotMatch(todayObsHtml, /data-testid="today-generate-recall-btn"/);
  });
});

test('cross-track response normalizers align with Track 1, Track 3, and Track 4 contracts', () => {
  // Track 4 nested `/api/evening-block/today` payload
  const unwrapped = normalizeEveningBlockPayload({
    today: '2026-12-07',
    scheduledTime: '18:30',
    streakDays: 5,
    block: {
      date: '2026-12-07',
      status: 'in_progress',
      totalMinutes: 30,
      totalQuestions: 12,
      answeredCount: 4,
      counts: { youtube: 3, chats: 5, work: 4, readings: 2, carryover: 1 },
      questions: [],
    },
    previewCounts: { youtube: 1, chats: 1, work: 1, readings: 1, carryover: 0 },
  });
  assert.equal(unwrapped?.status, 'in_progress');
  assert.equal(unwrapped?.totalQuestions, 12);
  assert.equal(unwrapped?.answeredCount, 4);
  assert.equal(unwrapped?.streakDays, 5);
  assert.deepEqual(unwrapped?.signals, { youtube: 3, chats: 5, work: 4, readings: 2, carryover: 1 });

  // Track 4 before block generation: uses previewCounts and leaves status undefined
  const previewOnly = normalizeEveningBlockPayload({
    today: '2026-12-07',
    scheduledTime: '18:30',
    streakDays: 2,
    block: null,
    previewCounts: { youtube: 2, chats: 6, work: 3, readings: 1, carryover: 0 },
  });
  assert.equal(previewOnly?.status, undefined);
  assert.equal(previewOnly?.scheduledTime, '18:30');
  assert.equal(previewOnly?.signals?.youtube, 2);

  // Track 4 live singular keys (`block.digest.signalCounts`: chat/reading/review)
  const liveSingular = normalizeEveningBlockPayload({
    today: '2026-12-07',
    block: {
      date: '2026-12-07',
      status: 'ready',
      digest: { signalCounts: { youtube: 0, chat: 12, work: 0, reading: 4, review: 1 } },
      questions: [],
    },
  });
  assert.deepEqual(liveSingular?.signals, { youtube: 0, chats: 12, work: 0, readings: 4, carryover: 1 });

  // Track 3 nested `item.insight` takeaway
  assert.equal(
    intelRadarTakeaway({
      id: 'item-1',
      title: 'Launch Playbook',
      sourceName: 'Product Hunt',
      insight: {
        launchPlaybookTakeaway: 'Lead with a 30s interactive demo above the fold.',
        whyItMatters: 'Higher activation rate.',
      },
    }),
    'Lead with a 30s interactive demo above the fold.',
  );

  // Track 1 `GET /api/workflows/:id/logs` array `logTail` + `verificationCommand`
  const logs = normalizeWorkflowLogsPayload({
    logTail: ['line 1: auth error', 'line 2: exit 1'],
    verificationCommand: 'npx tsx --test tests/workflow-auto-repair.test.ts',
  });
  assert.equal(logs.logsTail, 'line 1: auth error\nline 2: exit 1');
  assert.equal(logs.suggestedFix, 'Verify with: npx tsx --test tests/workflow-auto-repair.test.ts');
});
