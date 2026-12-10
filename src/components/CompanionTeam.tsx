import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { privateName } from '../lib/privateName';
import { usePrivacy, usePrivateAgent, usePrivateName } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, LoaderCircle, Mail, MessagesSquare, RefreshCw, Reply, Send, Square, TriangleAlert, UserPlus, Users,
} from 'lucide-react';
import type { AgentMessage } from '../../shared/contracts';
import type { CompanionConversation, CompanionTurn } from '../../shared/companion';
import type { CoordinationAction, CoordinationAgent, CoordinationSnapshot } from '../../shared/coordination';
import { api, toFailure, type ApiFailure } from '../api';
import { Link, paths } from '../router';
import { useI18n } from '../i18n';
import { systemText } from '../i18n/system';
import { useUi } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { companionStore, useCompanion } from '../state/companion';
import { useNow, type Resource } from '../lib/hooks';
import { DELIVERY_TONE } from '../lib/agents';
import { providerName } from '../lib/sessions';
import { answerRoutes, densityOf, openQuickAnswer, requestHeadline, tabOf, useAttention } from '../lib/attention';
import { WORKER_TONE, isBusy, messagesOf, partyOf, type Party } from '../lib/coordination';
import { companionFailure, companionReason, reasonLine, type Reason } from '../lib/companionErrors';
import { requestId } from '../lib/uuid';
import { nativeChatStore, nativeRef } from '../lib/nativeChat';
import { NativeDestinations, NativeOpenNote } from './NativeChat';
import { CopyButton } from './Copy';
import { ProviderGlyph } from './Glyphs';
import { Markdown } from './Markdown';

/*
 * The assistant's team, inside its panel. What it shows comes from the board's
 * coordination snapshot only: a launch or a message exists here because the
 * board recorded it, never because an answer says so. Workers are analysis
 * workers (board context, no files, commands or edits); their native
 * conversation is read on the Agents page, and shown or opened natively (its
 * provider's app or a terminal) only once the board's own run has ended.
 */

function ReasonText({ reason }: { reason: Reason }) {
  const { t } = useI18n();
  return <>{reason.text}{reason.detail && <span className="creason__detail"> {t.companion.technical(reason.detail)}</span>}</>;
}

/** Stable order: who was launched first stays first, so a poll never reshuffles the team. */
const byLaunch = (a: CoordinationAgent, b: CoordinationAgent) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

export function WorkerStatus({ agent, compact = false }: { agent: CoordinationAgent; compact?: boolean }) {
  const { t } = useI18n();
  const tm = t.companion.team;
  const label = tm.status[agent.status];
  if (compact) return <span className={`cteam-dot cteam-dot--${agent.status}`} title={`${label} · ${tm.statusHint[agent.status]}`}><span className="sr-only">{label}</span></span>;
  return (
    <span className={`agent-badge agent-badge--${WORKER_TONE[agent.status]} cteam-status cteam-status--${agent.status}`} title={tm.statusHint[agent.status]}>
      {agent.status === 'running' || agent.status === 'pending' ? <LoaderCircle size={10} className="spin" aria-hidden="true" /> : <i aria-hidden="true" />}{label}
    </span>
  );
}

export function DeliveryBadge({ message }: { message: AgentMessage }) {
  const { t } = useI18n();
  const state = message.delivery?.state;
  if (!state) return null;
  const words = t.delivery[state];
  return (
    <span className={`agent-badge agent-badge--${DELIVERY_TONE[state]}`} title={systemText(message.delivery?.reason, t.locale) ?? words.hint}>
      <i aria-hidden="true" />{words.label}
    </span>
  );
}

/** A sender or recipient by the name the board knows; an ID only when it knows none. */
export function partyName(party: Party, t: ReturnType<typeof useI18n>['t']): string {
  const tm = t.companion.team;
  switch (party.kind) {
    case 'human': return tm.you;
    case 'broadcast': return tm.project;
    case 'assistant': return privateName(party.name || tm.assistant, 'agent');
    case 'worker': return privateName(party.name || tm.unknown, 'agent');
    case 'unknown': return tm.unknown;
  }
}

