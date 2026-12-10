import { Select } from './Select';
import { ASSISTANT_FLOAT, ASSISTANT_PANEL } from '../lib/features';
import { privateName, privateNameOrNull } from '../lib/privateName';
import { usePrivateRow } from '../lib/todayPrivacy';
import { useControlStates } from '../lib/work';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  AppWindow, ArrowDown, ArrowUp, ChevronDown, CircleAlert, Ellipsis, FileX, LoaderCircle, MessageSquare, MinusCircle, PanelRight, Plus, RefreshCw, Reply, RotateCcw, ScrollText, Search,
  Send, Square, SquareTerminal, TriangleAlert,
} from 'lucide-react';
import type { AgentSession } from '../../shared/contracts';
import type { MainAgentEntry } from '../../shared/main-agents';
import type { PersonalAgentRun, PersonalAgentSnapshot, PersonalRole } from '../../shared/personal-agents';
import { personalAgentErrorText, personalAgentWaitText } from '../../shared/personal-agent-status';
import { CLAUDE_MODELS, MODEL_EFFORTS, type ClaudeModel, type ModelEffort } from '../../shared/model-settings';
import { api, toFailure, type ApiFailure } from '../api';
import { Link, navigate, paths } from '../router';
import { failureText, useI18n, type Messages } from '../i18n';
import { systemText } from '../i18n/system';
import { agentName, nativeAgentName } from '../lib/agents';
import { useNow } from '../lib/hooks';
import {
  addMainAgent, entryRole, mainAgentName, moveMainAgent, refreshMainAgents, removeMainAgent, useMainAgents, type MainAgentOutcome,
} from '../lib/mainAgents';
import { modelLabel } from '../lib/models';
import {
  adoptPersonalAgent, dismissRoleRefusal, latestReply, refreshPersonalAgents, retryRoleMessage, roleDraft, roleEntryId, roleModel, roleProblem, roleSessionId, roleUnseen, sendRoleMessage,
  setRecipient, setRoleDraft, uncertainRun, usePersonalAgents, useRoleDraft, useRoleSend,
} from '../lib/personalAgents';
import { isTaskOnly, lastInteraction } from '../lib/roster';
import { providerName } from '../lib/sessions';
import { matches } from '../lib/text';
import { useWorkspace } from '../state/workspace';
import { Dialog } from './Dialog';
import { appName, canIntegrate, chatReason, isLost, isTurnActive, nativeChatStore, targetName, useNativeChat } from '../lib/nativeChat';
import { roleOpenChoices, roleProvider, roleTurnBusy, type RoleOpenChoice, type RoleOpenSource } from '../lib/roleHistory';
import { requestId as newIdentity } from '../lib/uuid';
import { companionStore } from '../state/companion';
import { useUi } from '../state/ui';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { ProviderGlyph, StateDot } from './Glyphs';
import { NativeChatStatus } from './NativeChat';
import { Markdown } from './Markdown';

/*
 * The main agents: the Coach, the Tutor and any chat listed with them, each opened at its conversation in Agents
 * under the session the server reports. For a role, everything here reads the role's snapshot; writing goes only
 * through the role's own queue (`personalAgentMessage`), never into its native conversation as a second writer.
 */

/** One status word and its tone, from the server's state. */
export function StatusPill({ agent }: { agent: PersonalAgentSnapshot }) {
  const { t } = useI18n();
  // Claude Desktop holds its thread and work has waited for it: a state of its own, never a quiet "Ready".
  if (agent.waitsForClaude && agent.status === 'idle') return <span className="mainagent-status mainagent-status--waits">{t.mainAgents.status.waitsForClaude}</span>;
  if (agent.status === 'idle' && agent.pendingCount > 0) return <span className="mainagent-status mainagent-status--waits">{t.mainAgents.pending(agent.pendingCount)}</span>;
  return <span className={`mainagent-status mainagent-status--${agent.status}`}>{t.mainAgents.status[agent.status]}</span>;
}

/** Focuses a role's composer as soon as it is in the page and enabled, for at most `limit` ms. */
function focusComposerWhenReady(role: PersonalRole, limit = 5000) {
  const until = Date.now() + limit;
  const look = () => {
    const field = document.querySelector<HTMLTextAreaElement>(`textarea[data-role-compose="${role}"]`);
    if (field && !field.disabled && field.offsetParent !== null) { field.focus(); if (document.activeElement === field) return; }
    if (Date.now() < until) window.setTimeout(look, 50);
  };
  window.requestAnimationFrame(look);
}

