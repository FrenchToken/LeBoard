import { useEffect, useRef, useState } from 'react';
import { usePrivateName } from '../lib/privacy';
import { ArrowUpRight, Clock, LoaderCircle, MessageSquare, Power, RotateCcw, TriangleAlert } from 'lucide-react';
import type { TranscriptMessage } from '../../shared/contracts';
import type { MainAgentEntry } from '../../shared/main-agents';
import type { PersonalAgentSnapshot, PersonalEvent, PersonalRole } from '../../shared/personal-agents';
import { entryRole, mainAgentName, refreshMainAgents, mainAgentNameRaw } from '../lib/mainAgents';
import { systemText } from '../i18n/system';
import { useSessionHolds } from '../lib/sessionHolds';
import { providerName } from '../lib/sessions';
import { ProviderGlyph, StateDot } from './Glyphs';
import { api, toFailure } from '../api';
import { Link, paths } from '../router';
import { failureText, useI18n } from '../i18n';
import { useNow } from '../lib/hooks';
import { useSessionHistory, type SessionHistory } from '../lib/history';
import { canIntegrate, isLost, nativeChatStore, useNativeChat } from '../lib/nativeChat';
import {
  adoptPersonalAgent, latestReply, markReplySeen, refreshPersonalAgents, roleEntryId, roleSessionId, roleUnseen, uncertainRun, usePersonalAgents, waitingMessages,
} from '../lib/personalAgents';
import { identityOfSession, replyShownInSegment, roleHistoryKey } from '../lib/roleHistory';
import { requestId as newIdentity } from '../lib/uuid';
import { useWorkspace } from '../state/workspace';
import { SessionConversation } from '../views/Sessions';
import { RoleComposer, RoleLocation, RoleOpenButton, RoleStopButton, StatusPill, UncertainRun, useRoleLocation } from './MainAgents';
import { NativeOpenNote } from './NativeChat';

/*
 * A main role's conversation is its native Claude Code history, read in full with the same reader and pagination
 * as every other conversation (never the board's run log). The page and the side panel render this one component.
 * Writing goes through the role's queue: your messages wait there, shown as queued, until a turn takes them.
 */

/* ───────────── Authorship comes from the server ───────────── */

/**
 * Who wrote each message is the server's word, from stored provenance, never the client's reading of its text.
 * The server projects every registered role background envelope (and native task notifications) to `system`,
 * and every verified human envelope to `user` with the exact saved text and native ID. A message is therefore
 * never reclassified here: someone who pastes XML that starts with `<task-notification>` to discuss it still
 * reads as its author. Kept as an identity, so the history passes through unchanged.
 */
export function presentRoleMessages(messages: TranscriptMessage[], _title?: string): TranscriptMessage[] {
  return messages;
}

const humanText = (event: PersonalEvent) => (typeof event.payload.text === 'string' ? event.payload.text.trim() : '');

/**
 * The role's one chat, read page by page by the shared reader, exactly as the server projects it: its whole saved
 * history, older records included (each message keeps its source provenance, used only for "seen"). Any other
 * `sessionId` is read exactly, alone, as a generic conversation. A failed read (a 404 included: the role may be
 * unavailable or purged) is said as one, with its retry; it never falls back to a narrower history that would look
 * complete. The key is the role's, so a new latest page that shares nothing with what is held waits as pending.
 */
export function useRoleHistory(sessionId: string, agent?: PersonalAgentSnapshot): SessionHistory {
  return useMainHistory(sessionId, agent && sessionId === roleSessionId(agent) ? agent.role : null);
}

/**
 * The one history read of a conversation host: a role's history (as its server scope says: all its records, or only
 * the conversation it is bound to now) under the role's key for that conversation, the same in the side panel and on
 * its page, so one cache and one read serve both; any other chat exactly by its session ID.
 */
export function useMainHistory(sessionId: string, role: PersonalRole | null): SessionHistory {
  return useSessionHistory(role ? roleHistoryKey(role, sessionId) : sessionId, role ? (signal, before) => api.personalAgentHistory(role, signal, before) : undefined);
}

/* ───────────── Seen, only once on screen ───────────── */

