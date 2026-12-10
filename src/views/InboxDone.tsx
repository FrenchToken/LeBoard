import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, Inbox as InboxIcon } from 'lucide-react';
import type { AgentSession } from '../../shared/contracts';
import type { AgentAppearance, AgentsTeam, CharacterFamily } from '../../shared/agents-team';
import { agentDisplayText } from '../../shared/agents-team';
import type { InboxDoneSnapshot } from '../../shared/inbox-done';
import { workColumn } from '../../shared/work-projects';
import { api, toFailure } from '../api';
import { failureText, useI18n } from '../i18n';
import { Link, navigate, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import { useMoves } from '../state/moves';
import { useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { useWorkRaw } from '../lib/work';
import { workEntries, laneMove } from '../lib/workPage';
import type { BoardEntry } from '../lib/ticketBoard';
import { doneItems, linkLabel, ticketMark, unreadCount, type DoneItem, type DoneMessage } from '../lib/inboxDone';
import { agentName } from '../lib/agents';
import { privateName } from '../lib/privateName';
import { isObserver } from '../lib/uiTelemetry';
import { useSessionHistory } from '../lib/history';
import { canIntegrate, canWrite, chatReason, nativeChatStore, resumeCommand, useDraft, useNativeChat } from '../lib/nativeChat';
import { Markdown } from '../components/Markdown';
import { NativeChatLive } from '../components/NativeChat';
import { PrivateRows } from '../components/PrivateRows';
import { AgentCharacter } from '../components/agents/AgentCharacter';
import '../styles/inbox-done.css';

export const isDoneTab = (query: string) => new URLSearchParams(query).get('tab') === 'done';

/*
 * Inbox → Done: what the agents finished, to read their own end message. To validate first (his move),
 * then Done (last 14 days), then Older, folded. One store for the tab count and the list.
 */

let shared: { data: InboxDoneSnapshot | null; at: number; listeners: Set<() => void>; inflight: Promise<void> | null } = { data: null, at: 0, listeners: new Set(), inflight: null };
function readDone(force = false) {
  if (shared.inflight || (!force && Date.now() - shared.at < 10_000)) return shared.inflight ?? Promise.resolve();
  shared.inflight = api.inboxDone().then(data => { shared = { ...shared, data, at: Date.now() }; }, () => {}).finally(() => { shared.inflight = null; shared.listeners.forEach(fn => fn()); });
  return shared.inflight;
}
function markRead(ticketId: string, through: string) {
  if (!shared.data) return;
  const prior = shared.data.reads[ticketId];
  if (prior && Date.parse(prior) >= Date.parse(through)) return;
  shared = { ...shared, data: { ...shared.data, reads: { ...shared.data.reads, [ticketId]: through } } };
  shared.listeners.forEach(fn => fn());
  if (!isObserver()) api.inboxDoneRead(ticketId, through).catch(() => {});
}

function useDoneSnapshot(): InboxDoneSnapshot | null {
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick(value => value + 1);
    shared.listeners.add(fn); void readDone();
    return () => { shared.listeners.delete(fn); };
  }, []);
  useVisibleInterval(() => { void readDone(true); }, 30_000);
  return shared.data;
}

/** The Board lane of each ticket as the Work page shows it, with the entry a move goes through. */
function useLanes() {
  const { snapshot } = useWorkspace();
  return useMemo(() => {
    const byId = new Map<string, BoardEntry>();
    if (snapshot) for (const entry of workEntries(snapshot)) {
      const keys = [entry.ticket.id, ...(entry.ticket.aliases ?? [])];
      for (const key of keys) {
        const prior = byId.get(key);
        // One movable entry per ticket: a project membership or a local task before an unlisted one.
        if (!prior || (prior.kind === 'unlisted' && entry.kind !== 'unlisted')) byId.set(key, entry);
      }
    }
    return byId;
  }, [snapshot]);
}

