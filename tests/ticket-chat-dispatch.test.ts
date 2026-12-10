import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { T3ProviderCatalog, T3ThreadSummary } from '../shared/t3-chat';
import type { WorkAgent, WorkTicket } from '../shared/work';
import {
  addT3ThreadAttachment,
  buildTicketDispatchAttachment,
  buildTicketDispatchPrompt,
  defaultTicketDispatchMode,
  extractTicketDispatchMetadata,
  getT3ThreadAttachments,
  resetT3ContextBus,
  resolveModelSelectionForAgent,
  SUPERVISOR_SUBAGENT_OPTIONS,
} from '../src/lib/t3ContextBus';
import {
  composeT3MessagePayload,
  NEW_AGENT_DRAFT_ID,
  NEW_AGENT_RECIPIENT,
  t3RecipientId,
} from '../src/lib/t3SideChannel';
import {
  openTicketDispatchInChat,
  quoteSelectionToChat,
} from '../src/lib/t3SideChannelActions';
import { getRecipient, setRecipient } from '../src/lib/personalAgents';

const ROOT = process.cwd();
const readSrc = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function makeThread(overrides: Partial<T3ThreadSummary> & { id: string; title: string }): T3ThreadSummary {
  return {
    projectId: 'proj-mb',
    projectName: 'master-board',
    provider: 'claude',
    providerInstanceId: 'claudeAgent',
    model: 'claude-opus-5-5',
    status: 'idle',
    working: false,
    waitingForApproval: false,
    activeRunId: null,
    updatedAt: '2026-12-07T10:00:00.000Z',
    createdAt: '2026-12-07T09:00:00.000Z',
    archived: false,
    ...overrides,
  };
}

function makeWorkAgent(overrides: Partial<WorkAgent> & { sessionId: string; name: string }): WorkAgent {
  return {
    assignmentId: `asg:${overrides.sessionId}`,
    provider: 'claude',
    role: 'implementer',
    status: 'working',
    since: '2026-12-07T09:00:00.000Z',
    reason: null,
    waitingOn: null,
    signals: [],
    retiredDeclaration: null,
    openRequestIds: [],
    lastObservationAt: '2026-12-07T10:00:00.000Z',
    lastPresenceAt: '2026-12-07T10:00:00.000Z',
    runtimeObservation: null,
    navigation: {
      sessionId: overrides.sessionId,
      kind: 'native-conversation',
      parentSessionId: null,
      capabilitiesUrl: null,
      openUrl: null,
      target: 'desktop',
    },
    parent: null,
    root: { sessionId: overrides.sessionId, name: overrides.name, provider: overrides.provider ?? 'claude' },
    coordinator: null,
    movedTo: null,
    assignment: {
      id: `asg:${overrides.sessionId}`,
      ticketId: 'github:164',
      sessionId: overrides.sessionId,
      role: overrides.role ?? 'implementer',
      revision: 1,
      lifecycle: 'active',
      ticket: { id: 'github:164', title: 'Install from Git', number: 164, repository: 'acme/app', url: null },
      source: { kind: 'native-tool', actorSessionId: null, ref: 'board_work' },
      createdAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T10:00:00.000Z',
      endedAt: null,
      endReason: null,
      nextAssignmentId: null,
      declaration: null,
      result: null,
    },
    ...overrides,
  };
}