/**
 * After the last message shown. The role's latest completed reply is recorded as seen only if a reply of the role in
 * that reply's own native conversation carries it in the history displayed, and the end of that history is actually
 * on screen in a visible tab. The same words in another conversation never count; nor does a fetch.
 * `untagged`: the native conversation of messages without a segment tag (an exact read of one conversation).
 */
function SeenMarker({ agent, history, untagged }: { agent: PersonalAgentSnapshot; history: SessionHistory; untagged: string | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  const reply = latestReply(agent);
  const runId = reply && roleUnseen(agent) > 0 && history.loadedAt !== null
    && replyShownInSegment(history.messages, { provider: reply.provider ?? 'claude', nativeId: reply.nativeId, text: reply.text }, untagged)
    ? reply.runId : null;
  const role = agent.role;
  useEffect(() => {
    const element = ref.current;
    if (!runId || !element || typeof IntersectionObserver === 'undefined') return;
    let visible = false;
    const check = () => { if (visible && document.visibilityState === 'visible') markReplySeen(role, runId); };
    const observer = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); check(); },
      { root: element.closest('.convo__scroll'), threshold: 0 });
    observer.observe(element);
    document.addEventListener('visibilitychange', check);
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', check); };
  }, [runId, role]);
  return <span ref={ref} className="role-seen" aria-hidden="true" />;
}

/* ───────────── Footer ───────────── */

