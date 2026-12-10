import type { ModelEffort, ModelId } from '../../shared/model-settings';
import { useSyncExternalStore } from 'react';
import type {
  CompanionContextRef, CompanionConversation, CompanionCreateInput, CompanionDetail, CompanionPageRef, CompanionProvider, CompanionSendInput, CompanionSnapshot,
  CompanionTurn, CompanionTurnUpdate,
} from '../../shared/companion';
import { api, ApiFailure, isAbort, toFailure } from '../api';
import { requestId } from '../lib/uuid';
import { ASSISTANT_PANEL } from '../lib/features';
import { chatPageStep } from '../lib/dockLayout';
import { navigate, paths } from '../router';
import { nativeRef } from '../lib/nativeChat';
import { RELOAD_CODES } from '../lib/companionErrors';
import { sameSubject as sameSubjectRef } from '../lib/pageContext';
import { isLive } from '../lib/coordination';
import { ASSISTANT, setRecipient } from '../lib/personalAgents';
import { captureForSend, pageForSend } from '../lib/pageSight';

/*
 * The board assistant, client side. One active chat follows you across pages;
 * its turns keep running when the panel is collapsed. A send is one immutable
 * request: retried only with the same identity and the same input, never
 * re-sent silently.
 *
 * Each send carries two things, each with one rule:
 * - the page: where you are at the moment you press Send, read then and never earlier;
 * - the subject: what you chose ("Ask about this", "Attach this …"). It never
 *   moves on its own and stays, across pages and sends, until you remove it.
 * Both are fixed on the message's receipts; a retry sends them unchanged.
 */

export const NEW_CHAT = 'new';

export interface CompanionDraft {
  text: string;
  /** Chosen explicitly; null = nothing attached. */
  subject: CompanionContextRef | null;
  /** Its name as shown when you chose it, for a subject from another page. */
  subjectLabel: string | null;
  provider: CompanionProvider | null;
  /** What the page was about when you started typing: a hint only, never sent unless you attach it. */
  startedOn: { ref: CompanionContextRef; label: string } | null;
  /** Your model choice for this chat; null = the chat's or provider's current one. */
  model?: ModelId | null;
  effort?: ModelEffort | null;
}
export const EMPTY_DRAFT: CompanionDraft = { text: '', subject: null, subjectLabel: null, provider: null, startedOn: null };

/** Drafts saved before page awareness: one that held a fixed attachment keeps it as its subject; anything else has none. */
type LegacyDraft = Partial<CompanionDraft> & { attach?: { mode: string; ref?: CompanionContextRef } };
function migrateDraft(stored: LegacyDraft): CompanionDraft {
  const legacy = stored.attach?.mode === 'fixed' && stored.attach.ref ? stored.attach.ref : null;
  return {
    text: typeof stored.text === 'string' ? stored.text : '',
    subject: stored.subject !== undefined ? stored.subject : legacy,
    subjectLabel: stored.subjectLabel ?? null,
    provider: stored.provider === 'claude' || stored.provider === 'codex' ? stored.provider : null,
    startedOn: stored.startedOn ?? null,
    model: typeof stored.model === 'string' ? stored.model : null,
    effort: typeof stored.effort === 'string' ? stored.effort : null,
  };
}


/** A failure that survives a reload. */
export interface Failure { code: string; status: number; message: string; fromServer: boolean }
const failureOf = (error: unknown): Failure => {
  const known = toFailure(error);
  return { code: known.code, status: known.status, message: known.message, fromServer: known.fromServer };
};
export const asApiFailure = (failure: Failure) => new ApiFailure(failure.message, failure.code, failure.status, failure.fromServer);

export interface PendingSend {
  /** Draft key: the chat ID, or NEW_CHAT. */
  key: string;
  conversationId: string | null;
  input: CompanionCreateInput | CompanionSendInput;
  /** `unconfirmed`: no answer, so it may have arrived; only the same request may be retried. */
  phase: 'sending' | 'unconfirmed' | 'refused';
  failure: Failure | null;
}