describe('Ticket Dispatch — extracting creatorAgent & recommendedAgent from ticket data', () => {
  const threads: T3ThreadSummary[] = [
    makeThread({ id: 'thread-atlas', title: 'Atlas', provider: 'codex', model: 'gpt-6.2-sol' }),
    makeThread({ id: 'thread-tutor', title: 'Tutor', provider: 'claude', model: 'claude-opus-5-5' }),
    makeThread({ id: 'thread-neon', title: 'Gemini UI', provider: 'gemini', model: 'gemini-4-neon' }),
  ];

  it('extracts creatorAgent from pageCreator and enriches with matching live T3 thread', () => {
    const { creatorAgent } = extractTicketDispatchMetadata({
      ticketId: 'github:164',
      number: 164,
      title: 'Install from Git without Codex',
      pageCreator: { name: 'Atlas', runMode: 'subagent' },
      threads,
    });
    assert.ok(creatorAgent);
    assert.equal(creatorAgent.label, 'Atlas');
    assert.equal(creatorAgent.runMode, 'subagent');
    assert.equal(creatorAgent.threadId, 'thread-atlas');
    assert.equal(creatorAgent.provider, 'codex');
    assert.equal(creatorAgent.model, 'gpt-6.2-sol');
  });

  it('extracts creatorAgent from WorkTicket active or latest ended agent', () => {
    const oldEnded = makeWorkAgent({
      sessionId: 'codex:old',
      name: 'Older Builder',
      provider: 'codex',
      model: 'gpt-6.1-sol',
      assignment: {
        ...makeWorkAgent({ sessionId: 'codex:old', name: 'Older Builder' }).assignment,
        lifecycle: 'ended',
        endedAt: '2026-12-05T10:00:00.000Z',
      },
    });
    const recentEnded = makeWorkAgent({
      sessionId: 'claude:recent',
      name: 'Claude Architect',
      provider: 'claude',
      model: 'claude-opus-5-5',
      role: 'coordinator',
      assignment: {
        ...makeWorkAgent({ sessionId: 'claude:recent', name: 'Claude Architect' }).assignment,
        lifecycle: 'ended',
        endedAt: '2026-12-07T08:00:00.000Z',
        creatorRunMode: 'direct',
      },
    });
    const workTicket: WorkTicket = {
      ticket: { id: 'github:164', title: 'Install from Git', number: 164, repository: 'acme/app', url: null, status: 'To do' },
      agents: [],
      endedAgents: [oldEnded, recentEnded],
      requests: [],
      related: [],
      artifacts: [],
      courses: [],
    };
    const { creatorAgent } = extractTicketDispatchMetadata({
      ticketId: 'github:164',
      title: 'Install from Git',
      workTicket,
    });
    assert.ok(creatorAgent);
    assert.equal(creatorAgent.label, 'Claude Architect');
    assert.equal(creatorAgent.sessionId, 'claude:recent');
    assert.equal(creatorAgent.provider, 'claude');
    assert.equal(creatorAgent.model, 'claude-opus-5-5');
    assert.equal(creatorAgent.role, 'coordinator');
    assert.equal(creatorAgent.runMode, 'direct');
  });

  it('extracts recommendedAgent from EN & FR spec text, lead/assigned fields, and ignores human owners', () => {
    const fromEnSpec = extractTicketDispatchMetadata({
      ticketId: 'github:510',
      number: 510,
      title: 'Refactor streaming parser',
      body: '## Spec\n- **Recommended agent**: Claude Opus — best for multi-file TypeScript refactors\n## Checks\nTests pass.',
      threads,
    });
    assert.ok(fromEnSpec.recommendedAgent);
    assert.equal(fromEnSpec.recommendedAgent.label, 'Claude Opus');
    assert.equal(fromEnSpec.recommendedAgent.reason, 'best for multi-file TypeScript refactors');
    assert.equal(fromEnSpec.recommendedAgent.provider, 'claude');
    assert.equal(fromEnSpec.recommendedAgent.model, 'claude-opus-5-5');

    const fromFrSpec = extractTicketDispatchMetadata({
      ticketId: 'github:511',
      title: 'Cours sur FlashAttention',
      body: 'Agent conseillé : Tutor (reprise pédagogique guidée)',
      threads,
    });
    assert.ok(fromFrSpec.recommendedAgent);
    assert.equal(fromFrSpec.recommendedAgent.label, 'Tutor');
    assert.equal(fromFrSpec.recommendedAgent.reason, 'reprise pédagogique guidée');
    assert.equal(fromFrSpec.recommendedAgent.role, 'tutor');
    assert.equal(fromFrSpec.recommendedAgent.threadId, 'thread-tutor');

    const fromLead = extractTicketDispatchMetadata({
      ticketId: 'github:512',
      title: 'Polish work board cards',
      lead: 'Gemini 4 Neon — crisp visual layout',
      threads,
    });
    assert.ok(fromLead.recommendedAgent);
    assert.equal(fromLead.recommendedAgent.label, 'Gemini 4 Neon');
    assert.equal(fromLead.recommendedAgent.provider, 'gemini');
    assert.equal(fromLead.recommendedAgent.model, 'gemini-4-neon');

    // Never treat generic or caller-supplied human owner names as an agent recommendation.
    const humanOnly = extractTicketDispatchMetadata({
      ticketId: 'github:513',
      title: 'Manual review',
      assigned: '@alex',
      pageCreator: { name: 'owner' },
      body: 'Assigned: Alex\nPlease review manually.',
      humanOwners: ['Alex'],
    });
    assert.equal(humanOnly.creatorAgent, null);
    assert.equal(humanOnly.recommendedAgent, null);
  });

  it('picks smart default dispatch mode and resolves provider/model catalog entries', () => {
    const withCreator = buildTicketDispatchAttachment({
      ticketId: 't1',
      title: 'Alpha',
      creatorAgent: { label: 'Atlas' },
      recommendedAgent: { label: 'Gemini 4 Neon' },
    });
    assert.equal(defaultTicketDispatchMode(withCreator), 'creator');

    const withRecOnly = buildTicketDispatchAttachment({
      ticketId: 't2',
      title: 'Beta',
      recommendedAgent: { label: 'Gemini 4 Neon', provider: 'gemini', model: 'gemini-4-neon' },
    });
    assert.equal(defaultTicketDispatchMode(withRecOnly), 'recommended');

    const plain = buildTicketDispatchAttachment({ ticketId: 't3', title: 'Gamma' });
    assert.equal(defaultTicketDispatchMode(plain), 'new-agent');

    const catalog: T3ProviderCatalog[] = [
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
      {
        id: 'claudeAgent',
        provider: 'claude',
        label: 'Claude',
        enabled: true,
        status: 'ready',
        models: [{ slug: 'claude-opus-5-5', name: 'Claude Opus 5.5', isDefault: true }],
      },
    ];
    assert.deepEqual(resolveModelSelectionForAgent(withRecOnly.recommendedAgent, catalog), {
      provider: 'gemini',
      instanceId: 'antigravity',
      model: 'gemini-4-neon',
    });
  });
});