/** Reuse the existing message action. Sending that message is the user's explicit act that can release Desktop. */
export function RoleWakeAction({ agent }: { agent: PersonalAgentSnapshot }) {
  const { t } = useI18n();
  return <Link to={`${paths.role(agent.role)}#reply`} className="btn btn--ghost btn--sm" data-role-wake={agent.role}
    // After the link's own navigation (`#reply`) and once the composer exists (the conversation may still load): bounded to 5 s (#425).
    onClick={() => focusComposerWhenReady(agent.role)}>{t.mainAgents.continueByMessage}</Link>;
}

/**
 * #425 (removed with #230): under a main role's name, what the header does not say. Held by Claude Desktop with events
 * waiting: « Held in Claude Desktop · N events wait, oldest … » and « Send a message here » (only that send releases
 * Desktop); a Board turn running: its Stop. Nothing at all otherwise. The sidebar pill stays as it is.
 */
export function RoleHoldBar({ agent, readOnly = false }: { agent: PersonalAgentSnapshot; readOnly?: boolean }) {
  const { t } = useI18n();
  const now = useNow();
  const held = agent.pendingCount > 0 && Boolean(agent.hold || agent.waitsForClaude);
  const running = agent.mode === 'managed' && Boolean(agent.activeRunId) && !agent.hold;
  if (!held && (!running || readOnly)) return null;
  return (
    <section className="mainagent-bar agent-hold" aria-label={t.mainAgents.role[agent.role]}>
      <div className="mainagent-bar__row">
        {held && <span className="mainagent-bar__fact mainagent-bar__fact--hold" data-waits-for-claude={agent.hold?.owner === 'desktop' || undefined}>{personalAgentWaitText(agent, t.locale, now)}</span>}
        {/* Read-only (observer): the facts stay, the actions go, since there is no composer to reach. */}
        {!readOnly && <span className="mainagent-bar__actions">
          {agent.hold && <RoleWakeAction agent={agent} />}
          <RoleStopButton agent={agent} />
        </span>}
      </div>
    </section>
  );
}

/** "Claude Code · Opus 5.5": the runtime and the model, never only the provider. */
export function RoleRuntime({ agent }: { agent: PersonalAgentSnapshot }) {
  const { t } = useI18n();
  return <span className="mainagent-runtime"><ProviderGlyph provider="claude" size={12} />{t.mainAgents.runtime} · {modelLabel(roleModel(agent))}</span>;
}

/**
 * Opens a main role's conversation: its page while the side panel is hidden, else the side panel. `draft` starts an
 * empty message (for example, which question it is about); text you already typed stays.
 */
export function openInAssistant(role: PersonalRole, draft?: string) {
  if (draft && !roleDraft(role).trim()) setRoleDraft(role, draft);
  openEntryInAssistant(roleEntryId(role));
}

/**
 * Any main agent, by its entry: the same conversation on its stable page (side panel hidden) or in the side panel.
 * Nothing starts or is created.
 */
export function openEntryInAssistant(entryId: string) {
  // The floating card is for quick talk on any page; a main agent's own page stays its home until its chat is Board-owned.
  if (!ASSISTANT_PANEL || ASSISTANT_FLOAT) { navigate(paths.mainAgent(entryId)); return; }
  setRecipient(entryId);
  companionStore.setOpen(true);
}

export type RoleLocationKind = 'managed' | 'desktop' | 'terminal' | 'manual';

/** Where the role's conversation is now: La Régie while managed; otherwise where the native snapshot says it is. */
export function useRoleLocation(agent: PersonalAgentSnapshot): RoleLocationKind {
  const entry = useNativeChat(agent.mode === 'manual' ? roleSessionId(agent) : null);
  if (agent.hold?.owner === 'desktop' || agent.hold?.owner === 'terminal') return agent.hold.owner;
  if (agent.mode === 'managed') return 'managed';
  const owner = entry.snapshot?.owner;
  return owner === 'desktop' ? 'desktop' : owner === 'terminal' ? 'terminal' : 'manual';
}

export function RoleLocation({ agent }: { agent: PersonalAgentSnapshot }) {
  const { t } = useI18n();
  const L = t.mainAgents.location;
  const where = useRoleLocation(agent);
  return (
    <span className={`role-where role-where--${where}`} title={where === 'managed' ? L.managedHint : L.manualHint}>
      <span className="role-where__dot" aria-hidden="true" /><span className="sr-only">{L.label}: </span>{L[where]}
    </span>
  );
}