export interface LiveTurn { turn: CompanionTurnUpdate['turn']; reply: string; failed: boolean }
export interface ChatDetail { detail: CompanionDetail | null; loading: boolean; failure: Failure | null; older: boolean }

export interface CompanionState {
  /** Expanded (wide screens) or the sheet open (narrow ones). Collapsed never stops an answer. */
  open: boolean;
  /** The panel width you chose; the shell applies it within what the window allows. Null: half of the central area. */
  panelWidth: number | null;
  /** You opened it on an Agents page: it stays there. */
  keptOnChatPage: boolean;
  /** Arriving on an Agents page closed it: leaving opens it again. */
  reopenAfterChatPage: boolean;
  snapshot: CompanionSnapshot | null;
  snapshotFailure: Failure | null;
  activeId: string | null;
  details: Readonly<Record<string, ChatDetail>>;
  live: Readonly<Record<string, LiveTurn>>;
  drafts: Readonly<Record<string, CompanionDraft>>;
  sends: Readonly<Record<string, PendingSend>>;
  /** An answer finished while you were not looking at it. */
  unread: boolean;
  /** The chats that answer was in: each stays marked until you look at that chat. */
  unreadChats: readonly string[];
  /** Bumped to ask the composer to take focus. */
  focusSeq: number;
  lastProvider: CompanionProvider;
  /** What the panel shows: the chat, the list of chats, or the chat's team of agents. */
  view: PanelView;
  /** The agent open in the team view; null lists the whole team. */
  teamAgentId: string | null;
}

export type PanelView = 'chat' | 'list' | 'team';

export const isTerminal = (status: CompanionTurn['status']) => status === 'completed' || status === 'failed' || status === 'interrupted';
/** The segment a later send continues: the last one opened. */
export const currentSegment = (conversation: CompanionConversation) => conversation.segments.at(-1) ?? null;

const STORAGE = 'master-board:companion';
type Stored = Pick<CompanionState, 'open' | 'panelWidth' | 'keptOnChatPage' | 'reopenAfterChatPage' | 'activeId' | 'drafts' | 'sends' | 'unread' | 'unreadChats' | 'lastProvider'>;

function readStored(): Partial<Stored> {
  try { return JSON.parse(localStorage.getItem(STORAGE) ?? '{}') as Partial<Stored>; } catch { return {}; }
}

/** Network loss, timeout or a server error: the send may have arrived. */
const uncertain = (failure: Failure) => failure.status === 0 || failure.status >= 500 || failure.code === 'TIMEOUT' || failure.code === 'NETWORK';

export class CompanionStore {
  private state: CompanionState;
  private listeners = new Set<() => void>();
  private polling = new Set<string>();
  private started = false;
  private snapshotTimer: number | undefined;
  /** Chats whose team can still change on its own (a run, an unanswered message): their results may arrive while you are elsewhere. */
  private liveTeams = new Set<string>();
  /** A team went quiet: its result turn starts just after, so the chat list is still read often until then. */
  private followUntil = 0;
  private teamsReading = false;
  private onChatPage = false;
  /** Each chat's `updatedAt` at the last read: a change is how a turn that started and ended between two reads is still noticed. */
  private seenUpdates = new Map<string, string>();

