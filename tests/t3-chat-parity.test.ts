import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import {
  formatT3Tokens,
  type T3PlanRow,
  type T3ProviderCatalog,
  type T3SubagentRow,
  type T3ToolRow,
} from '../shared/t3-chat';
import {
  buildSyntheticDiffPreview,
  parseT3TokenUsage,
  projectT3Timeline,
  reduceT3Stream,
  toolRowFromItem,
  type T3ThreadStreamItem,
} from '../server/t3-engine';
import { T3ThreadHub, t3Api } from '../server/t3-threads';
import type { T3SocketHandlers, T3Transport } from '../server/t3-client';
import {
  applyT3MentionSelection,
  composeT3MessagePayload,
  filterT3MentionItems,
  parseT3MentionQuery,
  type T3MentionCandidate,
} from '../src/lib/t3SideChannel';
import {
  resolveExtraOptionDescriptors,
  resolveSupportedRuntimeModes,
} from '../src/components/T3ChatComposer';
import {
  addT3ThreadAttachment,
  claimPendingT3Context,
  clearT3ThreadAttachments,
  consumeSideNewThreadRequest,
  getSideNewThreadRequest,
  getT3ThreadAttachments,
  peekPendingT3Context,
  queuePendingT3Context,
  removeT3ThreadAttachment,
  requestSideNewThreadWithContext,
  resetT3ContextBus,
} from '../src/lib/t3ContextBus';
import { buildScreenContextAttachment } from '../src/lib/t3SideChannelActions';

const THREAD_ID = 'thread:project:parity:1';

function makeParityTransport(capturedDispatches: Record<string, unknown>[]): T3Transport {
  return {
    async request(url) {
      const { pathname } = new URL(url);
      if (pathname === '/api/auth/session') {
        return { status: 200, json: async () => ({ authenticated: true, scopes: ['orchestration:read', 'orchestration:operate'] }) };
      }
      if (pathname === '/api/auth/websocket-ticket/rpc') {
        return { status: 200, json: async () => ({ ticket: 'ws-parity-ticket' }) };
      }
      return { status: 404, json: async () => ({}) };
    },
    openSocket(_url, handlers: T3SocketHandlers) {
      queueMicrotask(() => handlers.onOpen());
      return {
        send(text: string) {
          const frame = JSON.parse(text) as { _tag: string; id?: string; tag?: string; payload?: Record<string, unknown> };
          if (frame._tag === 'Request' && frame.tag === 'orchestration.dispatchCommand') {
            if (frame.payload) capturedDispatches.push(frame.payload);
            queueMicrotask(() => {
              handlers.onMessage(
                JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value: { ok: true } } }),
              );
            });
          }
        },
        close() {
          // noop
        },
      };
    },
  };
}

