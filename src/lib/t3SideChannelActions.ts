import { closeThreadChat } from '../components/ThreadChat';
import { companionStore } from '../state/companion';
import { getRecipient, setRecipient } from './personalAgents';
import { appendT3Draft, focusT3Composer } from '../components/T3ChatComposer';
import {
  buildSideChannelLists,
  CLICKY_RECIPIENT,
  groupRecipientId,
  NEW_AGENT_DRAFT_ID,
  NEW_AGENT_RECIPIENT,
  parseT3Recipient,
  t3RecipientId,
  type T3ComposerAttachment,
} from './t3SideChannel';
import {
  addT3ThreadAttachment,
  buildTicketDispatchAttachment,
  buildTicketDispatchPrompt,
  defaultTicketDispatchMode,
  extractTicketDispatchMetadata,
  getT3ThreadAttachments,
  queuePendingT3Context,
  removeT3ThreadAttachment,
  requestSideNewThreadWithContext,
  resolveModelSelectionForAgent,
  SUPERVISOR_SUBAGENT_OPTIONS,
  type T3ContextItem,
  type T3TicketCreatorAgent,
  type T3TicketRecommendedAgent,
  type TicketDispatchInput,
  type TicketDispatchMode,
} from './t3ContextBus';
import { getLatestT3Overview } from './t3Timeline';
import { getT3PrefsSnapshot } from './t3Prefs';
import { getClickyStudioSnapshot, setSelectedElementContext } from './leclickyBridge';
import { playSound } from './uiSound';

export {
  buildTicketDispatchAttachment,
  buildTicketDispatchPrompt,
  defaultTicketDispatchMode,
  extractTicketDispatchMetadata,
  resolveModelSelectionForAgent,
  SUPERVISOR_SUBAGENT_OPTIONS,
  type T3ContextItem,
  type T3TicketCreatorAgent,
  type T3TicketRecommendedAgent,
  type TicketDispatchInput,
  type TicketDispatchMode,
};

/** Opens the right-hand side channel docked onto a specific T3 Code thread, optionally pre-filling a quote. */
export function openT3InSideChannel(threadId: string, opts: { quote?: string } = {}): void {
  closeThreadChat();
  setRecipient(t3RecipientId(threadId));
  companionStore.setOpen(true);
  if (opts.quote?.trim()) {
    appendT3Draft(threadId, opts.quote.trim());
    window.setTimeout(() => focusT3Composer(threadId), 80);
  }
}

/** Opens the right-hand side channel docked onto a WhatsApp Agent Group (La Régie stays on the left). */
export function openGroupInSideChannel(roomId: string): void {
  closeThreadChat();
  setRecipient(groupRecipientId(roomId));
  companionStore.setOpen(true);
}

/**
 * Resolves the target T3 thread for a "Talk-to-Agent-Anywhere" invocation:
 * - explicit `preferredThreadId` if provided;
 * - currently selected side-channel T3 thread if active;
 * - else the top pinned (or most recent active) T3 thread from the live overview.
 */
export function resolveTalkToAgentThreadId(preferredThreadId?: string | null): string | null {
  if (preferredThreadId?.trim()) return preferredThreadId.trim();
  const currentT3 = parseT3Recipient(getRecipient());
  if (currentT3) return currentT3;
  const overview = getLatestT3Overview();
  if (!overview || overview.threads.length === 0) return null;
  const lists = buildSideChannelLists({ threads: overview.threads, prefs: getT3PrefsSnapshot() });
  return lists.pinned[0]?.thread.id ?? lists.recent[0]?.thread.id ?? null;
}

function scheduleFocus(threadId: string): void {
  if (typeof window !== 'undefined') {
    window.setTimeout(() => focusT3Composer(threadId), 60);
  } else {
    focusT3Composer(threadId);
  }
}

function isTicketAttachment(input: TicketDispatchInput | T3ComposerAttachment): input is T3ComposerAttachment {
  return 'kind' in input && input.kind === 'ticket' && 'id' in input && 'label' in input;
}

