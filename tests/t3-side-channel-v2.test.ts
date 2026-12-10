import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { T3ProjectSummary, T3ProviderCatalog, T3ThreadPref, T3ThreadSummary } from '../shared/t3-chat';
import {
  CLICKY_RECIPIENT,
  NEW_AGENT_DRAFT_ID,
  NEW_AGENT_RECIPIENT,
  buildSideChannelLists,
  groupRecipientId,
  isNewAgentRecipient,
  pickDefaultNewAgentModel,
  pickDefaultNewAgentProject,
  resolveSideChannelTarget,
  t3RecipientId,
} from '../src/lib/t3SideChannel';
import { mainAgentsEn } from '../src/i18n/mainAgents.en';
import { mainAgentsFr } from '../src/i18n/mainAgents.fr';
import { t3chatEn } from '../src/i18n/t3chat.en';
import { t3chatFr } from '../src/i18n/t3chat.fr';

const ROOT = process.cwd();
const readSrc = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function makeThread(overrides: Partial<T3ThreadSummary> & { id: string; title: string }): T3ThreadSummary {
  return {
    projectId: 'proj-1',
    projectName: 'master-board',
    provider: 'claude',
    providerInstanceId: 'claudeAgent',
    model: 'claude-opus-5-5',
    status: 'idle',
    working: false,
    waitingForApproval: false,
    activeRunId: null,
    updatedAt: '2026-12-06T12:00:00.000Z',
    createdAt: '2026-12-06T11:00:00.000Z',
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
    updatedAt: '2026-12-06T12:00:00.000Z',
    ...overrides,
  };
}

describe('Right chat panel simplification — zero T3 / Board assistant jargon', () => {
  it('removes all T3 thread and Board assistant (separate) jargon from right-chat UI components', () => {
    const forbidden = [
      /New T3 thread/i,
      /Nouveau fil T3/i,
      /Board assistant \(separate\)/i,
      /Assistant du board \(à part\)/i,
      /New T3 agent/i,
      /Nouvel agent T3/i,
      /Launch a T3 agent/i,
      /Lancer un agent T3/i,
    ];
    const files = [
      'src/components/T3SideChannel.tsx',
      'src/components/Companion.tsx',
      'src/components/T3ChatComposer.tsx',
      'src/i18n/mainAgents.en.ts',
      'src/i18n/mainAgents.fr.ts',
      'src/i18n/t3chat.en.ts',
      'src/i18n/t3chat.fr.ts',
    ];
    for (const file of files) {
      const content = readSrc(file);
      for (const pattern of forbidden) {
        assert.equal(pattern.test(content), false, `${file} must not contain ${pattern}`);
      }
    }
  });

  it('uses crisp EN and FR Agent product labels across mainAgents and side-channel i18n', () => {
    assert.equal(mainAgentsEn.directory.assistantOption, 'Quick chat');
    assert.equal(mainAgentsFr.directory.assistantOption, 'Chat rapide');
    assert.equal(t3chatEn.sideChannelNewThread, 'New agent');
    assert.equal(t3chatFr.sideChannelNewThread, 'Nouvel agent');
    assert.equal(t3chatEn.sideChannelNewGroup, 'New group');
    assert.equal(t3chatFr.sideChannelNewGroup, 'Nouveau groupe');
    assert.equal(t3chatEn.sideChannelGroups, 'Groups');
    assert.equal(t3chatFr.sideChannelGroups, 'Groupes');
    assert.equal(t3chatEn.sideChannelSearch, 'Search agents…');
    assert.equal(t3chatFr.sideChannelSearch, 'Chercher un agent…');
  });
});