function PartyLabel({ party }: { party: Party }) {
  const { t } = useI18n();
  // Decided on the party's raw name; partyName itself already masks what it returns.
  const rawName = party.kind === 'assistant' || party.kind === 'worker' ? party.name || partyName(party, t) : partyName(party, t);
  const name = usePrivateName(rawName, t.privacy.agent);
  const masked = name !== rawName;
  return (
    <span className={`cteam-party cteam-party--${party.kind}`} title={party.kind === 'unknown' && !masked ? party.id : undefined}>
      {party.provider && <ProviderGlyph provider={party.provider} size={11} />}{name}
    </span>
  );
}

/* ───────────── The strip above the chat ───────────── */

const STRIP_MAX = 4;

/** One line above the chat, only once something was delegated: who works for this chat, and how each is doing. */
export function TeamStrip({ snapshot }: { snapshot: CoordinationSnapshot | null }) {
  const { t } = useI18n();
  const tm = t.companion.team;
  const agents = [...(snapshot?.agents ?? [])].sort(byLaunch);
  if (!agents.length) return null;
  const shown = agents.slice(0, STRIP_MAX);
  return (
    <div className="cteam-strip" role="group" aria-label={tm.strip}>
      <Users size={13} className="cteam-strip__icon" aria-hidden="true" />
      {shown.map(agent => <TeamChip key={agent.id} agent={agent} />)}
      {agents.length > STRIP_MAX && (
        <button type="button" className="cteam-chip cteam-chip--more" aria-label={tm.button} onClick={() => companionStore.showView('team')}>{tm.more(agents.length - STRIP_MAX)}</button>
      )}
    </div>
  );
}

/** One worker in the strip; a private one reads "Private agent" (lib/privacy). */
function TeamChip({ agent: raw }: { agent: CoordinationAgent }) {
  const { t } = useI18n();
  const tm = t.companion.team;
  const agent = usePrivateAgent(raw, t.privacy);
  return (
    <button type="button" className="cteam-chip" title={`${agent.name} · ${providerName(agent.provider, t)} · ${tm.status[agent.status]}`}
      onClick={() => companionStore.showView('team', agent.id)}>
      <ProviderGlyph provider={agent.provider} size={11} />
      <span className="cteam-chip__name">{agent.name}</span>
      <WorkerStatus agent={agent} compact />
    </button>
  );
}

/* ───────────── Receipts and results in the chat ───────────── */

/**
 * A worker's name in a receipt or a result line, by the same rule as its chip (usePrivateAgent): private when its
 * name, task or reply names the private topic, and its recorded fallback name is gated too.
 */
function workerName(agent: CoordinationAgent | null, fallback: string, reveal: boolean, label: string): string {
  if (reveal) return agent?.name ?? fallback;
  if (agent && privateRow([agent.name, agent.task, agent.reply])) return label;
  return privateName(agent?.name ?? fallback, 'agent');
}