/** Your messages the board holds for the role: queued is not delivered, and says so. */
function QueuedMessages({ agent }: { agent: PersonalAgentSnapshot }) {
  const { t, f } = useI18n();
  const Q = t.mainAgents.queue;
  const now = useNow();
  const waiting = waitingMessages(agent);
  if (!waiting.length) return null;
  return (
    <section className="role-queue" aria-label={Q.title(t.mainAgents.role[agent.role])}>
      <p className="role-queue__title"><Clock size={13} aria-hidden="true" />{Q.title(t.mainAgents.role[agent.role])}<span className="role-queue__note">{Q.note}</span></p>
      <ol className="role-queue__list">
        {waiting.map(event => (
          <li key={event.id} className={`role-queue__item is-${event.state}`}>
            <p className="role-queue__text">{humanText(event)}</p>
            <p className="role-queue__state">
              {event.state === 'running' ? Q.running : event.state === 'uncertain' ? Q.uncertain : Q.queued}
              <time dateTime={event.createdAt} title={f.fullDateTime(event.createdAt)}> · {f.shortTime(event.createdAt, now)}</time>
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}

type ModeAttempt = { phase: 'idle' } | { phase: 'sending' } | { phase: 'held' } | { phase: 'lost' } | { phase: 'refused'; text: string };

/**
 * The role is handed to you (manual): no composer, since a message from here would be a second writer.
 * Continuing here asks the server, which checks that no outside runtime still owns the conversation;
 * its answer is the state shown, never assumed.
 */
function ManualCard({ agent, compact }: { agent: PersonalAgentSnapshot; compact: boolean }) {
  const { t } = useI18n();
  const M = t.mainAgents;
  const role = M.role[agent.role];
  const where = useRoleLocation(agent);
  const [attempt, setAttempt] = useState<ModeAttempt>({ phase: 'idle' });
  const id = useRef(newIdentity());
  async function resume() {
    if (attempt.phase === 'sending') return;
    setAttempt({ phase: 'sending' });
    try {
      const snapshot = await api.personalAgentMode(agent.role, { mode: 'managed', requestId: id.current });
      id.current = newIdentity();
      adoptPersonalAgent(snapshot);
      setAttempt(snapshot && snapshot.mode === 'manual' ? { phase: 'held' } : { phase: 'idle' });
    } catch (error) {
      const failure = toFailure(error);
      if (isLost(failure, error)) setAttempt({ phase: 'lost' });
      else { id.current = newIdentity(); setAttempt({ phase: 'refused', text: failureText(failure, t) }); }
    }
    nativeChatStore.load(roleSessionId(agent));
    void refreshPersonalAgents();
  }
  const sending = attempt.phase === 'sending';
  /*
   * The native snapshot verifies an outside owner (the Desktop app, a terminal): the server would refuse to continue
   * here, so that is not offered as a click that can only fail. Opening it where it runs is offered first; its history
   * stays readable above. Without a verified owner, continuing here stays possible and the server decides.
   */
  const heldOutside = where === 'desktop' || where === 'terminal';
  const continueHere = (
    <button type="button" className={`btn btn--sm ${heldOutside ? 'btn--ghost' : 'btn--primary'}`} disabled={sending || heldOutside} aria-busy={sending || undefined}
      title={heldOutside ? M.manual.heldOutsideHint : M.manual.resumeHint} onClick={() => void resume()}>
      {sending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <MessageSquare size={14} aria-hidden="true" />}
      {sending ? M.manual.resuming : M.manual.resume}
    </button>
  );
  return (
    <div className={`nchat-start role-manual${compact ? ' is-compact' : ''}`}>
      <p className="nchat-start__title"><RoleLocation agent={agent} /></p>
      <p className="nchat-start__text">{heldOutside ? M.manual.heldOutside(M.manual.owner[where]) : M.manual.text(role)}</p>
      <div className="nchat-start__actions">
        {heldOutside ? <><RoleOpenButton agent={agent} compact={compact} />{continueHere}</> : <>{continueHere}{where !== 'managed' && <RoleOpenButton agent={agent} compact={compact} />}</>}
      </div>
      {attempt.phase === 'held' && <p className="nchat-note nchat-note--warn" role="alert"><TriangleAlert size={13} aria-hidden="true" /><span>{M.manual.stillHeld}</span></p>}
      {attempt.phase === 'refused' && <p className="nchat-note nchat-note--warn is-refused" role="alert"><TriangleAlert size={13} aria-hidden="true" /><span>{M.manual.refused} {attempt.text}</span></p>}
      {attempt.phase === 'lost' && (
        <p className="nchat-note nchat-note--warn" role="alert">
          <TriangleAlert size={13} aria-hidden="true" /><span>{M.manual.lost}</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void resume()}><RotateCcw size={12} aria-hidden="true" />{t.common.retry}</button>
        </p>
      )}
    </div>
  );
}

function OffCard({ agent }: { agent: PersonalAgentSnapshot }) {
  const { t } = useI18n();
  const M = t.mainAgents;
  return (
    <div className="nchat-start role-off">
      <p className="nchat-start__title"><Power size={14} aria-hidden="true" />{M.off.title(M.role[agent.role])}</p>
      <p className="nchat-start__text">{M.off.text}</p>
      <div className="nchat-start__actions">
        <Link to={paths.workflows(agent.role)} className="btn btn--secondary btn--sm">{M.page.instructions}<ArrowUpRight size={13} aria-hidden="true" /></Link>
      </div>
    </div>
  );
}

/** Where you write: what waits for the role, what needs you, then the composer or the reason there is none. */
export function RoleFoot({ agent, compact = false }: { agent: PersonalAgentSnapshot; compact?: boolean }) {
  const run = uncertainRun(agent);
  return (
    <div className={`role-foot${compact ? ' is-compact' : ''}`}>
      <QueuedMessages agent={agent} />
      {run && <UncertainRun agent={agent} run={run} />}
      {agent.mode === 'manual'
        ? <ManualCard agent={agent} compact={compact} />
        : agent.status === 'disabled' || !agent.enabled
          ? <OffCard agent={agent} />
          : <RoleComposer agent={agent} compact={compact} />}
    </div>
  );
}

/* ───────────── The conversation ───────────── */

/**
 * The role's one chat: `sessionId` is its current native conversation (what opening and the header refer to), and
 * `history` its whole saved history. One reader and one composer, whatever native ID it runs under.
 */
export function RoleConversation({ agent, history, sessionId, compact = false }: {
  agent: PersonalAgentSnapshot; history: SessionHistory; sessionId: string; compact?: boolean;
}) {
  const { t } = useI18n();
  const { index } = useWorkspace();
  // A turn that ends writes to the history: read its latest page again, once.
  const turn = `${agent.lastRun?.id ?? ''}:${agent.lastRun?.status ?? ''}:${latestReply(agent)?.runId ?? ''}`;
  const seenTurn = useRef(turn);
  const refresh = history.refresh;
  useEffect(() => {
    if (seenTurn.current === turn) return;
    seenTurn.current = turn;
    refresh();
  }, [turn, refresh]);

  /*
   * Written outside the board (a reply in the Desktop app): the shared native snapshot of this conversation, the one
   * the open controls already watch (no stream of its own here), reports a new history revision. Its latest page is
   * read again once per new revision, and not when the page shown already has it; the first revision seen is the
   * baseline of what was read on opening.
   */
  const nativeRevision = useNativeChat(sessionId).snapshot?.historyRevision ?? null;
  const seenRevision = useRef<string | null>(null);
  const shownRevision = history.nativeRevision;
  useEffect(() => {
    if (!nativeRevision || seenRevision.current === nativeRevision) return;
    const baseline = seenRevision.current === null;
    seenRevision.current = nativeRevision;
    if (baseline || nativeRevision === shownRevision) return;
    refresh();
  }, [nativeRevision, shownRevision, refresh]);

  // One chat for every agent (Owner, 01/11): your message in the thread, the reply as it comes. A switched-off role has no composer.
  const off = agent.status === 'disabled' || !agent.enabled;
  const foot = <RoleFoot agent={agent} compact={compact} />;
  const known = index.sessions.get(sessionId) ?? history.session;
  const { holds } = useSessionHolds(sessionId, known ?? null, false);
  const run = uncertainRun(agent);
  // No readable history: say so, and keep the way to write (it goes to the queue, not to this history).
  if (!known && !history.loading) {
    return (
      <article className="convo role-convo" aria-label={t.mainAgents.page.label(t.mainAgents.role[agent.role])}>
        <div className="convo__scroll">
          <div className="intro" role="alert">
            <p className="intro__text">{t.mainAgents.page.historyUnreadable}</p>
            {history.error && <p className="intro__text muted">{failureText(history.error, t)}</p>}
            <button type="button" className="btn btn--secondary btn--sm" onClick={history.reload}>{t.common.retry}</button>
          </div>
        </div>
        <footer className="convo__foot">{foot}</footer>
      </article>
    );
  }
  return (
    <SessionConversation id={sessionId} detail={history} header={false} showLinkAction={false} legacyActions={false} nativeChat={off ? null : holds}
      readerKey={roleHistoryKey(agent.role, sessionId)} foot={off ? foot : undefined}
      after={<>{run && <UncertainRun agent={agent} run={run} />}<SeenMarker agent={agent} history={history} untagged={identityOfSession(sessionId)} /></>} />
  );
}

/**
 * A main role opened in Agents: the very conversation of the side panel, with its whole history and its own queue.
 * `history` is the page's one read (`useMainHistory` under the role's key): nothing is read twice.
 */
export function RoleAgentConversation({ agent, history }: { agent: PersonalAgentSnapshot; history: SessionHistory }) {
  const sessionId = roleSessionId(agent);
  const role = agent.role;
  // "Reply" (from Today, or an earlier `/roles/…#reply` link) lands in the composer.
  useEffect(() => {
    if (window.location.hash !== '#reply') return;
    const frame = window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`.role-main textarea[data-role-compose="${role}"]`)?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [role]);
  return (
    <div className="role-main role-main--agents">
      <RoleConversation key={roleHistoryKey(agent.role, sessionId)} agent={agent} history={history} sessionId={sessionId} />
    </div>
  );
}

/* ───────────── In the side assistant ───────────── */

/**
 * One main agent in the side panel, exactly as on its page in Agents: a role through its history and queue, any
 * other chat through the native conversation path. Choosing it reads; it never starts, forks or creates a chat.
 */
export function MainAgentPane({ entry }: { entry: MainAgentEntry }) {
  const { t } = useI18n();
  const D = t.mainAgents.directory;
  const role = entryRole(entry);
  // Unavailable by the server's word: said, with Retry; the conversation it last pointed to is not opened.
  if (entry.unavailableReason) {
    return (
      <div className="intro rpane-role__wait" role="alert">
        <p className="intro__text">{D.unavailable(systemText(entry.unavailableReason, t.locale) ?? entry.unavailableReason)}</p>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => void refreshMainAgents()}><RotateCcw size={13} aria-hidden="true" />{t.common.retry}</button>
      </div>
    );
  }
  return role ? <RolePane role={role} /> : <SessionAgentPane entry={entry} />;
}

/** A main role in the side panel: the same native history and footer as its page, in less room. */
export function RolePane({ role }: { role: PersonalRole }) {
  const { agents } = usePersonalAgents();
  const agent = agents?.find(item => item.role === role) ?? null;
  if (agent) return <RolePaneBody agent={agent} />;
  return <RoleUnknown role={role} />;
}

/** A role whose own state is not read (yet): reading, unreadable, or not listed by the server, each said with a retry. */
export function RoleUnknown({ role }: { role: PersonalRole }) {
  const { t } = useI18n();
  const M = t.mainAgents;
  const { agents, failed } = usePersonalAgents();
  if (!agents && !failed) return <p className="nchat-wait rpane-role__wait" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.common.loading}</p>;
  return (
    <div className="intro rpane-role__wait" role="alert">
      <p className="intro__text">{failed ? M.page.unreadable : M.page.notListed(M.role[role])}</p>
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => void refreshPersonalAgents()}><RotateCcw size={13} aria-hidden="true" />{t.common.retry}</button>
    </div>
  );
}