/** `keep`: tickets he sent back in this visit stay listed, with their conversation open, while they are In progress. */
function useDoneItems(keep: ReadonlySet<string> = NO_KEEP): DoneItem[] {
  const work = useWorkRaw().snapshot;
  const done = useDoneSnapshot();
  const lanes = useLanes();
  const now = useNow();
  return useMemo(() => doneItems(work, done, ticket => {
    const entry = lanes.get(ticket.id) ?? (ticket.aliases ?? []).map(alias => lanes.get(alias)).find(Boolean);
    const lane = entry && entry.status ? workColumn(entry.status) : null;
    return keep.has(ticket.id) && lane !== 'done' ? 'review' : lane;
  }, now), [work, done, lanes, keep, Math.floor(now / 60_000)]);
}

const NO_KEEP: ReadonlySet<string> = new Set();

/** The Done tab: its unread count is the rows he has reason to read now. */
export function DoneTabButton({ current = false, onSelect, variant }: { current?: boolean; onSelect?: () => void; variant?: 'tab' }) {
  const { t } = useI18n();
  const items = useDoneItems();
  // Before the read marks arrive every row would look unread: no count until they do.
  const count = shared.data ? unreadCount(items) : 0;
  // In the Inbox header (variant tab) it is one tab among the others, with the same look and count.
  if (variant === 'tab') return <button type="button" className="inbox-tab" data-tab="done" aria-current={current ? 'page' : undefined}
    onClick={() => { onSelect?.(); navigate(paths.inbox(null, 'tab=done'), { replace: true }); }}>
    {t.attention.inbox.done.tab}{count > 0 && <span className="segmented__count inbox-tab__count" aria-live="polite">{count}</span>}
  </button>;
  return (
    <button type="button" role="radio" aria-checked={current} className="segmented__item" data-tab="done"
      onClick={() => { onSelect?.(); navigate(paths.inbox(null, 'tab=done'), { replace: true }); }}>
      {t.attention.inbox.done.tab}{count > 0 && <span className="segmented__count" aria-live="polite">{count}</span>}
    </button>
  );
}

/** #398: the header line under « Done » says what the tab's number counts, so it never reads against the group counts. */
export function DoneLine() {
  const { t } = useI18n(), d = t.attention.inbox.done;
  const items = useDoneItems();
  const count = shared.data ? unreadCount(items) : 0;
  return <>{d.title}{count > 0 ? ` · ${d.unreadLine(count)}` : ''}</>;
}

const FOLD_KEY = 'master-board:inbox-done-older';
function readFold(): boolean { try { return localStorage.getItem(FOLD_KEY) !== 'open'; } catch { return true; } }

export function InboxDone() {
  const { t } = useI18n();
  const d = t.attention.inbox.done;
  const [sentBack, setSentBack] = useState<ReadonlySet<string>>(NO_KEEP);
  const items = useDoneItems(sentBack);
  const [olderFolded, setOlderFolded] = useState(readFold);
  const [expanded, setExpanded] = useState<string | null>(null);
  const team = useResource('inbox-done-team', (_, signal) => api.agentsTeam(signal));
  const repositories = new Map<string, number>();
  for (const item of items) if (item.repository) repositories.set(item.repository, (repositories.get(item.repository) ?? 0) + 1);
  const home = [...repositories].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const groups = [
    { key: 'validate', label: d.toValidate, items: items.filter(item => item.group === 'validate') },
    { key: 'recent', label: d.done, items: items.filter(item => item.group === 'recent') },
    { key: 'older', label: d.older, items: items.filter(item => item.group === 'older') },
  ] as const;
  const toggleOlder = () => { const next = !olderFolded; setOlderFolded(next); try { localStorage.setItem(FOLD_KEY, next ? 'folded' : 'open'); } catch { /* A private window keeps it for this visit. */ } };
  if (!items.length) return <div className="inbox-done inbox-done--empty"><InboxIcon size={26} aria-hidden="true" /><p>{d.empty}</p></div>;
  return (
    <div className="inbox-done">
      {groups.map(group => group.items.length > 0 && (
        <section key={group.key} className="inbox-done__group" data-group={group.key} aria-labelledby={`done-${group.key}`}>
          <h2 id={`done-${group.key}`} className="inbox-done__head">
            {group.key === 'older'
              ? <button type="button" aria-expanded={!olderFolded} onClick={toggleOlder}><ChevronDown size={16} aria-hidden="true" className={olderFolded ? 'is-folded' : undefined} />{group.label} <span>{group.items.length}</span></button>
              : <>{group.label} <span>{group.items.length}</span></>}
          </h2>
          {!(group.key === 'older' && olderFolded) && <ul className="inbox-done__rows">
            <PrivateRows items={group.items} as="li" fields={item => [item.title, item.repository, item.last.summary, item.last.name]}>
              {item => <DoneRow key={item.ticketId} item={item} home={home} team={team.data} sentBack={sentBack.has(item.ticketId)}
                onSentBack={keep => setSentBack(old => { const next = new Set(old); if (keep) next.add(item.ticketId); else next.delete(item.ticketId); return next; })}
                expanded={expanded === item.ticketId} onToggle={() => setExpanded(value => value === item.ticketId ? null : item.ticketId)} />}
            </PrivateRows>
          </ul>}
        </section>
      ))}
    </div>
  );
}

