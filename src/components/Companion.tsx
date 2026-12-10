import { Select } from './Select';
import { ASSISTANT, roleUnseen, setRecipient, usePersonalAgents, useRecipient } from '../lib/personalAgents';
import { useT3Overview } from '../lib/t3Timeline';
import { useT3Prefs } from '../lib/t3Prefs';
import {
  CLICKY_RECIPIENT,
  groupRecipientId,
  NEW_AGENT_DRAFT_ID,
  NEW_AGENT_RECIPIENT,
  resolveSideChannelTarget,
  t3RecipientId,
} from '../lib/t3SideChannel';
import { addT3ThreadAttachments, consumeSideNewThreadRequest, useSideNewThreadRequest } from '../lib/t3ContextBus';
import { useClickySpotlight } from '../lib/clickySpotlightStore';
import { ClickyChatPane } from './ClickyChatPane';
import { useRoomsList } from '../lib/roomsStore';
import { GroupCreateDialog } from './agents/GroupCreateDialog';
import { WhatsAppGroupView } from './agents/WhatsAppGroupView';
import { NewAgentSidePane, T3SideChannelOffline, T3SideChannelPane, T3SideChannelPicker } from './T3SideChannel';
import { appendT3Draft, focusT3Composer } from './T3ChatComposer';
import { privateName, privateNameOrNull } from '../lib/privateName';
import { PrivateGuard, usePrivateLabels, usePrivateName, usePrivateText, useReveal, usePrivacyRevision } from '../lib/privacy';
import { entryRole, mainAgentName, refreshMainAgents, resolveRecipient, useMainAgents, type RecipientView, mainAgentNameRaw } from '../lib/mainAgents';
import { modelLabel } from '../lib/models';
import type { ModelEffort, ModelId } from '../../shared/model-settings';
import type { MainAgentEntry } from '../../shared/main-agents';
import {
  Component, Fragment, lazy, memo, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

/*
 * A main agent in the panel reads its full history with the conversation reader: its code is fetched the first time
 * one is chosen. Retry builds a new lazy component, so React asks for the code again; a browser that kept the failed
 * download is covered by the reload offered beside it.
 */
const loadMainAgentPane = () => import('./RoleConversation').then(module => ({ default: module.MainAgentPane }));
let MainAgentPane = lazy(loadMainAgentPane);

/** A part of the panel that failed to load or render: said, with a retry, never a blank or endless wait. */
class PaneBoundary extends Component<{ children: ReactNode; fallback: (retry: () => void) => ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children; }
}
import {
  AppWindow, ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, BookMarked, BookOpen, Camera, Check, GraduationCap, ChevronsRight, Ellipsis, FileText, History, LoaderCircle, MessageSquareText, MessagesSquare, Newspaper,
  AtSign, Mic, MicOff, Paperclip, Pencil, Plus, RefreshCw, Sparkles, Square, SquareKanban, TriangleAlert, Users, Waypoints, X,
} from 'lucide-react';
import type {
  CompanionContext, CompanionContextRef, CompanionConversation, CompanionPageContext, CompanionPageRef, CompanionProvider, CompanionSegment, CompanionTurn,
} from '../../shared/companion';
import type { CoordinationSnapshot } from '../../shared/coordination';
import { api, toFailure, type ApiFailure } from '../api';
import { Link, useRoute } from '../router';
import { failureText, useI18n, type Messages } from '../i18n';
import { useUi } from '../state/ui';
import { useWorkspace, type WorkspaceIndex } from '../state/workspace';
import {
  EMPTY_DRAFT, NEW_CHAT, asApiFailure, companionStore, currentSegment, isTerminal, useCompanion, type CompanionDraft, type CompanionState, type LiveTurn,
  type PendingSend,
} from '../state/companion';
import { naturalSubject, pageRef, sameSubject, useHash, usePublication } from '../lib/pageContext';
import { PANEL_MIN, clampWidth, keyBelongsToDialog, type DockLayout } from '../lib/dockLayout';
import { useNow, useResource } from '../lib/hooks';
import { agentName, agentNamesRaw } from '../lib/agents';
import { documentOf, requestHeadline, useAttention } from '../lib/attention';
import { providerName } from '../lib/sessions';
import { CONTEXT_CODES, FRESH_CHAT_CODES, RELOAD_CODES, companionFailure, companionReason, reasonLine, type Reason } from '../lib/companionErrors';
import { useCoordination, useCoordinationOverview } from '../state/coordination';
import { actionsOfTurn, isBusy, isLive } from '../lib/coordination';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { CopyButton } from './Copy';
import { ProviderGlyph } from './Glyphs';
import { Markdown } from './Markdown';
import { ResultOrigin, TeamStrip, TeamView, TurnReceipts } from './CompanionTeam';
import { nativeRef } from '../lib/nativeChat';
import { useSightResponder } from '../lib/pageSight';
import { NativeOpenNote, useDestinationEntries } from './NativeChat';
import { Dialog } from './Dialog';
import type { PageCapture } from '../../shared/page-sight';
import { closeThreadChat, ThreadChatPane, useThreadChat } from './ThreadChat';
import { filterAgentTargets, parseAgentMention, stripAgentMention } from '../lib/clickySummon';
import { appendDictation, dictationLocale, speechRecognition } from '../lib/voiceDictation';
import { isObserver } from '../lib/uiTelemetry';
import { playSound } from '../lib/uiSound';

/*
 * The board assistant. On a wide screen it is always beside the page, as a
 * rail or as a panel you can resize (never over the page); on a narrow one it
 * opens as a sheet. Each message carries the page you are on when you press
 * Send and, if you chose one, a subject; the subject is shown above the composer.
 * The frozen page capture stays on the message. It explains, and may delegate analysis
 * to named workers of its own team (shown from the board's receipts, never
 * from its text); it never answers a question, approves anything or writes to
 * your own sessions.
 */

const PROVIDERS: CompanionProvider[] = ['claude', 'codex'];

/** A reason in words; an unknown code only as small technical detail after it. */
function ReasonText({ reason }: { reason: Reason }) {
  const { t } = useI18n();
  return <>{reason.text}{reason.detail && <span className="creason__detail"> {t.companion.technical(reason.detail)}</span>}</>;
}

/* ───────────── The page you are on, and what you chose ───────────── */

type Titles = Record<string, string> | null;

/** A subject's name from what the board has: a question's headline, a chat's name, a story's or topic's title. */
function labelFor(ref: CompanionContextRef, index: WorkspaceIndex, questions: ReturnType<typeof useAttention>['byId'], t: Messages, titles: Titles = null): string {
  switch (ref.kind) {
    case 'question': { const request = questions.get(ref.id); return request ? requestHeadline(request) || t.attention.card.untitled : ref.id; }
    case 'session': { const session = index.sessions.get(ref.id); return session ? agentName(session) : ref.id; }
    case 'ticket': return index.tickets.get(ref.id)?.title ?? ref.id;
    case 'thread': return index.threads.get(ref.id)?.title ?? ref.id;
    // Named by the page that attached them (`subjectLabel`) or by the server's preview; the ID only as a last resort.
    case 'story': case 'topic': case 'artifact': case 'course': return titles?.[ref.id] ?? ref.id;
  }
}

/** A page is named as the navigation names it. */
export function pageName(ref: CompanionPageRef, t: Messages): string {
  switch (ref.kind) {
    case 'today': return t.nav.today;
    case 'learning': return t.nav.learning;
    case 'workflows': return t.nav.workflowGraph;
    case 'briefing': return t.nav.briefing;
    case 'workBrief': return t.workBrief.nav;
    case 'inbox': return t.attention.nav;
    case 'tickets': return t.nav.tickets;
    case 'agents': return t.nav.agents;
    case 'threads': return t.nav.threads;
    case 'exchanges': return t.nav.exchanges;
    case 'usage': return t.nav.usage;
    case 'library': return t.artifacts.nav.library;
    case 'courses': return t.artifacts.nav.courses;
  }
}

/** An edition page before its edition has loaded, or a document before its revision has: said so, never "latest". */
const editionPending = (ref: CompanionPageRef) => ((ref.kind === 'briefing' || (ref.kind === 'workBrief' && ref.panel === 'recall')) && ref.editionId === null)
  || (ref.kind === 'library' && ref.artifactId !== null && ref.revision === null)
  || (ref.kind === 'courses' && (ref.artifactId !== null || ref.courseId !== null) && ref.revision === null);

interface CurrentPage {
  /** What a send carries for the page, read now. */
  ref: CompanionPageRef | null;
  label: string | null;
  /** The page in a few words for its chip: what it shows ("CS336 · Le budget du GPU"), else the full label ("Today"). */
  short: string | null;
  /** What the page is about, when you could attach it. */
  subject: CompanionContextRef | null;
  subjectLabel: string | null;
  titles: Titles;
}

/** The page in this tab, as it displays itself now. Reading it sends nothing. */
export function useCurrentPage(): CurrentPage {
  const route = useRoute();
  const hash = useHash();
  const { publication, parts } = usePublication();
  const { index } = useWorkspace();
  const { byId } = useAttention();
  const { t } = useI18n();
  const ref = pageRef(route, id => index.sessions.get(id)?.id ?? id, hash, publication, parts);
  const own = publication && publication.location === window.location.pathname + window.location.search ? publication : null;
  const titles = own?.titles ?? null;
  const subject = naturalSubject(ref);
  const subjectLabel = subject ? labelFor(subject, index, byId, t, titles) : null;
  const detail = own?.detail ?? (ref && editionPending(ref) ? t.companion.page.loading : null);
  const label = ref ? [pageName(ref, t), detail, subjectLabel].filter(Boolean).join(' · ') : null;
  const short = ref && subjectLabel ? [detail, subjectLabel].filter(Boolean).join(' · ') : label;
  const { masked } = usePrivateText([label, short, subjectLabel]);
  return { ref, label: masked ? t.privacy.label : label, short: masked ? t.privacy.label : short,
    subject, subjectLabel: masked ? t.privacy.label : subjectLabel, titles };
}

const KIND_ICON: Record<CompanionContextRef['kind'], ReactNode> = {
  question: <MessageSquareText size={14} aria-hidden="true" />,
  session: <MessagesSquare size={14} aria-hidden="true" />,
  ticket: <SquareKanban size={14} aria-hidden="true" />,
  thread: <Waypoints size={14} aria-hidden="true" />,
  story: <Newspaper size={14} aria-hidden="true" />,
  topic: <BookOpen size={14} aria-hidden="true" />,
  artifact: <BookMarked size={14} aria-hidden="true" />,
  course: <GraduationCap size={14} aria-hidden="true" />,
};

const subjectKey = (ref: CompanionContextRef) => JSON.stringify(ref);

/* ───────────── Launcher ───────────── */

export function CompanionLauncher() {
  const state = useCompanion();
  const { t } = useI18n();
  const c = t.companion;
  const running = state.snapshot?.conversations.some(conversation => conversation.activeTurnId) ?? false;
  return (
    <button type="button" className={`nav__item companion-launch${state.open ? ' is-current' : ''}`} aria-expanded={state.open} aria-controls="companion"
      aria-keyshortcuts={'\\'} title={c.launcherTitle} onClick={() => companionStore.toggle()}>
      <MessagesSquare size={16} aria-hidden="true" />
      <span className="nav__label">{c.launcher}</span>
      {running
        ? <span className="companion-launch__dot is-running"><span className="sr-only">{c.running}</span></span>
        : state.unread && <span className="companion-launch__dot is-unread"><span className="sr-only">{c.unread}</span></span>}
    </button>
  );
}

/* ───────────── Rail and panel ───────────── */

/**
 * On a wide screen the assistant is always there: a narrow rail when
 * collapsed, the panel when expanded. On a narrow one, the launcher in the top
 * bar opens it as a sheet.
 */