  constructor(private pageCapture = { page: pageForSend, capture: captureForSend }) {
    const stored = readStored();
    // A send that was leaving when the page closed has no known outcome.
    const sends = Object.fromEntries(Object.entries(stored.sends ?? {}).map(([key, send]) => [key, send.phase === 'sending' ? { ...send, phase: 'unconfirmed' as const } : send]));
    const drafts = Object.fromEntries(Object.entries(stored.drafts ?? {}).map(([key, draft]) => [key, migrateDraft(draft as LegacyDraft)]));
    this.state = {
      open: stored.open ?? false,
      panelWidth: typeof stored.panelWidth === 'number' && Number.isFinite(stored.panelWidth) ? stored.panelWidth : null,
      keptOnChatPage: stored.keptOnChatPage === true,
      reopenAfterChatPage: stored.reopenAfterChatPage === true,
      snapshot: null,
      snapshotFailure: null,
      activeId: stored.activeId ?? null,
      details: {},
      live: {},
      drafts,
      sends,
      unread: stored.unread ?? false,
      unreadChats: Array.isArray(stored.unreadChats) ? stored.unreadChats.filter((id): id is string => typeof id === 'string') : [],
      focusSeq: 0,
      lastProvider: stored.lastProvider === 'codex' ? 'codex' : 'claude',
      view: 'chat',
      teamAgentId: null,
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.started) this.start();
    return () => { this.listeners.delete(listener); };
  };

  getState = () => this.state;

  private set(patch: Partial<CompanionState>) {
    this.state = { ...this.state, ...patch };
    if ('open' in patch || 'panelWidth' in patch || 'keptOnChatPage' in patch || 'reopenAfterChatPage' in patch || 'activeId' in patch || 'drafts' in patch || 'sends' in patch || 'unread' in patch || 'unreadChats' in patch || 'lastProvider' in patch) this.persist();
    this.listeners.forEach(listener => listener());
  }

  private persist() {
    const { open, panelWidth, keptOnChatPage, reopenAfterChatPage, activeId, drafts, sends, unread, unreadChats, lastProvider } = this.state;
    try { localStorage.setItem(STORAGE, JSON.stringify({ open, panelWidth, keptOnChatPage, reopenAfterChatPage, activeId, drafts, sends, unread, unreadChats, lastProvider } satisfies Stored)); } catch { /* In-memory only. */ }
  }

  /** Something new arrived in this chat while you were not looking at it: the panel's dot, and this chat's own mark. */
  private markUnread(id: string) {
    this.set({ unread: true, unreadChats: this.state.unreadChats.includes(id) ? this.state.unreadChats : [...this.state.unreadChats, id] });
  }

  /** The open chat, looked at: its mark goes. Nothing else changes. */
  private clearSeenChat() {
    const id = this.state.activeId;
    if (id && this.state.unreadChats.includes(id) && this.seen(id)) this.set({ unreadChats: this.state.unreadChats.filter(item => item !== id) });
  }

  /**
   * The width you chose, already clamped by the caller to what the window
   * allows. `commit: false` while dragging: shown at once, saved on release.
   * Null goes back to half of the central area.
   */
  setWidth(width: number | null, commit = true) {
    const next = width === null ? null : Math.round(width);
    if (commit) { this.set({ panelWidth: next }); return; }
    if (next === this.state.panelWidth) return;
    this.state = { ...this.state, panelWidth: next };
    this.listeners.forEach(listener => listener());
  }

  private start() {
    this.started = true;
    void this.refreshSnapshot();
    if (this.state.activeId) void this.loadDetail(this.state.activeId);
    // One local read: is a team already at work (a reload while an agent runs)?
    void this.refreshTeams();
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      this.clearSeenChat();
      if (this.state.open || this.watching()) void this.refreshSnapshot();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    this.schedule();
  }

  private watching() { return this.liveTeams.size > 0 || Date.now() < this.followUntil; }