function appearanceOf(team: AgentsTeam | null, sessionId: string): { appearance: AgentAppearance; family: CharacterFamily; helper: boolean } {
  const node = team?.nodes.find(item => item.sessionId === sessionId);
  return { appearance: node?.appearance ?? { colour: 'oat', accessory: 'none' }, family: team?.family ?? 'tiles', helper: !node || node.depth > 0 };
}

function useAgentName(message: DoneMessage): { name: string; session: AgentSession | null } {
  const { index } = useWorkspace();
  const session = index.sessions.get(message.sessionId) ?? null;
  return { session, name: session ? agentName(session) : privateName(agentDisplayText(message.name, 'Agent'), 'agent') };
}

function DoneRow({ item, home, team, expanded, onToggle, sentBack, onSentBack }: {
  item: DoneItem; home: string | null; team: AgentsTeam | null; expanded: boolean; onToggle: () => void; sentBack: boolean; onSentBack: (keep: boolean) => void;
}) {
  const { t, f } = useI18n();
  const d = t.attention.inbox.done;
  const now = useNow();
  const { name, session } = useAgentName(item.last);
  const look = appearanceOf(team, item.last.sessionId);
  const lanes = useLanes();
  const moves = useMoves();
  const observer = isObserver();
  const [conversation, setConversation] = useState(false);
  const [draft, setDraft] = useDraft(item.last.sessionId);
  const [moveNote, setMoveNote] = useState<string | null>(null);
  const mark = ticketMark(item, home);
  const label = mark ?? item.title;
  const entry = lanes.get(item.ticketId) ?? null;
  const read = useCallback(() => { if (item.unread) markRead(item.ticketId, item.finishedAt); }, [item.unread, item.ticketId, item.finishedAt]);
  const toggle = () => { read(); onToggle(); };
  const earlier = item.thread.length - 1;

  async function moveTo(column: 'done' | 'active'): Promise<boolean> {
    if (observer || !entry) { setMoveNote(d.validateBlocked); return false; }
    const target = laneMove(entry, column);
    if (!target.target) { setMoveNote(d.validateBlocked); return false; }
    setMoveNote(null);
    return moves.move(entry.ticket, target.target);
  }
  async function validate() { read(); await moveTo('done'); }
  async function sendBack() {
    read();
    if (!draft.trim()) setDraft(d.sendBackDraft);
    setConversation(true);
    // Kept listed before the move lands, so the row and its open conversation never unmount; a refused move takes it back.
    onSentBack(true);
    if (!(await moveTo('active'))) onSentBack(false);
  }

  return (
    <li className="done-row" data-ticket={item.ticketId} data-unread={item.unread || undefined}>
      <span className="done-row__who" aria-hidden="true"><AgentCharacter appearance={look.appearance} family={look.family} helper={look.helper} state="finished" size={36} /></span>
      <div className="done-row__main">
        <button type="button" className="done-row__title" aria-expanded={expanded} onClick={toggle}>
          {item.unread && <span className="done-row__dot" title={d.unread}><span className="sr-only">{d.unread}</span></span>}
          <span>{item.title}</span>{mark && <span className="done-row__mark">{mark}</span>}
        </button>
        {item.look && item.group === 'validate' && <p className="done-row__look" data-look="">{item.look}</p>}
        <div className="done-row__message"><Markdown text={item.last.summary} /></div>
        <LinkChips message={item.last} />
        <p className="done-row__meta">
          <span>{name}</span><span title={f.fullDateTime(item.finishedAt)}>{d.finished(f.relativeTime(item.finishedAt, now))}</span>
          {earlier > 0 && <button type="button" className="done-row__more" aria-expanded={expanded} onClick={toggle}>{expanded ? d.showLess : d.earlier(earlier)}</button>}
        </p>
        <div className="done-row__actions">
          {sentBack && <span className="done-row__note" role="status">{d.sentBack}</span>}
          {/* #508 B: he can still reject what an agent validated: Send back moves it to In progress, as for a delivery for him. */}
          {item.agentVerdict === 'pass' && item.group !== 'validate' && !sentBack && <>
            <span className="done-row__note" data-agent-validated="">{d.validatedByAgent}</span>
            <button type="button" className="btn btn--secondary btn--sm" disabled={observer} onClick={() => void sendBack()}>{d.sendBack}</button>
          </>}
          {item.group === 'validate' && !sentBack && <>
            <button type="button" className="btn btn--primary btn--sm" disabled={observer} onClick={() => void validate()}>{d.validate}</button>
            <button type="button" className="btn btn--secondary btn--sm" disabled={observer} onClick={() => void sendBack()}>{d.sendBack}</button>
          </>}
          <button type="button" className="btn btn--ghost btn--sm" aria-expanded={conversation} onClick={() => { read(); setConversation(!conversation); }}>{conversation ? d.hideConversation : d.openConversation}</button>
          {item.url && <a className="btn btn--ghost btn--sm" href={item.url} target="_blank" rel="noreferrer">{d.openTicket}<ExternalLink size={14} aria-hidden="true" /></a>}
          {observer && <span className="done-row__note">{d.readOnly}</span>}
        </div>
        {moveNote && <p className="done-row__note" role="status">{moveNote}</p>}
        {expanded && <DoneThread item={item} />}
        {conversation && <DoneConversation item={item} label={label} session={session} />}
      </div>
    </li>
  );
}