export { roleTurnBusy } from '../lib/roleHistory';

/**
 * Show or open the role's current native conversation in its provider's app or in iTerm2, with the existing native
 * open API; the role keeps writing only through its own queue. Always there: a server without the integration, a
 * failed read or a running turn is said in the menu, with a way to check again. Opening a managed role hands it to
 * you (manual) on the server's side. While its own turn runs, only a window that already holds it can be brought
 * forward. With an unconfirmed turn, the server decides: a place it enables is offered, and says that the turn and
 * the queue are kept. It always opens the role's one chat, under its native ID of now.
 */
export function RoleOpenButton({ agent, compact = false }: { agent: PersonalAgentSnapshot; compact?: boolean }) {
  const { t } = useI18n();
  const { notify } = useUi();
  const O = t.mainAgents.open;
  const d = t.nativeChat.destination;
  const sessionId = roleSessionId(agent);
  const entry = useNativeChat(sessionId);
  const snapshot = entry.snapshot;
  const roleBusy = roleTurnBusy(agent);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  // When the role's turn ends, what the server allows may have changed: read it again rather than keep a stale "off".
  const wasBusy = useRef(roleBusy);
  useEffect(() => {
    if (wasBusy.current && !roleBusy) nativeChatStore.load(sessionId);
    wasBusy.current = roleBusy;
  }, [roleBusy, sessionId]);

  const source: RoleOpenSource = snapshot ? { state: 'ready', snapshot }
    : entry.error ? { state: entry.error.status === 404 ? 'unsupported' : 'unreadable' } : { state: 'checking' };
  const provider = roleProvider(snapshot);
  const choices = roleOpenChoices(agent, source, isTurnActive(snapshot?.turn));
  const opening = entry.open?.phase === 'sending';
  const role = t.mainAgents.role[agent.role];
  const title = O.title(role, appName(provider, t));

  function blockText(choice: RoleOpenChoice): string {
    switch (choice.block) {
      case 'checking': return O.checking;
      case 'unsupported': return O.unsupported;
      case 'unreadable': return entry.error ? `${O.unreadable} ${failureText(entry.error, t)}` : O.unreadable;
      case 'role-running': return O.busyHint;
      default: return chatReason(choice.reason, t) ?? (choice.unconfirmed ? O.uncertainHint : O.unavailable);
    }
  }

  async function run(choice: RoleOpenChoice) {
    const attempt = await nativeChatStore.open(sessionId, choice.target, choice.when);
    const where = (m: typeof t) => targetName(choice.target, provider, m);
    if (attempt.phase === 'answered' && attempt.receipt) {
      const outcome = attempt.receipt.outcome;
      notify({ tone: 'success', title: m => (outcome === 'queued' ? m.nativeChat.done.queued(where(m)) : outcome === 'shown' ? m.nativeChat.done.shown(where(m)) : m.nativeChat.done.opened(where(m))) });
    } else {
      notify({
        tone: 'danger',
        title: m => (attempt.phase === 'refused' ? m.nativeChat.openRefused(where(m)) : m.nativeChat.openNotConfirmed(where(m))),
        detail: m => (attempt.phase === 'lost' ? m.nativeChat.openLost : (attempt.receipt ? chatReason(attempt.receipt.code, m) : attempt.failure ? failureText(attempt.failure, m) : null) ?? ''),
      });
    }
    // The server may have moved the role to manual: read it again rather than guess.
    void refreshPersonalAgents();
  }

  function recheck() {
    nativeChatStore.load(sessionId);
    void refreshPersonalAgents();
  }

  const entries: MenuEntry[] = [];
  for (const choice of choices) {
    const where = targetName(choice.target, provider, t);
    const label = choice.kind === 'show' ? d.show(where) : choice.when === 'after-turn' ? d.afterTurn(where) : d.open(where);
    const detail = !choice.enabled ? blockText(choice)
      : choice.handsOver ? (choice.unconfirmed ? O.handoverUnconfirmed : O.handover(role))
        : choice.when === 'after-turn' ? O.afterTurnHint : choice.kind === 'show' ? O.showDetail : O.openDetail;
    entries.push({
      kind: 'item', key: choice.target, label, detail, disabled: !choice.enabled || opening, onSelect: () => void run(choice),
      icon: choice.block === 'checking' ? <LoaderCircle size={14} className="spin" /> : choice.target === 'iterm' ? <SquareTerminal size={14} /> : <AppWindow size={14} />,
    });
  }
  entries.push({ kind: 'separator', key: 'sep' });
  entries.push({ kind: 'item', key: 'recheck', label: entry.loading ? O.checking : O.recheck, icon: <RefreshCw size={14} />, disabled: entry.loading, onSelect: recheck });

  // Said in words beside the button (on a page), not only inside the menu.
  const enabled = choices.some(choice => choice.enabled);
  const note = source.state === 'unsupported' ? O.unsupported
    : source.state === 'unreadable' ? O.unreadable
      : roleBusy === 'running' && !enabled ? O.busyNote
        : roleBusy === 'uncertain' ? (choices.some(choice => choice.enabled && choice.handsOver) ? O.handoverNote : enabled ? null : O.uncertainNote)
          : null;
  const busy = opening || (!snapshot && entry.loading);
  const control = (
    <>
      <button ref={button} type="button" className={`btn btn--secondary btn--sm role-open${compact ? ' role-open--compact' : ''}`} aria-haspopup="menu" aria-expanded={anchor !== null}
        aria-busy={busy || undefined} title={note ? `${title}. ${note}` : title} onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}>
        {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <AppWindow size={14} aria-hidden="true" />}
        <span>{O.label}</span><ChevronDown size={12} aria-hidden="true" />
        {note && <span className="sr-only">. {note}</span>}
      </button>
      {anchor && <ActionMenu anchor={anchor} label={title} entries={entries} align="end" onClose={focus => { setAnchor(null); if (focus) button.current?.focus(); }} />}
    </>
  );
  if (!note || compact) return control;
  return <span className="role-open-wrap">{control}<span className="role-open__note" aria-hidden="true">{note}</span></span>;
}