describe('Right chat panel simplification — 1-click instant New Agent mode', () => {
  const coach = makeThread({ id: 't-coach', title: 'coach' });
  const prefs: Record<string, T3ThreadPref> = {
    't-coach': makePref({ threadId: 't-coach', pinned: true, pinnedAt: '2026-12-06T12:00:00.000Z' }),
  };

  it('defaults unset recipient to instant ready-to-type new-agent chat when connected', () => {
    assert.equal(isNewAgentRecipient(NEW_AGENT_RECIPIENT), true);
    assert.equal(isNewAgentRecipient('assistant'), false);
    assert.equal(NEW_AGENT_DRAFT_ID, '__new-agent__');

    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: null,
        overviewStatus: 'ready',
        connected: true,
        threads: [coach],
        prefs,
      }),
      { kind: 'new-agent' },
    );

    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: NEW_AGENT_RECIPIENT,
        overviewStatus: 'ready',
        connected: true,
        threads: [],
        prefs: {},
      }),
      { kind: 'new-agent' },
    );

    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: NEW_AGENT_RECIPIENT,
        overviewStatus: 'loading',
        connected: false,
        threads: [],
        prefs: {},
      }),
      { kind: 'loading' },
    );

    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: NEW_AGENT_RECIPIENT,
        overviewStatus: 'failed',
        connected: false,
        threads: [],
        prefs: {},
      }),
      { kind: 't3-offline' },
    );

    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: NEW_AGENT_RECIPIENT,
        overviewStatus: 'ready',
        connected: false,
        threads: [],
        prefs: {},
      }),
      { kind: 't3-offline' },
    );
  });

  it('preserves explicit agent thread, group, Clicky, Quick chat, and legacy role routing', () => {
    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: t3RecipientId('t-coach'),
        overviewStatus: 'ready',
        connected: true,
        threads: [coach],
        prefs,
      }),
      { kind: 't3', threadId: 't-coach', migratedFromLegacy: false },
    );
    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: CLICKY_RECIPIENT,
        overviewStatus: 'ready',
        connected: false,
        threads: [],
        prefs: {},
      }),
      { kind: 'clicky' },
    );
    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: groupRecipientId('room-1'),
        overviewStatus: 'ready',
        connected: true,
        threads: [],
        prefs: {},
      }),
      { kind: 'group', roomId: 'room-1' },
    );
    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: 'assistant',
        overviewStatus: 'ready',
        connected: true,
        threads: [coach],
        prefs,
      }),
      { kind: 'assistant' },
    );
    assert.deepEqual(
      resolveSideChannelTarget({
        recipient: 'role:coach',
        overviewStatus: 'ready',
        connected: true,
        threads: [coach],
        prefs,
      }),
      { kind: 't3', threadId: 't-coach', migratedFromLegacy: true },
    );
  });

  it('picks a smart default project and live provider/model from /api/t3/overview', () => {
    const projects: T3ProjectSummary[] = [
      { id: 'proj-arch', title: 'Old', archived: true },
      { id: 'proj-a', title: 'Alpha', archived: false },
      {
        id: 'proj-pin',
        title: 'master-board',
        archived: false,
        pinnedAt: '2026-12-06T10:00:00.000Z',
        defaultModelSelection: { provider: 'gemini', instanceId: 'antigravity', model: 'gemini-4-neon' },
      },
    ];
    const pickedProject = pickDefaultNewAgentProject(projects);
    assert.equal(pickedProject?.id, 'proj-pin');
    assert.equal(pickDefaultNewAgentProject([{ id: 'p-arch', title: 'Archived', archived: true }]), null);

    const providers: T3ProviderCatalog[] = [
      {
        id: 'disabled-prov',
        provider: 'claude',
        label: 'Claude (disabled)',
        enabled: false,
        status: 'disabled',
        models: [{ slug: 'claude-opus-5-5', name: 'Opus 5.5', isDefault: true }],
      },
      {
        id: 'codex',
        provider: 'codex',
        label: 'Codex',
        enabled: true,
        status: 'ready',
        models: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', isDefault: true }],
      },
      {
        id: 'antigravity',
        provider: 'gemini',
        label: 'Gemini',
        enabled: true,
        status: 'ready',
        models: [
          { slug: 'gemini-4-flash', name: 'Gemini 4 Flash' },
          { slug: 'gemini-4-neon', name: 'Gemini 4 Neon', isDefault: true },
        ],
      },
    ];

    // Respects project default when available and enabled.
    assert.deepEqual(pickDefaultNewAgentModel(providers, pickedProject), {
      provider: 'gemini',
      instanceId: 'antigravity',
      model: 'gemini-4-neon',
    });

    // Without project default, picks priority provider (Gemini over Codex when Claude is disabled) and its isDefault model.
    assert.deepEqual(pickDefaultNewAgentModel(providers, null), {
      provider: 'gemini',
      instanceId: 'antigravity',
      model: 'gemini-4-neon',
    });

    // When Claude is enabled, prioritizes Claude's default model.
    const withClaude: T3ProviderCatalog[] = [
      ...providers,
      {
        id: 'claudeAgent',
        provider: 'claude',
        label: 'Claude',
        enabled: true,
        status: 'ready',
        models: [{ slug: 'claude-opus-5-5', name: 'Claude Opus 5.5', isDefault: true }],
      },
    ];
    assert.deepEqual(pickDefaultNewAgentModel(withClaude, null), {
      provider: 'claude',
      instanceId: 'claudeAgent',
      model: 'claude-opus-5-5',
    });
  });

  it('builds clean pinned and recent switcher lists for side-channel dropdown', () => {
    const t1 = makeThread({ id: 't1', title: 'Alpha', model: 'claude-opus-5-5' });
    const t2 = makeThread({ id: 't2', title: 'Beta', provider: 'gemini', model: 'gemini-4-neon', working: true });
    const lists = buildSideChannelLists({
      threads: [t1, t2],
      prefs: { t1: makePref({ threadId: 't1', pinned: true, pinnedAt: '2026-12-06T12:00:00.000Z' }) },
    });
    assert.equal(lists.pinned.length, 1);
    assert.equal(lists.recent.length, 1);
    assert.equal(lists.pinned[0]?.effectiveTitle, 'Alpha');
    assert.equal(lists.recent[0]?.thread.working, true);
  });
});