describe('Pillar 3 — Rich T3 Timeline fidelity (diffs, sub-agents, plans, duration & tokens)', () => {
  it('extracts file_change diff previews, additions/deletions, and tool durationMs safely', () => {
    const row = toolRowFromItem(
      {
        id: 'item-fc-1',
        threadId: THREAD_ID,
        runId: 'run-1',
        ordinal: 1,
        status: 'completed',
        title: 'Update hero spacing',
        startedAt: '2026-12-06T10:00:00.000Z',
        completedAt: '2026-12-06T10:00:02.400Z',
        updatedAt: '2026-12-06T10:00:02.400Z',
        type: 'file_change',
        fileName: 'src/styles/hero.css',
        additions: 12,
        deletions: 4,
        diff: '@@ -10,2 +10,3 @@\n-padding: 8px;\n+padding: 16px;\n+gap: 12px;',
      },
      false,
    );
    assert.ok(row);
    assert.equal(row.action, 'edit');
    assert.equal(row.additions, 12);
    assert.equal(row.deletions, 4);
    assert.equal(row.durationMs, 2400);
    assert.ok(row.diffPreview?.includes('+padding: 16px;'));
  });

  it('synthesizes bounded diff previews for dynamic Edit tools with old_string/new_string', () => {
    const bigNew = Array.from({ length: 120 }, (_, i) => `const line${i} = ${i};`).join('\n');
    const row = toolRowFromItem(
      {
        id: 'item-edit-1',
        threadId: THREAD_ID,
        runId: 'run-1',
        ordinal: 2,
        status: 'completed',
        title: 'Edit composer',
        startedAt: '2026-12-06T10:00:00.000Z',
        completedAt: '2026-12-06T10:00:01.000Z',
        updatedAt: '2026-12-06T10:00:01.000Z',
        type: 'dynamic_tool',
        toolName: 'Edit',
        input: {
          file_path: 'src/components/T3ChatComposer.tsx',
          old_string: 'const a = 1;\nconst b = 2;',
          new_string: bigNew,
        },
      },
      false,
    ) as T3ToolRow;
    assert.equal(row.action, 'edit');
    assert.equal(row.deletions, 2);
    assert.equal(row.additions, 120);
    assert.ok(row.diffPreview?.includes('-const a = 1;'));
    assert.ok(row.diffPreview?.includes('+const line0 = 0;'));
    assert.ok(row.diffPreview!.length <= 4200, 'diff preview stays bounded');
    const emptySynth = buildSyntheticDiffPreview('', '');
    assert.equal(emptySynth.diffPreview, null);
  });

  it('projects subagent/fork/handoff items and proposed_plan items into first-class timeline rows', () => {
    const items: T3ThreadStreamItem[] = [
      {
        kind: 'snapshot',
        snapshotSequence: 10,
        projection: {
          thread: {
            id: THREAD_ID,
            title: 'Parity thread',
            projectId: 'proj-mb',
            modelSelection: { provider: 'claude', model: 'claude-opus-5-5' },
            runtimeMode: 'auto',
            interactionMode: 'plan',
          },
          runs: [
            {
              id: 'run-1',
              threadId: THREAD_ID,
              ordinal: 1,
              userMessageId: 'msg-u1',
              status: 'completed',
              requestedAt: '2026-12-06T10:00:00.000Z',
              startedAt: '2026-12-06T10:00:00.500Z',
              completedAt: '2026-12-06T10:00:12.500Z',
              modelSelection: { provider: 'codex', model: 'gpt-6.2-sol' },
              usage: { inputTokens: 8200, outputTokens: 1800, cachedInputTokens: 2400, costUsd: 0.045 },
            },
          ],
          messages: [
            {
              id: 'msg-u1',
              threadId: THREAD_ID,
              runId: 'run-1',
              nodeId: null,
              role: 'user',
              text: 'Plan the upgrade and spawn a verifier sub-agent.',
              streaming: false,
              createdAt: '2026-12-06T10:00:00.000Z',
              updatedAt: '2026-12-06T10:00:00.000Z',
            },
            {
              id: 'msg-a1',
              threadId: THREAD_ID,
              runId: 'run-1',
              nodeId: null,
              role: 'assistant',
              text: 'Here is the plan and sub-agent dispatch.',
              streaming: false,
              createdAt: '2026-12-06T10:00:10.000Z',
              updatedAt: '2026-12-06T10:00:12.500Z',
            },
          ],
          turnItems: [
            {
              id: 'ti-u1',
              threadId: THREAD_ID,
              runId: 'run-1',
              ordinal: 1,
              status: 'completed',
              title: null,
              startedAt: '2026-12-06T10:00:00.000Z',
              completedAt: '2026-12-06T10:00:00.000Z',
              updatedAt: '2026-12-06T10:00:00.000Z',
              type: 'user_message',
              messageId: 'msg-u1',
              text: 'Plan the upgrade and spawn a verifier sub-agent.',
            },
            {
              id: 'ti-sub-1',
              threadId: THREAD_ID,
              runId: 'run-1',
              ordinal: 2,
              status: 'completed',
              title: 'Verify composer shortcuts',
              startedAt: '2026-12-06T10:00:01.000Z',
              completedAt: '2026-12-06T10:00:06.000Z',
              updatedAt: '2026-12-06T10:00:06.000Z',
              type: 'subagent',
              childThreadId: 'thread:child:verify-1',
              prompt: 'Check all keyboard shortcuts in App.tsx',
              modelSelection: { provider: 'gemini', model: 'gemini-4-neon' },
            },
            {
              id: 'ti-plan-1',
              threadId: THREAD_ID,
              runId: 'run-1',
              ordinal: 3,
              status: 'waiting',
              title: 'T3 Chat Parity Plan',
              startedAt: '2026-12-06T10:00:07.000Z',
              completedAt: '2026-12-06T10:00:09.000Z',
              updatedAt: '2026-12-06T10:00:09.000Z',
              type: 'proposed_plan',
              planMarkdown: '1. Enrich timeline\n2. Upgrade composer\n3. Add global shortcut',
              actionable: true,
            },
            {
              id: 'ti-a1',
              threadId: THREAD_ID,
              runId: 'run-1',
              ordinal: 4,
              status: 'completed',
              title: null,
              startedAt: '2026-12-06T10:00:10.000Z',
              completedAt: '2026-12-06T10:00:12.500Z',
              updatedAt: '2026-12-06T10:00:12.500Z',
              type: 'assistant_message',
              messageId: 'msg-a1',
              text: 'Here is the plan and sub-agent dispatch.',
            },
          ],
        },
      },
    ];

    const timeline = projectT3Timeline(reduceT3Stream(THREAD_ID, items));
    assert.equal(timeline.provider, 'claude');
    assert.equal(timeline.model, 'claude-opus-5-5');
    assert.equal(timeline.runtimeMode, 'auto');
    assert.equal(timeline.interactionMode, 'plan');
    assert.equal(timeline.usage?.totalTokens, 12400);
    assert.equal(formatT3Tokens(timeline.usage!.totalTokens!), '12.4k');

    const sub = timeline.rows.find((r): r is T3SubagentRow => r.kind === 'subagent');
    assert.ok(sub);
    assert.equal(sub.childThreadId, 'thread:child:verify-1');
    assert.equal(sub.provider, 'gemini');
    assert.equal(sub.model, 'gemini-4-neon');
    assert.equal(sub.durationMs, 5000);

    const plan = timeline.rows.find((r): r is T3PlanRow => r.kind === 'plan');
    assert.ok(plan);
    assert.equal(plan.title, 'T3 Chat Parity Plan');
    assert.equal(plan.status, 'proposed');
    assert.equal(plan.actionable, true);

    const reply = timeline.rows.find(r => r.kind === 'message' && r.role === 'assistant');
    assert.ok(reply && reply.kind === 'message');
    assert.equal(reply.model, 'gpt-6.2-sol');
    assert.equal(reply.provider, 'codex');
    assert.equal(reply.durationMs, 12000);
    assert.equal(reply.usage?.totalTokens, 12400);
  });

  it('tracks activeRunStartedAt while a run is working and parses snake_case token usage', () => {
    const parsed = parseT3TokenUsage({ input_tokens: 500, output_tokens: 250, reasoning_tokens: 100 });
    assert.deepEqual(parsed, { inputTokens: 500, outputTokens: 250, totalTokens: 750, reasoningTokens: 100 });
    assert.equal(formatT3Tokens(750), '750');
    assert.equal(formatT3Tokens(1_450_000), '1.45M');

    const state = reduceT3Stream(THREAD_ID, [
      {
        kind: 'snapshot',
        snapshotSequence: 1,
        projection: {
          thread: { id: THREAD_ID, title: 'Live' },
          runs: [
            {
              id: 'run-live',
              threadId: THREAD_ID,
              ordinal: 1,
              userMessageId: 'u1',
              status: 'running',
              requestedAt: '2026-12-06T12:00:00.000Z',
              startedAt: '2026-12-06T12:00:01.000Z',
              workStartedAt: '2026-12-06T12:00:02.000Z',
              completedAt: null,
            },
          ],
          messages: [],
          turnItems: [],
        },
      },
    ]);
    const tl = projectT3Timeline(state);
    assert.equal(tl.working, true);
    assert.equal(tl.activeRunId, 'run-live');
    assert.equal(tl.activeRunStartedAt, '2026-12-06T12:00:02.000Z');
  });
});

