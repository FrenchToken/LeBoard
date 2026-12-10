import { Select } from '../components/Select';
import { systemText } from '../i18n/system';
import { privateName } from '../lib/privateName';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CornerDownRight, LoaderCircle, Megaphone, MessageSquare, MessagesSquare, Pause, Play, RefreshCw, Send, Settings2, X } from 'lucide-react';
import type { AgentMessage, AgentSession, ChannelState, PublishMessage } from '../../shared/contracts';
import type { CoordinationSnapshot } from '../../shared/coordination';
import { api, toFailure } from '../api';
import { Link, navigate, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { useBoard } from '../state/board';
import { companionStore } from '../state/companion';
import { useCoordinationOverview } from '../state/coordination';
import { failureText, useI18n, type Localized } from '../i18n';
import { useNow } from '../lib/hooks';
import { agentName, DELIVERY_TONE, involves } from '../lib/agents';
import { allAgents, assistantForSession, partyOf } from '../lib/coordination';
import { requestId } from '../lib/uuid';
import { CopyButton } from '../components/Copy';
import { Dialog } from '../components/Dialog';
import { Markdown } from '../components/Markdown';
import { ProviderGlyph } from '../components/Glyphs';
import { ticketLabel } from '../../shared/ticket-repositories';

type Filters = { agent: string | null; ticket: string | null; chain: string | null; compact?: boolean };
export function ExchangesView(props: Filters) { return <ExchangeScreen {...props} key={props.agent ?? 'project'} />; }

function ExchangeScreen({ agent, ticket, chain, compact = false }: Filters) {
  const board = useBoard();
  const { snapshot, index, afterMutation } = useWorkspace();
  const { notify } = useUi();
  const { t } = useI18n();
  const [settings, setSettings] = useState(false);
  const [changing, setChanging] = useState(false);
  const [reply, setReply] = useState<AgentMessage | null>(null);
  const composeRef = useRef<HTMLTextAreaElement>(null);
  const data = board.data;
  // The assistant's workers and actors, so their messages carry names; re-read when the board has new messages.
  const overview = useCoordinationOverview(true);
  const teams = overview.data?.conversations ?? [];
  const refreshTeams = overview.refresh;
  useEffect(() => { if (data?.lastSeq !== undefined) refreshTeams(); }, [data?.lastSeq, refreshTeams]);
  const workers = allAgents(teams);
  const currentAgent = agent ? index.sessions.get(agent) : null;
  const agentId = currentAgent?.id ?? agent;
  // A worker can be named by its board ID or its session: both count as it.
  const worker = agentId ? workers.find(item => item.id === agentId || item.sessionId === agentId) ?? null : null;
  const agentIds = worker ? [worker.id, worker.sessionId].filter((id): id is string => Boolean(id)) : agentId ? [agentId] : [];
  const messages = (data?.messages ?? []).filter(m => (!agentIds.length || agentIds.some(id => involves(m, id))) && (!ticket || m.ticketId === ticket) && (!chain || m.rootId === chain));
  const participants = (snapshot?.sessions ?? []).filter(s => s.registration || s.id === agentId || data?.messages.some(m => involves(m, s.id)));
  const workerOptions = workers.filter(item => !participants.some(s => s.id === item.id || s.id === item.sessionId));
  // A managed worker registered under its canonical session can be written to from here too.
  const workerRecipient = worker?.sessionId && snapshot?.sessions.some(s => s.registration && s.id === worker.sessionId) ? worker.sessionId : null;
  const x = t.exchanges;
  async function togglePause() {
    if (!data || changing) return;
    setChanging(true);
    try { await api.updateChannel({ paused: !data.channel.paused }); board.reload(); await afterMutation(); }
    catch (e) { const known = toFailure(e); notify({ tone: 'danger', title: m => m.exchanges.settingNotSaved, detail: m => failureText(known, m) }); }
    finally { setChanging(false); }
  }
  async function pauseChain(message: AgentMessage) {
    if (!data || changing) return;
    setChanging(true);
    try { await api.pauseChain(message.id, !data.channel.pausedRootIds.includes(message.rootId)); board.reload(); }
    catch (e) { const known = toFailure(e); notify({ tone: 'danger', title: m => m.exchanges.pauseNotSaved, detail: m => failureText(known, m) }); }
    finally { setChanging(false); }
  }
  function replyTo(message: AgentMessage) { setReply(message); composeRef.current?.focus(); }
  return <div className={`view view--scroll exchanges${compact ? ' exchanges--compact' : ''}`}>
    <div className="exchanges-inner">
      <header className="exchanges-head">
        <div>{!compact && <p className="eyebrow">{x.eyebrow}</p>}{compact ? <h2>{x.agentTitle}</h2> : <h1 className="view__title">{x.title}</h1>}<p className="view__subtitle">{x.subtitle}</p>{!compact && <p className="exchanges-uses">{x.uses}</p>}</div>
        <div className="exchange-actions"><button className="icon-btn" onClick={board.reload} disabled={board.loading} aria-label={x.refresh}><RefreshCw size={15} className={board.loading ? 'spin' : undefined} /></button><button className="btn btn--secondary btn--sm" onClick={() => void togglePause()} disabled={!data || changing} aria-pressed={data?.channel.paused ?? false}>{data?.channel.paused ? <Play size={14} /> : <Pause size={14} />}{data?.channel.paused ? x.resume : x.pause}</button><button className="icon-btn" onClick={() => setSettings(true)} disabled={!data} aria-label={x.settings}><Settings2 size={16} /></button></div>
      </header>
      <div className="exchange-filters">
        {!compact && <label><span className="sr-only">{x.filterAgent}</span><Select className="select" value={agentId ?? ''} onChange={e => navigate(paths.exchanges({ agent: e.target.value || null, ticket, chain }))}><option value="">{x.allAgents}</option>{participants.map(s => <option key={s.id} value={s.id}>{agentName(s)}</option>)}{workerOptions.map(item => <option key={item.id} value={item.id}>{privateName(item.name, 'agent')} · {t.companion.team.analysis}</option>)}</Select></label>}
        <label><span className="sr-only">{x.filterTicket}</span><Select className="select" value={ticket ?? ''} onChange={e => navigate(paths.exchanges({ agent: agentId, ticket: e.target.value || null, chain }))}><option value="">{x.allTickets}</option>{snapshot?.tickets.map(item => <option key={item.id} value={item.id}>{item.number !== null ? `${ticketLabel(item, (snapshot?.repositories?.length ?? 0) > 1)} · ` : ''}{item.title}</option>)}</Select></label>
        <span className="muted">{t.common.messages(messages.length)}</span>
        {(agent || ticket || chain) && <Link className="btn btn--ghost btn--sm" to={paths.exchanges()}><X size={12} />{x.allExchanges}</Link>}
      </div>
      {data?.channel.paused && <p className="exchange-notice" role="status"><Pause size={15} />{x.paused}</p>}
      {data?.routingEnabled === false && <p className="exchange-notice" role="status">{x.readOnly}</p>}
      {chain && <p className="exchange-thread-label"><CornerDownRight size={14} />{x.chain} <CopyButton value={chain} label={x.copyChain} /></p>}
      {board.error && <p className="send-status send-status--warn" role="alert">{x.refreshFailed(failureText(board.error, t), Boolean(data))}</p>}
      {data?.truncated && <p className="footnote">{x.truncated}</p>}
      {!data && board.loading ? <p className="calm" role="status">{x.reading}</p> : messages.length ? <ol className="exchange-feed" aria-label={x.feed}>{messages.map(message => <li key={message.id}><MessageCard message={message} teams={teams} paused={data?.channel.pausedRootIds.includes(message.rootId) ?? false} changing={changing} onReply={() => replyTo(message)} onPause={() => void pauseChain(message)} /></li>)}</ol> : <div className="exchange-empty"><MessageSquare size={25} /><h2>{agentId || ticket || chain ? x.noneInFilter : x.first}</h2><p>{x.emptyText}</p><Link className="btn btn--secondary btn--sm" to={paths.agents()}>{x.seeAgents}</Link></div>}
      {worker && <p className="exchange-notice exchange-notice--team"><MessagesSquare size={15} aria-hidden="true" /><span>{t.companion.team.replyInAssistantTitle}</span><button type="button" className="btn btn--secondary btn--sm" onClick={() => companionStore.openAgent(worker.conversationId, worker.id, worker)}>{t.companion.team.replyInAssistant}</button></p>}
      <ProjectComposer key={`${snapshot?.project.repository ?? snapshot?.project.title}:${agentId ?? 'all'}`} storageKey={`master-board.channel-draft:${snapshot?.project.repository ?? snapshot?.project.title}:${agentId ?? 'all'}`} initialAgent={worker ? workerRecipient : agentId} initialTicket={ticket} reply={reply} onCancelReply={() => setReply(null)} inputRef={composeRef} onPublished={() => { setReply(null); board.reload(); }} paused={data?.channel.paused ?? false} teams={teams} />
      <p className="exchange-footnote">{x.footnote}</p>
      {data && <ChannelSettings open={settings} channel={data.channel} close={() => setSettings(false)} saved={() => { board.reload(); void afterMutation(); }} />}
    </div>
  </div>;
}

/** The assistant chat whose own native conversation this ID names, by actor ID or by any recorded native ID or alias. */
function assistantChatOf(id: string, teams: CoordinationSnapshot[], sessions: ReadonlyMap<string, AgentSession>): string | null {
  const party = partyOf({ kind: 'agent', sessionId: id }, teams);
  if (party.kind === 'assistant') return party.conversationId;
  const session = sessions.get(id);
  return assistantForSession(teams, [id, session?.id, session?.nativeId, ...(session?.identity?.aliases ?? [])]);
}

/**
 * A chat the board knows by name. The assistant and its workers are named from
 * the coordination snapshot: a worker links to its native conversation once
 * known, the assistant opens its own chat in the panel.
 */
function Participant({ id, teams }: { id: string; teams: CoordinationSnapshot[] }) {
  const { index } = useWorkspace();
  const { t } = useI18n();
  const session = index.sessions.get(id);
  const party = session ? null : partyOf({ kind: 'agent', sessionId: id }, teams);
  if (party && (party.kind === 'worker' || party.kind === 'assistant') && party.conversationId) {
    const name = party.name || (party.kind === 'assistant' ? t.companion.team.assistant : t.companion.team.unknown);
    const glyph = party.provider && <ProviderGlyph provider={party.provider} size={13} />;
    const conversationId = party.conversationId;
    const native = party.kind === 'worker' ? party.agent?.sessionId ?? null : null;
    const title = party.kind === 'worker' ? t.companion.team.analysisTitle : t.companion.panel;
    return native
      ? <Link className="message-person" to={paths.agents(native)} title={`${title} · ${id}`}>{glyph}{name}</Link>
      : (
        <button type="button" className="message-person message-person--button" title={`${t.companion.team.openInAssistant} · ${id}`}
          onClick={() => (party.kind === 'worker' && party.agent ? companionStore.openAgent(conversationId, party.agent.id, party.agent) : companionStore.openChat(conversationId))}>
          {glyph}{name}
        </button>
      );
  }
  return <Link className="message-person" to={paths.agents(session?.id ?? id)} title={id}>{session && <ProviderGlyph provider={session.provider} size={13} />}{session ? agentName(session) : id}</Link>;
}
function MessageCard({ message, teams, paused, changing, onReply, onPause }: { message: AgentMessage; teams: CoordinationSnapshot[]; paused: boolean; changing: boolean; onReply: () => void; onPause: () => void }) {
  const now = useNow();
  const { index, snapshot } = useWorkspace();
  const { t, f } = useI18n();
  const x = t.exchanges;
  const ticket = message.ticketId ? index.tickets.get(message.ticketId) : null;
  // A message to or from one of the assistant's workers is answered from its team, never through the project channel.
  const from = partyOf(message.from, teams);
  const to = partyOf(message.to, teams);
  const teamWorker = from.kind === 'worker' && from.agent && from.conversationId ? { agent: from.agent, conversationId: from.conversationId }
    : to.kind === 'worker' && to.agent && to.conversationId ? { agent: to.agent, conversationId: to.conversationId } : null;
  const nativeOfTarget = to.kind === 'worker' ? to.agent?.sessionId ?? null : message.to.kind === 'agent' ? message.to.sessionId : null;
  // Written by the board assistant: it is answered in its own chat, in the panel.
  const assistantChat = !teamWorker && message.from.kind === 'agent' ? assistantChatOf(message.from.sessionId, teams, index.sessions) : null;
  const state = message.delivery?.state;
  const delivery = state ? t.delivery[state] : null;
  const [expanded, setExpanded] = useState(false);
  const long = message.text.length > 1200 || message.text.split('\n').length > 18;
  return <article className={`exchange-message${message.to.kind === 'broadcast' ? ' exchange-message--announcement' : ''}`} id={`message-${message.id}`}>
    <header className="exchange-message__head"><span className="message-route">{message.from.kind === 'human' ? <span className="message-person message-person--human">{x.you}</span> : <Participant id={message.from.sessionId} teams={teams} />}<ArrowRight size={12} aria-hidden="true" />{message.to.kind === 'broadcast' ? <span className="message-person"><Megaphone size={13} />{x.project}</span> : message.to.kind === 'human' ? <span className="message-person message-person--human">{x.you}</span> : <Participant id={message.to.sessionId} teams={teams} />}</span><time dateTime={message.createdAt} title={f.fullDateTime(message.createdAt)}>{f.longDate(message.createdAt)} · {f.clockTime(message.createdAt)}</time></header>
    {message.inReplyTo && <Link to={paths.exchanges({ chain: message.rootId })} className="message-parent"><CornerDownRight size={13} />{x.inReply}</Link>}
    <div className={`exchange-message__text${long && !expanded ? ' is-clamped' : ''}`}><Markdown text={message.text} /></div>
    {long && <button className="btn btn--ghost btn--sm" onClick={() => setExpanded(v => !v)} aria-expanded={expanded}>{expanded ? t.common.collapse : x.showMessage}</button>}
    <footer className="exchange-message__foot"><div className="message-delivery">{delivery && state ? <span className={`agent-badge agent-badge--${DELIVERY_TONE[state]}`} title={systemText(message.delivery?.reason, t.locale) ?? delivery.hint}><i aria-hidden="true" />{delivery.label}</span> : message.to.kind === 'broadcast' && <span className="agent-badge agent-badge--neutral">{x.announcement}</span>}{paused && <span className="agent-badge agent-badge--warn">{x.chainPaused}</span>}{ticket && <Link to={paths.tickets(ticket.id)} className="pill pill--ticket">{ticketLabel(ticket, (snapshot?.repositories?.length ?? 0) > 1)}</Link>}</div><div className="message-buttons">{teamWorker
      ? <button className="btn btn--ghost btn--sm" title={t.companion.team.replyInAssistantTitle} onClick={() => companionStore.openAgent(teamWorker.conversationId, teamWorker.agent.id, teamWorker.agent)}><CornerDownRight size={13} />{t.companion.team.replyInAssistant}</button>
      : assistantChat
        ? <button className="btn btn--ghost btn--sm" title={t.companion.team.assistantRoute} onClick={() => companionStore.openChat(assistantChat)}><CornerDownRight size={13} />{t.companion.team.continueInAssistant}</button>
        : <button className="btn btn--ghost btn--sm" onClick={onReply}><CornerDownRight size={13} />{x.reply}</button>}<button className="icon-btn icon-btn--sm" disabled={changing} onClick={onPause} title={paused ? x.resumeChain : x.suspendChain} aria-label={paused ? x.resumeChain : x.suspendChain}>{paused ? <Play size={13} /> : <Pause size={13} />}</button></div></footer>
    {systemText(message.delivery?.reason, t.locale) && <p className="message-reason">{systemText(message.delivery?.reason, t.locale)}</p>}
    {message.delivery?.state === 'uncertain' && nativeOfTarget && <p className="message-reason"><Link to={paths.agents(nativeOfTarget)}>{x.readNativeStart}</Link>{x.readNativeEnd}</p>}
    <details className="message-meta"><summary>{x.details}</summary><dl><div><dt>{x.message}</dt><dd><code>{message.id}</code><CopyButton value={message.id} label={x.copyMessage} /></dd></div><div><dt>{x.step(message.depth + 1)}</dt><dd><code>{message.rootId}</code><CopyButton value={message.rootId} label={x.copyChain} /></dd></div>{message.delivery && <div><dt>{x.stateRead}</dt><dd title={f.fullDateTime(message.delivery.at)}>{f.relativeTime(message.delivery.at, now)}</dd></div>}<div><dt>{x.origin}</dt><dd>{message.attestation === 'human' ? x.fromBoard : x.fromAgent}</dd></div></dl></details>
  </article>;
}

interface Draft { text: string; to: string; ticketId: string; replyId: string | null; attempt: PublishMessage | null }
function readDraft(key: string, agent: string | null, ticket: string | null): Draft {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (data && typeof data.text === 'string' && typeof data.to === 'string' && typeof data.ticketId === 'string') {
      const a = data.attempt;
      return { text: data.text, to: data.to, ticketId: data.ticketId, replyId: typeof data.replyId === 'string' ? data.replyId : null, attempt: a && typeof a.requestId === 'string' && typeof a.text === 'string' && ['agent', 'broadcast'].includes(a.to?.kind) ? a : null };
    }
  } catch { /* Draft storage is optional. */ }
  return { text: '', to: agent ?? 'broadcast', ticketId: ticket ?? '', replyId: null, attempt: null };
}
function ProjectComposer({ storageKey, initialAgent, initialTicket, reply, onCancelReply, inputRef, onPublished, paused, teams }: { storageKey: string; initialAgent: string | null; initialTicket: string | null; reply: AgentMessage | null; onCancelReply: () => void; inputRef: React.RefObject<HTMLTextAreaElement | null>; onPublished: () => void; paused: boolean; teams: CoordinationSnapshot[] }) {
  const { snapshot, index } = useWorkspace();
  const { notify } = useUi();
  const { t } = useI18n();
  const x = t.exchanges;
  const [draft, setDraft] = useState<Draft>(() => readDraft(storageKey, initialAgent, initialTicket));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<Localized | null>(null);
  const inFlight = useRef(false);
  const appliedReply = useRef<string | null>(null);
  // The board assistant's own conversation is continued in its panel: never offered here, where the server refuses it.
  const assistantOf = (id: string) => assistantChatOf(id, teams, index.sessions);
  const agents = (snapshot?.sessions ?? []).filter(s => s.registration && !assistantOf(s.id));
  const assistantChat = draft.to === 'broadcast' ? null : assistantOf(draft.to);
  const validRecipient = draft.to === 'broadcast' || agents.some(s => s.id === draft.to);
  useEffect(() => { try { sessionStorage.setItem(storageKey, JSON.stringify(draft)); } catch { /* In-memory draft remains usable. */ } }, [storageKey, draft]);
  useEffect(() => {
    if (!reply || appliedReply.current === reply.id || draft.attempt || sending) return;
    appliedReply.current = reply.id;
    const to = reply.from.kind === 'agent' ? reply.from.sessionId : reply.to.kind === 'agent' ? reply.to.sessionId : 'broadcast';
    setDraft(d => ({ ...d, to, ticketId: reply.ticketId ?? '', replyId: reply.id }));
    inputRef.current?.focus();
  }, [reply, draft.attempt, sending, inputRef]);
  function patch(value: Partial<Draft>) { setDraft(d => ({ ...d, ...value })); }
  function clearReply() { patch({ replyId: null }); appliedReply.current = null; onCancelReply(); }
  async function send() {
    if (inFlight.current || (!draft.attempt && (!draft.text.trim() || !validRecipient))) return;
    const input: PublishMessage = draft.attempt ?? { to: draft.to === 'broadcast' ? { kind: 'broadcast' } : { kind: 'agent', sessionId: draft.to }, text: draft.text.trim(), requestId: requestId(), ...(draft.ticketId ? { ticketId: draft.ticketId } : {}), ...(draft.replyId ? { inReplyTo: draft.replyId } : {}) };
    inFlight.current = true; setSending(true); setError(null); patch({ attempt: input });
    // Persist before the network request, including when the user navigates away immediately.
    try { sessionStorage.setItem(storageKey, JSON.stringify({ ...draft, attempt: input })); } catch { /* Optional storage. */ }
    try {
      const result = await api.publish(input);
      const next = { text: '', to: draft.to, ticketId: draft.ticketId, replyId: null, attempt: null };
      setDraft(next); try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Optional storage. */ }
      appliedReply.current = null; onCancelReply(); onPublished();
      const broadcast = result.to.kind === 'broadcast';
      notify({ tone: 'success', title: m => (broadcast ? m.exchanges.published : m.exchanges.recorded), detail: m => (broadcast ? m.exchanges.publishedDetail : m.exchanges.recordedDetail) });
    } catch (e) {
      const failure = toFailure(e);
      const uncertain = failure.status === 0 || failure.status >= 500 || failure.code === 'INVALID_RESPONSE';
      if (!uncertain) patch({ attempt: null });
      setError(() => (m: typeof t) => (uncertain ? m.exchanges.lost : failureText(failure, m)));
    } finally { inFlight.current = false; setSending(false); }
  }
  const frozen = sending || Boolean(draft.attempt);
  const recipient = index.sessions.get(draft.to);
  return <section className="exchange-compose" aria-label={x.composeLabel}>
    <div className="exchange-compose__head"><strong>{draft.replyId ? x.replyInChain : x.newMessage}</strong><span className="muted">{snapshot?.demo ? x.simulation : x.fromYou}</span></div>
    {draft.replyId && <p className="compose-reply"><CornerDownRight size={13} />{x.replyLinked(draft.replyId.slice(0, 8))}<button className="icon-btn icon-btn--sm" onClick={clearReply} disabled={frozen} aria-label={x.removeReply}><X size={13} /></button></p>}
    <div className="exchange-compose__fields"><label><span>{x.recipient}</span><Select className="select" value={draft.to} disabled={frozen} onChange={e => patch({ to: e.target.value })}><option value="broadcast">{x.broadcast}</option>{!validRecipient && <option value={draft.to} disabled>{assistantChat ? t.companion.team.assistantRecipient : x.notConnected}</option>}{agents.map(s => <option key={s.id} value={s.id}>{agentName(s)}</option>)}</Select></label><label><span>{x.linkedTicket}</span><Select className="select" value={draft.ticketId} disabled={frozen} onChange={e => patch({ ticketId: e.target.value })}><option value="">{x.noTicket}</option>{snapshot?.tickets.map(item => <option key={item.id} value={item.id}>{item.number !== null ? `${ticketLabel(item, (snapshot?.repositories?.length ?? 0) > 1)} · ` : ''}{item.title}</option>)}</Select></label></div>
    <label className="sr-only" htmlFor="project-message">{x.messageLabel}</label><textarea id="project-message" ref={inputRef} value={draft.text} readOnly={frozen} maxLength={16000} rows={3} placeholder={x.placeholder} onChange={e => patch({ text: e.target.value })} onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void send(); } }} />
    {assistantChat
      ? <p className="exchange-notice exchange-notice--team"><MessagesSquare size={15} aria-hidden="true" /><span>{t.companion.team.assistantRoute}</span><button type="button" className="btn btn--secondary btn--sm" onClick={() => companionStore.openChat(assistantChat)}>{t.companion.team.continueInAssistant}</button></p>
      : !validRecipient && <p className="message-reason">{x.connectFirst}</p>}
    {(paused || recipient?.registration?.doNotDisturb) && draft.to !== 'broadcast' && <p className="message-reason">{x.heldUntil}</p>}
    {error && <p className="send-status send-status--warn" role="alert">{error(t)}</p>}
    {draft.attempt && !sending && <p className="message-reason">{x.waitingConfirm}</p>}
    <div className="exchange-compose__foot"><span className="muted">{x.shortcut}</span>{draft.attempt && !sending && <button className="btn btn--ghost btn--sm" onClick={() => { patch({ attempt: null, text: '', replyId: null }); setError(null); onCancelReply(); }}>{x.newAnyway}</button>}<button className="btn btn--primary" onClick={() => void send()} disabled={sending || (!draft.attempt && (!draft.text.trim() || !validRecipient))}>{sending ? <LoaderCircle size={14} className="spin" /> : <Send size={14} />}{draft.attempt && !sending ? x.retrySame : draft.to === 'broadcast' ? x.publish : x.send}</button></div>
  </section>;
}