type StopAttempt = { phase: 'idle' } | { phase: 'sending'; runId: string } | { phase: 'requested'; runId: string }
  | { phase: 'lost'; runId: string } | { phase: 'refused'; runId: string; text: string };

/**
 * Stop response: only while a managed role has an active run, and only for that run. It is your explicit action:
 * never sent on its own, never retried with another run, and never offered while the conversation is held
 * outside La Régie. A refusal is said as one; afterwards the role's own state (and its unconfirmed-turn
 * recovery) says what was done.
 */
export function RoleStopButton({ agent, compact = false }: { agent: PersonalAgentSnapshot; compact?: boolean }) {
  const { t } = useI18n();
  const S = t.mainAgents.stop;
  const entry = useNativeChat(roleSessionId(agent));
  const [attempt, setAttempt] = useState<StopAttempt>({ phase: 'idle' });
  const active = agent.activeRunId ?? null;
  const owner = entry.snapshot?.owner;
  const outside = Boolean(agent.hold) || owner === 'desktop' || owner === 'terminal';
  // A note about another run (one that has since ended) is no longer this run's: the button starts fresh.
  const current: StopAttempt = 'runId' in attempt && attempt.runId !== active ? { phase: 'idle' } : attempt;
  if (agent.mode !== 'managed' || !active || outside) return null;
  async function stop(runId: string) {
    setAttempt({ phase: 'sending', runId });
    try {
      const snapshot = await api.personalAgentStop(agent.role, { runId });
      adoptPersonalAgent(snapshot);
      setAttempt({ phase: 'requested', runId });
    } catch (error) {
      const failure = toFailure(error);
      setAttempt(isLost(failure, error) ? { phase: 'lost', runId } : { phase: 'refused', runId, text: failureText(failure, t) });
    }
    void refreshPersonalAgents();
  }
  const sending = current.phase === 'sending';
  return (
    <span className="role-stop">
      <button type="button" className="btn btn--secondary btn--sm role-stop__btn" disabled={sending || current.phase === 'requested'} aria-busy={sending || undefined}
        title={S.title} onClick={() => void stop(active)}>
        {sending ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Square size={12} aria-hidden="true" />}
        {sending ? S.stopping : current.phase === 'lost' ? S.retry : S.label}
      </button>
      {current.phase === 'requested' && !compact && <span className="role-stop__note" role="status">{S.requested}</span>}
      {current.phase === 'lost' && <span className="role-stop__note is-warn" role="alert">{S.lost}</span>}
      {current.phase === 'refused' && <span className="role-stop__note is-warn" role="alert">{S.refused(current.text)}</span>}
    </span>
  );
}