/** Under an answer: what the board recorded while it was written. Each line opens the agent it names. */
export function TurnReceipts({ actions, snapshot }: { actions: CoordinationAction[]; snapshot: CoordinationSnapshot | null }) {
  const { t } = useI18n();
  const { reveal } = usePrivacy();
  const tm = t.companion.team;
  if (!actions.length) return null;
  return (
    <ul className="cteam-receipts" aria-label={tm.receipts}>
      {actions.map(action => {
        const agent = snapshot?.agents.find(item => item.id === action.targetId) ?? null;
        const message = snapshot?.messages.find(item => item.id === action.messageId) ?? null;
        // Through the name gate, with its fallback: the chip, the receipt and the result say the same (lib/privateName).
        const name = workerName(agent, action.targetName, reveal, t.privacy.agent);
        return (
          <li key={action.id}>
            <button type="button" className="cteam-receipt" title={tm.receiptTitle} onClick={() => companionStore.showView('team', agent?.id ?? action.targetId)}>
              {action.kind === 'launch' ? <UserPlus size={12} aria-hidden="true" /> : <Mail size={12} aria-hidden="true" />}
              {agent && <ProviderGlyph provider={agent.provider} size={11} />}
              <span className="cteam-receipt__text">{action.kind === 'launch' ? tm.launched(name) : tm.messaged(name)}</span>
              {action.kind === 'launch' && agent ? <WorkerStatus agent={agent} /> : message && <DeliveryBadge message={message} />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const CLAMP_CHARS = 420;

/**
 * An automatic follow-up: one line saying whose result came back, and when.
 * The assistant's answer below is the summary; the worker's full reply opens
 * in place. It never looks like something you typed.
 */
export function ResultOrigin({ turn, snapshot }: { turn: CompanionTurn & { origin: NonNullable<CompanionTurn['origin']> }; snapshot: CoordinationSnapshot | null }) {
  const { t, f } = useI18n();
  const tm = t.companion.team;
  const now = useNow();
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const { reveal } = usePrivacy();
  const agent = snapshot?.agents.find(item => item.id === turn.origin.agentId) ?? null;
  const name = workerName(agent, turn.origin.agentName, reveal, t.privacy.agent);
  return (
    <div className={`cresult${expanded ? ' is-open' : ''}`}>
      <button type="button" className="cresult__line" aria-expanded={expanded} aria-controls={bodyId} title={tm.resultNote} onClick={() => setExpanded(value => !value)}>
        <Reply size={12} className="cresult__icon" aria-hidden="true" />
        {agent && <ProviderGlyph provider={agent.provider} size={11} />}
        <span className="cresult__who">{tm.result(name)}</span>
        <span className="cresult__auto">{tm.automatic}</span>
        <time dateTime={turn.createdAt} title={f.fullDateTime(turn.createdAt)}>{f.shortTime(turn.createdAt, now)}</time>
        <ChevronDown size={13} className="cresult__chevron" aria-hidden="true" />
        <span className="sr-only">. {tm.resultNote} {expanded ? tm.resultHide : tm.resultShow}</span>
      </button>
      <div id={bodyId} className="cresult__body" hidden={!expanded}>
        {expanded && <Markdown text={turn.text} className="cturn__text md--chat" />}
        <button type="button" className="btn btn--ghost btn--sm cresult__open" onClick={() => companionStore.showView('team', turn.origin.agentId)}>
          <Users size={13} aria-hidden="true" />{tm.open(name)}
        </button>
      </div>
    </div>
  );
}

/* ───────────── The team view ───────────── */

export function TeamView({ conversation, coordination, agentId }: { conversation: CompanionConversation | null; coordination: Resource<CoordinationSnapshot>; agentId: string | null }) {
  const { t } = useI18n();
  const tm = t.companion.team;
  const snapshot = coordination.data;
  const agent = agentId ? snapshot?.agents.find(item => item.id === agentId) ?? null : null;
  const heading = useRef<HTMLHeadingElement>(null);
  // A new view takes focus at its heading, so keyboard and screen reader users land where it changed.
  useEffect(() => { heading.current?.focus(); }, [agentId, Boolean(agent)]);

  if (agentId && agent && snapshot && conversation) {
    return <AgentDetail key={agent.id} agent={agent} snapshot={snapshot} reload={coordination.reload} headingRef={heading} />;
  }
  const agents = [...(snapshot?.agents ?? [])].sort(byLaunch);
  return (
    <div className="cteam">
      <div className="cteam__bar">
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => companionStore.showView('chat')}><ArrowLeft size={14} aria-hidden="true" />{tm.backToChat}</button>
        {conversation && (
          <button type="button" className="icon-btn icon-btn--sm" aria-label={t.companion.retry} title={t.companion.retry} onClick={coordination.reload} disabled={coordination.loading}>
            <RefreshCw size={13} className={coordination.loading ? 'spin' : undefined} aria-hidden="true" />
          </button>
        )}
      </div>
      <h3 ref={heading} tabIndex={-1} className="cteam__title">{tm.title}{agents.length > 0 && <span className="cteam__count">{agents.length}</span>}</h3>
      {!conversation
        ? <p className="cteam__empty">{tm.noChat}</p>
        : coordination.error && !snapshot
          ? (
            <p className="cdock__banner cteam__banner" role="alert">
              <TriangleAlert size={13} aria-hidden="true" /><span>{tm.failed} <ReasonText reason={companionFailure(coordination.error, t)} /></span>
              <button type="button" className="btn btn--ghost btn--sm" onClick={coordination.reload}>{t.companion.retry}</button>
            </p>
          )
          : !snapshot
            ? <p className="cteam__empty" role="status"><LoaderCircle size={13} className="spin" aria-hidden="true" /> {tm.loading}</p>
            : agents.length === 0
              ? (
                <div className="cteam__intro">
                  <p className="cteam__intro-title">{tm.emptyTitle}</p>
                  <p>{tm.emptyText}</p>
                </div>
              )
              : (
                <ul className="cteam__list">
                  {agents.map(item => <li key={item.id}><AgentCard agent={item} snapshot={snapshot} /></li>)}
                </ul>
              )}
      {/* Said every time: what these agents can and cannot do. */}
      <ul className="cteam__limits">
        <li>{tm.capability}</li>
        <li>{tm.notAdopted}</li>
      </ul>
    </div>
  );
}

function AgentCard({ agent: raw, snapshot }: { agent: CoordinationAgent; snapshot: CoordinationSnapshot }) {
  const { t, f } = useI18n();
  const agent = usePrivateAgent(raw, t.privacy);
  const tm = t.companion.team;
  const now = useNow();
  const count = messagesOf(agent, snapshot.messages).length;
  return (
    <button type="button" className={`cteam-card cteam-card--${agent.status}`} onClick={() => companionStore.showView('team', agent.id)}>
      <span className="cteam-card__head">
        <ProviderGlyph provider={agent.provider} size={13} />
        <span className="cteam-card__name">{agent.name}</span>
        <span className="cteam-card__provider">{providerName(agent.provider, t)}</span>
        <WorkerStatus agent={agent} />
      </span>
      <span className="cteam-card__task"><span className="cteam-card__label">{tm.task}</span> {agent.task}</span>
      {agent.reply
        ? <span className="cteam-card__reply">{agent.reply}</span>
        : <span className="cteam-card__reply is-empty">{tm.noReply}</span>}
      <span className="cteam-card__foot">
        <span><MessagesSquare size={11} aria-hidden="true" /> {t.common.messages(count)}</span>
        <time dateTime={agent.updatedAt} title={f.fullDateTime(agent.updatedAt)}>{f.shortTime(agent.updatedAt, now)}</time>
      </span>
    </button>
  );
}

/* ───────────── One agent ───────────── */

function AgentDetail({ agent: raw, snapshot, reload, headingRef }: {
  agent: CoordinationAgent; snapshot: CoordinationSnapshot; reload: () => void; headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { t, f } = useI18n();
  const agent = usePrivateAgent(raw, t.privacy);
  const tm = t.companion.team;
  const { notify } = useUi();
  const now = useNow();
  const [stopping, setStopping] = useState(false);
  const busy = isBusy(agent);
  const parent = snapshot.actors.find(actor => actor.id === agent.parentActorId);
  const messages = messagesOf(agent, snapshot.messages);
  const reason = agent.error ? companionReason(agent.error, t) : null;
  const snapshots = [snapshot];
  // Its own native conversation, by the native ID the board recorded; none before it started (never made up).
  const target = nativeRef(agent.provider, agent.nativeId);
  // When its run ends, where it may open can change: read it again rather than keep a stale refusal.
  const wasBusy = useRef(busy);
  const targetId = target?.id ?? null;
  useEffect(() => {
    if (wasBusy.current && !busy && targetId) nativeChatStore.load(targetId);
    wasBusy.current = busy;
  }, [busy, targetId]);

  async function stop() {
    if (stopping) return;
    setStopping(true);
    try {
      await api.coordinationStop(agent.id);
      notify({ tone: 'neutral', title: m => m.companion.team.stopRequested(agent.name) });
      reload();
    } catch (error) {
      const known = toFailure(error);
      notify({ tone: 'danger', title: m => m.companion.team.stopFailed, detail: m => reasonLine(companionFailure(known, m), m) });
    } finally { setStopping(false); }
  }

  return (
    <div className="cteam cteam--agent">
      <div className="cteam__scroll">
        <div className="cteam__bar">
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => companionStore.showView('team')}><ArrowLeft size={14} aria-hidden="true" />{tm.backToTeam}</button>
        </div>
        <header className="cagent__head">
          <h3 ref={headingRef} tabIndex={-1} className="cagent__name"><ProviderGlyph provider={agent.provider} size={14} />{agent.name}</h3>
          <p className="cagent__facts">
            <span>{providerName(agent.provider, t)}</span>
            <WorkerStatus agent={agent} />
            <span className="tag cagent__kind" title={tm.analysisTitle}>{tm.analysis}</span>
          </p>
          <p className="cagent__by" title={f.fullDateTime(agent.createdAt)}>{tm.launchedBy(parent?.name || tm.assistant, f.relativeTime(agent.createdAt, now))}</p>
        </header>

        <section className="cagent__task" aria-label={tm.task}>
          <p className="cagent__label">{tm.task}</p>
          <p className="cagent__task-text">{agent.task}</p>
        </section>

        <div className="cagent__ids">
          <span className="cagent__label">{tm.nativeId}</span>
          {agent.nativeId
            ? <span className="cagent__id"><code title={agent.nativeId}>{agent.nativeId}</code><CopyButton value={agent.nativeId} label={tm.copyId(agent.nativeId)} /></span>
            : <span className="muted">{tm.nativePending}</span>}
        </div>
        <div className="cagent__links">
          {agent.sessionId && (
            <Link to={paths.agents(agent.sessionId)} className="btn btn--secondary btn--sm" title={tm.readNativeTitle}>
              <ArrowUpRight size={13} aria-hidden="true" />{tm.readNative}
            </Link>
          )}
          {/* Written to only from this card; while the board's run writes to it, every place says why it waits. */}
          {target && <NativeDestinations target={target} name={agent.name} hold={busy ? 'COORDINATION_WORKER_BUSY' : null} holdHere="NATIVE_ASSISTANT_WORKER" />}
          <Link to={paths.exchanges({ agent: agent.id })} className="btn btn--ghost btn--sm"><MessagesSquare size={13} aria-hidden="true" />{tm.exchanges}</Link>
          {busy && agent.activeRunId && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void stop()} disabled={stopping} title={tm.stopHint}>
              {stopping ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Square size={12} aria-hidden="true" />}{stopping ? tm.stopping : tm.stop}
            </button>
          )}
        </div>
        {target && <div className="cagent__notes"><NativeOpenNote session={target} /></div>}
        {busy && <p className="cturn__note" role="note">{tm.runningNote(agent.name)}</p>}
        {reason && (agent.status === 'failed' || agent.status === 'interrupted') && (
          <p className={agent.status === 'failed' ? 'cturn__error' : 'cturn__note'} role="note"><ReasonText reason={reason} /></p>
        )}

        <AgentQuestions agent={agent} />

        <section className="cagent__section" aria-label={tm.latest}>
          <p className="cagent__label">{tm.latest}</p>
          {agent.reply ? <Markdown text={agent.reply} className="cturn__text md--chat cagent__reply" /> : <p className="muted cagent__none">{tm.noReply}</p>}
        </section>

        <section className="cagent__section" aria-label={tm.timeline}>
          <p className="cagent__label">{tm.timeline}</p>
          {messages.length === 0
            ? <p className="muted cagent__none">{tm.timelineEmpty}</p>
            : <ol className="cagent__timeline">{messages.map(message => <li key={message.id}><TimelineMessage message={message} snapshots={snapshots} /></li>)}</ol>}
        </section>
      </div>
      <WorkerComposer agent={agent} onSent={reload} />
    </div>
  );
}

function TimelineMessage({ message, snapshots }: { message: AgentMessage; snapshots: CoordinationSnapshot[] }) {
  const { t, f } = useI18n();
  const now = useNow();
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const long = message.text.length > CLAMP_CHARS || message.text.split('\n').length > 6;
  const reason = systemText(message.delivery?.reason, t.locale);
  return (
    <article className="cmsg" id={`cmsg-${message.id}`}>
      <p className="cmsg__route">
        <PartyLabel party={partyOf(message.from, snapshots)} />
        <ArrowRight size={11} aria-hidden="true" />
        <PartyLabel party={partyOf(message.to, snapshots)} />
        <time dateTime={message.createdAt} title={f.fullDateTime(message.createdAt)}>{f.shortTime(message.createdAt, now)}</time>
      </p>
      <div id={bodyId} className={`cmsg__text${long && !expanded ? ' is-clamped' : ''}`}><Markdown text={message.text} className="md--chat" /></div>
      <p className="cmsg__foot">
        <DeliveryBadge message={message} />
        {long && (
          <button type="button" className="btn btn--ghost btn--sm" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(value => !value)}>
            {expanded ? t.common.collapse : t.exchanges.showMessage}
          </button>
        )}
      </p>
      {reason && <p className="cmsg__reason">{reason}</p>}
    </article>
  );
}

/** Questions this worker asked in its own conversation; answered there, never through the assistant. */
function AgentQuestions({ agent }: { agent: CoordinationAgent }) {
  const { t, f } = useI18n();
  const tm = t.companion.team;
  const now = useNow();
  const { index } = useWorkspace();
  const { requests } = useAttention();
  if (!agent.sessionId) return null;
  const own = index.sessions.get(agent.sessionId)?.id ?? agent.sessionId;
  const open = requests.filter(request => tabOf(request) === 'owe' && (index.sessions.get(request.asker.sessionId)?.id ?? request.asker.sessionId) === own);
  if (!open.length) return null;
  return (
    <section className="cagent__section cagent__questions" aria-label={tm.questions(open.length)}>
      <p className="cagent__label cagent__label--warn">{tm.questions(open.length)}</p>
      <ul>
        {open.map(request => {
          const full = densityOf(request) === 'full' || answerRoutes(request).length === 0;
          return (
            <li key={request.id}>
              <span className="cagent__question">{requestHeadline(request) || t.attention.card.untitled}</span>
              <span className="muted" title={f.fullDateTime(request.askedAt)}>{f.shortTime(request.askedAt, now)}</span>
              {full
                ? <Link to={paths.inbox(request.id)} className="btn btn--secondary btn--sm">{tm.read}</Link>
                : <button type="button" className="btn btn--secondary btn--sm" onClick={() => openQuickAnswer(request.id)}>{tm.answer}</button>}
            </li>
          );
        })}
      </ul>
      <p className="cagent__hint">{tm.questionsNote}</p>
    </section>
  );
}

/* ───────────── Outside the panel ───────────── */

/**
 * On a worker's own page: whose worker it is, and, while the board's run is
 * under way, why only its history is offered. Nothing here writes to it.
 */
export function WorkerSessionNote({ agent: raw, conversationId }: { agent: CoordinationAgent; conversationId: string }) {
  const { t } = useI18n();
  const tm = t.companion.team;
  const agent = usePrivateAgent(raw, t.privacy);
  const chats = useCompanion().snapshot?.conversations ?? [];
  const chat = chats.find(item => item.id === conversationId);
  const chatTitle = usePrivateName(chat?.title || t.companion.untitled, t.privacy.conversation);
  const busy = isBusy(agent);
  return (
    <div className={`cworker-note${busy ? ' is-busy' : ''}`} role="note">
      <Users size={14} aria-hidden="true" />
      <span className="cworker-note__text">
        {chat ? tm.workerOf(chatTitle) : tm.workerOfUnknown}
        {busy && <> · {tm.runningNote(agent.name)}</>}
      </span>
      <WorkerStatus agent={agent} />
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => companionStore.openAgent(conversationId, agent.id, agent)}>{tm.openInAssistant}</button>
    </div>
  );
}

/* ───────────── Writing to one worker ───────────── */

interface WorkerDraft { text: string; attempt: { requestId: string; text: string } | null }
const draftKey = (agentId: string) => `master-board:team-draft:${agentId}`;

function readWorkerDraft(agentId: string): WorkerDraft {
  try {
    const data = JSON.parse(sessionStorage.getItem(draftKey(agentId)) ?? 'null') as Partial<WorkerDraft> | null;
    if (data && typeof data.text === 'string') {
      const attempt = data.attempt && typeof data.attempt.requestId === 'string' && typeof data.attempt.text === 'string' ? data.attempt : null;
      return { text: data.text, attempt };
    }
  } catch { /* Draft storage is optional. */ }
  return { text: '', attempt: null };
}

/** Network loss, timeout, a server error or an unreadable answer: the message may have been recorded. */
const uncertain = (failure: ApiFailure) => failure.status === 0 || failure.status >= 500 || failure.code === 'TIMEOUT' || failure.code === 'NETWORK' || failure.code === 'INVALID_RESPONSE';

/**
 * A message from you to this worker. Recorded is all a success says: the
 * delivery state and the reply arrive with the snapshot. An unconfirmed send
 * keeps its identity and text, and is only ever retried as the same request.
 */
function WorkerComposer({ agent: raw, onSent }: { agent: CoordinationAgent; onSent: () => void }) {
  const { t } = useI18n();
  const agent = usePrivateAgent(raw, t.privacy);
  const tm = t.companion.team;
  const { notify } = useUi();
  const inputId = useId();
  const hintId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState<WorkerDraft>(() => readWorkerDraft(agent.id));
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ failure: ApiFailure; uncertain: boolean } | null>(null);
  const inFlight = useRef(false);
  const external = agent.status === 'external';
  const frozen = sending || draft.attempt !== null;

  useEffect(() => { try { sessionStorage.setItem(draftKey(agent.id), JSON.stringify(draft)); } catch { /* In-memory draft stays usable. */ } }, [agent.id, draft]);
  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [draft.text]);

  async function send() {
    if (inFlight.current || external) return;
    const attempt = draft.attempt ?? (draft.text.trim() ? { requestId: requestId(), text: draft.text.trim() } : null);
    if (!attempt) return;
    inFlight.current = true;
    setSending(true);
    setFailure(null);
    const next = { ...draft, attempt };
    setDraft(next);
    // Kept before the request leaves, so a reload in between still retries the same one.
    try { sessionStorage.setItem(draftKey(agent.id), JSON.stringify(next)); } catch { /* Optional storage. */ }
    try {
      await api.coordinationMessage(agent.id, attempt.text, attempt.requestId);
      setDraft({ text: '', attempt: null });
      notify({ tone: 'success', title: m => m.companion.team.recorded(agent.name), detail: m => m.companion.team.recordedDetail });
      onSent();
    } catch (error) {
      const known = toFailure(error);
      const unsure = uncertain(known);
      // Refused before anything was recorded: the text is yours again. Unconfirmed: it stays locked to the same request.
      if (!unsure) setDraft({ text: attempt.text, attempt: null });
      setFailure({ failure: known, uncertain: unsure });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
  }

  const unconfirmed = draft.attempt !== null && !sending;
  return (
    <form className="ccompose cagent__compose" aria-label={tm.composeLabel(agent.name)} onSubmit={event => { event.preventDefault(); void send(); }}>
      {failure && !failure.uncertain && (
        <div className="ccompose__alert" role="alert">
          <TriangleAlert size={13} aria-hidden="true" /><span><strong>{tm.refused}</strong> <ReasonText reason={companionFailure(failure.failure, t)} /></span>
        </div>
      )}
      {unconfirmed && (
        <div className="cagent__unconfirmed" role="alert">
          <TriangleAlert size={13} aria-hidden="true" />
          <span>{tm.unconfirmed}{failure && <span className="muted"> <ReasonText reason={companionFailure(failure.failure, t)} /></span>}</span>
        </div>
      )}
      {external
        ? <p className="ccompose__note is-warn">{tm.composeExternal}</p>
        : isBusy(agent) && <p className="ccompose__note">{tm.composeBusy(agent.name)}</p>}
      <label className="sr-only" htmlFor={inputId}>{tm.composeLabel(agent.name)}</label>
      <div className="ccompose__box">
        <textarea id={inputId} ref={textarea} className="ccompose__input" rows={2} maxLength={16000} value={draft.attempt?.text ?? draft.text} readOnly={frozen} disabled={external}
          placeholder={tm.composePlaceholder(agent.name)} aria-describedby={hintId} onKeyDown={onKeyDown}
          onChange={event => setDraft(value => ({ ...value, text: event.target.value }))} />
        <div className="ccompose__bar">
          <span id={hintId} className="ccompose__scope">{tm.composeLabel(agent.name)} · <span className="ccompose__keys">{tm.composeKeys}</span></span>
          <span className="cagent__compose-actions">
            {unconfirmed && (
              <button type="button" className="btn btn--ghost btn--sm" title={tm.keepDraftHint} onClick={() => { setDraft({ text: '', attempt: null }); setFailure(null); }}>{tm.keepDraft}</button>
            )}
            <button type="submit" className="btn btn--primary btn--sm" disabled={external || sending || (!draft.attempt && !draft.text.trim())}>
              {sending ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Send size={13} aria-hidden="true" />}{unconfirmed ? tm.retrySame : tm.composeSend}
            </button>
          </span>
        </div>
      </div>
    </form>
  );
}