/**
 * Any other main agent in the side panel: the same conversation as `/agents/:id`, read by the same reader under the
 * same key, written through the same native chat (its consent, its owner and its holds stay as they are there).
 */
function SessionAgentPane({ entry }: { entry: MainAgentEntry }) {
  const { t } = useI18n();
  const M = t.mainAgents;
  const { index } = useWorkspace();
  const sessionId = entry.sessionId;
  const history = useSessionHistory(sessionId);
  const session = index.sessions.get(sessionId) ?? history.session ?? null;
  const { holds, managed } = useSessionHolds(sessionId, session, false);
  // The agent's name goes through the privacy gate, like the sidebar's and the recipient list's (lib/privacy).
  const name = usePrivateName(mainAgentNameRaw(entry, t, session), t.privacy.conversation);
  return (
    <div className="rpane-role rpane-agent">
      <div className="rpane-role__head">
        {session && <StateDot session={session} withLabel />}
        <span className="mainagent-runtime"><ProviderGlyph provider={entry.provider} size={12} />{providerName(entry.provider, t)}</span>
        <span className="rpane-role__actions">
          <Link to={paths.mainAgent(entry.id)} className="btn btn--ghost btn--sm" title={M.page.fullPageTitle(name)}>
            {M.page.fullPage}<ArrowUpRight size={13} aria-hidden="true" />
          </Link>
        </span>
      </div>
      {session && canIntegrate(session) && <div className="rpane-role__notes"><NativeOpenNote session={session} /></div>}
      {managed && <p className="rpane-role__notes muted" role="note">{M.directory.workerHeld}</p>}
      <SessionConversation id={sessionId} detail={history} header={false} showLinkAction={false} legacyActions={false} nativeChat={holds} />
    </div>
  );
}

export function RolePaneBody({ agent }: { agent: PersonalAgentSnapshot }) {
  const { t } = useI18n();
  const M = t.mainAgents;
  const sessionId = roleSessionId(agent);
  const history = useRoleHistory(sessionId, agent);
  return (
    <div className="rpane-role">
      <div className="rpane-role__head">
        <StatusPill agent={agent} />
        <RoleLocation agent={agent} />
        <span className="rpane-role__actions">
          <RoleStopButton agent={agent} compact />
          <RoleOpenButton agent={agent} compact />
          <Link to={paths.mainAgent(roleEntryId(agent.role))} className="btn btn--ghost btn--sm" title={M.page.fullPageTitle(M.role[agent.role])}>
            {M.page.fullPage}<ArrowUpRight size={13} aria-hidden="true" />
          </Link>
        </span>
      </div>
      {history.session && <div className="rpane-role__notes"><NativeOpenNote session={history.session} /></div>}
      {/* Keyed by the role, not its native ID: what is read, and where, survives a change of that ID. */}
      <RoleConversation key={roleHistoryKey(agent.role, sessionId)} agent={agent} history={history} sessionId={sessionId} compact />
    </div>
  );
}