/** Why a change to the list was not made, in words: a conflict and an earlier role conversation each have their own. */
export function mainAgentFailure(failure: ApiFailure, t: Messages): string {
  const D = t.mainAgents.directory;
  if (failure.code === 'MAIN_AGENT_ROLE_HISTORY') return D.roleHistory;
  if (failure.status === 409) return D.conflict;
  return failureText(failure, t);
}

/**
 * A listed chat's status, exactly as its page header says it (`NativeChatStatus`): the native chat's own word
 * (Claude Code or Codex) from its last successful read, or unknown with the reason after a failed one, stale snapshot
 * or not. That snapshot is the one every view of this chat shares, so a row adds no read of its own. A chat the
 * native integration does not cover (or a server without it) keeps its generic state. Nothing is inferred from a
 * process alone.
 */
/** When the chat was last interacted with, if the source says so; a fallback trace is not shown as one. */
function knownActivity(session: AgentSession): string | null {
  const latest = lastInteraction(session);
  return latest.at && !latest.fallback ? latest.at : null;
}

/**
 * "Add main agent": lists one existing chat (`POST /api/main-agents`); choosing opens nothing. Task-only subagents,
 * archived chats and chats already listed are not offered; the server refuses what it does not accept.
 */
export function AddMainAgentDialog({ onClose }: { onClose: () => void }) {
  const { t, f } = useI18n();
  const D = t.mainAgents.directory;
  const { notify } = useUi();
  const { snapshot } = useWorkspace();
  const { entries } = useMainAgents();
  const now = useNow();
  const inputId = useId();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
  const listed = new Set((entries ?? []).map(entry => entry.sessionId));
  const candidates = (snapshot?.sessions ?? [])
    // A Desktop chat is offered only under its current session; its earlier native IDs are the same chat's past.
    .filter(session => !isTaskOnly(session) && !session.archived && !listed.has(session.id)
      && (!session.desktopConversation || session.desktopConversation.currentSessionId === session.id))
    .filter(session => matches(query, agentName(session), nativeAgentName(session), session.directory, session.nativeId, providerName(session.provider, t)))
    .sort((a, b) => (Date.parse(knownActivity(b) ?? '') || 0) - (Date.parse(knownActivity(a) ?? '') || 0))
    .slice(0, 60);
  const picked = chosen ? snapshot?.sessions.find(session => session.id === chosen) ?? null : null;

  async function add() {
    if (!picked || busy) return;
    setBusy(true); setError(null);
    const outcome = await addMainAgent(picked.id);
    setBusy(false);
    if (!outcome.ok) { setError(outcome.failure); return; }
    const name = agentName(picked);
    notify({ tone: 'success', title: m => m.mainAgents.directory.added(name) });
    onClose();
  }

  return (
    <Dialog open onClose={onClose} title={D.addTitle} description={D.addHint} size="md" className="mainagents-add">
      <div className="dialog__body">
        <label className="sr-only" htmlFor={inputId}>{D.search}</label>
        <div className="mainagents-add__search">
          <Search size={14} aria-hidden="true" />
          <input id={inputId} data-autofocus className="input" type="search" value={query} placeholder={D.search} onChange={event => setQuery(event.target.value)} />
        </div>
        {!snapshot
          ? <p className="mainagents__note" role="status"><LoaderCircle size={13} className="spin" aria-hidden="true" />{t.common.loading}</p>
          : candidates.length === 0
            ? <p className="mainagents__note">{D.none}</p>
            : (
              <ul className="mainagents-add__list" aria-label={D.addTitle}>
                {candidates.map(session => {
                  const at = knownActivity(session);
                  return (
                    <li key={session.id}>
                      <button type="button" className={`mainagents-add__item${chosen === session.id ? ' is-chosen' : ''}`} aria-pressed={chosen === session.id}
                        onClick={() => { setChosen(session.id); setError(null); }}>
                        <ProviderGlyph provider={session.provider} size={14} />
                        <span className="mainagents-add__name">{agentName(session)}</span>
                        <span className="mainagents-add__meta">
                          {providerName(session.provider, t)}{session.project ? ` · ${privateName(session.project.name)}` : ''}{at ? ` · ${f.relativeTime(at, now)}` : ''}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
        {error && <p className="anote anote--danger" role="alert">{D.notChanged} {mainAgentFailure(error, t)}</p>}
      </div>
      <footer className="dialog__foot">
        <button type="button" className="btn btn--ghost" onClick={onClose}>{t.common.cancel}</button>
        <button type="button" className="btn btn--primary" disabled={!picked || busy} aria-busy={busy || undefined} onClick={() => void add()}>
          {busy && <LoaderCircle size={14} className="spin" aria-hidden="true" />}{busy ? D.adding : D.make}
        </button>
      </footer>
    </Dialog>
  );
}

/**
 * A turn the board could not confirm. Three different cases (agora, 25 Oct):
 * refused before any process started (safe to run again); started with an
 * unknown result (check it first: running again may repeat its work).
 */
export function UncertainRun({ agent, run }: { agent: PersonalAgentSnapshot; run: PersonalAgentRun }) {
  const { t } = useI18n();
  const U = t.mainAgents.uncertain;
  const [busy, setBusy] = useState<'retry' | 'confirm' | null>(null);
  const [failed, setFailed] = useState(false);
  // One identity per action until it succeeds: a retried click never clears twice.
  const ids = useRef<Record<'retry' | 'confirm', string>>({ retry: newIdentity(), confirm: newIdentity() });
  const refused = run.childPid === null;
  async function clear(action: 'retry' | 'confirm') {
    setBusy(action); setFailed(false);
    try {
      await api.personalAgentResolve(agent.role, { runId: run.id, requestId: ids.current[action], action, note: action === 'retry' ? U.noteRetry : U.noteConfirm });
      ids.current[action] = newIdentity();
      await refreshPersonalAgents();
    } catch { setFailed(true); } finally { setBusy(null); }
  }
  const retry = (
    <button type="button" className={`btn btn--sm ${refused ? 'btn--secondary' : 'btn--ghost'}`} disabled={busy !== null} onClick={() => void clear('retry')}>
      {busy === 'retry' && <LoaderCircle size={13} className="spin" aria-hidden="true" />}{busy === 'retry' ? U.busy : refused ? U.retry : U.retryUnsafe}
    </button>
  );
  const onPage = window.location.pathname === paths.agents(roleSessionId(agent)) || window.location.pathname === paths.mainAgent(roleEntryId(agent.role));
  return (
    <div className={`mainagent-alert${refused ? '' : ' is-unknown'}`} role="alert">
      <p className="mainagent-alert__text"><CircleAlert size={15} aria-hidden="true" />{refused ? U.refused : U.startedUnknown}</p>
      <div className="mainagent-alert__actions">
        {/* Checking means reading its conversation: on its page, the history is right there. */}
        {!refused && !onPage && <Link to={paths.role(agent.role)} className="btn btn--secondary btn--sm">{U.check}</Link>}
        {refused ? retry : null}
        {!refused && retry}
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy !== null} onClick={() => void clear('confirm')}>
          {busy === 'confirm' && <LoaderCircle size={13} className="spin" aria-hidden="true" />}{busy === 'confirm' ? U.busy : U.confirm}
        </button>
      </div>
      {failed && <p className="anote anote--danger">{U.failed}</p>}
    </div>
  );
}

/** What stopped or blocks the role, in one line: never silence. `link`: offers its page, where it is fixed. */
export function RoleProblemNote({ agent, link = false }: { agent: PersonalAgentSnapshot; link?: boolean }) {
  const { t, f } = useI18n();
  const P = t.mainAgents.problem;
  const problem = roleProblem(agent);
  // On Today, a private failure detail stays hidden until Show private; its kind still shows.
  const raw = problem?.kind === 'failed' ? problem.detail : null;
  const { masked } = usePrivateRow([raw, problem?.kind === 'uncertain' ? problem.run.error : null]);
  // Continued in its own app is where it runs, not a fault: said by its status and its conversation, not as a warning.
  if (!problem || problem.kind === 'manual') return null;
  let text: string;
  let tone: 'danger' | 'warn' = 'warn';
  switch (problem.kind) {
    case 'uncertain': text = P.uncertain; tone = 'danger'; break;
    case 'retrying': text = `${P.retrying(problem.attempt, problem.maxAttempts)}${problem.nextAt ? ` ${P.nextTry(f.clockTime(problem.nextAt))}` : ''}`; break;
    case 'failed': text = P.failed; tone = 'danger'; break;
    case 'unavailable': text = P.unavailable; tone = 'danger'; break;
    case 'disabled': text = P.disabled; break;
  }
  // Translate codes only. Preserve the notice, diagnostic or sentence checked by the privacy gate.
  const detail = problem.kind === 'failed' && !masked
    ? raw && !/^[A-Z][A-Z0-9_]*$/.test(raw) ? systemText(raw, t.locale) : personalAgentErrorText(raw, t.locale)
    : null;
  return (
    <p className={`role-problem role-problem--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <TriangleAlert size={14} aria-hidden="true" />
      <span>{text}{detail && <span className="role-problem__detail"> {detail}</span>}</span>
      {link && <Link to={paths.role(agent.role)} className="btn btn--ghost btn--sm">{P.fix}</Link>}
    </p>
  );
}

/** The model chip: the role's model from its next turn on. */
function RoleModel({ agent }: { agent: PersonalAgentSnapshot }) {
  const { t } = useI18n();
  const M = t.mainAgents;
  const id = useId();
  const [changed, setChanged] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = roleModel(agent) as ClaudeModel;
  async function save(model: ClaudeModel, effort: ModelEffort | null) {
    setFailed(false);
    try {
      await api.personalAgentSettings(agent.role, { requestId: newIdentity(), expectedVersion: agent.settingsVersion ?? 0, model, effort });
      setChanged(true);
      await refreshPersonalAgents();
    } catch { setFailed(true); }
  }
  return (
    <>
      <label className="sr-only" htmlFor={`${id}-model`}>{M.model.label}</label>
      <Select id={`${id}-model`} className="cchip cchip--select" value={current}
        onChange={event => void save(event.target.value as ClaudeModel, agent.effort ?? null)}>
        {CLAUDE_MODELS.map(model => <option key={model} value={model}>{modelLabel(model)}</option>)}
      </Select>
      <label className="sr-only" htmlFor={`${id}-effort`}>{M.model.effort}</label>
      <Select id={`${id}-effort`} className="cchip cchip--select" value={agent.effort ?? ''}
        onChange={event => void save(current, (event.target.value || null) as ModelEffort | null)}>
        <option value="">{M.model.defaultEffort}</option>
        {MODEL_EFFORTS.map(effort => <option key={effort} value={effort}>{effort}</option>)}
      </Select>
      {(changed || failed) && <span className={`cchip-note${failed ? ' is-warn' : ''}`} role="status">{failed ? M.model.failed : M.model.next}</span>}
    </>
  );
}

/**
 * One field for one role: it writes to the role's own queue, never into its native conversation directly.
 * The draft is the role's, kept across pages and reloads; the page and the side panel share it.
 */
export function RoleComposer({ agent, compact = false }: { agent: PersonalAgentSnapshot; compact?: boolean }) {
  const { t } = useI18n();
  const C = t.mainAgents.compose;
  const role = t.mainAgents.role[agent.role];
  const inputId = useId();
  const draft = useRoleDraft(agent.role);
  const send = useRoleSend(agent.role);
  const [empty, setEmpty] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const sending = send.phase === 'sending';
  const unsure = send.phase === 'uncertain' ? send : null;
  // In flight or unconfirmed, the field shows exactly the request that left, and cannot be edited under its ID.
  const held = sending || unsure !== null;
  const shown = send.phase === 'sending' || send.phase === 'uncertain' ? send.text : draft;

  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight + 2, compact ? 180 : 280)}px`;
  }, [shown, compact]);

  function submit() {
    if (held) return;
    if (!draft.trim()) { setEmpty(true); return; }
    setEmpty(false);
    sendRoleMessage(agent.role, draft);
  }
  const warn = send.phase === 'refused' ? C.refused(failureText(send.failure, t))
    : unsure ? `${C.uncertain}${unsure.failure ? ` ${failureText(unsure.failure, t)}` : ''}`
      : empty ? C.empty : null;
  const note = warn ?? (agent.status === 'running' ? C.busy(role) : agent.status === 'unavailable' ? C.unavailable : null);
  return (
    <form className={`ccompose rcompose${compact ? '' : ' rcompose--page'}`} aria-busy={sending || undefined} onSubmit={event => { event.preventDefault(); submit(); }}>
      <div className="ccompose__box">
        <label className="sr-only" htmlFor={inputId}>{C.label(role)}</label>
        <textarea ref={input} id={inputId} data-role-compose={agent.role} className="ccompose__input" rows={compact ? 2 : 3} value={shown} placeholder={C.placeholder(role)}
          maxLength={16_000} aria-describedby={`${inputId}-note`} readOnly={held}
          onChange={event => {
            if (held) return;
            setRoleDraft(agent.role, event.target.value);
            setEmpty(false);
            // A refusal was read: whatever is sent next is a new request.
            dismissRoleRefusal(agent.role);
          }}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }} />
        <div className="ccompose__bar rcompose__bar">
          <span className="cchip" title={C.noPageTitle}><FileX size={12} aria-hidden="true" />{C.noPage}</span>
          <RoleModel agent={agent} />
          {!compact && !held && <span className="rcompose__hint" aria-hidden="true">{C.hint}</span>}
          {unsure ? <>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void refreshPersonalAgents()}>{C.check}</button>
            <button type="button" className="btn btn--primary btn--sm rcompose__retry" title={C.retryHint} onClick={() => retryRoleMessage(agent.role)}>
              <RotateCcw size={13} aria-hidden="true" />{C.retry}
            </button>
          </> : (
            <button type="submit" className="ccompose__send" aria-label={C.send} title={C.send} disabled={sending} aria-busy={sending || undefined}>
              {sending ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}
            </button>
          )}
        </div>
      </div>
      <p id={`${inputId}-note`} className={`ccompose__note${warn ? ' is-warn' : ''}`} role={warn && !empty ? 'alert' : 'status'}>{note}</p>
    </form>
  );
}

/** Today's one line about the main agents: each opens its own page. */
export function MainAgentsLine() {
  const { t, f } = useI18n();
  const M = t.mainAgents;
  const { agents } = usePersonalAgents();
  const now = useNow();
  if (!agents) return null;
  return (
    <p className="mainagents-line">
      {agents.map(agent => {
        const unseen = roleUnseen(agent);
        return (
          <Link key={agent.role} to={`${paths.role(agent.role)}${agent.hold ? '#reply' : ''}`} className="mainagents-line__item" title={agent.hold ? M.continueByMessage : undefined}>
            <span className={`mainagents-line__dot mainagent-status--${agent.status}`} aria-hidden="true" />
            {M.role[agent.role]} · {personalAgentWaitText(agent, t.locale, now) ?? M.status[agent.status]}
            {agent.nextWakeAt && !agent.pendingCount && agent.status !== 'uncertain' && <> · {M.nextWake(f.clockTime(agent.nextWakeAt))}</>}
            {unseen > 0 && <span className="mainagents__unread" title={M.nav.unread(unseen)}>{unseen}<span className="sr-only"> · {M.nav.unread(unseen)}</span></span>}
          </Link>
        );
      })}
    </p>
  );
}

/**
 * Today: the role's latest completed message, where it cannot be missed, with its page one click away.
 * Reading it here never marks it seen: only the conversation itself does, once the reply is on screen.
 */
/** On Today, a message that names the private topic reads as private until he reveals it (lib/todayPrivacy). */
export function RoleLatest({ role }: { role: PersonalRole }) {
  const { t, f } = useI18n();
  const M = t.mainAgents;
  const now = useNow();
  const titleId = useId();
  const { agents } = usePersonalAgents();
  const agent = agents?.find(item => item.role === role) ?? null;
  const reply = agent ? latestReply(agent) : null;
  const { masked } = usePrivateRow([reply?.text]);
  if (!agent) return null;
  const unseen = roleUnseen(agent);
  const name = M.role[role];
  // Nothing from it and nothing wrong: no block, no sentence to read.
  if (!reply && !roleProblem(agent)) return null;
  return (
    <section className={`role-latest${unseen > 0 ? ' is-unread' : ''}`} aria-labelledby={titleId}>
      <header className="role-latest__head">
        <h2 id={titleId} className="role-latest__title">{M.today.title(name)}</h2>
        {unseen > 0 && <span className="role-latest__new" title={M.nav.unread(unseen)}>{M.today.new}</span>}
        <StatusPill agent={agent} />
        {reply && <time className="role-latest__time" dateTime={reply.at} title={f.fullDateTime(reply.at)}>{f.relativeTime(reply.at, now)}</time>}
      </header>
      <RoleProblemNote agent={agent} />
      {reply && masked
        ? <p className="role-latest__none role-latest__private">{t.today.v2.privateMessage(name)}</p>
        : reply
        ? <div className="role-latest__body"><Markdown text={reply.text} className="role-latest__md md--chat" /></div>
        : <p className="role-latest__none">{M.today.none(name)}</p>}
      <div className="role-latest__actions">
        <Link to={paths.role(role)} className="btn btn--secondary btn--sm"><MessageSquare size={13} aria-hidden="true" />{M.today.open}</Link>
        {agent.mode === 'managed' && agent.enabled && (
          <Link to={`${paths.role(role)}#reply`} className="btn btn--ghost btn--sm"><Reply size={13} aria-hidden="true" />{M.today.reply}</Link>
        )}
      </div>
    </section>
  );
}