describe('Ticket Dispatch — building exact prompts for all 4 modes (empty & custom notes)', () => {
  const richTicket = buildTicketDispatchAttachment({
    ticketId: 'github:164',
    number: 164,
    title: 'Install from Git without Codex',
    project: 'La Régie',
    status: 'To do',
    repository: 'acme/app',
    url: 'https://github.com/acme/app/issues/164',
    path: '/work/item/github%3A164',
    summary: 'scripts/install-input-tools.mjs throws when codex is missing from PATH.',
    quotedText: 'omitted board_work and board_link_answer from the allowlist',
    creatorAgent: { label: 'Atlas', provider: 'codex', model: 'gpt-6.2-sol' },
    recommendedAgent: { label: 'Claude Opus', reason: 'clean CLI error handling', provider: 'claude', model: 'claude-opus-5-5' },
  });

  it('builds creator mode prompts with empty optional note and custom note', () => {
    const emptyNote = buildTicketDispatchPrompt({ ticket: richTicket, mode: 'creator', optionalNote: '' });
    assert.ok(emptyNote.includes('<attached_context>'));
    assert.ok(emptyNote.includes('#164 Install from Git without Codex'));
    assert.ok(emptyNote.includes('project=La Régie'));
    assert.ok(emptyNote.includes('> omitted board_work and board_link_answer from the allowlist'));
    assert.ok(emptyNote.includes('Take over and execute #164 (Install from Git without Codex) as its creator agent (Atlas)'));

    const withNote = buildTicketDispatchPrompt({
      ticket: richTicket,
      mode: 'creator',
      optionalNote: 'Keep backward compatibility for Claude Desktop.',
    });
    assert.ok(withNote.includes('Continue #164 (Install from Git without Codex) as its creator agent (Atlas)'));
    assert.ok(withNote.includes('Instructions:\nKeep backward compatibility for Claude Desktop.'));
  });

  it('builds recommended mode prompts with reason for both empty and custom notes', () => {
    const emptyNote = buildTicketDispatchPrompt({ ticket: richTicket, mode: 'recommended' });
    assert.ok(emptyNote.includes('recommended agent: Claude Opus — clean CLI error handling'));
    assert.ok(emptyNote.includes('Inspect the ticket spec'));

    const withNote = buildTicketDispatchPrompt({
      ticket: richTicket,
      mode: 'recommended',
      optionalNote: 'Add a regression unit test.',
    });
    assert.ok(withNote.includes('recommended agent: Claude Opus — clean CLI error handling'));
    assert.ok(withNote.includes('Add a regression unit test.'));
  });

  it('builds supervisor mode prompts listing selected sub-agents for both empty and custom notes', () => {
    assert.deepEqual(
      SUPERVISOR_SUBAGENT_OPTIONS.map(o => o.shortLabel),
      ['Claude Opus', 'Gemini 4 Neon', 'Codex', 'Tutor', 'Coach'],
    );

    const emptyNote = buildTicketDispatchPrompt({
      ticket: richTicket,
      mode: 'supervisor',
      supervisorSubagents: ['claude-opus', 'gemini-neon', 'codex'],
    });
    assert.ok(emptyNote.includes('Act as Supervisor for #164 (Install from Git without Codex)'));
    assert.ok(emptyNote.includes('sub-agent(s): Claude Opus, Gemini 4 Neon, Codex'));

    const withNote = buildTicketDispatchPrompt({
      ticket: richTicket,
      mode: 'supervisor',
      supervisorSubagents: ['tutor', 'coach'],
      optionalNote: 'Split into implementation and verification tracks.',
      planMode: true,
    });
    assert.ok(withNote.includes('[Plan mode:'));
    assert.ok(withNote.includes('sub-agent(s): Tutor, Coach'));
    assert.ok(withNote.includes('Additional instructions:\nSplit into implementation and verification tracks.'));
  });

  it('builds new-agent mode prompts cleanly with empty and custom notes', () => {
    const emptyNote = buildTicketDispatchPrompt({ ticket: richTicket, mode: 'new-agent' });
    assert.ok(emptyNote.includes('Work on #164 (Install from Git without Codex). Inspect the ticket spec'));

    const withNote = buildTicketDispatchPrompt({
      ticket: richTicket,
      mode: 'new-agent',
      optionalNote: 'Focus only on the allowlist sync first.',
    });
    assert.ok(withNote.includes('Work on #164 (Install from Git without Codex).'));
    assert.ok(withNote.includes('Focus only on the allowlist sync first.'));
  });
});