  /**
   * The chat list and provider availability, read now and then while the
   * panel is open; and, open or collapsed, more often while a team is live,
   * so an agent's result is noticed when you are not looking at the chat.
   */
  private schedule() {
    window.clearTimeout(this.snapshotTimer);
    const watching = this.watching();
    this.snapshotTimer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') {
        if (this.state.open || watching) void this.refreshSnapshot();
        if (watching) void this.refreshTeams();
      }
      this.schedule();
    }, watching ? 8_000 : 30_000);
  }

  /** Told by the panel, which reads the open chat's team anyway. */
  noteTeam(conversationId: string, live: boolean) { this.markTeam(conversationId, live); }

  private markTeam(conversationId: string, live: boolean) {
    const was = this.liveTeams.has(conversationId);
    if (live && !was) {
      this.liveTeams.add(conversationId);
      this.schedule();
    } else if (!live && was) {
      this.liveTeams.delete(conversationId);
      this.followUntil = Date.now() + 90_000;
    }
  }

  /** Which teams are live, from one local read of every chat's team. Never more than one read at a time. */
  private async refreshTeams() {
    if (this.teamsReading) return;
    this.teamsReading = true;
    try {
      const { conversations } = await api.coordinationAll();
      const live = new Set(conversations.filter(isLive).map(team => team.conversationId));
      for (const id of [...this.liveTeams]) if (!live.has(id)) this.markTeam(id, false);
      for (const id of live) this.markTeam(id, true);
    } catch {
      // Only a hint for how often to look; the chat list still says what happened.
    } finally {
      this.teamsReading = false;
    }
  }

  /** You are looking at this chat right now. */
  private seen(id: string) { return this.state.open && this.state.activeId === id && document.visibilityState === 'visible'; }

  /* ───── Panel ───── */

  setOpen(open: boolean) {
    if (open && !ASSISTANT_PANEL) return;
    this.set(open ? { open, unread: false, keptOnChatPage: this.onChatPage, reopenAfterChatPage: false } : { open, keptOnChatPage: false, reopenAfterChatPage: false });
    if (open) {
      this.clearSeenChat();
      void this.refreshSnapshot();
      if (this.state.activeId) void this.loadDetail(this.state.activeId);
    }
  }

  toggle() { this.setOpen(!this.state.open); }

  /** The shell says which kind of page is on screen, at each change of kind. */
  syncChatPage(onChatPage: boolean) {
    this.onChatPage = onChatPage;
    const { open, keptOnChatPage, reopenAfterChatPage } = this.state;
    const next = chatPageStep({ open, keptOnChatPage, reopenAfterChatPage }, onChatPage);
    if (next.open && !open) { this.setOpen(true); return; }
    if (next.open !== open || next.keptOnChatPage !== keptOnChatPage || next.reopenAfterChatPage !== reopenAfterChatPage) this.set(next);
  }

  select(id: string | null) {
    // Another chat has another team: an agent open in the team view does not follow.
    this.set(id === this.state.activeId ? { unread: false } : { activeId: id, unread: false, teamAgentId: null, view: this.state.view === 'team' ? 'chat' : this.state.view });
    this.clearSeenChat();
    if (id) void this.loadDetail(id);
  }

  showView(view: PanelView, agentId: string | null = null) {
    this.set({ view, teamAgentId: view === 'team' ? agentId : null });
  }

  /** From anywhere on the board: this chat, as a chat. Asking for an assistant chat is choosing to talk to the assistant. */
  openChat(conversationId: string) {
    if (!ASSISTANT_PANEL) { void this.openChatPage(conversationId); return; }
    setRecipient(ASSISTANT);
    this.select(conversationId);
    this.set({ view: 'chat', teamAgentId: null });
    this.setOpen(true);
  }

  /** From anywhere on the board: this chat, its team, this agent. */
  openAgent(conversationId: string, agentId: string | null, agent?: AgentPageTarget | null) {
    if (!ASSISTANT_PANEL) {
      const id = agentPageId(agent);
      if (id) navigate(paths.agents(id)); else window.dispatchEvent(new Event('master-board:no-conversation'));
      return;
    }
    setRecipient(ASSISTANT);
    this.select(conversationId);
    this.set({ view: 'team', teamAgentId: agentId });
    this.setOpen(true);
  }

  /** Panel hidden: a chat opens the page of its current native conversation, when it has one. */
  private async openChatPage(conversationId: string) {
    if (!this.state.snapshot) await this.refreshSnapshot();
    const conversation = this.state.snapshot?.conversations.find(item => item.id === conversationId);
    const ref = conversation ? nativeRef(conversation.provider, conversation.nativeId) : null;
    if (ref) navigate(paths.agents(ref.id)); else window.dispatchEvent(new Event('master-board:no-conversation'));
  }

  focusComposer() { this.set({ focusSeq: this.state.focusSeq + 1 }); }

  /** A new chat, from anywhere: an empty box with the assistant. It exists once it has its first message. */
  startNewChat() {
    setRecipient(ASSISTANT);
    this.select(null);
    this.showView('chat');
    this.setOpen(true);
    this.focusComposer();
  }

  /* ───── Drafts ───── */

  draft(key: string): CompanionDraft { return this.state.drafts[key] ?? EMPTY_DRAFT; }

  updateDraft(key: string, patch: Partial<CompanionDraft>) {
    this.set({ drafts: { ...this.state.drafts, [key]: { ...this.draft(key), ...patch } } });
  }

  /** "Ask about this": the current chat, with this as its subject, and the composer focused. It replaces any subject. */
  askAbout(ref: CompanionContextRef, label: string | null = null) {
    // "Ask about this" attaches to the assistant's composer: it is shown, not left behind a main agent.
    if (ASSISTANT_PANEL) setRecipient(ASSISTANT);
    const key = this.state.activeId ?? NEW_CHAT;
    this.updateDraft(key, { subject: ref, subjectLabel: label, startedOn: null });
    this.setOpen(true);
    this.focusComposer();
  }

  /* ───── Reads ───── */

  async refreshSnapshot() {
    try {
      const snapshot = await api.companion();
      this.set({ snapshot, snapshotFailure: null });
      // A mark for a chat the server no longer lists has nothing left to point at.
      const unreadChats = this.state.unreadChats.filter(id => snapshot.conversations.some(item => item.id === id));
      if (unreadChats.length !== this.state.unreadChats.length) this.set({ unreadChats });
      for (const conversation of snapshot.conversations) {
        if (conversation.activeTurnId) this.poll(conversation.activeTurnId, conversation.id);
        // The first read is the baseline: nothing from before the board was opened counts as new.
        const before = this.seenUpdates.get(conversation.id);
        this.seenUpdates.set(conversation.id, conversation.updatedAt);
        if (before !== undefined && before !== conversation.updatedAt) void this.checkResults(conversation.id, before);
      }
      // A turn the server started on its own (an agent's result) is read into the open chat as soon as it is known.
      const open = this.state.activeId ? snapshot.conversations.find(item => item.id === this.state.activeId) : undefined;
      const loaded = open ? this.state.details[open.id]?.detail : undefined;
      if (open?.activeTurnId && loaded && !loaded.turns.some(turn => turn.id === open.activeTurnId)) void this.loadDetail(open.id);
      // The active chat may have been removed by the server.
      if (this.state.activeId && !snapshot.conversations.some(item => item.id === this.state.activeId) && !this.state.details[this.state.activeId]?.detail) {
        this.set({ activeId: null });
      }
    } catch (error) {
      if (!isAbort(error)) this.set({ snapshotFailure: failureOf(error) });
    }
  }

  /**
   * A chat changed since `since`: its latest turns are read once. An agent's
   * result turn (`origin`) finished since then marks the assistant unread
   * unless you are looking at it; one still running is followed. Turns read
   * here join the chat as it is loaded; drafts and the selected chat are untouched.
   */
  private async checkResults(id: string, since: string) {
    try {
      const page = await api.companionConversation(id);
      const entry = this.state.details[id];
      if (entry?.detail) this.set({ details: { ...this.state.details, [id]: { ...entry, detail: { ...entry.detail, turns: mergeLatest(entry.detail.turns, page.turns) } } } });
      const results = page.turns.filter(turn => turn.origin && (turn.completedAt ?? turn.createdAt) > since);
      for (const turn of results) if (!isTerminal(turn.status)) this.poll(turn.id, id);
      if (results.some(turn => isTerminal(turn.status)) && !this.seen(id)) this.markUnread(id);
    } catch {
      // The next change, or opening the chat, reads it again.
    }
  }

  async loadDetail(id: string, older = false) {
    const current = this.state.details[id];
    if (current?.loading) return;
    const before = older ? current?.detail?.before ?? null : null;
    this.set({ details: { ...this.state.details, [id]: { detail: current?.detail ?? null, loading: true, failure: null, older } } });
    try {
      const page = await api.companionConversation(id, before);
      const previous = this.state.details[id]?.detail;
      // An older page goes before what is loaded; a fresh read replaces the latest turns but keeps older pages already loaded.
      const turns = older && previous
        ? [...page.turns.filter(turn => !previous.turns.some(item => item.id === turn.id)), ...previous.turns]
        : previous ? mergeLatest(previous.turns, page.turns) : page.turns;
      const detail: CompanionDetail = { ...page, turns, hasMore: older || !previous ? page.hasMore : previous.hasMore, before: older || !previous ? page.before : previous.before };
      this.set({ details: { ...this.state.details, [id]: { detail, loading: false, failure: null, older: false } } });
      for (const turn of page.turns) if (!isTerminal(turn.status)) this.poll(turn.id, id);
    } catch (error) {
      if (isAbort(error)) return;
      this.set({ details: { ...this.state.details, [id]: { detail: this.state.details[id]?.detail ?? null, loading: false, failure: failureOf(error), older: false } } });
    }
  }

  /* ───── Sends ───── */

  /**
   * Sends the draft of `key` with exactly what the composer shows: its subject
   * and a frozen capture of the page you are on now. The text empties at once and the subject stays;
   * a refusal puts the text back.
   */
  send(key: string, sent: {
    subject: CompanionContextRef | null; subjectRevision: string | null; page: CompanionPageRef | null; pageRevision: string | null; provider: CompanionProvider;
  }) {
    const draft = this.draft(key);
    const text = draft.text.trim();
    if (!text || this.state.sends[key]?.phase === 'sending') return;
    const conversation = key === NEW_CHAT ? null : this.conversation(key);
    const segment = conversation ? currentSegment(conversation) : null;
    // Every chat has a segment from its creation; without one, a send could target the wrong native conversation.
    if (key !== NEW_CHAT && !segment) return;
    const base = {
      requestId: requestId(), provider: sent.provider, text, capture: this.pageCapture.page(),
      context: sent.subject, expectedContextRevision: sent.subject ? sent.subjectRevision : null,
      page: sent.page, expectedPageRevision: sent.page ? sent.pageRevision : null,
      ...(draft.model ? { model: draft.model } : {}), ...(draft.effort ? { effort: draft.effort } : {}),
    };
    const input: CompanionCreateInput | CompanionSendInput = key === NEW_CHAT ? base : { ...base, expectedSegmentId: segment!.id };
    this.set({
      sends: { ...this.state.sends, [key]: { key, conversationId: key === NEW_CHAT ? null : key, input, phase: 'sending', failure: null } },
      drafts: { ...this.state.drafts, [key]: { ...draft, text: '', startedOn: null } },
      lastProvider: sent.provider,
    });
    // A reload during capture keeps the frozen URL-only fallback. Only this tab captures.
    void this.pageCapture.capture(base.capture).catch(() => base.capture).then(capture => {
      const current = this.state.sends[key];
      if (!current || current.input.requestId !== input.requestId) return;
      this.set({ sends: { ...this.state.sends, [key]: { ...current, input: { ...input, capture } } } });
      void this.deliver(key);
    });
  }

  /** The draft as it was when this request left: its text and its subject. */
  private restored(send: PendingSend, draft: CompanionDraft): CompanionDraft {
    return {
      ...draft,
      text: send.input.text,
      subject: send.input.context,
      subjectLabel: sameSubjectRef(send.input.context, draft.subject) ? draft.subjectLabel : null,
      provider: send.input.provider,
      startedOn: null,
    };
  }

  /** The same request again, unchanged: safe after an unconfirmed send. */
  retry(key: string) {
    const send = this.state.sends[key];
    if (!send || send.phase === 'sending') return;
    this.set({ sends: { ...this.state.sends, [key]: { ...send, phase: 'sending', failure: null } } });
    void this.deliver(key);
  }

  /** Gives up on a pending send and puts its text back in the draft (with its attachment), unless you typed something since. */
  discard(key: string) {
    const send = this.state.sends[key];
    if (!send) return;
    const { [key]: _gone, ...sends } = this.state.sends;
    const draft = this.draft(key);
    const restored = draft.text.trim() ? draft : this.restored(send, draft);
    this.set({ sends, drafts: { ...this.state.drafts, [key]: restored } });
  }

  private async deliver(key: string) {
    const send = this.state.sends[key];
    if (!send) return;
    try {
      if (send.conversationId === null) {
        const result = await api.companionCreate(send.input as CompanionCreateInput);
        const { [key]: _done, ...sends } = this.state.sends;
        const id = result.conversation.id;
        this.set({
          sends,
          // Still on the new chat: it becomes this chat. Elsewhere: you stay where you went.
          activeId: this.state.activeId === null ? id : this.state.activeId,
          details: { ...this.state.details, [id]: { detail: { conversation: result.conversation, turns: [result.turn], hasMore: false, before: null }, loading: false, failure: null, older: false } },
        });
        this.poll(result.turn.id, id);
        void this.refreshSnapshot();
      } else {
        const id = send.conversationId;
        const result = await api.companionSend(id, send.input as CompanionSendInput);
        const { [key]: _done, ...sends } = this.state.sends;
        const entry = this.state.details[id];
        const detail = entry?.detail ? { ...entry.detail, turns: mergeLatest(entry.detail.turns, [result.turn]) } : null;
        this.set({ sends, details: detail ? { ...this.state.details, [id]: { ...entry!, detail } } : this.state.details });
        this.poll(result.turn.id, id);
        if (!detail) void this.loadDetail(id);
        void this.refreshSnapshot();
      }
    } catch (error) {
      if (isAbort(error)) return;
      const failure = failureOf(error);
      const current = this.state.sends[key];
      if (!current) return;
      if (uncertain(failure)) {
        this.set({ sends: { ...this.state.sends, [key]: { ...current, phase: 'unconfirmed', failure } } });
        return;
      }
      this.set({ sends: { ...this.state.sends, [key]: { ...current, phase: 'refused', failure } } });
      // Refused before anything ran: the text goes back where you wrote it.
      this.discardKeepingError(key);
      // A conflict: the chat is read again; the draft already has the text back.
      if (RELOAD_CODES.has(failure.code) && send.conversationId) void this.loadDetail(send.conversationId);
    }
  }

  /** Puts the text back but keeps the refusal visible until the next send or dismissal. */
  private discardKeepingError(key: string) {
    const send = this.state.sends[key];
    if (!send) return;
    const draft = this.draft(key);
    if (draft.text.trim()) return;
    this.set({ drafts: { ...this.state.drafts, [key]: this.restored(send, draft) } });
  }

  /** Forgets a refusal message; the draft already has the text back. */
  dismissRefusal(key: string) {
    const send = this.state.sends[key];
    if (!send || send.phase !== 'refused') return;
    const { [key]: _gone, ...sends } = this.state.sends;
    this.set({ sends });
  }

  /* ───── Turns ───── */

  /**
   * Asks to stop this owned turn. The server answers with the turn still
   * running and `COMPANION_STOPPING` until its native process has exited; it
   * then becomes interrupted. Sending stays disabled meanwhile.
   */
  async stop(conversationId: string, turnId: string): Promise<void> {
    const turn = await api.companionStop(conversationId, turnId);
    this.replaceTurn(conversationId, turn);
    const live = this.state.live[turnId];
    if (live) this.set({ live: { ...this.state.live, [turnId]: { ...live, turn: { ...live.turn, status: turn.status, error: turn.error } } } });
    this.poll(turnId, conversationId);
  }

  private replaceTurn(conversationId: string, turn: CompanionTurn) {
    const entry = this.state.details[conversationId];
    if (!entry?.detail) return;
    this.set({ details: { ...this.state.details, [conversationId]: { ...entry, detail: { ...entry.detail, turns: mergeLatest(entry.detail.turns, [turn]) } } } });
  }

  /** Incremental reading of a running answer: only the new text, and the whole reply when the server resets it. */
  private poll(turnId: string, conversationId: string) {
    if (this.polling.has(turnId)) return;
    this.polling.add(turnId);
    let failures = 0;
    const tick = async () => {
      const live = this.state.live[turnId];
      const from = live?.reply.length ?? 0;
      try {
        const update = await api.companionTurn(turnId, from);
        const reply = update.reset ? update.delta : (live?.reply ?? '').slice(0, update.from) + update.delta;
        failures = 0;
        this.set({ live: { ...this.state.live, [turnId]: { turn: update.turn, reply, failed: false } } });
        if (isTerminal(update.turn.status)) {
          this.polling.delete(turnId);
          void this.finish(conversationId, turnId);
          return;
        }
      } catch (error) {
        const failure = failureOf(error);
        failures += 1;
        if (failure.status === 404) { this.polling.delete(turnId); return; }
        if (live) this.set({ live: { ...this.state.live, [turnId]: { ...live, failed: true } } });
      }
      const delay = document.visibilityState === 'visible' ? Math.min(900 * 2 ** Math.min(failures, 3), 8000) : 5000;
      window.setTimeout(() => { void tick(); }, delay);
    };
    void tick();
  }

  /** A finished answer: the exact final text and receipt come from the chat itself. */
  private async finish(conversationId: string, turnId: string) {
    await this.loadDetail(conversationId);
    const { [turnId]: _done, ...live } = this.state.live;
    this.set({ live });
    if (!this.seen(conversationId)) this.markUnread(conversationId);
    void this.refreshSnapshot();
    // This turn may have launched or messaged agents: whether a team is now live is read once.
    void this.refreshTeams();
  }

  /* ───── Chat ───── */

  conversation(id: string): CompanionConversation | null {
    return this.state.details[id]?.detail?.conversation ?? this.state.snapshot?.conversations.find(item => item.id === id) ?? null;
  }

  async rename(id: string, title: string): Promise<void> {
    const conversation = await api.companionRename(id, title);
    const entry = this.state.details[id];
    this.set({
      details: entry?.detail ? { ...this.state.details, [id]: { ...entry, detail: { ...entry.detail, conversation } } } : this.state.details,
      snapshot: this.state.snapshot ? { ...this.state.snapshot, conversations: this.state.snapshot.conversations.map(item => (item.id === id ? conversation : item)) } : null,
    });
  }

  exportFork(id: string) { return api.companionExport(id, requestId()); }
}

/** Server turns win, in order; turns only known locally (just sent) stay until the server lists them. */
function mergeLatest(known: CompanionTurn[], fresh: CompanionTurn[]): CompanionTurn[] {
  const byId = new Map(known.map(turn => [turn.id, turn] as const));
  for (const turn of fresh) byId.set(turn.id, turn);
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export const companionStore = new CompanionStore();

export function useCompanion(): CompanionState {
  return useSyncExternalStore(companionStore.subscribe, companionStore.getState, companionStore.getState);
}

/** What the Agents page needs to open a worker: its board session, else its native conversation. */
export interface AgentPageTarget { provider?: string | null; nativeId?: string | null; sessionId?: string | null }
export function agentPageId(agent?: AgentPageTarget | null): string | null {
  if (!agent) return null;
  return agent.sessionId ?? nativeRef(agent.provider, agent.nativeId)?.id ?? null;
}