/**
 * Effortless Quote-to-Chat Ticket Dispatch:
 * Opens the right-hand Agent Chat panel immediately with the rich quoted ticket card attached,
 * pre-selects the smartest target (Creator thread if live, else instant New Agent composer with
 * the 4-mode Creator / Recommended / Supervisor / New agent strip), and focuses the composer so
 * the user can either press Enter immediately (with empty note) or add extra details first.
 */
export function openTicketDispatchInChat(
  ticketDispatch: TicketDispatchInput | T3ComposerAttachment,
  opts: { threadId?: string | null; draft?: string; forceNewAgent?: boolean } = {},
): { attachment: T3ComposerAttachment; targetId: string } {
  const overview = getLatestT3Overview();
  const liveThreads = overview?.threads ?? [];

  const attachment: T3ComposerAttachment = isTicketAttachment(ticketDispatch)
    ? buildTicketDispatchAttachment({
        ticketId: ticketDispatch.ticketId ?? ticketDispatch.id.replace(/^ticket:/u, ''),
        number: ticketDispatch.number ?? ticketDispatch.ticketNumber ?? null,
        title: ticketDispatch.title ?? ticketDispatch.label.replace(/^#\d+\s+/u, ''),
        project: ticketDispatch.project ?? null,
        status: ticketDispatch.status ?? ticketDispatch.ticketStatus ?? null,
        summary: ticketDispatch.summary ?? null,
        url: ticketDispatch.url ?? null,
        path: ticketDispatch.path ?? null,
        repository: ticketDispatch.repository ?? null,
        quotedText: ticketDispatch.quotedText ?? null,
        creatorAgent: ticketDispatch.creatorAgent ?? null,
        recommendedAgent: ticketDispatch.recommendedAgent ?? null,
        threads: liveThreads,
      })
    : buildTicketDispatchAttachment({
        ...ticketDispatch,
        threads: ticketDispatch.threads ?? liveThreads,
      });

  closeThreadChat();

  const explicitThread = opts.threadId?.trim() || null;
  const creatorLiveThread =
    attachment.creatorAgent?.threadId &&
    liveThreads.some(t => !t.archived && t.id === attachment.creatorAgent!.threadId)
      ? attachment.creatorAgent.threadId
      : null;

  const targetId = opts.forceNewAgent
    ? NEW_AGENT_DRAFT_ID
    : (explicitThread ?? creatorLiveThread ?? NEW_AGENT_DRAFT_ID);

  // Keep only the newly dispatched ticket as the active quoted ticket card in this composer.
  for (const existing of getT3ThreadAttachments(targetId)) {
    if (existing.kind === 'ticket' && existing.id !== attachment.id) {
      removeT3ThreadAttachment(targetId, existing.id);
    }
  }
  addT3ThreadAttachment(targetId, attachment);

  if (opts.draft?.trim()) {
    appendT3Draft(targetId, opts.draft.trim());
  }

  if (targetId === NEW_AGENT_DRAFT_ID) {
    setRecipient(NEW_AGENT_RECIPIENT);
  } else {
    setRecipient(t3RecipientId(targetId));
  }

  companionStore.setOpen(true);
  playSound('open');
  scheduleFocus(targetId);

  return { attachment, targetId };
}

/**
 * Highlight-to-Quote: drops a highlighted passage from anywhere in La Régie (ticket, Library
 * article, note, doc) straight into the right-hand Agent Chat composer as a crisp quote card and
 * focuses the composer so the user can add details and hit Enter.
 */
export function quoteSelectionToChat(input: {
  text: string;
  pathname: string;
  search?: string;
  documentTitle: string;
  ticket?: TicketDispatchInput | null;
}): { attachment: T3ComposerAttachment; targetId: string } {
  const snippet = input.text.replace(/\r\n/gu, '\n').trim();
  if (input.ticket) {
    return openTicketDispatchInChat({
      ...input.ticket,
      quotedText: snippet,
    });
  }

  const attachment = buildScreenContextAttachment({
    pathname: input.pathname,
    search: input.search ?? '',
    documentTitle: input.documentTitle,
    selectedText: snippet,
  });

  closeThreadChat();

  const currentRecipient = getRecipient();
  const currentT3 = parseT3Recipient(currentRecipient);
  let targetId: string;

  if (currentT3) {
    targetId = currentT3;
  } else if (currentRecipient === NEW_AGENT_RECIPIENT || !currentRecipient) {
    targetId = NEW_AGENT_DRAFT_ID;
    setRecipient(NEW_AGENT_RECIPIENT);
  } else {
    const resolved = resolveTalkToAgentThreadId(null);
    if (resolved) {
      targetId = resolved;
      setRecipient(t3RecipientId(resolved));
    } else {
      targetId = NEW_AGENT_DRAFT_ID;
      setRecipient(NEW_AGENT_RECIPIENT);
    }
  }

  addT3ThreadAttachment(targetId, attachment);
  companionStore.setOpen(true);
  playSound('open');
  scheduleFocus(targetId);

  return { attachment, targetId };
}

/**
 * Opens Hey Clicky in the right chat panel grounded on the highlighted passage so the user can
 * immediately ask Clicky to explain, annotate, or sketch it.
 */
export function askClickyWithSelection(input: {
  text: string;
  documentTitle?: string;
}): void {
  const snippet = input.text.replace(/\r\n/gu, '\n').trim();
  const cleanTitle = (input.documentTitle ?? 'LeBoard')
    .replace(/\s+[·—–-]\s+(?:LeBoard|La Régie)$/iu, '')
    .trim();
  if (snippet) {
    const now = Date.now();
    setSelectedElementContext({
      targetId: `selection:${now}`,
      tag: 'selection',
      sectionHeading: cleanTitle || null,
      text: snippet.slice(0, 700),
      selectedText: snippet.slice(0, 700),
      htmlSnippet: '',
      via: 'selection',
      capturedAt: now,
    });
  }
  closeThreadChat();
  setRecipient(CLICKY_RECIPIENT);
  companionStore.setOpen(true);
  companionStore.focusComposer();
  playSound('open');
}

/**
 * Talk-to-Agent-Anywhere: opens the right-hand side chat with `attachment` attached as a live
 * context pill ready to send to the active/selected T3 thread or a new T3 thread in 1 click.
 */
export function talkToAgentWithContext(
  attachment: T3ComposerAttachment,
  opts: { threadId?: string | null; openNewThread?: boolean; draft?: string } = {},
): void {
  if (attachment.kind === 'ticket' && !opts.openNewThread) {
    openTicketDispatchInChat(attachment, { threadId: opts.threadId, draft: opts.draft });
    return;
  }
  closeThreadChat();
  const targetThreadId = resolveTalkToAgentThreadId(opts.threadId);
  if (targetThreadId) {
    setRecipient(t3RecipientId(targetThreadId));
    addT3ThreadAttachment(targetThreadId, attachment);
    if (opts.draft?.trim()) appendT3Draft(targetThreadId, opts.draft.trim());
  } else {
    // Switch out of assistant/clicky so CompanionPanel lands on ready-to-type New Agent or first T3 thread.
    const current = getRecipient();
    if (!parseT3Recipient(current) && current !== NEW_AGENT_RECIPIENT) {
      setRecipient(NEW_AGENT_RECIPIENT);
    }
    addT3ThreadAttachment(NEW_AGENT_DRAFT_ID, attachment);
    queuePendingT3Context(attachment);
  }
  if (opts.openNewThread) {
    requestSideNewThreadWithContext([attachment], opts.draft);
  }
  companionStore.setOpen(true);
  playSound('open');
  if (targetThreadId) {
    scheduleFocus(targetThreadId);
  } else {
    scheduleFocus(NEW_AGENT_DRAFT_ID);
    companionStore.focusComposer();
  }
}

export interface ScreenContextInput {
  pathname: string;
  search: string;
  documentTitle: string;
  selectedText?: string | null;
  activeArtifact?: { pageId: string; title?: string | null; pageVersion?: number } | null;
  selectedElement?: { domId?: string | null; sectionHeading?: string | null; text?: string | null } | null;
  ticket?: {
    id: string;
    number?: number | null;
    title: string;
    status?: string | null;
    repository?: string | null;
    summary?: string | null;
  } | null;
}

/**
 * Pure resolver for `Cmd+Shift+L` ("Talk to agent about what's on screen"):
 * prioritizes highlighted text selection -> open ticket/work item -> open artifact/block -> current page.
 */
export function buildScreenContextAttachment(input: ScreenContextInput): T3ComposerAttachment {
  const path = `${input.pathname}${input.search}`;
  const cleanTitle = input.documentTitle.replace(/\s+[·—–-]\s+(?:LeBoard|La Régie)$/iu, '').trim() || path;
  const selected = input.selectedText?.replace(/\r\n/gu, '\n').trim() ?? '';
  if (selected.length >= 2) {
    const snippet = selected.length > 1200 ? `${selected.slice(0, 1200).trimEnd()}…` : selected;
    const shortPreview = selected.replace(/\s+/gu, ' ').slice(0, 44);
    const label = `${cleanTitle}: “${shortPreview}${selected.length > 44 ? '…' : ''}”`;
    return {
      id: `selection:${path}:${shortPreview}`,
      kind: 'selection',
      label,
      path,
      sourceLabel: cleanTitle,
      excerpt: snippet,
      summary: snippet,
    };
  }
  if (input.ticket) {
    const ref = typeof input.ticket.number === 'number' ? `#${input.ticket.number} ` : '';
    return {
      id: `ticket:${input.ticket.id}`,
      kind: 'ticket',
      label: `${ref}${input.ticket.title}`.trim(),
      path,
      ticketId: input.ticket.id,
      ticketNumber: input.ticket.number ?? null,
      ticketStatus: input.ticket.status ?? null,
      repository: input.ticket.repository ?? null,
      summary: input.ticket.summary ?? undefined,
    };
  }
  if (input.activeArtifact?.pageId) {
    const blockLabel = input.selectedElement?.domId
      ? `#${input.selectedElement.domId}`
      : input.selectedElement?.sectionHeading
        ? input.selectedElement.sectionHeading.slice(0, 28)
        : null;
    const baseTitle = input.activeArtifact.title?.trim() || cleanTitle;
    return {
      id: `page:${input.activeArtifact.pageId}:${input.selectedElement?.domId ?? ''}`,
      kind: 'page',
      label: blockLabel ? `${baseTitle} · ${blockLabel}` : baseTitle,
      path,
      pageId: input.activeArtifact.pageId,
      pageVersion: input.activeArtifact.pageVersion,
      domId: input.selectedElement?.domId ?? undefined,
      sectionHeading: input.selectedElement?.sectionHeading ?? undefined,
      summary: input.selectedElement?.text ? input.selectedElement.text.slice(0, 260) : undefined,
    };
  }
  return {
    id: `page:${path}`,
    kind: 'page',
    label: cleanTitle,
    path,
  };
}

/** Captures the current La Régie screen / selection context in the browser for Cmd+Shift+L. */
export function captureBrowserScreenContext(
  ticket?: ScreenContextInput['ticket'],
): T3ComposerAttachment {
  const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() ?? '' : '';
  const snap = getClickyStudioSnapshot();
  return buildScreenContextAttachment({
    pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
    search: typeof window !== 'undefined' ? window.location.search : '',
    documentTitle: typeof document !== 'undefined' ? document.title : 'LeBoard',
    selectedText: selection,
    activeArtifact: snap.activeArtifact,
    selectedElement: snap.selectedElement,
    ticket: ticket ?? null,
  });
}