describe('Ticket Dispatch — openTicketDispatchInChat, Highlight-to-Quote & Context Bus', () => {
  beforeEach(() => {
    resetT3ContextBus();
    setRecipient(NEW_AGENT_RECIPIENT);
  });

  it('attaches rich quoted ticket card to right chat composer and refreshes cleanly on re-dispatch', () => {
    const first = openTicketDispatchInChat({
      ticketId: 'github:164',
      number: 164,
      title: 'Install from Git',
      project: 'La Régie',
      status: 'In progress',
      quotedText: 'First highlighted sentence',
      creatorAgent: { label: 'Atlas' },
    });
    assert.equal(first.targetId, NEW_AGENT_DRAFT_ID);
    assert.equal(getRecipient(), NEW_AGENT_RECIPIENT);
    const attached1 = getT3ThreadAttachments(NEW_AGENT_DRAFT_ID);
    assert.equal(attached1.length, 1);
    assert.equal(attached1[0]?.quotedText, 'First highlighted sentence');
    assert.equal(attached1[0]?.creatorAgent?.label, 'Atlas');

    // Re-quoting the same ticket updates its quotedText in place (no duplicate pills)
    openTicketDispatchInChat({
      ticketId: 'github:164',
      number: 164,
      title: 'Install from Git',
      quotedText: 'Updated highlighted sentence',
    });
    const attachedUpdated = getT3ThreadAttachments(NEW_AGENT_DRAFT_ID);
    assert.equal(attachedUpdated.length, 1);
    assert.equal(attachedUpdated[0]?.quotedText, 'Updated highlighted sentence');

    // Dispatching a different ticket swaps the active quoted ticket card cleanly
    openTicketDispatchInChat({
      ticketId: 'github:200',
      number: 200,
      title: 'Second ticket',
    });
    const attached2 = getT3ThreadAttachments(NEW_AGENT_DRAFT_ID);
    assert.equal(attached2.length, 1);
    assert.equal(attached2[0]?.ticketId, 'github:200');
  });

  it('quotes highlighted page selections into active chat thread and formats payload cleanly', () => {
    setRecipient(t3RecipientId('thread-active-1'));
    const res = quoteSelectionToChat({
      text: 'The attention matrix scales quadratically with sequence length.',
      pathname: '/bibliotheque/flash-attention',
      search: '',
      documentTitle: 'FlashAttention · La Régie',
    });
    assert.equal(res.targetId, 'thread-active-1');
    assert.equal(res.attachment.kind, 'selection');
    assert.equal(res.attachment.sourceLabel, 'FlashAttention');

    const stored = getT3ThreadAttachments('thread-active-1');
    assert.equal(stored.length, 1);
    const payload = composeT3MessagePayload('Explain why tiling removes HBM reads here.', stored, false);
    assert.ok(payload.includes('[Selected text from FlashAttention (/bibliotheque/flash-attention)]'));
    assert.ok(payload.includes('> The attention matrix scales quadratically with sequence length.'));
    assert.ok(payload.includes('Explain why tiling removes HBM reads here.'));
  });

  it('keeps non-ticket attachments alongside a quoted ticket card in the same composer', () => {
    addT3ThreadAttachment(NEW_AGENT_DRAFT_ID, {
      id: 'selection:note-1',
      kind: 'selection',
      label: 'Spec note',
      sourceLabel: 'Architecture',
      excerpt: 'Must stay observer-safe.',
    });
    openTicketDispatchInChat({
      ticketId: 'github:310',
      number: 310,
      title: 'Harden observer routes',
    });
    const items = getT3ThreadAttachments(NEW_AGENT_DRAFT_ID);
    assert.equal(items.length, 2);
    assert.ok(items.some(i => i.kind === 'selection'));
    assert.ok(items.some(i => i.kind === 'ticket' && i.ticketId === 'github:310'));
  });
});