describe('Right chat panel layout, header, dropdown & observer guards', () => {
  it('styles section headers with flex space-between and a quiet count pill (never Agent groups4 or Pinned6)', () => {
    const css = readSrc('src/styles/t3-timeline.css');
    const headMatch = /\.t3side-picker__group-head\s*\{([^}]+)\}/u.exec(css);
    assert.ok(headMatch, '.t3side-picker__group-head rule must exist');
    assert.match(headMatch[1]!, /display:\s*flex/u);
    assert.match(headMatch[1]!, /justify-content:\s*space-between/u);
    assert.match(headMatch[1]!, /align-items:\s*center/u);
    assert.match(headMatch[1]!, /gap:\s*8px/u);

    const countMatch = /\.t3side-picker__count\s*\{([^}]+)\}/u.exec(css);
    assert.ok(countMatch, '.t3side-picker__count rule must exist');
    assert.match(countMatch[1]!, /border-radius:/u);
    assert.match(css, /\.t3side-picker__quick-btn\.is-selected\s*\{[^}]*color:\s*var\(--on-accent/u);
  });

  it('keeps the right-panel header to one uncrowded row without stacked title overlap or blocking New Thread dialog', () => {
    const companionSrc = readSrc('src/components/Companion.tsx');
    const companionCss = readSrc('src/styles/companion.css');

    assert.equal(companionSrc.includes('cdock__title--sub'), false, 'must not stack a second visible title under the switcher');
    assert.equal(companionSrc.includes('cdock-new-t3'), false, 'must not use the old blocking New Thread modal');
    assert.equal(companionSrc.includes('data-companion-new-agent'), true, 'header must expose 1-click + New agent button');
    assert.equal(companionSrc.includes('data-companion-clicky-toggle'), true, 'header must keep 1-click Clicky toggle');
    assert.equal(companionSrc.includes('<NewAgentSidePane'), true, 'panel must render instant NewAgentSidePane');
    assert.match(companionCss, /\.cdock__head\s*\{[^}]*min-height:\s*44px/u);
    assert.match(companionCss, /\.cdock__head\s*\{[^}]*gap:\s*6px/u);
  });

  it('preserves strict observer read-only guards on new-agent creation, pinning, and composer', () => {
    const sideSrc = readSrc('src/components/T3SideChannel.tsx');
    const companionSrc = readSrc('src/components/Companion.tsx');

    assert.match(sideSrc, /const canOperate = Boolean\(connected && overview\?\.canOperate && !observer\);/u);
    assert.match(sideSrc, /if \(observer \|\| !canOperate\) return;/u);
    assert.match(sideSrc, /\{!observer && overview \?/u);
    assert.match(companionSrc, /\{!threadChat && !observer && \(/u);
  });
});