describe('Pillar 3 — Composer Parity (optionDescriptors, runtime modes, @mention autocomplete & RPC)', () => {
  const catalog: T3ProviderCatalog[] = [
    {
      id: 'codex',
      provider: 'codex',
      label: 'Codex',
      enabled: true,
      status: 'ready',
      supportedRuntimeModes: ['full-access', 'auto', 'approval-required'],
      models: [
        {
          slug: 'gpt-6.2-sol',
          name: 'GPT-6.2 Sol',
          optionDescriptors: [
            {
              id: 'reasoningEffort',
              role: 'reasoning',
              type: 'select',
              options: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }],
            },
            { id: 'fastMode', label: 'Fast mode', type: 'boolean', defaultValue: false },
            {
              id: 'serviceTier',
              label: 'Tier',
              type: 'select',
              options: [{ id: 'default', label: 'Standard' }, { id: 'priority', label: 'Priority' }],
            },
          ],
        },
      ],
    },
  ];

  it('extracts extra optionDescriptors and provider-supported runtime modes', () => {
    const extras = resolveExtraOptionDescriptors(catalog, 'codex::gpt-6.2-sol');
    assert.deepEqual(extras.map(d => d.id), ['fastMode', 'serviceTier']);
    assert.deepEqual(resolveSupportedRuntimeModes(catalog, 'codex::gpt-6.2-sol'), [
      'full-access',
      'auto',
      'approval-required',
    ]);
    assert.deepEqual(resolveSupportedRuntimeModes([], ''), ['full-access', 'auto', 'approval-required']);
  });

  it('parses @page / @artifact / @ticket mentions, ranks matches, and strips triggers cleanly', () => {
    assert.equal(parseT3MentionQuery('email me@example.com please', 18), null, 'ignores email addresses');
    assert.deepEqual(parseT3MentionQuery('Check @ticket 728', 17), {
      category: 'ticket',
      query: '728',
      start: 6,
      end: 17,
    });
    assert.deepEqual(parseT3MentionQuery('@page', 5), {
      category: 'page',
      query: '',
      start: 0,
      end: 5,
    });
    assert.deepEqual(parseT3MentionQuery('Compare @artifact bench', 23), {
      category: 'artifact',
      query: 'bench',
      start: 8,
      end: 23,
    });

    const candidates: T3MentionCandidate[] = [
      {
        id: 'page:/work',
        kind: 'page',
        label: 'Work Board',
        searchText: 'page work board',
        attachment: { id: 'page:/work', kind: 'page', label: 'Work Board', path: '/work' },
      },
      {
        id: 'artifact:bench',
        kind: 'artifact',
        label: 'Latency Benchmark',
        searchText: 'artifact latency benchmark',
        attachment: { id: 'artifact:bench', kind: 'artifact', label: 'Latency Benchmark', path: '/artifacts/bench' },
      },
      {
        id: 'ticket:728',
        kind: 'ticket',
        label: '#728 Restore bottom-right chat',
        searchText: 'ticket #728 restore bottom-right chat',
        attachment: { id: 'ticket:728', kind: 'ticket', label: '#728 Restore bottom-right chat', ticketNumber: 728 },
      },
    ];

    const ticketTrigger = parseT3MentionQuery('Fix @ticket 728', 15)!;
    assert.deepEqual(filterT3MentionItems(candidates, ticketTrigger).map(c => c.id), ['ticket:728']);

    const stripped = applyT3MentionSelection('Fix @ticket 728 right now', { start: 4, end: 15 });
    assert.equal(stripped.nextText, 'Fix right now');
    assert.equal(stripped.nextCursor, 4);
  });

  it('formats ticket and selection pills inside composeT3MessagePayload', () => {
    const payload = composeT3MessagePayload(
      'Investigate this regression',
      [
        {
          id: 'ticket:728',
          kind: 'ticket',
          label: '#728 Bottom-right chat',
          path: '/tickets/728',
          ticketId: '728',
          ticketNumber: 728,
          ticketStatus: 'In Progress',
          repository: 'example/regie',
          summary: 'Bubble disappeared on wide screen.',
        },
        {
          id: 'selection:1',
          kind: 'selection',
          label: 'Notes: “latency spiked”',
          path: '/bibliotheque/perf',
          sourceLabel: 'Perf Notes',
          excerpt: 'p99 latency spiked to 920ms after deploy',
        },
      ],
      true,
    );
    assert.ok(payload.includes('[Plan mode:'));
    assert.ok(payload.includes('[Board ticket: #728 Bottom-right chat · #728 · status=In Progress · repo=example/regie (/tickets/728)]'));
    assert.ok(payload.includes('[Selected text from Perf Notes (/bibliotheque/perf)]'));
    assert.ok(payload.includes('> p99 latency spiked to 920ms after deploy'));
  });

  it('forwards runtimeMode and interactionMode in POST /api/t3/threads/:id/send while staying observer-safe', async () => {
    const dispatches: Record<string, unknown>[] = [];
    const hub = new T3ThreadHub({
      token: () => 'secret-operate-token',
      transport: makeParityTransport(dispatches),
    });
    const app = new Hono();
    t3Api(app, () => hub);

    const okRes = await app.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/send`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-master-board-action': 'local',
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({
        text: 'Draft a plan safely',
        runtimeMode: 'auto',
        interactionMode: 'plan',
        dispatchMode: 'queue_after_active',
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0]?.runtimeMode, 'auto');
    assert.equal(dispatches[0]?.interactionMode, 'plan');
    assert.deepEqual(dispatches[0]?.dispatchMode, { type: 'queue_after_active' });

    const obsRes = await app.request(`/api/t3/threads/${encodeURIComponent(THREAD_ID)}/send?observer=1`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-master-board-action': 'local',
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({ text: 'Blocked', runtimeMode: 'auto', interactionMode: 'plan' }),
    });
    assert.equal(obsRes.status, 403);
    assert.equal(dispatches.length, 1, 'observer request never reached T3');
    hub.close();
  });
});

describe('Pillar 3 — Talk-to-Agent-Anywhere (context bus & Cmd+Shift+L screen resolver)', () => {
  beforeEach(() => {
    resetT3ContextBus();
  });

  it('queues, deduplicates, claims, removes, and forwards context pills to New Thread requests', () => {
    const ticketPill = { id: 'ticket:99', kind: 'ticket' as const, label: '#99 Fix sidebar' };
    queuePendingT3Context(ticketPill);
    assert.equal(peekPendingT3Context().length, 1);

    const claimed = claimPendingT3Context('t-1');
    assert.equal(claimed.length, 1);
    assert.equal(peekPendingT3Context().length, 0);
    assert.deepEqual(getT3ThreadAttachments('t-1').map(a => a.id), ['ticket:99']);

    // Deduplicates repeated attachment
    addT3ThreadAttachment('t-1', ticketPill);
    assert.equal(getT3ThreadAttachments('t-1').length, 1);

    // 1-click new thread request carries context pills and consumes cleanly
    requestSideNewThreadWithContext(getT3ThreadAttachments('t-1'), 'Start fresh');
    const req = getSideNewThreadRequest();
    assert.ok(req);
    assert.equal(req.attachments.length, 1);
    assert.equal(req.initialPrompt, 'Start fresh');
    consumeSideNewThreadRequest(req.seq);
    assert.equal(getSideNewThreadRequest(), null);

    removeT3ThreadAttachment('t-1', 'ticket:99');
    assert.equal(getT3ThreadAttachments('t-1').length, 0);
    addT3ThreadAttachment('t-1', ticketPill);
    clearT3ThreadAttachments('t-1');
    assert.equal(getT3ThreadAttachments('t-1').length, 0);
  });

  it('resolves Cmd+Shift+L screen context by priority: selection -> ticket -> artifact+block -> page', () => {
    const sel = buildScreenContextAttachment({
      pathname: '/tickets/728',
      search: '',
      documentTitle: 'Ticket 728 · La Régie',
      selectedText: 'The side chat must attach this exact excerpt',
      ticket: { id: '728', number: 728, title: 'Chat parity' },
    });
    assert.equal(sel.kind, 'selection');
    assert.equal(sel.sourceLabel, 'Ticket 728');
    assert.ok(sel.excerpt?.includes('attach this exact excerpt'));

    const tkt = buildScreenContextAttachment({
      pathname: '/tickets/728',
      search: '',
      documentTitle: 'Ticket 728 · La Régie',
      ticket: { id: '728', number: 728, title: 'Chat parity', status: 'In Progress', repository: 'example/regie' },
    });
    assert.equal(tkt.kind, 'ticket');
    assert.equal(tkt.label, '#728 Chat parity');
    assert.equal(tkt.ticketNumber, 728);

    const art = buildScreenContextAttachment({
      pathname: '/bibliotheque/architecture',
      search: '',
      documentTitle: 'Architecture · La Régie',
      activeArtifact: { pageId: 'arch-1', title: 'Architecture', pageVersion: 3 },
      selectedElement: { domId: 'sec-2', sectionHeading: 'Protocol v2', text: 'Streams over WebSocket' },
    });
    assert.equal(art.kind, 'page');
    assert.equal(art.pageId, 'arch-1');
    assert.equal(art.domId, 'sec-2');
    assert.equal(art.label, 'Architecture · #sec-2');

    const generic = buildScreenContextAttachment({
      pathname: '/workflows',
      search: '?tab=health',
      documentTitle: 'Workflows · La Régie',
    });
    assert.equal(generic.kind, 'page');
    assert.equal(generic.label, 'Workflows');
    assert.equal(generic.path, '/workflows?tab=health');
  });
});