function LinkChips({ message }: { message: DoneMessage }) {
  const links = [...message.prs.map(url => ({ url, kind: 'pr' })), ...message.proof.map(url => ({ url, kind: 'proof' }))];
  if (!links.length) return null;
  return <ul className="done-row__links">{links.map(link => <li key={link.url}>
    {link.url.startsWith('/')
      ? <Link to={link.url} className="done-chip" data-kind={link.kind}>{linkLabel(link.url)}</Link>
      : <a href={link.url} target="_blank" rel="noreferrer" className="done-chip" data-kind={link.kind}>{linkLabel(link.url)}<ExternalLink size={13} aria-hidden="true" /></a>}
  </li>)}</ul>;
}

/** Every agent's end message on the ticket, oldest first, then the last message of the delivering conversation. */
function DoneThread({ item }: { item: DoneItem }) {
  const { t } = useI18n();
  const d = t.attention.inbox.done;
  return <section className="done-thread" aria-label={d.thread}>
    <ol>{item.thread.slice(0, -1).map(message => <ThreadMessage key={message.id} message={message} />)}</ol>
    <LastInConversation message={item.last} />
  </section>;
}

function ThreadMessage({ message }: { message: DoneMessage }) {
  const { t, f } = useI18n();
  const d = t.attention.inbox.done;
  const { name } = useAgentName(message);
  return <li className="done-thread__item">
    <p className="done-row__meta"><span>{name}</span><span title={f.fullDateTime(message.at)}>{f.fullDateTime(message.at)}</span>{message.delivered && <span>{d.delivered}</span>}</p>
    <Markdown text={message.summary} />
    <LinkChips message={message} />
  </li>;
}

