import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { T3ThreadPref, T3ThreadSummary } from '../shared/t3-chat';
import {
  buildSideChannelLists,
  groupRecipientId,
  parseGroupRecipient,
  composeT3MessagePayload,
  formatQuotedSnippet,
  normalizePreviewUrl,
  parseBoardInternalPath,
  parseT3Recipient,
  pickSideChannelForQuote,
  resolveSideChannelTarget,
  t3RecipientId,
} from '../src/lib/t3SideChannel';
import { applyOptimisticT3Pref } from '../src/lib/t3Prefs';

function makeThread(overrides: Partial<T3ThreadSummary> & { id: string; title: string }): T3ThreadSummary {
  return {
    projectId: 'proj-1',
    projectName: 'master-board',
    provider: 'gemini',
    providerInstanceId: 'antigravity',
    model: 'gemini-4-neon-high',
    status: 'idle',
    working: false,
    waitingForApproval: false,
    activeRunId: null,
    updatedAt: '2026-12-01T10:00:00.000Z',
    createdAt: '2026-12-01T09:00:00.000Z',
    archived: false,
    ...overrides,
  };
}

function makePref(overrides: Partial<T3ThreadPref> & { threadId: string }): T3ThreadPref {
  return {
    pinned: false,
    pinnedAt: null,
    projectMode: false,
    customTitle: null,
    archived: false,
    parentOverride: null,
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('T3 unified side channel routing & pinning', () => {
  const coach = makeThread({ id: 't-coach', title: 'coach', updatedAt: '2026-12-01T10:00:00.000Z' });
  const tutor = makeThread({ id: 't-tutor', title: 'Tutor', provider: 'claude', model: 'claude-opus-5-5', updatedAt: '2026-12-01T11:00:00.000Z' });
  const dispatcher = makeThread({ id: 't-proj', title: 'Launchpad', provider: 'codex', model: 'gpt-6.2-sol', updatedAt: '2026-12-01T09:00:00.000Z' });
  const recent = makeThread({ id: 't-recent', title: 'Fix navbar', working: true, updatedAt: '2026-12-01T12:00:00.000Z' });
  const archived = makeThread({ id: 't-arch', title: 'Old archived', archived: true });

  const prefs: Record<string, T3ThreadPref> = {
    't-coach': makePref({ threadId: 't-coach', pinned: true, pinnedAt: '2026-12-01T11:30:00.000Z' }),
    't-tutor': makePref({ threadId: 't-tutor', pinned: true, pinnedAt: '2026-12-01T10:30:00.000Z' }),
    't-proj': makePref({ threadId: 't-proj', pinned: true, projectMode: true, pinnedAt: '2026-12-01T09:30:00.000Z' }),
  };

  it('keeps explicit assistant recipient and parses t3:<id>', () => {
    assert.equal(parseT3Recipient(t3RecipientId('t-coach')), 't-coach');
    assert.equal(parseT3Recipient('assistant'), null);
    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: 'assistant',
        overviewStatus: 'ready',
        connected: true,
        threads: [coach, tutor],
        prefs,
      }),
      { kind: 'assistant' },
    );
  });

  it('auto-migrates legacy role:coach and role:tutor recipients to the matching pinned T3 thread', () => {
    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: 'role:coach',
        overviewStatus: 'ready',
        connected: true,
        threads: [dispatcher, coach, tutor, recent],
        prefs,
      }),
      { kind: 't3', threadId: 't-coach', migratedFromLegacy: true },
    );

    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: 'role:tutor',
        overviewStatus: 'ready',
        connected: true,
        threads: [dispatcher, coach, tutor, recent],
        prefs,
      }),
      { kind: 't3', threadId: 't-tutor', migratedFromLegacy: true },
    );
  });

  it('orders pinned agents identically to main Agents (Project Mode first, then newest pinnedAt) and excludes archived', () => {
    const lists = buildSideChannelLists({
      threads: [recent, coach, tutor, dispatcher, archived],
      prefs,
    });
    assert.deepEqual(
      lists.pinned.map(item => item.thread.id),
      ['t-proj', 't-coach', 't-tutor'],
    );
    assert.deepEqual(
      lists.recent.map(item => item.thread.id),
      ['t-recent'],
    );
    assert.equal(lists.byId.has('t-arch'), false);
  });

  it('searches across title, project, provider, and model with pinned results first', () => {
    const lists = buildSideChannelLists({
      threads: [recent, coach, tutor, dispatcher],
      prefs,
      query: 'claude',
    });
    assert.deepEqual(
      lists.matches.map(item => item.thread.id),
      ['t-tutor'],
    );
  });

  it('keeps optimistic pin & project-mode updates in sync', () => {
    const afterPin = applyOptimisticT3Pref({}, { threadId: 't-recent', pinned: true });
    assert.equal(afterPin['t-recent']?.pinned, true);
    assert.ok(afterPin['t-recent']?.pinnedAt);

    const afterProj = applyOptimisticT3Pref(afterPin, { threadId: 't-recent', projectMode: true });
    assert.equal(afterProj['t-recent']?.projectMode, true);
    assert.equal(afterProj['t-recent']?.pinned, true);

    const afterUnpin = applyOptimisticT3Pref(afterProj, { threadId: 't-recent', pinned: false });
    assert.equal(afterUnpin['t-recent']?.pinned, false);
    assert.equal(afterUnpin['t-recent']?.projectMode, false);
    assert.equal(afterUnpin['t-recent']?.pinnedAt, null);
  });

  it('picks a distinct pinned side-channel thread for Ask in side panel', () => {
    assert.equal(
      pickSideChannelForQuote({
        sourceThreadId: 't-proj',
        activeRecipient: t3RecipientId('t-coach'),
        threads: [dispatcher, coach, tutor],
        prefs,
      }),
      't-coach',
    );

    assert.equal(
      pickSideChannelForQuote({
        sourceThreadId: 't-proj',
        activeRecipient: t3RecipientId('t-proj'),
        threads: [dispatcher, coach, tutor],
        prefs,
      }),
      't-coach',
    );
  });
});