export function CompanionDock({ layout }: { layout: DockLayout }) {
  const state = useCompanion();
  // This tab answers the assistant's page_screenshot, page_tree and page_point while the Board is open in it.
  useSightResponder(true);
  if (state.open) return <CompanionPanel state={state} layout={layout} />;
  return <CompanionBubble state={state} />;
}

/** The assistant's launcher in a chat page's top row, in place of the floating bubble (#220). */
export function CompanionHeaderButton() {
  const state = useCompanion();
  const { t } = useI18n();
  const c = t.companion;
  const running = state.snapshot?.conversations.some(conversation => conversation.activeTurnId) ?? false;
  return <button type="button" className="btn btn--ghost agents-header__assistant" data-assistant-launcher="" data-guide-id="t3-side-channel-toggle" aria-expanded={state.open} aria-keyshortcuts={'\\'} title={`${c.dock.expand} (\\)`}
    onClick={() => { companionStore.setOpen(true); companionStore.focusComposer(); }}>
    <MessagesSquare size={16} aria-hidden="true" /><span className="agents-header__assistant-label">{c.launcher}</span>
    {running ? <span className="companion-launch__dot is-running"><span className="sr-only">{c.running}</span></span> : state.unread ? <span className="companion-launch__dot is-unread"><span className="sr-only">{c.unread}</span></span> : null}
  </button>;
}

/** #728: the floating bottom-right chat launcher on every page; opens T3 threads, Groups, or Hey Clicky. */
function CompanionBubble({ state }: { state: CompanionState }) {
  const { t } = useI18n();
  const c = t.companion;
  const page = useCurrentPage();
  const spot = useClickySpotlight();
  const voiceLive = spot.voiceState !== 'disconnected' && spot.voiceState !== 'error';
  const running = voiceLive || (state.snapshot?.conversations.some(conversation => conversation.activeTurnId) ?? false);
  const label = `${c.dock.expand}${page.label ? `. ${c.page.receipt(page.label)}` : ''}`;
  return (
    <button
      type="button"
      id="companion"
      className={`cbubble${running ? ' is-running' : ''}`}
      data-companion-bubble=""
      data-guide-id="t3-side-channel-toggle"
      aria-expanded={false}
      aria-keyshortcuts="Meta+J \\"
      title={`${label} (⌘J / \\)`}
      onClick={() => {
        playSound('open');
        companionStore.setOpen(true);
        companionStore.focusComposer();
      }}
    >
      <MessagesSquare size={20} aria-hidden="true" />
      {running ? (
        <span className="companion-launch__dot is-running cbubble__dot" />
      ) : state.unread ? (
        <span className="companion-launch__dot is-unread cbubble__dot" />
      ) : null}
      <span className="sr-only">{label}{running ? `. ${c.running}` : state.unread ? `. ${c.unread}` : ''}</span>
    </button>
  );
}

/** The panel's left edge: drag it, or use the keyboard. It reports the width actually applied, never below the minimum. */
function ResizeHandle({ layout }: { layout: DockLayout }) {
  const { t } = useI18n();
  const d = t.companion.dock;
  const drag = useRef<{ x: number; width: number } | null>(null);
  const apply = (width: number, commit = true) => companionStore.setWidth(clampWidth(width, layout.max), commit);
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 64 : 16;
    // The handle is on the panel's left edge: moving it left widens the panel.
    const next = event.key === 'ArrowLeft' ? layout.width + step : event.key === 'ArrowRight' ? layout.width - step
      : event.key === 'Home' ? PANEL_MIN : event.key === 'End' ? layout.max : null;
    if (next !== null) { event.preventDefault(); apply(next); return; }
    if (event.key === 'Enter') { event.preventDefault(); companionStore.setOpen(false); }
  }
  return (
    <div role="separator" aria-orientation="vertical" tabIndex={0} className="cdock__resize"
      aria-label={d.resize} aria-valuemin={PANEL_MIN} aria-valuemax={layout.max} aria-valuenow={layout.width} aria-valuetext={d.resizeValue(layout.width)}
      title={d.resizeHint} onKeyDown={onKeyDown} onDoubleClick={() => companionStore.setWidth(null)}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: layout.width };
      }}
      onPointerMove={event => { if (drag.current) apply(drag.current.width + (drag.current.x - event.clientX), false); }}
      onPointerUp={event => {
        if (!drag.current) return;
        apply(drag.current.width + (drag.current.x - event.clientX));
        drag.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => { if (drag.current) apply(layout.width); drag.current = null; }} />
  );
}