describe('Ticket Dispatch UI & Observer Safety Contracts', () => {
  it('simplifies WorkItemPage & TicketSheet top bars to one primary Send to agent control with observer guards', () => {
    const workItemSrc = readSrc('src/views/WorkItemPage.tsx');
    const ticketSheetSrc = readSrc('src/views/TicketSheet.tsx');

    assert.equal(workItemSrc.includes('ItemDispatchControl'), true);
    assert.equal(workItemSrc.includes('data-ticket-send-agent'), true);
    assert.equal(workItemSrc.includes('data-item-run-more'), true);
    assert.equal(workItemSrc.includes('ItemTalkControl'), false, 'must not duplicate Ask agent beside Send to agent');
    assert.match(workItemSrc, /if \(isObserver\(\)\) return null;/u);

    assert.equal(ticketSheetSrc.includes('openTicketDispatchInChat'), true);
    assert.equal(ticketSheetSrc.includes('data-ticket-send-agent'), true);
    assert.match(ticketSheetSrc, /\{!observer && \(/u);
  });

  it('upgrades GlobalTalkToAgentSelection to Quote/Citer + Ask Clicky and disables strictly in observer mode', () => {
    const talkSrc = readSrc('src/components/TalkToAgent.tsx');
    assert.equal(talkSrc.includes('data-t3-global-quote'), true);
    assert.equal(talkSrc.includes('data-t3-global-clicky'), true);
    assert.equal(talkSrc.includes('quoteSelectionToChat'), true);
    assert.equal(talkSrc.includes('askClickyWithSelection'), true);
    assert.match(talkSrc, /if \(observer \|\| !bar\) return null;/u);
  });

  it('keeps the quoted ticket card clean inside T3ChatComposer without redundant sub-agent pickers and supports forceNewAgent', () => {
    const composerSrc = readSrc('src/components/T3ChatComposer.tsx');
    assert.equal(composerSrc.includes('data-t3-quoted-ticket'), true);
    assert.equal(composerSrc.includes('data-t3-ticket-dispatch-bar'), false);
    assert.equal(composerSrc.includes('data-t3-supervisor-subagents'), false);
    assert.equal(composerSrc.includes('Optional note — or press Enter to launch ticket…'), true);
    assert.equal(composerSrc.includes('Message optionnel — ou Entrée pour lancer le ticket…'), true);

    resetT3ContextBus();
    const res = openTicketDispatchInChat(
      {
        ticketId: 'github:164',
        number: 164,
        title: 'Install from Git',
        creatorAgent: { label: 'Atlas', threadId: 'thread-atlas', provider: 'codex' },
      },
      { forceNewAgent: true },
    );
    assert.equal(res.targetId, NEW_AGENT_DRAFT_ID);
    assert.equal(getRecipient(), NEW_AGENT_RECIPIENT);
    assert.equal(getT3ThreadAttachments(NEW_AGENT_DRAFT_ID).some(a => a.id === 'ticket:github:164'), true);
  });
});