function LastInConversation({ message }: { message: DoneMessage }) {
  const { t } = useI18n();
  const d = t.attention.inbox.done;
  const history = useSessionHistory(message.sessionId);
  const last = [...history.messages].reverse().find(entry => entry.role === 'assistant' && !entry.activity && entry.text.trim());
  // The end message is often the last reply too: say it once.
  if (last && last.text.trim() === message.summary.trim()) return null;
  return <div className="done-thread__last">
    <h3>{d.lastInConversation}</h3>
    {history.loading ? <p role="status">{d.loadingConversation}</p>
      : last ? <Markdown text={last.text} />
        : <p>{history.error ? failureText(history.error, t) : d.noConversation}</p>}
  </div>;
}

/** The delivering agent's conversation inside the row: the same session as on the Agents page, never a new one. */
function DoneConversation({ item, label, session }: { item: DoneItem; label: string; session: AgentSession | null }) {
  const { t } = useI18n();
  const d = t.attention.inbox.done;
  if (!session || !canIntegrate(session)) return <div className="done-talk"><p>{d.cannotWrite}</p>{session && <><Link to={paths.agents(session.id)}>{d.showAgent}</Link>{resumeCommand(session) && <pre>{resumeCommand(session)}</pre>}</>}</div>;
  return <DoneTalk item={item} label={label} session={session} />;
}

function DoneTalk({ item, label, session }: { item: DoneItem; label: string; session: AgentSession }) {
  const { t } = useI18n();
  const d = t.attention.inbox.done;
  const history = useSessionHistory(session.id), entry = useNativeChat(session.id);
  const [draft, setDraft] = useDraft(session.id);
  const observer = isObserver(), snapshot = entry.snapshot;
  const field = useRef<HTMLTextAreaElement>(null);
  useVisibleInterval(history.refresh, 3000);
  useEffect(() => { const node = field.current; if (node && draft) { node.focus(); node.setSelectionRange(node.value.length, node.value.length); } }, []);
  const writable = !!snapshot && canWrite(snapshot) && !entry.error && !observer;
  const locked = entry.send.phase === 'sending' || entry.send.phase === 'lost';
  const messages = history.messages.filter(m => !m.activity && (!m.createdAt || m.createdAt >= item.finishedAt));
  const send = async () => {
    if (!writable || locked || !draft.trim()) return;
    const sent = await nativeChatStore.send(session.id, `${d.aboutTicket(label)} ${item.title}${item.url ? `\n${item.url}` : ''}\n\n${draft.trim()}`);
    if (sent) { setDraft(''); history.refresh(); }
  };
  return <section className="done-talk" aria-label={d.message}>
    {messages.map(m => <article key={m.id} className={`done-talk__message done-talk__message--${m.role}`}><Markdown text={m.text} /></article>)}
    <fieldset disabled={observer} className="done-talk__live"><NativeChatLive session={session} history={history} /></fieldset>
    {!writable && <p role="status">{observer ? d.readOnly : entry.error ? failureText(entry.error, t) : snapshot ? chatReason(snapshot.reason, t) ?? d.cannotWrite : d.loadingConversation}</p>}
    {entry.send.phase === 'lost' && <div role="alert"><button type="button" className="btn btn--secondary" disabled={observer} onClick={() => void nativeChatStore.retrySend(session.id)}>{t.common.retry}</button></div>}
    {entry.send.phase === 'refused' && <p role="alert">{chatReason(entry.send.failure.code, t) ?? failureText(toFailure(entry.send.failure), t)}</p>}
    <form onSubmit={event => { event.preventDefault(); void send(); }}>
      <label htmlFor={`done-talk-${item.ticketId}`}>{d.message}</label>
      <textarea ref={field} id={`done-talk-${item.ticketId}`} value={draft} maxLength={8000} rows={3} readOnly={!writable || locked} onChange={event => { if (writable) setDraft(event.target.value); }} />
      <button type="submit" className="btn btn--primary btn--sm" disabled={!writable || locked || !draft.trim()}>{d.send}</button>
    </form>
  </section>;
}