function CompanionPanel({ state, layout }: { state: CompanionState; layout: DockLayout }) {
  const { t } = useI18n();
  const c = t.companion;
  const { notify } = useUi();
  const page = useCurrentPage();
  const recipient = useRecipient();
  const threadChat = useThreadChat();
  const t3Overview = useT3Overview();
  const t3Prefs = useT3Prefs();
  const { rooms: groupRooms } = useRoomsList();
  const [groupModalSeq, setGroupModalSeq] = useState(0);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const observer = (() => {
    try {
      return isObserver();
    } catch {
      return false;
    }
  })();
  const sideNewRequest = useSideNewThreadRequest();
  const spot = useClickySpotlight();
  const clickyVoiceLive = spot.voiceState !== 'disconnected' && spot.voiceState !== 'error';
  const overview = t3Overview.read.status === 'ready' ? t3Overview.read.view : null;
  const t3Connected = overview?.engine.state === 'connected';
  const t3Threads = overview?.threads ?? [];
  const sideTarget = threadChat
    ? null
    : resolveSideChannelTarget({
        recipient,
        overviewStatus: t3Overview.read.status,
        connected: t3Connected,
        threads: t3Threads,
        prefs: t3Prefs,
      });
  // Auto-migrate legacy role:* recipients to the matching pinned agent thread on the same backend.
  const migratedThreadId =
    !threadChat && sideTarget?.kind === 't3' && sideTarget.migratedFromLegacy ? sideTarget.threadId : null;
  useEffect(() => {
    if (migratedThreadId) setRecipient(t3RecipientId(migratedThreadId));
  }, [migratedThreadId]);
  // Route 1-click "New agent with context" requests directly into the instant New Agent composer.
  useEffect(() => {
    if (!sideNewRequest || observer) return;
    if (sideNewRequest.attachments.length > 0) {
      addT3ThreadAttachments(NEW_AGENT_DRAFT_ID, sideNewRequest.attachments);
    }
    if (sideNewRequest.initialPrompt) {
      appendT3Draft(NEW_AGENT_DRAFT_ID, sideNewRequest.initialPrompt);
    }
    setRecipient(NEW_AGENT_RECIPIENT);
    consumeSideNewThreadRequest(sideNewRequest.seq);
    window.requestAnimationFrame(() => focusT3Composer(NEW_AGENT_DRAFT_ID));
  }, [sideNewRequest, observer]);
  const isClicky = !threadChat && sideTarget?.kind === 'clicky';
  const isNewAgent = !threadChat && sideTarget?.kind === 'new-agent';
  const isAssistant = !threadChat && sideTarget?.kind === 'assistant';
  const lastNonClickyRecipient = useRef<string | null>(null);
  useEffect(() => {
    if (recipient && recipient !== CLICKY_RECIPIENT) lastNonClickyRecipient.current = recipient;
  }, [recipient]);
  // Only the local Quick chat fallback shows its own history/team tools in its subbar.
  const role = isAssistant ? null : (threadChat ? { kind: 'thread' as const } : sideTarget);
  const view = state.view;
  const setView = (next: 'chat' | 'list') => companionStore.showView(next);
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState<Anchor | null>(null);
  const [summonOpen, setSummonOpen] = useState(false);
  const lastFocusSeq = useRef(state.focusSeq);
  const activeT3ThreadId = sideTarget?.kind === 't3' ? sideTarget.threadId : null;
  useEffect(() => {
    if (state.focusSeq === lastFocusSeq.current) return;
    lastFocusSeq.current = state.focusSeq;
    if (activeT3ThreadId) {
      focusT3Composer(activeT3ThreadId);
    } else if (isNewAgent) {
      focusT3Composer(NEW_AGENT_DRAFT_ID);
    } else if (threadChat) {
      setSummonOpen(true);
    }
  }, [state.focusSeq, activeT3ThreadId, isNewAgent, threadChat]);
  const openInstantNewAgent = () => {
    if (observer) return;
    playSound('tick');
    if (t3Connected || t3Threads.length > 0) {
      setRecipient(NEW_AGENT_RECIPIENT);
      window.requestAnimationFrame(() => focusT3Composer(NEW_AGENT_DRAFT_ID));
    } else {
      setRecipient(ASSISTANT);
      companionStore.select(null);
      setView('chat');
      companionStore.focusComposer();
    }
  };
  const moreButton = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  // Where focus was when the panel opened, read before anything below becomes inert.
  const returnFocus = useRef<Element | null>(null);
  if (returnFocus.current === null) returnFocus.current = document.activeElement;
  const titleId = useId();
  const docked = layout.mode === 'dock';
  /** A sheet covers the page: the page beneath is inert and Tab stays in the panel. Docked, both stay reachable. */
  const modal = !docked;

  const key = state.activeId ?? NEW_CHAT;
  const conversation = state.activeId ? companionStore.conversation(state.activeId) : null;
  const entry = state.activeId ? state.details[state.activeId] : undefined;
  const turns = entry?.detail?.turns ?? [];
  const runningTurn = turns.find(turn => !isTerminal(liveStatus(state, turn))) ?? null;
  const segment = conversation ? currentSegment(conversation) : null;
  /*
   * The assistant's own native conversation, exactly as its current segment recorded it (provider and native ID);
   * none before its first turn. It can be shown or opened elsewhere between turns, never continued as a second chat
   * here, and it is read only while the menu is open (nothing starts).
   */
  const nativeTarget = nativeRef(segment?.provider, segment?.nativeId);
  const destinations = useDestinationEntries(menu ? nativeTarget : null, {
    hold: runningTurn ? 'NATIVE_ASSISTANT_TURN_RUNNING' : null, holdHere: 'NATIVE_ASSISTANT_CHAT',
  });
  // An open whose answer was lost or unconfirmed stays said, with its retry, once you have used the menu for it.
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const nativeTargetId = nativeTarget?.id ?? null;
  const menuOpen = menu !== null;
  useEffect(() => { if (menuOpen && nativeTargetId) setOpenedFor(nativeTargetId); }, [menuOpen, nativeTargetId]);
  const subject = (state.drafts[key] ?? EMPTY_DRAFT).subject;
  const aboutThisQuestion = subject?.kind === 'question' && sameSubject(subject, page.subject);
  // The team of this chat, read while the panel is open: polled only while a turn or a worker can still change it.
  const finishedTurns = turns.filter(turn => isTerminal(turn.status)).length;
  const coordination = useCoordination(conversation?.id ?? null, {
    enabled: true, assistantBusy: runningTurn !== null, settled: `${turns.length}:${finishedTurns}:${runningTurn?.id ?? ''}`,
  });
  const team = coordination.data?.agents ?? [];
  const teamBusy = team.filter(isBusy).length;
  // Something new waits in another chat: said on the way to the chat list, never by switching chats.
  const unreadElsewhere = state.unreadChats.some(id => id !== state.activeId);
  const { refresh: refreshTeam } = coordination;
  useEffect(() => { if (view === 'team') refreshTeam(); }, [view, state.teamAgentId, refreshTeam]);
  /*
   * A worker's result comes back as a turn the server starts after the current
   * one. The store follows live teams, open or collapsed, and marks a new
   * result unread; the panel only tells it what it already read.
   */
  const teamLive = isLive(coordination.data);
  const teamOf = coordination.data?.conversationId ?? null;
  useEffect(() => { if (teamOf) companionStore.noteTeam(teamOf, teamLive); }, [teamOf, teamLive]);
  // The conversation's name, in the header, its title tooltip and the Open-in hint (lib/privacy).
  const conversationTitle = usePrivateName(conversation?.title || c.untitled, t.privacy.conversation);

  /*
   * While a sheet: the sidebar and the page beneath are inert (native dialogs,
   * menus and notifications are not touched). Declared before the focus
   * restore below, so it is lifted first when the panel goes away. A window
   * resize that turns the dock into a sheet (or back) only switches inertness:
   * it never moves focus.
   */
  useEffect(() => {
    if (!modal) return;
    const background = [...document.querySelectorAll<HTMLElement>('.app > .sidebar, .app > .main')].filter(element => !element.hasAttribute('inert'));
    background.forEach(element => element.setAttribute('inert', ''));
    return () => background.forEach(element => element.removeAttribute('inert'));
  }, [modal]);

  // Opened as a sheet: focus goes in, unless the composer already asked for it.
  useEffect(() => {
    if (!modal) return;
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) (panel.querySelector<HTMLElement>('textarea') ?? panel)?.focus();
    // Only when the panel opens; a later change of mode is not an opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Focus comes back where it was when the panel collapses or closes, if it has nowhere else to be.
  useEffect(() => () => {
    const target = returnFocus.current;
    window.requestAnimationFrame(() => {
      const current = document.activeElement;
      const lost = !current || current === document.body || !current.isConnected;
      if (lost && target instanceof HTMLElement && target.isConnected && !target.closest('.cdock')) target.focus();
    });
  }, []);

  function close() { if (threadChat) closeThreadChat(); companionStore.setOpen(false); }

  /** Keeps Tab inside a sheet: from the last control to the first, and back. */
  function trapTab(event: KeyboardEvent<HTMLElement>) {
    const panel = panelRef.current;
    if (!panel) return;
    const items = [...panel.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')]
      .filter(element => element.getClientRects().length > 0 && !element.closest('[inert]'));
    if (!items.length) { event.preventDefault(); panel.focus(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panel || !panel.contains(active))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (active === last || !panel.contains(active))) { event.preventDefault(); first.focus(); }
  }

  /** Docked, Escape gives the keyboard back to the page and keeps the panel open; a sheet closes. */
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || keyBelongsToDialog(event.target)) return;
    if (event.key === 'Tab' && modal) { trapTab(event); return; }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (view === 'team' && state.teamAgentId) { companionStore.showView('team'); return; }
    if (summonOpen) { setSummonOpen(false); return; }
    if (view !== 'chat') { setView('chat'); return; }
    if (!docked) { close(); return; }
    const target = returnFocus.current;
    if (target instanceof HTMLElement && target.isConnected && !target.closest('.cdock')) target.focus();
    else document.getElementById('main')?.focus();
  }

  async function exportFork() {
    if (!conversation) return;
    const provider = providerName(segment?.provider ?? conversation.provider, t);
    try {
      const receipt = await companionStore.exportFork(conversation.id);
      const simulated = receipt.outcome === 'simulated';
      notify({
        tone: receipt.outcome === 'refused' ? 'danger' : simulated ? 'neutral' : 'success',
        title: m => (receipt.outcome === 'refused' ? m.companion.exportFailed : simulated ? m.companion.exportSimulated : m.companion.exported(provider)),
        // A reason only when it was refused; a success code is not an explanation.
        detail: m => [receipt.outcome === 'refused' ? reasonLine(companionReason(receipt.code, m), m) : null, receipt.nativeId ? m.companion.continue.newId(receipt.nativeId) : null].filter(Boolean).join(' · '),
      });
    } catch (error) {
      const known = toFailure(error);
      notify({ tone: 'danger', title: m => m.companion.exportFailed, detail: m => reasonLine(companionFailure(known, m), m) });
    }
  }

  const menuEntries: MenuEntry[] = conversation ? [
    { kind: 'item', key: 'rename', label: c.rename, icon: <Pencil size={14} />, onSelect: () => setRenaming(true) },
    { kind: 'separator', key: 'sep-native' },
    // The same conversation, shown or opened elsewhere: kept apart from the copy below, which is another conversation.
    {
      kind: 'submenu', key: 'open-in', label: t.nativeChat.openIn, icon: <AppWindow size={14} />, disabled: !nativeTarget,
      hint: nativeTarget ? t.nativeChat.openInTitle(conversationTitle) : c.exportNone,
      busy: !destinations.entry.snapshot && destinations.entry.loading, entries: destinations.entries,
    },
    {
      kind: 'item', key: 'export', label: c.exportFork(providerName(segment?.provider ?? conversation.provider, t)), detail: c.exportDetail,
      icon: <ArrowUpRight size={14} />, disabled: runningTurn !== null || !segment?.nativeId,
      hint: runningTurn ? c.exportBusy : !segment?.nativeId ? c.exportNone : undefined, onSelect: () => void exportFork(),
    },
  ] : [];

  return (
    <aside ref={panelRef} id="companion" className={`cdock cdock--${layout.mode}`} aria-labelledby={titleId} onKeyDown={onKeyDown} tabIndex={-1}
      role={modal ? 'dialog' : undefined} aria-modal={modal ? true : undefined}>
      {docked && <ResizeHandle layout={layout} />}
      <header className="cdock__head">
        {!docked && (
          <button type="button" className="icon-btn cdock__back" onClick={close} aria-label={aboutThisQuestion ? c.backToQuestion : c.close}>
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
        )}
        <div className="cdock__titles">
          {threadChat ? (
            <span className="thread-chat-agent">{t.pageNotes.thread.agentChat(threadChat.preview.target.name)}</span>
          ) : isAssistant && renaming && conversation ? (
            <TitleField conversation={conversation} onDone={() => setRenaming(false)} />
          ) : (
            <T3SideChannelPicker
              activeThreadId={sideTarget?.kind === 't3' ? sideTarget.threadId : null}
              activeRoomId={sideTarget?.kind === 'group' ? sideTarget.roomId : null}
              isClicky={isClicky}
              isNewAgent={isNewAgent}
              isAssistant={isAssistant}
              threads={t3Threads}
              rooms={groupRooms}
              prefs={t3Prefs}
              loading={t3Overview.read.status === 'loading'}
              connected={t3Connected}
              onOpenNewThread={openInstantNewAgent}
              onOpenNewGroup={() => {
                setGroupModalSeq(n => n + 1);
                setGroupModalOpen(true);
              }}
            />
          )}
          <h2 id={titleId} className="sr-only">
            {isClicky
              ? 'Hey Clicky'
              : isNewAgent
                ? t.t3chat.sideChannelNewThread
                : isAssistant
                  ? conversationTitle
                  : t.t3chat.agentsTitle}
          </h2>
        </div>
        <div className="cdock__actions">
          {!threadChat && !observer && (
            <button
              type="button"
              className={`icon-btn cdock__tool${isNewAgent ? ' is-on' : ''}`}
              aria-pressed={isNewAgent}
              data-companion-new-agent=""
              aria-label={t.t3chat.sideChannelNewThread}
              title={t.t3chat.sideChannelNewThread}
              onClick={openInstantNewAgent}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          )}
          {!threadChat && (
            <button
              type="button"
              className={`icon-btn cdock__tool cdock__clicky${isClicky || clickyVoiceLive ? ' is-on' : ''}`}
              aria-pressed={isClicky}
              data-companion-clicky-toggle=""
              aria-label={isClicky ? (t.locale.startsWith('fr') ? 'Revenir aux agents' : 'Back to agents') : (t.locale.startsWith('fr') ? 'Chatter avec Hey Clicky' : 'Chat with Hey Clicky')}
              title={isClicky ? (t.locale.startsWith('fr') ? 'Revenir aux agents' : 'Back to agents') : 'Hey Clicky'}
              onClick={() => {
                playSound('tick');
                if (isClicky) {
                  setRecipient(lastNonClickyRecipient.current ?? (t3Connected ? NEW_AGENT_RECIPIENT : ASSISTANT));
                } else {
                  setRecipient(CLICKY_RECIPIENT);
                }
                companionStore.focusComposer();
              }}
            >
              <Sparkles size={15} aria-hidden="true" />
              {clickyVoiceLive && <span className="companion-launch__dot is-running cdock__dot" aria-hidden="true" />}
            </button>
          )}
          {docked && (
            <button type="button" className="icon-btn cdock__tool" onClick={close} aria-label={c.dock.collapse} title={`${c.dock.collapse} (\\)`} aria-keyshortcuts={'\\'}>
              <ChevronsRight size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>
      {!role && (
        <div className="cdock__subbar">
          <span className="cdock__subbar-title" title={conversationTitle}>{conversationTitle}</span>
          <div className="cdock__subbar-actions">
            <button type="button" className={`icon-btn cdock__tool${summonOpen ? ' is-on' : ''}`} aria-pressed={summonOpen}
              aria-label={c.composer.summonToggle} title={c.composer.summonToggle}
              onClick={() => setSummonOpen(prev => !prev)}>
              <AtSign size={14} aria-hidden="true" />
            </button>
            <button type="button" className={`icon-btn cdock__tool cdock__team${view === 'team' ? ' is-on' : ''}`} aria-pressed={view === 'team'}
              aria-label={team.length ? c.team.buttonCount(team.length, teamBusy) : c.team.button} title={team.length ? c.team.buttonCount(team.length, teamBusy) : c.team.button}
              onClick={() => companionStore.showView(view === 'team' ? 'chat' : 'team')}>
              <Users size={14} aria-hidden="true" />
              {team.length > 0 && <span className={`cdock__badge${teamBusy ? ' is-busy' : ''}`} aria-hidden="true">{team.length}</span>}
            </button>
            <button type="button" className={`icon-btn cdock__tool${view === 'list' ? ' is-on' : ''}`} aria-pressed={view === 'list'}
              aria-label={unreadElsewhere ? `${c.chats}. ${c.unreadElsewhere}` : c.chats} title={unreadElsewhere ? `${c.chats} · ${c.unreadElsewhere}` : c.chats}
              onClick={() => { setView(view === 'list' ? 'chat' : 'list'); void companionStore.refreshSnapshot(); }}>
              <History size={14} aria-hidden="true" />
              {unreadElsewhere && <span className="companion-launch__dot is-unread cdock__dot" aria-hidden="true" />}
            </button>
            <button type="button" className="icon-btn cdock__tool" aria-label={c.newChat} title={c.newChat}
              onClick={() => { companionStore.select(null); setView('chat'); companionStore.focusComposer(); }}>
              <Plus size={14} aria-hidden="true" />
            </button>
            {conversation && (
              <button ref={moreButton} type="button" className="icon-btn cdock__tool" aria-haspopup="menu" aria-expanded={menu !== null} aria-label={c.more} title={c.more}
                onClick={event => setMenu(menu ? null : anchorOf(event.currentTarget))}>
                <Ellipsis size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
      {summonOpen && <QuickSummonBar draftKey={key} onClose={() => setSummonOpen(false)} />}
      {!role && nativeTarget && openedFor === nativeTarget.id && <div className="cdock__notes"><NativeOpenNote session={nativeTarget} /></div>}
      {/* Quick chat's own read: said only where it is the one you talk to. */}
      {!role && state.snapshotFailure && !state.snapshot && (
        <p className="cdock__banner" role="alert">
          <TriangleAlert size={13} aria-hidden="true" /><span>{c.unreachable} <ReasonText reason={companionFailure(asApiFailure(state.snapshotFailure), t)} /></span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void companionStore.refreshSnapshot()}><RefreshCw size={13} aria-hidden="true" />{c.retry}</button>
        </p>
      )}
      {threadChat ? <ThreadChatPane key={threadChat.preview.fromNote.noteId} chat={threadChat} /> : sideTarget && sideTarget.kind !== 'assistant'
        ? sideTarget.kind === 'clicky'
          ? <ClickyChatPane currentPageLabel={page.short ?? page.label} focusSeq={state.focusSeq} />
          : sideTarget.kind === 'new-agent'
            ? (
              <NewAgentSidePane
                overview={overview}
                reconnecting={t3Overview.reconnecting}
                onRefreshOverview={() => t3Overview.refresh(true)}
                onReconnect={t3Overview.reconnect}
              />
            )
            : sideTarget.kind === 'group'
              ? (
                <WhatsAppGroupView
                  key={sideTarget.roomId}
                  roomId={sideTarget.roomId}
                  compact
                  overview={overview}
                  prefs={t3Prefs}
                  currentPageLabel={page.short ?? page.label}
                  currentPagePath={typeof window !== 'undefined' ? window.location.pathname + window.location.search : null}
                />
              )
              : sideTarget.kind === 't3'
                ? (
                  <T3SideChannelPane
                    key={sideTarget.threadId}
                    threadId={sideTarget.threadId}
                    overview={overview}
                    prefs={t3Prefs}
                    reconnecting={t3Overview.reconnecting}
                    onRefreshOverview={() => t3Overview.refresh(true)}
                    onReconnect={t3Overview.reconnect}
                  />
                )
                : sideTarget.kind === 'loading'
                  ? <p className="nchat-wait rpane-role__wait" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.common.loading}</p>
                  : <T3SideChannelOffline reconnecting={t3Overview.reconnecting} onReconnect={t3Overview.reconnect} />
        : view === 'list'
        ? <ChatList state={state} onPick={() => setView('chat')} />
        : view === 'team'
          ? <TeamView conversation={conversation} coordination={coordination} agentId={state.teamAgentId} />
          : <>
            <TeamStrip snapshot={coordination.data} />
            <Transcript state={state} conversation={conversation} turns={turns} draftKey={key} coordination={coordination.data} />
            <Composer state={state} draftKey={key} conversation={conversation} segment={segment} page={page} running={runningTurn} />
          </>}
      {menu && <ActionMenu anchor={menu} label={c.more} entries={menuEntries} onClose={focus => { setMenu(null); if (focus) moreButton.current?.focus(); }} />}
      <GroupCreateDialog
        key={groupModalSeq}
        open={groupModalOpen}
        threads={t3Threads}
        prefs={t3Prefs}
        onClose={() => setGroupModalOpen(false)}
        onCreated={created => {
          setGroupModalOpen(false);
          setRecipient(groupRecipientId(created.id));
        }}
      />
    </aside>
  );
}

function statusOf(turn: CompanionTurn, live: LiveTurn | undefined): CompanionTurn['status'] {
  if (isTerminal(turn.status)) return turn.status;
  return live?.turn.status ?? turn.status;
}

/** The turn's code as last read; while it runs, `COMPANION_STOPPING` says a stop is under way. */
function errorOf(turn: CompanionTurn, live: LiveTurn | undefined): string | null {
  if (isTerminal(turn.status)) return turn.error;
  return live ? live.turn.error : turn.error;
}

const liveStatus = (state: CompanionState, turn: CompanionTurn) => statusOf(turn, state.live[turn.id]);
const liveError = (state: CompanionState, turn: CompanionTurn) => errorOf(turn, state.live[turn.id]);

function TitleField({ conversation, onDone }: { conversation: CompanionConversation; onDone: () => void }) {
  const { t } = useI18n();
  const { notify } = useUi();
  // A private name is not put back on screen in the rename field while private text is hidden (lib/privateName).
  const [value, setValue] = useState(() => privateName(conversation.title) === conversation.title ? conversation.title : '');
  const settled = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const finish = (save: boolean) => {
    if (settled.current) return;
    settled.current = true;
    const title = value.replace(/\s+/g, ' ').trim();
    if (save && title && title !== conversation.title) {
      companionStore.rename(conversation.id, title).catch((error: unknown) => {
        const known = toFailure(error);
        notify({ tone: 'danger', title: m => m.companion.renameFailed, detail: m => reasonLine(companionFailure(known, m), m) });
      });
    }
    onDone();
  };
  return (
    <input ref={input} className="rename__input cdock__rename" value={value} maxLength={180} aria-label={t.companion.renameLabel}
      onChange={event => setValue(event.target.value)} onBlur={() => finish(true)}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      }} />
  );
}

/* ───────────── Chats ───────────── */

function ChatList({ state, onPick }: { state: CompanionState; onPick: () => void }) {
  const { t, f } = useI18n();
  const c = t.companion;
  const now = useNow();
  const list = [...(state.snapshot?.conversations ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  // Each chat's team at a glance; read while this list is open, never otherwise.
  const overview = useCoordinationOverview(true);
  const teams = new Map((overview.data?.conversations ?? []).map(snapshot => [snapshot.conversationId, snapshot.agents] as const));
  return (
    <div className="clist">
      <button type="button" className="clist__new" onClick={() => { companionStore.select(null); onPick(); companionStore.focusComposer(); }}>
        <Plus size={14} aria-hidden="true" />{c.newChat}
      </button>
      {list.length === 0
        ? <p className="clist__empty">{c.listEmpty}</p>
        : (
          <ul className="clist__items" aria-label={c.chats}>
            {list.map(conversation => (
              <li key={conversation.id}>
                <button type="button" className={`clist__item${conversation.id === state.activeId ? ' is-current' : ''}`}
                  aria-current={conversation.id === state.activeId ? 'true' : undefined}
                  onClick={() => { companionStore.select(conversation.id); onPick(); }}>
                  <ProviderGlyph provider={conversation.provider} size={13} />
                  <ListTitle title={conversation.title || c.untitled} />
                  {state.unreadChats.includes(conversation.id) && (
                    <span className="companion-launch__dot is-unread clist__unread" title={c.listUnread}><span className="sr-only">{c.listUnread}</span></span>
                  )}
                  <TeamCount agents={teams.get(conversation.id) ?? []} />
                  {conversation.activeTurnId
                    ? <span className="clist__running"><LoaderCircle size={11} className="spin" aria-hidden="true" />{c.listAnswering}</span>
                    : <time className="clist__time" dateTime={conversation.updatedAt}>{f.shortTime(conversation.updatedAt, now)}</time>}
                </button>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

function TeamCount({ agents }: { agents: CoordinationSnapshot['agents'] }) {
  const { t } = useI18n();
  if (!agents.length) return null;
  const busy = agents.filter(isBusy).length;
  const label = t.companion.team.list(agents.length, busy);
  return (
    <span className={`clist__team${busy ? ' is-busy' : ''}`} title={label}>
      <Users size={11} aria-hidden="true" />{agents.length}<span className="sr-only">, {label}</span>
    </span>
  );
}

/* ───────────── Transcript ───────────── */

function Transcript({ state, conversation, turns, draftKey, coordination }: {
  state: CompanionState; conversation: CompanionConversation | null; turns: CompanionTurn[]; draftKey: string; coordination: CoordinationSnapshot | null;
}) {
  const reveal = useReveal(), privacyRevision = usePrivacyRevision();
  const { t } = useI18n();
  const c = t.companion;
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const entry = state.activeId ? state.details[state.activeId] : undefined;
  const send = state.sends[draftKey];
  const segments = new Map((conversation?.segments ?? []).map(segment => [segment.id, segment] as const));
  const lastReply = turns.length ? `${turns.at(-1)!.id}:${(state.live[turns.at(-1)!.id]?.reply ?? turns.at(-1)!.reply).length}` : '';
  const finished = turns.filter(turn => isTerminal(turn.status)).length;
  // Only whether the draft is empty reaches the turns: typing does not re-render them.
  const draftEmpty = !(state.drafts[draftKey]?.text.trim());

  // Follows the answer as it is written, unless you scrolled up to read.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atBottom.current) element.scrollTop = element.scrollHeight;
  }, [lastReply, turns.length, send?.phase, state.activeId]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    setShowJump(!atBottom.current);
  };

  const status = turns.find(turn => !isTerminal(liveStatus(state, turn)));
  return (
    <div className="ctranscript-wrap">
      <div ref={scroller} className="ctranscript" onScroll={onScroll}>
        {entry?.detail?.hasMore && (
          <button type="button" className="btn btn--ghost btn--sm ctranscript__older" disabled={entry.loading}
            onClick={() => state.activeId && void companionStore.loadDetail(state.activeId, true)}>
            {entry.loading && entry.older ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : null}{c.turn.older}
          </button>
        )}
        {entry?.failure && !entry.detail && (
          <p className="cdock__banner" role="alert">
            <TriangleAlert size={13} aria-hidden="true" /><span><ReasonText reason={companionFailure(asApiFailure(entry.failure), t)} /></span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => state.activeId && void companionStore.loadDetail(state.activeId)}>{c.retry}</button>
          </p>
        )}
        {turns.length === 0 && !send && !entry?.loading && <Intro state={state} />}
        {entry?.loading && !entry.detail && <div className="ctranscript__loading"><span className="skeleton" style={{ width: '70%', height: 14 }} /><span className="skeleton" style={{ width: '90%', height: 14, marginTop: 10 }} /></div>}
        {turns.map((turn, position) => {
          const previous = turns[position - 1];
          const segment = segments.get(turn.segmentId) ?? null;
          return (
            <Fragment key={turn.id}>
              {(!previous || previous.segmentId !== turn.segmentId) && <SegmentDivider segment={segment} turn={turn} first={!previous && position === 0 && !entry?.detail?.hasMore} />}
              <Turn reveal={reveal} turn={turn} live={state.live[turn.id]} conversationId={conversation?.id ?? turn.conversationId} draftKey={draftKey} draftEmpty={draftEmpty}
                coordination={coordination} />
            </Fragment>
          );
        })}
        {send && <PendingMessage send={send} />}
      </div>
      {showJump && (
        <button type="button" className="ctranscript__jump" onClick={() => { const element = scroller.current; if (element) element.scrollTop = element.scrollHeight; }}>
          <ArrowDown size={13} aria-hidden="true" />{c.turn.jump}
        </button>
      )}
      {/* Said once per change, not per streamed word. */}
      <p className="sr-only" role="status" aria-live="polite">
        {status
          ? liveError(state, status) === 'COMPANION_STOPPING' ? c.turn.stopping
            : liveStatus(state, status) === 'preparing' ? c.turn.preparing(providerName(status.provider, t)) : c.turn.running
          : finished ? c.turn.done : ''}
      </p>
    </div>
  );
}

function Intro({ state }: { state: CompanionState }) {
  const { t } = useI18n();
  const c = t.companion;
  return (
    <div className="cintro">
      <p className="cintro__title">{c.emptyTitle}</p>
      {/* Only an unavailable provider is worth a line here; everything else shows in the composer. */}
      {state.snapshot?.providers.filter(provider => !provider.available).map(provider => (
        <p key={provider.provider} className="cintro__down">
          {c.provider.unavailable(providerName(provider.provider, t), companionReason(provider.reason, t)?.text ?? null)}
        </p>
      ))}
    </div>
  );
}

function SegmentDivider({ segment, turn, first }: { segment: CompanionSegment | null; turn: CompanionTurn; first: boolean }) {
  const { t } = useI18n();
  const s = t.companion.segment;
  const provider = providerName(segment?.provider ?? turn.provider, t);
  const nativeId = segment?.nativeId ?? turn.nativeId;
  const copied = segment?.seed.kind === 'chat-copy' ? segment.seed : null;
  return (
    <div className={`csegment${first ? ' is-first' : ''}`} role="separator" aria-label={copied ? s.continued(provider) : s.start(provider)}>
      <span className="csegment__line" aria-hidden="true" />
      <span className="csegment__text">
        <ProviderGlyph provider={segment?.provider ?? turn.provider} size={12} />
        <span>{copied ? s.continued(provider) : s.start(provider)}</span>
        {nativeId
          ? <span className="csegment__id"><code title={nativeId}>{nativeId.slice(0, 8)}</code><CopyButton value={nativeId} label={s.copyId(nativeId)} /></span>
          : <span className="csegment__pending">{s.pendingId}</span>}
        {copied && <span className="csegment__copy">{s.copied(copied.messages, copied.truncated)}</span>}
      </span>
      <span className="csegment__line" aria-hidden="true" />
    </div>
  );
}

/**
 * One exchange. Your message is a bubble on the right with its receipts; the
 * answer is plain text under a quiet provider line. Memoized: only the turn
 * being written (its `live` entry) re-renders while an answer streams.
 */
const Turn = memo(function Turn({ turn, live, conversationId, draftKey, draftEmpty, coordination }: {
  turn: CompanionTurn; live: LiveTurn | undefined; conversationId: string; draftKey: string; draftEmpty: boolean; coordination: CoordinationSnapshot | null;
  /** Not read here: a change renders the turn again, so its receipts and result line follow the reveal (lib/privacy). */
  reveal: boolean;
}) {
  const { t, f } = useI18n();
  const c = t.companion;
  const { notify } = useUi();
  const now = useNow();
  const status = statusOf(turn, live);
  const reply = isTerminal(turn.status) ? turn.reply : live?.reply ?? turn.reply;
  const context = turn.context ?? (live?.turn.context ? { ...live.turn.context, text: '' } : null);
  const provider = providerName(turn.provider, t);
  const [requesting, setRequesting] = useState(false);
  const code = errorOf(turn, live);
  // Stopping is a normal state: the turn stays busy until its native process has really ended.
  const stopping = !isTerminal(status) && code === 'COMPANION_STOPPING';
  const reason: Reason | null = code && code !== 'COMPANION_STOPPING' ? companionReason(code, t) : null;
  const stoppedByYou = status === 'interrupted' && code === 'COMPANION_STOPPED';

  async function stop() {
    setRequesting(true);
    try { await companionStore.stop(conversationId, turn.id); }
    catch (error) { const known = toFailure(error); notify({ tone: 'danger', title: m => m.companion.turn.stopFailed, detail: m => reasonLine(companionFailure(known, m), m) }); }
    finally { setRequesting(false); }
  }

  /**
   * Puts the message and its subject back in the composer; sending it is a new
   * request, by you, with a fresh capture of the page you are on then.
   */
  function sendAgain() {
    // An agent's result is never put in your composer as if you had written it.
    if (turn.origin || live?.turn.origin) return;
    companionStore.updateDraft(draftKey, {
      text: turn.text,
      subject: turn.context?.ref ?? null,
      subjectLabel: turn.context?.title ?? null,
      provider: turn.provider,
      startedOn: null,
    });
    companionStore.focusComposer();
  }
  const pageReceipt = turn.page ?? (live?.turn.page ? { ...live.turn.page, text: '' } : null);
  const capture = live?.turn.capture?.notCaptured ? live.turn.capture : turn.capture ?? live?.turn.capture;
  // The live update may carry the origin before the stored turn is read again.
  const origin = turn.origin ?? live?.turn.origin;
  const actions = actionsOfTurn(coordination, turn.id);

  return (
    <article className={`cturn cturn--${stopping ? 'stopping' : stoppedByYou ? 'stopped' : status}${origin ? ' cturn--result' : ''}`}>
      {origin
        ? <ResultOrigin turn={{ ...turn, origin }} snapshot={coordination} />
        : (
          <div className="cturn__you">
            {/* First for assistive technology; shown under the bubble. */}
            <p className="cturn__meta cturn__meta--you"><span className="sr-only">{c.turn.you}</span><time dateTime={turn.createdAt} title={f.fullDateTime(turn.createdAt)}>{f.shortTime(turn.createdAt, now)}</time></p>
            <PrivateGuard fields={[turn.text]}><div className="cturn__bubble">{turn.text}</div></PrivateGuard>
            {capture && <CaptureReceipt capture={capture} />}
            {/* The camera mark already says which page went: the paperclip stays only for an older message without a capture, or a separate subject. */}
            {(context || (pageReceipt && !capture)) && <Attached page={capture ? null : pageReceipt} context={context} />}
          </div>
        )}
      <div className="cturn__reply">
        <p className="cturn__meta">
          <ProviderGlyph provider={turn.provider} size={12} /><span className="cturn__who">{provider}</span>
          <span className={`cturn__status cturn__status--${stopping ? 'stopping' : stoppedByYou ? 'stopped' : status}`}>
            {stopping ? c.turn.stopping
              : status === 'preparing' ? c.turn.preparing(provider) : status === 'running' ? c.turn.running
                : status === 'failed' ? c.turn.failed : status === 'interrupted' ? c.turn.interrupted : null}
          </span>
          {live?.failed && !isTerminal(status) && <span className="cturn__status">{c.turn.reconnecting}</span>}
        </p>
        {reply
          ? <PrivateGuard fields={[reply]}><Markdown text={reply} className={`cturn__text md--chat${status === 'running' && !stopping ? ' is-streaming' : ''}`} stream={status === 'running' && !stopping} /></PrivateGuard>
          : !isTerminal(status) && !stopping && <p className="cturn__waiting" aria-hidden="true"><i /><i /><i /></p>}
        {stopping && <p className="cturn__note" role="note">{c.turn.stoppingHint}</p>}
        {status === 'failed' && <p className="cturn__error" role="note"><ReasonText reason={reason ?? { text: t.companion.errorGeneric, detail: null }} /></p>}
        {status === 'interrupted' && (
          <p className={stoppedByYou ? 'cturn__note' : 'cturn__error'} role="note">
            {reason ? <ReasonText reason={reason} /> : c.turn.interruptedText}
          </p>
        )}
        {status === 'completed' && reason && <p className="cturn__note" role="note"><ReasonText reason={reason} /></p>}
        <TurnReceipts actions={actions} snapshot={coordination} />
        <div className="cturn__actions">
          {!isTerminal(status) && (stopping
            ? (
              <button type="button" className="btn btn--secondary btn--sm" disabled title={c.turn.stoppingHint}>
                <LoaderCircle size={13} className="spin" aria-hidden="true" />{c.turn.stopping}
              </button>
            )
            : (
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => void stop()} disabled={requesting}>
                {requesting ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Square size={12} aria-hidden="true" />}{c.composer.stop}
              </button>
            ))}
          {status === 'completed' && reply && <PrivateGuard fields={[reply]}><CopyButton value={reply} label={c.turn.copy} /></PrivateGuard>}
          {/* An automatic follow-up was never yours to send again. */}
          {(status === 'failed' || status === 'interrupted') && !origin && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={sendAgain} disabled={!draftEmpty} title={draftEmpty ? c.turn.sendAgainHint : c.turn.sendAgainBusy}>
              <RefreshCw size={13} aria-hidden="true" />{c.turn.sendAgain}
            </button>
          )}
        </div>
      </div>
    </article>
  );
});

/**
 * What left with your message, behind one small icon: no line under the
 * bubble. Opening it shows the page and the subject exactly as they were sent.
 */
function Attached({ page, context }: { page: CompanionPageContext | null; context: CompanionContext | null }) {
  const { t } = useI18n();
  const label = t.companion.receipt.attached(Boolean(context));
  return (
    <details className="cattached">
      <summary aria-label={label} title={label}><Paperclip size={12} aria-hidden="true" /></summary>
      <div className="cturn__receipts">
        {page && <PageReceipt page={page} />}
        {context && <Receipt context={context} />}
      </div>
    </details>
  );
}

function contextCounts(context: Pick<CompanionContext, 'messageCount' | 'truncated'>, m: Messages) {
  return m.companion.attach.messages(context.messageCount, context.truncated);
}

/** What one send attached, fixed at that moment; the exact text once the answer is complete. */
function Receipt({ context }: { context: CompanionContext }) {
  const { t, f } = useI18n();
  const r = t.companion.receipt;
  const now = useNow();
  const kind = t.companion.attach.kindTitle[context.ref.kind];
  // What was attached goes through the privacy gate like its chip (lib/privacy).
  const { masked } = usePrivateText([context.title, context.text, context.url]);
  const title = masked ? t.privacy.label : context.title;
  return (
    <details className="creceipt">
      <summary aria-label={r.toggle(`${kind} · ${title}`)}>
        <Paperclip size={12} aria-hidden="true" />
        <span className="creceipt__kind">{kind}</span>
        <span className="creceipt__title">{title}</span>
        <span className="creceipt__count">{contextCounts(context, t)}</span>
        {context.updatedSincePreview && <span className="creceipt__flag">{r.updated}</span>}
      </summary>
      <div className="creceipt__body">
        <p className="creceipt__facts">
          <span>{r.captured(f.relativeTime(context.capturedAt, now))}</span>
          {context.reused && <span>{r.reused}</span>}
          {masked ? null : context.url.startsWith('/')
            ? <Link to={context.url} className="subtle-link">{r.open}<ArrowUpRight size={12} aria-hidden="true" /></Link>
            : <a href={context.url} className="subtle-link" target="_blank" rel="noreferrer noopener">{r.open}<ArrowUpRight size={12} aria-hidden="true" /></a>}
        </p>
        <p className="creceipt__label"><FileText size={12} aria-hidden="true" />{r.sent}</p>
        {masked ? <p className="muted">{t.privacy.content}</p> : context.text ? <pre className="creceipt__text">{context.text}</pre> : <p className="muted">{r.pending}</p>}
      </div>
    </details>
  );
}

/** Where you were when this message left, fixed then: the page, what it listed, what could not be read. */
function PageReceipt({ page }: { page: CompanionPageContext }) {
  const { t, f } = useI18n();
  const r = t.companion.receipt;
  const p = t.companion.page;
  const now = useNow();
  const name = pageName(page.ref, t);
  const mismatch = page.mismatch ? p.mismatch[page.mismatch] ?? null : null;
  return (
    <details className="creceipt creceipt--page">
      <summary aria-label={r.toggle(p.receipt(name))}>
        <FileText size={12} aria-hidden="true" />
        <span className="creceipt__kind">{p.line}</span>
        <span className="creceipt__title">{name}</span>
        {(page.items > 0 || page.truncated) && <span className="creceipt__count">{p.items(page.items, page.truncated)}</span>}
        {mismatch && <span className="creceipt__flag">{mismatch}</span>}
        {!mismatch && page.updatedSincePreview && <span className="creceipt__flag">{r.updated}</span>}
      </summary>
      <div className="creceipt__body">
        <p className="creceipt__facts">
          <span>{r.captured(f.relativeTime(page.capturedAt, now))}</span>
          {page.reused && <span>{r.reused}</span>}
          <Link to={page.path} className="subtle-link">{r.open}<ArrowUpRight size={12} aria-hidden="true" /></Link>
        </p>
        <p className="creceipt__label"><FileText size={12} aria-hidden="true" />{r.sent}</p>
        {page.text ? <pre className="creceipt__text">{page.text}</pre> : <p className="muted">{r.pending}</p>}
      </div>
    </details>
  );
}

function CaptureReceipt({ capture }: { capture: PageCapture }) {
  const { t } = useI18n();
  const c = t.companion.capture;
  const [open, setOpen] = useState(false);
  const { masked } = usePrivateText([capture.title, capture.url]);
  const title = masked ? t.privacy.label : capture.title;
  const image = masked ? undefined : capture.image;
  const missing = capture.notCaptured === 'mail' ? c.mail : capture.notCaptured === 'external' ? c.external : c.failed;
  return (
    <div className="ccapture" data-page-capture>
      {image ? <button type="button" className="ccapture__open" onClick={() => setOpen(true)} title={c.open}>
        <Camera size={14} aria-hidden="true" /><span>{title}</span>
      </button> : <span className="ccapture__missing">{missing}</span>}
      <Dialog open={open && !!image} onClose={() => setOpen(false)} title={title} size="lg" className="ccapture-dialog">
        <div className="dialog__body">
          {image && <img className="ccapture__image" src={`data:image/jpeg;base64,${image.data}`} alt={c.alt(title)} width={image.width} height={image.height} />}
          <p className="ccapture__where">{masked ? t.privacy.content : capture.url}</p>
          <time dateTime={capture.at}>{capture.at}</time>
        </div>
      </Dialog>
    </div>
  );
}

function PendingMessage({ send }: { send: PendingSend }) {
  const { t } = useI18n();
  const s = t.companion.send;
  if (send.phase === 'refused') return null;
  return (
    <div className={`cpending cpending--${send.phase}`} role={send.phase === 'unconfirmed' ? 'alert' : 'status'}>
      <div className="cturn__bubble">{send.input.text}</div>
      {send.phase === 'unconfirmed' && send.input.capture && <CaptureReceipt capture={send.input.capture} />}
      {send.phase === 'sending'
        ? <p className="cpending__state"><LoaderCircle size={13} className="spin" aria-hidden="true" />{s.sending}</p>
        : (
          <div className="cpending__state">
            <TriangleAlert size={13} aria-hidden="true" />
            <span>{s.unconfirmed}{send.failure && <span className="muted"> <ReasonText reason={companionFailure(asApiFailure(send.failure), t)} /></span>}</span>
            <button type="button" className="btn btn--secondary btn--sm" title={s.retryHint} onClick={() => companionStore.retry(send.key)}>{s.retry}</button>
            <button type="button" className="btn btn--ghost btn--sm" title={s.keepHint} onClick={() => companionStore.discard(send.key)}>{s.keep}</button>
          </div>
        )}
    </div>
  );
}

/* ───────────── Composer ───────────── */

/** Privacy-filtered @agent targets: private conversation labels are masked through usePrivateLabels and never matched by raw ID. */
function useMentionTargets(query: string | null) {
  const { t } = useI18n();
  const c = t.companion;
  const { index } = useWorkspace();
  const { entries } = useMainAgents();
  const rawNames = (entries ?? []).map(entry => mainAgentNameRaw(entry, t, index.sessions.get(entry.sessionId)));
  const hidden = usePrivateLabels(rawNames);
  if (query === null) return [];
  const labelById = new Map<string, string>();
  const maskedIds = new Set<string>();
  (entries ?? []).forEach((entry, at) => {
    const isHidden = Boolean(hidden[at]);
    if (isHidden) maskedIds.add(entry.id);
    labelById.set(entry.id, isHidden ? t.privacy.conversation : rawNames[at]);
  });
  return filterAgentTargets(
    entries,
    query,
    entry => labelById.get(entry.id) ?? t.privacy.conversation,
    t.mainAgents.directory.assistantOption,
    c.composer.mentionAssistantSub,
    entry => entryRole(entry) ? t.mainAgents.directory.agentsGroup : c.composer.mentionAgentSub,
    entry => maskedIds.has(entry.id),
  );
}

/** Browser Web Speech dictation with strict generation guard, handler detachment, and abort on cleanup/close/send. */
function useVoiceDictation(args: {
  disabled: boolean;
  locale: string;
  unavailableText: string;
  deniedText: string;
  onTranscript: (spoken: string) => void;
}) {
  const speechRef = useRef<InstanceType<NonNullable<ReturnType<typeof speechRecognition>>> | null>(null);
  const tokenRef = useRef(0);
  const onTranscriptRef = useRef(args.onTranscript);
  onTranscriptRef.current = args.onTranscript;
  const [recording, setRecording] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);

  function stop(abort = false) {
    tokenRef.current += 1;
    const current = speechRef.current;
    speechRef.current = null;
    if (current) {
      current.onresult = null;
      current.onerror = null;
      current.onend = null;
      try {
        if (abort && typeof current.abort === 'function') current.abort();
        else current.stop();
      } catch { /* ignore */ }
    }
    setRecording(false);
  }

  useEffect(() => () => stop(true), []);

  function toggle() {
    if (args.disabled) return;
    if (recording) { stop(false); playSound('tick'); return; }
    const Speech = speechRecognition();
    if (!Speech) { setVoiceNote(args.unavailableText); return; }
    stop(true);
    setVoiceNote(null);
    const token = tokenRef.current;
    try {
      const speech = new Speech();
      speech.lang = dictationLocale(args.locale, typeof navigator !== 'undefined' ? navigator.languages : []);
      speech.onresult = event => {
        if (tokenRef.current !== token || speechRef.current !== speech) return;
        const spoken: string[] = [];
        for (let i = 0; i < event.results.length; i += 1) {
          const item = event.results[i]?.[0]?.transcript;
          if (item) spoken.push(item.trim());
        }
        if (spoken.length) onTranscriptRef.current(spoken.join(' '));
      };
      speech.onerror = () => {
        if (tokenRef.current !== token || speechRef.current !== speech) return;
        setVoiceNote(args.deniedText);
        stop(true);
      };
      speech.onend = () => {
        if (tokenRef.current !== token || speechRef.current !== speech) return;
        speechRef.current = null;
        setRecording(false);
      };
      speechRef.current = speech;
      speech.start();
      setRecording(true);
      playSound('pop');
    } catch {
      setVoiceNote(args.deniedText);
      stop(true);
    }
  }

  return { recording, voiceNote, toggle, stop };
}

/** Shared @agent switcher & voice quick-summon bar available across Assistant, Role, and ThreadChat panes. */
function QuickSummonBar({ draftKey, onClose }: { draftKey: string; onClose: () => void }) {
  const { t } = useI18n();
  const c = t.companion;
  const observer = isObserver();
  const state = useCompanion();
  const existingDraftRef = useRef('');
  existingDraftRef.current = state.drafts[draftKey]?.text ?? '';
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const targets = useMentionTargets(query);
  const safeIndex = targets.length > 0 ? Math.min(activeIndex, targets.length - 1) : 0;

  const voice = useVoiceDictation({
    disabled: observer,
    locale: t.locale,
    unavailableText: c.composer.voiceUnavailable,
    deniedText: c.composer.voiceDenied,
    onTranscript: spoken => {
      closeThreadChat();
      setRecipient(ASSISTANT);
      const existing = existingDraftRef.current;
      companionStore.updateDraft(draftKey, { text: appendDictation(existing, spoken, 16000) });
      onClose();
      companionStore.focusComposer();
    },
  });

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => { setActiveIndex(0); }, [query]);

  function pick(targetId: string) {
    voice.stop(true);
    closeThreadChat();
    setRecipient(targetId);
    playSound('tick');
    onClose();
    if (targetId === ASSISTANT) companionStore.focusComposer();
  }

  return (
    <div className="csummon" role="region" aria-label={c.composer.summonToggle}>
      <div className="csummon__row">
        <input
          ref={inputRef}
          type="text"
          className="csummon__input"
          role="combobox"
          aria-expanded={targets.length > 0}
          aria-controls={targets.length > 0 ? listId : undefined}
          aria-activedescendant={targets.length > 0 ? `${listId}-${safeIndex}` : undefined}
          aria-label={c.composer.summonToggle}
          placeholder={c.composer.summonPlaceholder}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'ArrowDown' && targets.length > 0) { e.preventDefault(); setActiveIndex(i => (i + 1) % targets.length); return; }
            if (e.key === 'ArrowUp' && targets.length > 0) { e.preventDefault(); setActiveIndex(i => (i - 1 + targets.length) % targets.length); return; }
            if ((e.key === 'Enter' || e.key === 'Tab') && targets.length > 0 && !e.nativeEvent.isComposing) { e.preventDefault(); pick(targets[safeIndex].id); return; }
            if (e.key === 'Escape') { e.preventDefault(); voice.stop(true); onClose(); }
          }}
        />
        {!observer && (
          <button type="button" className={`icon-btn icon-btn--sm ccompose__mic${voice.recording ? ' is-recording' : ''}`}
            aria-pressed={voice.recording} aria-label={voice.recording ? c.composer.voiceStop : c.composer.voiceStart}
            title={voice.recording ? c.composer.voiceStop : c.composer.voiceStart} onClick={voice.toggle}>
            {voice.recording ? <MicOff size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
          </button>
        )}
        <button type="button" className="icon-btn icon-btn--sm" aria-label={c.close} onClick={() => { voice.stop(true); onClose(); }}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      {voice.voiceNote && <p className="ccompose__note is-warn" role="status">{voice.voiceNote}</p>}
      {targets.length > 0 && (
        <div id={listId} className="ccompose__mentions" role="listbox" aria-label={c.composer.mentionTitle}>
          {targets.map((item, idx) => (
            <button
              key={item.id}
              id={`${listId}-${idx}`}
              type="button"
              role="option"
              aria-selected={idx === safeIndex}
              className={`ccompose__mention${idx === safeIndex ? ' is-active' : ''}`}
              onMouseDown={e => e.preventDefault()}
              onClick={() => pick(item.id)}
            >
              <span className="ccompose__mention-label">@{item.label}</span>
              <span className="ccompose__mention-sub">{item.subtitle}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Composer({ state, draftKey, conversation, segment, page, running }: {
  state: CompanionState; draftKey: string; conversation: CompanionConversation | null; segment: CompanionSegment | null; page: CurrentPage; running: CompanionTurn | null;
}) {
  const { t } = useI18n();
  const c = t.companion;
  const { index, snapshot, status: boardStatus } = useWorkspace();
  /*
   * The assistant reads its chats and takes a draft from the first paint. A
   * send carries the page you are on, which the board can only describe once
   * its workspace is read: until then Send waits, and says why.
   */
  const boardPending = snapshot === null;
  const { byId } = useAttention();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const observer = isObserver();
  const [mentionIndex, setMentionIndex] = useState(0);
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissedMention, setDismissedMention] = useState<string | null>(null);
  const draftTextRef = useRef('');
  const draft = state.drafts[draftKey] ?? EMPTY_DRAFT;
  const send = state.sends[draftKey];
  const subject = draft.subject;
  const preview = useResource(subject ? `companion-context:${subjectKey(subject)}` : null, (_key, signal) => api.companionContext(subject!, signal));
  const segmentProvider = segment?.provider ?? conversation?.provider ?? null;
  const provider: CompanionProvider = draft.provider ?? segmentProvider ?? state.lastProvider;
  const availability = state.snapshot?.providers.find(item => item.provider === provider);
  const unavailable = availability && !availability.available ? availability : null;
  const switching = conversation !== null && segmentProvider !== null && provider !== segmentProvider;
  const question = subject?.kind === 'question' ? byId.get(subject.id) ?? null : null;
  const practice = question ? documentOf(question)?.purpose === 'practice' : false;
  const label = subject ? (preview.data?.title ?? draft.subjectLabel ?? labelFor(subject, index, byId, t, page.titles)) : null;
  // Started about something else, on another page, with nothing attached: offered once, never applied on its own.
  const startedHint = draft.text.trim() !== '' && !subject && draft.startedOn && !sameSubject(draft.startedOn.ref, page.subject) ? draft.startedOn : null;
  // A label stored with the draft (startedOn) or read from the page is gated when shown, never trusted as stored
  // (lib/privateName): a draft started while private text showed keeps its raw label for the attach itself only.
  const startedLabel = startedHint ? privateName(startedHint.label) : null;
  const pageSubjectLabel = privateNameOrNull(page.subjectLabel);
  const pendingBlocks = send?.phase === 'sending' || send?.phase === 'unconfirmed';
  // Every chat has a segment from its creation; if one arrives without, nothing is sent until it is read again.
  const segmentMissing = conversation !== null && segment === null;
  // A subject you chose must be readable; the page is sent even when only partly readable, and says so.
  const blocked = !draft.text.trim() || running !== null || pendingBlocks || unavailable !== null || segmentMissing || boardPending
    || (subject !== null && ((preview.loading && !preview.data) || preview.error !== null));

  // Asked to take focus (opening, "Ask about this", a new chat).
  useEffect(() => { textarea.current?.focus(); }, [state.focusSeq, draftKey]);

  // Grows with the text, up to a third of the panel.
  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 220)}px`;
  }, [draft.text]);

  draftTextRef.current = draft.text;
  const activeCaret = caret ?? draft.text.length;
  const rawMentionMatch = parseAgentMention(draft.text, activeCaret);
  const mentionKey = rawMentionMatch ? `${rawMentionMatch.start}:${rawMentionMatch.end}:${rawMentionMatch.query}` : null;
  const mentionMatch = mentionKey && mentionKey !== dismissedMention ? rawMentionMatch : null;
  const mentionTargets = useMentionTargets(mentionMatch ? mentionMatch.query : null);
  const safeMentionIndex = mentionTargets.length > 0 ? Math.min(mentionIndex, mentionTargets.length - 1) : 0;

  const voice = useVoiceDictation({
    disabled: observer,
    locale: t.locale,
    unavailableText: c.composer.voiceUnavailable,
    deniedText: c.composer.voiceDenied,
    onTranscript: spoken => change(appendDictation(draftTextRef.current, spoken, 16000)),
  });
  const recording = voice.recording;
  const voiceNote = voice.voiceNote;

  useEffect(() => { setMentionIndex(0); }, [mentionMatch?.query]);
  useEffect(() => { if (!mentionKey) setDismissedMention(null); }, [mentionKey]);
  // Abort active dictation whenever the dock closes or the user switches drafts/conversations.
  useEffect(() => { voice.stop(true); }, [draftKey, state.open]);

  function chooseMention(targetId: string) {
    voice.stop(true);
    if (mentionMatch) change(stripAgentMention(draft.text, mentionMatch));
    setDismissedMention(null);
    closeThreadChat();
    setRecipient(targetId);
    playSound('tick');
    companionStore.focusComposer();
  }

  function syncCaret(el: HTMLTextAreaElement) {
    setCaret(el.selectionStart ?? el.value.length);
  }

  /** Typing never attaches anything. Starting a draft notes what the page was about, for the "Started on" hint only. */
  function change(text: string) {
    const patch: Partial<CompanionDraft> = { text };
    if (draft.text === '' && text !== '') patch.startedOn = page.subject ? { ref: page.subject, label: page.subjectLabel ?? page.subject.id } : null;
    if (text === '') patch.startedOn = null;
    companionStore.updateDraft(draftKey, patch);
  }

  function attach(ref: CompanionContextRef, refLabel: string | null) {
    companionStore.updateDraft(draftKey, { subject: ref, subjectLabel: refLabel, startedOn: null });
  }

  function submit() {
    if (blocked) return;
    if (recording) voice.stop(true);
    companionStore.send(draftKey, {
      subject, subjectRevision: preview.data?.revision ?? null,
      page: page.ref, pageRevision: null,
      provider,
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionTargets.length > 0) {
      if (event.key === 'ArrowDown') { event.preventDefault(); setMentionIndex(i => (i + 1) % mentionTargets.length); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); setMentionIndex(i => (i - 1 + mentionTargets.length) % mentionTargets.length); return; }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        chooseMention(mentionTargets[safeMentionIndex].id);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (mentionKey) setDismissedMention(mentionKey);
        return;
      }
    }
    if (event.key === 'Escape' && recording) { event.preventDefault(); voice.stop(true); return; }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  const refusal = send?.phase === 'refused' && send.failure ? send.failure : null;
  const refusalReason = refusal ? companionFailure(asApiFailure(refusal), t) : null;
  const reload = () => { if (conversation) void companionStore.loadDetail(conversation.id); };
  const remedy = refusal
    ? RELOAD_CODES.has(refusal.code) && conversation ? <button type="button" className="btn btn--ghost btn--sm" onClick={() => { reload(); companionStore.dismissRefusal(draftKey); }}>{c.send.reload}</button>
      : FRESH_CHAT_CODES.has(refusal.code) ? <button type="button" className="btn btn--ghost btn--sm" onClick={() => { companionStore.dismissRefusal(draftKey); companionStore.select(null); companionStore.focusComposer(); }}>{c.send.newChat}</button>
        : CONTEXT_CODES.has(refusal.code) && subject ? <button type="button" className="btn btn--ghost btn--sm" onClick={() => { companionStore.updateDraft(draftKey, { subject: null, subjectLabel: null }); companionStore.dismissRefusal(draftKey); }}>{c.send.removeAttachment}</button>
          : null
    : null;

  return (
    <form className="ccompose" onSubmit={event => { event.preventDefault(); submit(); }}>
      {refusalReason && (
        <div className="ccompose__alert" role="alert">
          <TriangleAlert size={13} aria-hidden="true" />
          <span><strong>{c.send.refused}.</strong> <ReasonText reason={refusalReason} /></span>
          {remedy}
          <button type="button" className="icon-btn icon-btn--sm" aria-label={c.send.dismiss} onClick={() => companionStore.dismissRefusal(draftKey)}><X size={13} aria-hidden="true" /></button>
        </div>
      )}
      {segmentMissing && (
        <div className="ccompose__alert" role="alert">
          <TriangleAlert size={13} aria-hidden="true" /><span>{c.send.segmentMissing}</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={reload}><RefreshCw size={13} aria-hidden="true" />{c.send.reload}</button>
        </div>
      )}

      <div className="ccompose__box">
        {/*
          * What this message carries, as one row of chips at the top of the field:
          * the subject you chose, an offer from where the draft started,
          * and + for what this page lets you attach. Hover or focus a chip to see
          * exactly what is sent.
          */}
        <div className="ccompose__context">
          <div className="cctx" role="group" aria-label={c.attach.row}>
            <div className="cctx__chips">
              {subject && (
                <SubjectChip subject={subject} label={label ?? c.attach.kindTitle[subject.kind]} preview={preview}
                  onRemove={() => companionStore.updateDraft(draftKey, { subject: null, subjectLabel: null })} />
              )}
              {startedHint && (
                <button type="button" className="cchip-ctx is-offer" onClick={() => attach(startedHint.ref, startedHint.label)}
                  aria-label={`${c.subject.startedOn(startedLabel!)}. ${c.subject.attachIt}`} title={c.subject.attachIt}>
                  <Plus size={13} aria-hidden="true" />{KIND_ICON[startedHint.ref.kind]}
                  <span className="cchip-ctx__label">{c.subject.startedOn(startedLabel!)}</span>
                </button>
              )}
            </div>
            <AttachButton entries={[
              ...(page.subject && !sameSubject(subject, page.subject) ? [{
                kind: 'item' as const, key: 'page-subject', icon: KIND_ICON[page.subject.kind], detail: pageSubjectLabel ?? undefined,
                label: subject ? c.attach.replace(c.attach.kinds[page.subject.kind]) : c.attach.attachPage(c.attach.kinds[page.subject.kind]),
                onSelect: () => attach(page.subject!, page.subjectLabel),
              }] : []),
              ...(startedHint ? [{
                kind: 'item' as const, key: 'started', icon: KIND_ICON[startedHint.ref.kind], label: c.subject.attachIt, detail: c.subject.startedOn(startedLabel!),
                onSelect: () => attach(startedHint.ref, startedHint.label),
              }] : []),
            ]} />
          </div>
          {preview.error && <p className="ccompose__note is-warn"><ReasonText reason={companionFailure(preview.error, t)} /> {c.attach.failedHelp}</p>}
          {practice && <p className="ccompose__note">{c.attach.practice}</p>}
        </div>

        {mentionTargets.length > 0 && (
          <div id={`${hintId}-mentions`} className="ccompose__mentions" role="listbox" aria-label={c.composer.mentionTitle}>
            {mentionTargets.map((item, idx) => (
              <button
                key={item.id}
                id={`${hintId}-mention-${idx}`}
                type="button"
                role="option"
                aria-selected={idx === safeMentionIndex}
                className={`ccompose__mention${idx === safeMentionIndex ? ' is-active' : ''}`}
                onMouseDown={event => event.preventDefault()}
                onClick={() => chooseMention(item.id)}
              >
                <span className="ccompose__mention-label">@{item.label}</span>
                <span className="ccompose__mention-sub">{item.subtitle}</span>
              </button>
            ))}
          </div>
        )}
        <label className="sr-only" htmlFor={`${hintId}-input`}>{c.composer.label(providerName(provider, t))}</label>
        <textarea id={`${hintId}-input`} ref={textarea} className="ccompose__input" rows={2} value={draft.text} placeholder={c.composer.placeholder}
          aria-describedby={hintId}
          aria-expanded={mentionTargets.length > 0}
          aria-controls={mentionTargets.length > 0 ? `${hintId}-mentions` : undefined}
          aria-activedescendant={mentionTargets.length > 0 ? `${hintId}-mention-${safeMentionIndex}` : undefined}
          onChange={event => { syncCaret(event.currentTarget); change(event.target.value); }}
          onSelect={event => syncCaret(event.currentTarget)}
          onClick={event => syncCaret(event.currentTarget)}
          onKeyUp={event => syncCaret(event.currentTarget)}
          onKeyDown={onKeyDown} />

        <div className="ccompose__bar">
          <div className="segmented ccompose__providers" role="radiogroup" aria-label={c.provider.label}>
            {PROVIDERS.map(option => {
              const known = state.snapshot?.providers.find(item => item.provider === option);
              return (
                <button key={option} type="button" role="radio" aria-checked={provider === option} className={`segmented__item${known && !known.available ? ' is-down' : ''}`}
                  title={known && !known.available ? c.provider.unavailable(providerName(option, t), companionReason(known.reason, t)?.text ?? null) : providerName(option, t)}
                  onClick={() => companionStore.updateDraft(draftKey, { provider: option, model: null, effort: null })}>
                  <ProviderGlyph provider={option} size={12} />{providerName(option, t)}
                </button>
              );
            })}
          </div>
          <ModelChoice state={state} draftKey={draftKey} conversation={conversation} provider={provider} />
          {!observer && (
            <button
              type="button"
              className={`icon-btn icon-btn--sm ccompose__mic${recording ? ' is-recording' : ''}`}
              aria-pressed={recording}
              aria-label={recording ? c.composer.voiceStop : c.composer.voiceStart}
              title={recording ? c.composer.voiceStop : c.composer.voiceStart}
              onClick={voice.toggle}
            >
              {recording ? <MicOff size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
            </button>
          )}
          {running
            ? <span className="ccompose__wait">{liveError(state, running) === 'COMPANION_STOPPING' ? c.turn.stoppingHint : c.composer.busy}</span>
            : (
              <button type="submit" className="ccompose__send" disabled={blocked} aria-label={c.composer.send} title={c.composer.send}
                aria-busy={send?.phase === 'sending' || undefined}>
                {send?.phase === 'sending' ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <ArrowUp size={16} strokeWidth={2.2} aria-hidden="true" />}
              </button>
            )}
        </div>
      </div>
      {boardPending && (
        <p className={`ccompose__note${boardStatus === 'error' ? ' is-warn' : ''}`} role="status">
          {boardStatus === 'error' ? c.composer.boardUnavailable : c.composer.boardLoading}
        </p>
      )}
      {switching && <p className="ccompose__note">{c.provider.switchNotice(providerName(provider, t))}</p>}
      {recording && <p className="ccompose__note" role="status">{c.composer.voiceListening}</p>}
      {voiceNote && !recording && <p className="ccompose__note is-warn" role="status">{voiceNote}</p>}
      {unavailable && <p className="ccompose__note is-warn">{c.provider.unavailable(providerName(provider, t), companionReason(unavailable.reason, t)?.text ?? null)}</p>}
      <p id={hintId} className="sr-only">{c.scope} {c.composer.keys}</p>
    </form>
  );
}

/* ───────────── What a message carries, as chips ───────────── */

type Preview<T> = { data: T | null; loading: boolean; error: ApiFailure | null };

/**
 * A chip's preview of what is sent: open while the pointer is over the chip
 * or its preview, while keyboard focus is in them, or after a click (for
 * touch) until a click elsewhere or Escape.
 */
function usePeek(onChange?: (open: boolean) => void) {
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const wrap = useRef<HTMLSpanElement>(null);
  const open = hover || focused || pinned;
  const report = useRef(onChange);
  report.current = onChange;
  useEffect(() => { report.current?.(open); }, [open]);
  useEffect(() => () => { window.clearTimeout(timer.current); report.current?.(false); }, []);
  useEffect(() => {
    if (!pinned) return;
    const onPointer = (event: PointerEvent) => { if (!wrap.current?.contains(event.target as Node)) setPinned(false); };
    document.addEventListener('pointerdown', onPointer, true);
    return () => document.removeEventListener('pointerdown', onPointer, true);
  }, [pinned]);
  const close = () => { window.clearTimeout(timer.current); setHover(false); setFocused(false); setPinned(false); };
  return {
    open,
    wrap: {
      ref: wrap,
      onPointerEnter: (event: ReactPointerEvent) => { if (event.pointerType === 'touch') return; window.clearTimeout(timer.current); setHover(true); },
      // A short grace period, so the pointer can cross from the chip to its preview.
      onPointerLeave: (event: ReactPointerEvent) => {
        if (event.pointerType === 'touch') return;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setHover(false), 160);
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => { if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(); } },
      // Focus from the keyboard opens it; a mouse click focuses without opening (the click pins instead).
      onFocus: (event: ReactFocusEvent<HTMLElement>) => { if ((event.target as HTMLElement).matches(':focus-visible')) setFocused(true); },
      onBlur: (event: ReactFocusEvent<HTMLElement>) => { if (!wrap.current?.contains(event.relatedTarget as Node | null)) setFocused(false); },
    },
    trigger: { onClick: () => setPinned(value => !value) },
    close,
  };
}

/** Exactly what one chip sends, above the composer. */
function ChipPreview({ id, heading, facts, where, warning, preview, loadingText, masked = false }: {
  id: string; heading: string; facts: string | null; where: string | null; warning: string | null;
  preview: Preview<{ text: string }>; loadingText: string; masked?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div id={id} className="cctx-peek" role="region" aria-label={heading}>
      <p className="cctx-peek__head"><strong>{heading}</strong>{facts && <span className="cctx-peek__facts">{facts}</span>}</p>
      {where && <p className="cctx-peek__where">{where}</p>}
      {warning && <p className="cctx-peek__warn"><TriangleAlert size={14} aria-hidden="true" />{warning}</p>}
      {preview.loading && !preview.data
        ? <p className="cctx-peek__muted">{loadingText}</p>
        : preview.error
          ? <p className="cctx-peek__error"><ReasonText reason={companionFailure(preview.error, t)} /></p>
          : masked ? <p className="cctx-peek__muted">{t.privacy.content}</p>
          : preview.data && <pre className="cctx-peek__text" tabIndex={0}>{preview.data.text}</pre>}
    </div>
  );
}

/** The subject you chose: kept with each message until you remove it; its chip shows what is sent. */
function SubjectChip({ subject, label: raw, preview, onRemove }: {
  subject: CompanionContextRef; label: string; preview: Preview<CompanionContext>; onRemove: () => void;
}) {
  const { t } = useI18n();
  const { index } = useWorkspace();
  const { masked } = usePrivateText([raw, preview.data, subject.kind === 'session' ? agentNamesRaw(index.sessions.get(subject.id)) : null]);
  const label = masked ? t.privacy.label : raw;
  const c = t.companion;
  const id = useId();
  const peek = usePeek();
  const kind = c.attach.kindTitle[subject.kind];
  const reading = preview.loading && !preview.data;
  const state = reading ? c.attach.loading : preview.error ? c.attach.failed : preview.data ? contextCounts(preview.data, t) : null;
  return (
    <span className="cctx-item" {...peek.wrap}>
      <span className={`cchip-ctx is-subject${preview.error ? ' is-error' : ''}`}>
        <button type="button" className="cchip-ctx__main" aria-expanded={peek.open} aria-controls={peek.open ? id : undefined}
          aria-label={`${c.subject.chip(kind, label)}${state ? `, ${state}` : ''}. ${c.subject.preview}`} {...peek.trigger}>
          {KIND_ICON[subject.kind]}
          {/* Name the kind of subject you chose. */}
          <span className="cchip-ctx__kind">{kind}</span>
          <span className="cchip-ctx__label">{label}</span>
          {reading && <LoaderCircle size={13} className="spin cchip-ctx__state" aria-hidden="true" />}
          {preview.error && <TriangleAlert size={13} className="cchip-ctx__state" aria-hidden="true" />}
        </button>
        <button type="button" className="cchip-ctx__x" aria-label={c.subject.remove(label)} title={c.subject.remove(label)} onClick={onRemove}>
          <X size={13} aria-hidden="true" />
        </button>
      </span>
      {peek.open && (
        <ChipPreview id={id} heading={c.subject.preview} facts={state} where={`${c.subject.chip(kind, label)} · ${c.subject.kept}`}
          warning={preview.data?.updatedSincePreview ? c.receipt.updated : null} preview={preview} loadingText={c.attach.loading} masked={masked} />
      )}
    </span>
  );
}

/** + : what this page lets you attach to the message, with what each one is. Hidden when there is nothing to attach. */
function AttachButton({ entries }: { entries: MenuEntry[] }) {
  const { t } = useI18n();
  const a = t.companion.attach;
  const [menu, setMenu] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  if (!entries.length) return null;
  return (
    <>
      <button ref={button} type="button" className="cctx-add" aria-haspopup="menu" aria-expanded={menu !== null} aria-label={a.add} title={a.add}
        onClick={event => setMenu(menu ? null : anchorOf(event.currentTarget))}>
        <Plus size={15} aria-hidden="true" />
      </button>
      {menu && <ActionMenu anchor={menu} label={a.menu} entries={entries} onClose={focus => { setMenu(null); if (focus) button.current?.focus(); }} />}
    </>
  );
}

/** Who the panel talks to: the board assistant, the Coach or the Tutor (their own queue and identity). */
/** A main agent's name, as everywhere else (see `mainAgentName`). */
function EntryName({ entry }: { entry: MainAgentEntry }) {
  const { t } = useI18n();
  const { index } = useWorkspace();
  return <>{usePrivateName(mainAgentNameRaw(entry, t, index.sessions.get(entry.sessionId)), t.privacy.conversation)}</>;
}

/** A conversation in the assistant's list, by its name unless that name is private (lib/privacy). */
function ListTitle({ title }: { title: string }) {
  const { t } = useI18n();
  return <span className="clist__title">{usePrivateName(title, t.privacy.conversation)}</span>;
}

/**
 * Who the panel talks to: every main agent, in their order, then the board assistant, apart and named as separate.
 * Changing it only shows another conversation: nothing is sent, started or created.
 */
function RecipientSelect({ target, entries }: { target: RecipientView; entries: MainAgentEntry[] | null }) {
  const { t } = useI18n();
  const M = t.mainAgents;
  const D = M.directory;
  const { index } = useWorkspace();
  const { agents } = usePersonalAgents();
  // Each name goes through the privacy gate, like the sidebar's (lib/privacy).
  const names = (entries ?? []).map(entry => mainAgentNameRaw(entry, t, index.sessions.get(entry.sessionId)));
  const hidden = usePrivateLabels(names);
  const label = (entry: MainAgentEntry, at: number) => {
    const role = entryRole(entry);
    const name = hidden[at] ? t.privacy.conversation : names[at];
    if (!role) return name;
    const agent = agents?.find(item => item.role === role);
    const unseen = agent ? roleUnseen(agent) : 0;
    return `${name}${agent && agent.status !== 'idle' ? ` · ${M.status[agent.status]}` : ''}${unseen > 0 ? ` · ${M.nav.unread(unseen)}` : ''}`;
  };
  const value = target.kind === 'assistant' ? ASSISTANT : target.kind === 'agent' ? target.entry.id : target.kind === 'missing' ? target.id : '';
  return (
    <>
      <label className="sr-only" htmlFor="cdock-recipient">{M.recipient}</label>
      <Select id="cdock-recipient" className="cdock__recipient" value={value} onChange={event => { if (event.target.value) setRecipient(event.target.value); }}>
        {target.kind === 'pending' && <option value="">{t.common.loading}</option>}
        {target.kind === 'missing' && <option value={target.id}>{D.missingTitle}</option>}
        <optgroup label={D.agentsGroup}>
          {(entries ?? []).map((entry, at) => <option key={entry.id} value={entry.id}>{label(entry, at)}</option>)}
        </optgroup>
        <optgroup label={D.assistantGroup}>
          <option value={ASSISTANT}>{D.assistantOption}</option>
        </optgroup>
      </Select>
    </>
  );
}

/** The chosen main agent's conversation, or why there is none yet: never a blank panel. */
function RecipientPane({ target, failure }: { target: Exclude<RecipientView, { kind: 'assistant' }>; failure: ApiFailure | null }) {
  const { t } = useI18n();
  const D = t.mainAgents.directory;
  const wait = <p className="nchat-wait rpane-role__wait" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.common.loading}</p>;
  if (target.kind === 'pending') {
    if (!failure) return wait;
    return (
      <div className="intro rpane-role__wait" role="alert">
        <p className="intro__text">{D.unreadable} {failureText(failure, t)}</p>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => void refreshMainAgents()}><RefreshCw size={13} aria-hidden="true" />{t.common.retry}</button>
      </div>
    );
  }
  if (target.kind === 'missing') {
    return (
      <div className="intro rpane-role__wait" role="status">
        <p className="intro__title">{D.missingTitle}</p>
        <p className="intro__text">{D.missingText}</p>
      </div>
    );
  }
  return (
    <PaneBoundary key={target.entry.id} fallback={retry => (
      <div className="intro rpane-role__wait" role="alert">
        <p className="intro__text">{D.paneFailed}</p>
        <div className="intro__actions">
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => { MainAgentPane = lazy(loadMainAgentPane); retry(); }}>
            <RefreshCw size={13} aria-hidden="true" />{t.common.retry}
          </button>
          {/* A browser may keep a failed code download: reloading fetches it again. Drafts and unconfirmed sends are kept for this tab. */}
          <button type="button" className="btn btn--ghost btn--sm" title={D.reloadHint} onClick={() => window.location.reload()}>{D.reload}</button>
        </div>
      </div>
    )}>
      <Suspense fallback={wait}><MainAgentPane key={target.entry.id} entry={target.entry} /></Suspense>
    </PaneBoundary>
  );
}

/** The model and effort of the next message: this chat's choice, else the provider's current one. */
function ModelChoice({ state, draftKey, conversation, provider }: {
  state: CompanionState; draftKey: string; conversation: CompanionConversation | null; provider: CompanionProvider;
}) {
  const { t } = useI18n();
  const M = t.mainAgents.model;
  const known = state.snapshot?.providers.find(item => item.provider === provider);
  // An older board reports no model list: show nothing rather than guess.
  if (!known || !Array.isArray(known.models) || !known.model) return null;
  const draft = state.drafts[draftKey] ?? EMPTY_DRAFT;
  const saved = conversation?.modelSettings?.[provider];
  const model: ModelId = (draft.model && known.models.includes(draft.model) ? draft.model : null) ?? saved?.model ?? known.model;
  const effort: ModelEffort | null = draft.effort ?? saved?.effort ?? known.effort;
  const changed = draft.model != null || draft.effort != null;
  return (
    <span className="ccompose__model">
      <label className="sr-only" htmlFor={`${draftKey}-model`}>{M.label}</label>
      <Select id={`${draftKey}-model`} className="cchip cchip--select" value={model}
        onChange={event => companionStore.updateDraft(draftKey, { model: event.target.value as ModelId })}>
        {known.models.map(option => <option key={option} value={option}>{modelLabel(option)}</option>)}
      </Select>
      <label className="sr-only" htmlFor={`${draftKey}-effort`}>{M.effort}</label>
      <Select id={`${draftKey}-effort`} className="cchip cchip--select" value={effort ?? ''}
        onChange={event => companionStore.updateDraft(draftKey, { effort: (event.target.value || null) as ModelEffort | null })}>
        <option value="">{M.defaultEffort}</option>
        {known.efforts.map(option => <option key={option} value={option}>{option}</option>)}
      </Select>
      {changed && <span className="cchip-note">{M.next}</span>}
    </span>
  );
}