function ChannelSettings({ open, channel, close, saved }: { open: boolean; channel: ChannelState; close: () => void; saved: () => void }) {
  const { t } = useI18n();
  const x = t.exchanges;
  const [depth, setDepth] = useState(channel.bounds.maxDepth), [perHour, setPerHour] = useState(channel.bounds.perHour);
  const [saving, setSaving] = useState(false), [error, setError] = useState<Localized | null>(null);
  useEffect(() => { if (open) { setDepth(channel.bounds.maxDepth); setPerHour(channel.bounds.perHour); setError(null); } }, [open]);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (saving) return; setSaving(true); setError(null);
    try { await api.updateChannel({ bounds: { maxDepth: depth, perHour } }); saved(); close(); }
    catch (failure) { const known = toFailure(failure); setError(() => (m: typeof t) => failureText(known, m)); }
    finally { setSaving(false); }
  }
  return <Dialog open={open} onClose={close} title={x.limitsTitle} description={x.limitsDescription}><form onSubmit={e => void submit(e)}><div className="dialog__body channel-settings"><label>{x.depth}<input className="input" data-autofocus type="number" required min={1} max={100} value={depth} onChange={e => setDepth(e.currentTarget.valueAsNumber)} /></label><label>{x.perHour}<input className="input" type="number" required min={1} max={1000} value={perHour} onChange={e => setPerHour(e.currentTarget.valueAsNumber)} /></label><p className="muted">{x.limitsNote}</p>{error && <p role="alert" className="send-status send-status--warn">{error(t)}</p>}</div><footer className="dialog__foot"><button type="button" className="btn btn--secondary" onClick={close}>{t.common.close}</button><button className="btn btn--primary" disabled={saving}>{saving ? t.common.saving : t.common.save}</button></footer></form></Dialog>;
}