describe('Selection quoting, La Régie link interception, preview URLs & attachments', () => {
  it('formats multi-line highlighted text into a clean Markdown blockquote', () => {
    assert.equal(formatQuotedSnippet('  hello\nworld  '), '> hello\n> world\n\n');
    assert.equal(
      formatQuotedSnippet('Check latency', 'Coach'),
      '> *Coach*\n> Check latency\n\n',
    );
    assert.equal(formatQuotedSnippet('   '), '');
  });

  it('recognizes internal La Régie page links and ignores external or /agents links', () => {
    assert.equal(parseBoardInternalPath('/bibliotheque/page-42?revision=2#top'), '/bibliotheque/page-42?revision=2#top');
    assert.equal(parseBoardInternalPath('/artifacts/demo-1?v=3'), '/artifacts/demo-1?v=3');
    assert.equal(parseBoardInternalPath('http://127.0.0.1:47831/tickets/670'), '/tickets/670');
    assert.equal(parseBoardInternalPath('http://localhost:47831/', 'http://localhost:47831'), '/');
    assert.equal(parseBoardInternalPath('/agents/t-coach'), null);
    assert.equal(parseBoardInternalPath('https://github.com/example/regie-private'), null);
    assert.equal(parseBoardInternalPath('javascript:alert(1)'), null);
    assert.equal(parseBoardInternalPath('#section-1'), null);
  });

  it('normalizes preview URLs safely', () => {
    assert.equal(normalizePreviewUrl('localhost:3000/app'), 'http://localhost:3000/app');
    assert.equal(normalizePreviewUrl('127.0.0.1:47831'), 'http://127.0.0.1:47831/');
    assert.equal(normalizePreviewUrl('example.com/docs'), 'https://example.com/docs');
    assert.equal(normalizePreviewUrl('javascript:alert(1)'), null);
    assert.equal(normalizePreviewUrl('   '), null);
  });

  it('composes attached pages, artifacts, files, and plan mode into a clean message payload', () => {
    const out = composeT3MessagePayload(
      'Update the hero copy',
      [
        { id: 'p1', kind: 'page', label: 'Architecture', path: '/bibliotheque/arch' },
        { id: 'a1', kind: 'artifact', label: 'Benchmark', path: '/artifacts/bench', summary: 'Latency chart' },
        { id: 'f1', kind: 'file', label: 'notes.md', content: '# Notes\nfast', meta: '12 B' },
      ],
      true,
    );
    assert.match(out, /\[Plan mode:/);
    assert.match(out, /<attached_context>/);
    assert.match(out, /\[Board page: Architecture \(\/bibliotheque\/arch\)\]/);
    assert.match(out, /\[Board artifact: Benchmark \(\/artifacts\/bench\)\]\nLatency chart/);
    assert.match(out, /\[File: notes\.md · 12 B\]\n```\n# Notes\nfast\n```/);
    assert.ok(out.endsWith('Update the hero copy'));
  });

  it('resolves group:<roomId> recipients directly into the side channel regardless of T3 connection', () => {
    const rec = groupRecipientId('room-abc');
    assert.equal(rec, 'group:room-abc');
    assert.equal(parseGroupRecipient(rec), 'room-abc');
    assert.equal(parseGroupRecipient('t3:abc'), null);

    const target = resolveSideChannelTarget({
      recipient: rec,
      overviewStatus: 'loading',
      connected: false,
      threads: [],
      prefs: {},
    });
    assert.deepEqual(target, { kind: 'group', roomId: 'room-abc' });
  });
});
