import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkTicket } from '../shared/work';
import {
  SWIMLANE_EXPAND_STORAGE_KEY,
  areAllSwimlanesExpanded,
  buildAgentFilterCatalog,
  buildTicketQuoteDispatch,
  classifyAgentActivity,
  computeActivityCounts,
  detectItemProviders,
  formatAgentFilterLabel,
  formatElapsedCompact,
  isSwimlaneExpanded,
  matchesWorkAgentFilter,
  normalizeAgentProvider,
  readSwimlaneExpandMap,
  setAllSwimlanesExpanded,
  toggleStatusQuickFilter,
  toggleSwimlaneExpanded,
  writeSwimlaneExpandMap,
  type StorageLike,
  type WorkAgentFilterableItem,
} from '../src/lib/workBoardFilters';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { store: Map<string, string> } {
  const store = new Map(Object.entries(initial));
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('workBoardFilters — agent activity classification', () => {
  it('classifies working, needs_you, finished, blocked, and none accurately', () => {
    assert.equal(classifyAgentActivity({ mark: 'working' }), 'working');
    assert.equal(classifyAgentActivity({ mark: 'waiting' }), 'needs_you');
    assert.equal(classifyAgentActivity({ mark: 'working', waiting: true }), 'needs_you');
    assert.equal(classifyAgentActivity({ mark: 'finished' }), 'finished');
    assert.equal(classifyAgentActivity({ mark: 'blocked' }), 'blocked');
    assert.equal(classifyAgentActivity({ mark: 'none' }), 'none');
    assert.equal(classifyAgentActivity({ mark: 'ready' }), 'none');
    assert.equal(classifyAgentActivity({ mark: 'paused' }), 'none');
    assert.equal(classifyAgentActivity({ mark: 'unknown' }), 'none');
  });

  it('elevates active dispatched/running ticket runs to working and failed runs to blocked', () => {
    assert.equal(classifyAgentActivity({ mark: 'none', activeRunStatus: 'running' }), 'working');
    assert.equal(classifyAgentActivity({ mark: 'finished', activeRunStatus: 'dispatched' }), 'working');
    assert.equal(classifyAgentActivity({ mark: 'none', activeRunStatus: 'failed' }), 'blocked');
    assert.equal(classifyAgentActivity({ mark: 'finished', activeRunStatus: 'scheduled' }), 'finished');
  });
});

describe('workBoardFilters — provider detection & filtering', () => {
  it('normalizes provider ids, model names, and agent labels into claude, codex, and gemini', () => {
    assert.equal(normalizeAgentProvider('claude'), 'claude');
    assert.equal(normalizeAgentProvider('claude-opus-5-5'), 'claude');
    assert.equal(normalizeAgentProvider('Anthropic Sonnet'), 'claude');
    assert.equal(normalizeAgentProvider('codex'), 'codex');
    assert.equal(normalizeAgentProvider('gpt-6.1-sol'), 'codex');
    assert.equal(normalizeAgentProvider('OpenAI Astra'), 'codex');
    assert.equal(normalizeAgentProvider('gemini'), 'gemini');
    assert.equal(normalizeAgentProvider('gemini-4-neon'), 'gemini');
    assert.equal(normalizeAgentProvider('Board manager'), null);
  });

  it('detects deduplicated providers across agents and active runs', () => {
    const providers = detectItemProviders({
      agents: [
        { provider: 'claude', model: 'claude-opus-5-5', name: 'Board manager' },
        { provider: 'codex', model: 'gpt-6.2-sol', name: 'Verifier' },
      ],
      activeRun: { provider: 'gemini', model: 'gemini-4-neon', targetLabel: 'Neon' },
    });
    assert.deepEqual(providers, ['claude', 'codex', 'gemini']);
  });

  const sampleItems: WorkAgentFilterableItem[] = [
    {
      key: 't1',
      done: false,
      activity: 'working',
      hasAgent: true,
      providers: ['claude'],
      agentNames: ['Board manager'],
      threadLabels: ['Sprint alpha'],
    },
    {
      key: 't2',
      done: false,
      activity: 'needs_you',
      hasAgent: true,
      providers: ['codex'],
      agentNames: ['Sol verifier'],
    },
    {
      key: 't3',
      done: false,
      activity: 'finished',
      hasAgent: true,
      providers: ['gemini'],
      agentNames: ['Neon reviewer'],
    },
    {
      key: 't4',
      done: false,
      activity: 'blocked',
      hasAgent: true,
      providers: ['claude'],
      agentNames: ['Tutor'],
    },
    {
      key: 't5',
      done: false,
      activity: 'none',
      hasAgent: false,
      providers: [],
      agentNames: [],
    },
    {
      key: 't6',
      done: false,
      activity: 'none',
      hasAgent: true, // idle active agent: not working/finished, but HAS an agent
      providers: ['codex'],
      agentNames: ['Coach'],
    },
  ];

  it('computes live activity counts cleanly', () => {
    assert.deepEqual(computeActivityCounts(sampleItems), {
      working: 1,
      needs_you: 1,
      finished: 1,
      blocked: 1,
      no_agent: 1,
      total: 6,
    });
  });

  it('filters by status, provider, named agent, thread label, and no_agent', () => {
    assert.deepEqual(
      sampleItems.filter((i) => matchesWorkAgentFilter(i, null)).map((i) => i.key),
      ['t1', 't2', 't3', 't4', 't5', 't6'],
    );
    assert.deepEqual(
      sampleItems.filter((i) => matchesWorkAgentFilter(i, { kind: 'status', value: 'working' })).map((i) => i.key),
      ['t1'],
    );
    assert.deepEqual(
      sampleItems.filter((i) => matchesWorkAgentFilter(i, { kind: 'status', value: 'needs_you' })).map((i) => i.key),
      ['t2'],
    );
    assert.deepEqual(
      sampleItems.filter((i) => matchesWorkAgentFilter(i, { kind: 'status', value: 'finished' })).map((i) => i.key),
      ['t3'],
    );
    assert.deepEqual(
      sampleItems.filter((i) => matchesWorkAgentFilter(i, { kind: 'status', value: 'no_agent' })).map((i) => i.key),
      ['t5'],
    );
    assert.deepEqual(
      sampleItems.filter((i) => matchesWorkAgentFilter(i, { kind: 'provider', value: 'claude' })).map((i) => i.key),
      ['t1', 't4'],
    );
    assert.deepEqual(
      sampleItems.filter((i) => matchesWorkAgentFilter(i, { kind: 'provider', value: 'codex' })).map((i) => i.key),
      ['t2', 't6'],
    );
    assert.deepEqual(
      sampleItems.filter((i) => matchesWorkAgentFilter(i, { kind: 'agent', value: 'board manager' })).map((i) => i.key),
      ['t1'],
    );
    assert.deepEqual(
      sampleItems.filter((i) => matchesWorkAgentFilter(i, { kind: 'agent', value: 'Sprint alpha' })).map((i) => i.key),
      ['t1'],
    );
  });

  it('builds catalog with searchable flag when > 8 named agents/threads exist', () => {
    const smallCatalog = buildAgentFilterCatalog(sampleItems);
    assert.equal(smallCatalog.searchable, false);
    assert.equal(smallCatalog.providers.find((p) => p.value === 'claude')?.count, 2);
    assert.equal(smallCatalog.providers.find((p) => p.value === 'codex')?.count, 2);
    assert.equal(smallCatalog.providers.find((p) => p.value === 'gemini')?.count, 1);

    const manyItems: WorkAgentFilterableItem[] = Array.from({ length: 9 }, (_, idx) => ({
      key: `k${idx}`,
      done: false,
      activity: 'finished',
      hasAgent: true,
      providers: ['claude'],
      agentNames: [`Agent ${idx + 1}`],
    }));
    const bigCatalog = buildAgentFilterCatalog(manyItems);
    assert.equal(bigCatalog.searchable, true);
    assert.equal(bigCatalog.namedAgents.length, 9);
  });

  it('toggles top status strip quick filters and formats English/French labels', () => {
    const working = toggleStatusQuickFilter(null, 'working');
    assert.deepEqual(working, { kind: 'status', value: 'working' });
    assert.equal(toggleStatusQuickFilter(working, 'working'), null);
    assert.deepEqual(toggleStatusQuickFilter(working, 'finished'), { kind: 'status', value: 'finished' });

    assert.equal(formatAgentFilterLabel(null, 'en-US'), 'All agents');
    assert.equal(formatAgentFilterLabel(null, 'fr-FR'), 'Tous les agents');
    assert.equal(formatAgentFilterLabel({ kind: 'status', value: 'working' }, 'en'), 'Working now');
    assert.equal(formatAgentFilterLabel({ kind: 'status', value: 'needs_you' }, 'fr'), 'Attend votre retour');
    assert.equal(formatAgentFilterLabel({ kind: 'provider', value: 'claude' }, 'en'), 'Claude');
    assert.equal(
      formatAgentFilterLabel({ kind: 'agent', value: 'Private agent' }, 'en', () => 'Masked agent'),
      'Masked agent',
    );
  });
});

describe('workBoardFilters — swimlane compact/expand persistence', () => {
  it('defaults lanes to compact (false) and toggles per-project + global expand/compact cleanly', () => {
    const storage = memoryStorage();
    assert.deepEqual(readSwimlaneExpandMap(storage), {});
    assert.equal(isSwimlaneExpanded({}, 'proj:alpha'), false);

    let map = toggleSwimlaneExpanded({}, 'proj:alpha');
    assert.equal(isSwimlaneExpanded(map, 'proj:alpha'), true);
    assert.equal(isSwimlaneExpanded(map, 'proj:beta'), false);

    writeSwimlaneExpandMap(map, storage);
    assert.deepEqual(readSwimlaneExpandMap(storage), { 'proj:alpha': true });

    const lanes = ['proj:alpha', 'proj:beta', 'proj:gamma'];
    assert.equal(areAllSwimlanesExpanded(map, lanes), false);

    map = setAllSwimlanesExpanded(map, lanes, true);
    assert.equal(areAllSwimlanesExpanded(map, lanes), true);
    assert.equal(isSwimlaneExpanded(map, 'proj:gamma'), true);

    map = setAllSwimlanesExpanded(map, lanes, false);
    assert.equal(areAllSwimlanesExpanded(map, lanes), false);
    assert.equal(isSwimlaneExpanded(map, 'proj:alpha'), false);
  });

  it('handles corrupt localStorage gracefully without throwing', () => {
    const corrupt = memoryStorage({ [SWIMLANE_EXPAND_STORAGE_KEY]: '{not-valid-json' });
    assert.deepEqual(readSwimlaneExpandMap(corrupt), {});
    const arrayVal = memoryStorage({ [SWIMLANE_EXPAND_STORAGE_KEY]: '[1,2,3]' });
    assert.deepEqual(readSwimlaneExpandMap(arrayVal), {});
  });
});

describe('workBoardFilters — elapsed time & quote-to-chat payload', () => {
  it('formats compact elapsed durations accurately', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');
    assert.equal(formatElapsedCompact('2026-12-07T11:59:35Z', now), '<1m');
    assert.equal(formatElapsedCompact('2026-12-07T11:46:00Z', now), '14m');
    assert.equal(formatElapsedCompact('2026-12-07T09:00:00Z', now), '3h');
    assert.equal(formatElapsedCompact('2026-12-05T12:00:00Z', now), '2d');
    assert.equal(formatElapsedCompact(null, now), null);
  });

  it('builds a clean ticket quote attachment and dispatch metadata', () => {
    const detail = buildTicketQuoteDispatch({
      ticketId: 'gh:acme/app#164',
      number: 164,
      title: 'Install from Git & sync MCP tools',
      projectName: 'Acme App',
      status: 'In progress',
      repository: 'acme/app',
      summary: 'Fix install-input-tools.mjs without Codex.',
      path: '/tickets?vue=board&item=gh:164',
      url: 'https://github.com/acme/app/issues/164',
      workTicket: null,
    });
    assert.equal(detail.attachment.kind, 'ticket');
    assert.equal(detail.attachment.id, 'ticket:gh:acme/app#164');
    assert.equal(detail.attachment.label, '#164 Install from Git & sync MCP tools');
    assert.equal(detail.attachment.ticketNumber, 164);
    assert.equal(detail.attachment.ticketStatus, 'In progress');
    assert.equal(detail.creatorAgent, null);
    assert.equal(detail.recommendedAgent, null);
  });

  it('propagates creatorAgent and recommendedAgent directly onto the ticket attachment for 4-mode dispatch', () => {
    const detail = buildTicketQuoteDispatch({
      ticketId: 'gh:acme/app#210',
      number: 210,
      title: 'Wire quote-to-chat dispatch',
      projectName: 'Acme App',
      status: 'In progress',
      repository: 'acme/app',
      body: 'Goal: ship quote-to-chat.\nRecommended agent: Claude Opus — best for TypeScript refactors',
      path: '/tickets?vue=board&item=gh:210',
      url: 'https://github.com/acme/app/issues/210',
      workTicket: {
        ticketId: 'gh:acme/app#210',
        agents: [
          {
            sessionId: 'sess-creator-1',
            name: 'Codex Builder',
            provider: 'codex',
            model: 'gpt-6.2-sol',
            role: 'implementer',
            assignment: {
              lifecycle: 'active',
              startedAt: '2026-12-07T10:00:00Z',
              updatedAt: '2026-12-07T10:05:00Z',
            },
          },
        ],
        endedAgents: [],
        returned: [],
      } as unknown as WorkTicket,
    });
    assert.equal(detail.creatorAgent?.label, 'Codex Builder');
    assert.equal(detail.attachment.creatorAgent?.label, 'Codex Builder');
    assert.equal(detail.attachment.creatorAgent?.sessionId, 'sess-creator-1');
    assert.equal(detail.recommendedAgent?.label, 'Claude Opus');
    assert.equal(detail.attachment.recommendedAgent?.label, 'Claude Opus');
    assert.equal(detail.attachment.recommendedAgent?.provider, 'claude');
  });
});
