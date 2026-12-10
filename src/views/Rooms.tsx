import { AgentCharacter } from '../components/agents/AgentCharacter';
import { nodeName, usePrivateNode, useTeam, useTeamWords } from '../components/agents/TeamContext';
import { agentDisplayText, defaultAppearance, type TeamNode } from '../../shared/agents-team';
import { ownerName } from '../../shared/board-settings';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowUp, Check, Ellipsis, Eye, GripVertical, Hand, Lock, Pause, Pin, Play, RotateCcw, Search, SkipForward, Square, Users, Volume2, VolumeX, X } from 'lucide-react';
import { ThreadMessage, ThreadNote, type ThreadAuthor } from '../components/chat/Thread';
import { Markdown } from '../components/Markdown';
import { useI18n } from '../i18n';
import { ROOM_PAUSED_BY_YOU } from '../../shared/rooms';
import type { AgentSession } from '../../shared/contracts';
import type { RoomDetail, RoomJoin, RoomMember, RoomMessage, RoomSummary } from '../../shared/rooms';
import { JoinChoice } from '../components/agents/JoinChoice';
import { busyNow } from '../components/agents/dropToChat';
import { api, ApiFailure } from '../api';
import { Dialog } from '../components/Dialog';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from '../components/ChatControls';
import { ProviderGlyph } from '../components/Glyphs';
import { agentName, agentNamesRaw } from '../lib/agents';
import { useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { usePublishPage } from '../lib/pageContext';
import { usePrivateText } from '../lib/privacy';
import { privateName } from '../lib/privateName';
import {
  continuesRun, decisionsChangedElsewhere, decisionsEditorChanges, insertRoomMention, lastRoomSeq, memberPrivacyText, mergeRoomMessages, moveIdBy, needsYouCount, orderRowState, reorderIds, ROOM_ALL_HANDLES,
  groupPickerRows, openDecisionsEditor, roomConclusionTargets, roomListRows, roomMention, roomMentionsIn, roomRowSummary, roomSessionId,
  type DecisionsEditor,
} from '../lib/rooms';
import { isObserver } from '../lib/uiTelemetry';
import { Link, navigate, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import '../styles/rooms.css';

/*
 * Groups (#194). The interface says "Group"; the code and the routes keep `rooms`.
 * A group lives inside the Agents page: its row sits in the agents list, its thread in the chat pane.
 */

function GroupTitle({ title }: { title: string }) {
  const { masked } = usePrivateText([title]);
  return <>{masked ? 'Private group' : agentDisplayText(title, 'Group')}</>;
}
/** A session's shown name: the Board's own name when the session is listed, else the stored one. */
function useSessionName(member: { name: string; sessionId: string }) {
  const { snapshot } = useWorkspace();
  const session = snapshot?.sessions.find(s => roomSessionId(s) === member.sessionId || s.id === member.sessionId);
  // The folder counts past its home prefix: the home name alone matches the private words (live Board, 6 Nov).
  const { masked } = usePrivateText(memberPrivacyText(member, session ? agentNamesRaw(session) : [], session?.project?.name, session?.directory));
  return masked ? 'Private agent' : session ? agentName(session) : privateName(agentDisplayText(member.name, 'Agent'), 'agent');
}
/** A fork is named after the main session it was copied from ("Sol · Release checks"). */
function useMemberName(member: Pick<RoomMember, 'name' | 'sessionId'> & { mainSessionId?: string | null }) {
  return useSessionName({ name: member.name, sessionId: member.mainSessionId ?? member.sessionId });
}
function MemberName({ member }: { member: Pick<RoomMember, 'name' | 'sessionId' | 'mainSessionId'> }) {
  return <>{useMemberName(member)}</>;
}

/* ───────────── Agents list: the entry and the group rows ───────────── */

/** Groups as rows of the Agents list: open ones first, then the 5 most recent closed ones, muted; the rest on demand. */
export function GroupRows({ currentId }: { currentId: string | null }) {
  const rooms = useResource('agent-rooms', (_key, signal) => api.rooms(signal));
  const [allClosed, setAllClosed] = useState(false);
  useVisibleInterval(rooms.refresh, 3000);
  const rows = roomListRows(rooms.data?.rooms ?? [], currentId, allClosed);
  if (!rows.open.length && !rows.closed.length) return null;
  return <section className="group-rows" aria-label="Groups">
    <h2 className="cgroup__label">Groups</h2>
    <ul>
      {rows.open.map(room => <GroupRow key={room.id} room={room} current={room.id === currentId} />)}
      {rows.closed.map(room => <GroupRow key={room.id} room={room} current={room.id === currentId} />)}
    </ul>
    {rows.hiddenClosed > 0 || allClosed && rows.totalClosed > 5 ? <button type="button" className="cgroup__more group-rows__more" onClick={() => setAllClosed(!allClosed)}>
      {allClosed ? 'Show fewer closed' : `Show all closed (${rows.totalClosed})`}
    </button> : null}
  </section>;
}
function GroupRow({ room, current }: { room: RoomSummary; current: boolean }) {
  const team = useTeam()?.data;
  const moving = room.status === 'open' && room.members.some(m => m.joinState === 'preparing' || m.turn === 'thinking');
  const waiting = room.status === 'open' && room.members.some(m => m.turn === 'needs-input');
  return <li>
    <Link to={paths.rooms(room.id)} className={`group-row${current ? ' is-selected' : ''}${room.status === 'closed' ? ' is-closed' : ''}`} aria-current={current ? 'page' : undefined}>
      <span className="group-stack crew-group-stack" aria-hidden="true">{room.members.slice(0, 3).map(member => { const node = team?.nodes.find(n => n.sessionId === (member.mainSessionId ?? member.sessionId)); return <AgentCharacter key={member.sessionId} family={team?.family} appearance={node?.appearance ?? defaultAppearance()} state={member.turn === 'thinking' ? 'working' : member.turn === 'needs-input' ? 'waiting' : member.turn === 'failed' ? 'failed' : 'ready'} size={30} helper />; })}</span>
      <span className="group-row__title"><GroupTitle title={room.title} /></span>
      <span className="group-row__aside" aria-hidden="true">{waiting ? <i className="group-dot is-wait" /> : moving ? <i className="group-dot is-busy" /> : null}</span>
      <span className="group-row__sub">{room.status === 'closed' ? 'Closed' : roomRowSummary(room)}</span>
    </Link>
  </li>;
}

/* ───────────── The pane ───────────── */

/** Lot 5 (refonte): multi-agent exchanges now live in T3 Code; this page stays as an archive of past groups. */
function T3CodeBanner() {
  const { fr } = useTeamWords();
  return <p className="group-note group-note--bar group-t3-note" data-t3-note role="note">
    {fr ? 'Les échanges entre plusieurs agents se font désormais dans T3 Code. Cette page reste une archive des groupes passés.'
      : 'Multi-agent exchanges now live in T3 Code. This page stays as an archive of past groups.'}
  </p>;
}

export function GroupsPane({ roomId }: { roomId: string | null }) {
  usePublishPage({ kind: 'agents', sessionId: null, query: roomId ? `?room=${encodeURIComponent(roomId)}` : '' }, 'Groups');
  if (roomId) return <GroupConversation key={roomId} id={roomId} />;
  return <div className="view group-empty">
    <T3CodeBanner />
    <Users size={24} aria-hidden="true" />
    <h2>Talk with several agents at once</h2>
    <p>Each agent joins as the real agent, or as a copy if you choose Copy. Mention an agent to ask it for one reply; it gets only the messages it has not seen.</p>
    <p className="team-secondary">Use New → Group to start a group.</p>
  </div>;
}

/** The group, then every 2 s while the page is visible only the messages after the last one shown. */
function useGroup(id: string) {
  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [error, setError] = useState<ApiFailure | null>(null);
  const shown = useRef<RoomDetail | null>(null), inflight = useRef(false), generation = useRef(0);
  const load = useCallback(async (full: boolean) => {
    if (inflight.current && !full) return;
    inflight.current = true;
    const mine = ++generation.current, current = shown.current;
    try {
      const after = !full && current ? lastRoomSeq(current.messages) : undefined;
      const next = await api.room(id, undefined, after);
      if (mine !== generation.current) return;
      const merged: RoomDetail = after === undefined || !current ? next : { ...next, messages: mergeRoomMessages(current.messages, next.messages), hasMore: current.hasMore };
      shown.current = merged; setRoom(merged); setError(null);
    } catch (failure) { if (mine === generation.current) setError(failure instanceof ApiFailure ? failure : new ApiFailure('The local server is not responding.', 'NETWORK', 0)); }
    finally { if (mine === generation.current) inflight.current = false; }
  }, [id]);
  useEffect(() => { void load(true); }, [load]);
  const poll = useCallback(() => { void load(false); }, [load]);
  useVisibleInterval(poll, 2000);
  const replace = useCallback((next: RoomDetail) => { generation.current += 1; inflight.current = false; shown.current = next; setRoom(next); }, []);
  const reload = useCallback(async () => { await load(true); return shown.current; }, [load]);
  return { room, error, reload, poll, replace };
}

/** `compact`: inside a docked chat, whose own head names the group. The same thread, composer and rules. */
export function GroupConversation({ id, compact = false }: { id: string; compact?: boolean }) {
  const group = useGroup(id);
  const room = group.room;
  const { fr } = useTeamWords();
  const [side, setSide] = useState<'decisions' | 'sent' | null>(null), [closing, setClosing] = useState(false);
  const [orderOpen, setOrderOpen] = useState(false), [failed, setFailed] = useState('');
  const [menu, setMenu] = useState<{ anchor: Anchor; trigger: HTMLElement } | null>(null);
  const log = useRef<HTMLDivElement>(null), nearEnd = useRef(true), composer = useRef<ComposerHandle | null>(null);
  const observer = isObserver();
  // An open group follows the newest message; a closed one opens at the top, on its conclusion.
  const isOpen = room?.status === 'open';
  useEffect(() => { if (isOpen && nearEnd.current) log.current?.scrollTo({ top: log.current.scrollHeight }); }, [room?.messages.length, room?.members, isOpen]);
  useMentionHighlight(log, room?.members.map(m => m.handle) ?? [], room?.messages.length ?? 0);
  if (!room) return <section className="group-pane"><div className="group-main"><p className="group-note" role={group.error ? 'alert' : 'status'}>{group.error ? (fr ? 'Ce groupe n’a pas pu être chargé.' : 'This group could not be loaded.') : (fr ? 'Chargement du groupe…' : 'Loading the group…')}</p>{group.error ? <button type="button" className="btn btn--secondary" onClick={() => void group.reload()}>{fr ? 'Réessayer' : 'Try again'}</button> : null}</div></section>;
  const closed = room.status !== 'open', round = room.turnMode === 'round';
  /** One control call: the answer replaces the shown group; a refusal shows one plain line. */
  const act = async (call: () => Promise<RoomDetail>) => {
    if (observer) return;
    setFailed('');
    try { group.replace(await call()); }
    catch (failure) { setFailed(failure instanceof ApiFailure && failure.code === 'ROOM_NO_SPEAKER' ? (fr ? 'Aucun agent ne peut parler : tous sont muets.' : 'No agent can speak: every member is muted.') : (fr ? 'Cela n’a pas marché. Réessayez.' : 'That did not work. Try again.')); }
  };
  const entries: MenuEntry[] = [
    { kind: 'item', key: 'decisions', label: fr ? 'But et décisions' : 'Goal and decisions', icon: <Pin size={16} />, onSelect: () => setSide('decisions') },
    { kind: 'item', key: 'sent', label: fr ? 'Ce que reçoit chaque agent' : 'What each agent receives', icon: <Eye size={16} />, onSelect: () => setSide('sent') },
    { kind: 'separator', key: 'sep' },
    { kind: 'item', key: 'close', label: closed ? (fr ? 'Fermé' : 'Closed') : (fr ? 'Fermer et envoyer les conclusions' : 'Close and send conclusions'), icon: <Check size={16} />, disabled: closed || observer, note: observer ? (fr ? 'Lecture seule' : 'Read-only view') : undefined, onSelect: () => setClosing(true) },
  ];
  const replying = room.members.filter(m => m.joinState === 'ready' && (m.turn === 'thinking' || m.turn === 'needs-input'));
  const preparing = room.messages.length === 0 && room.members.some(m => m.joinState === 'preparing');
  const waiting = needsYouCount(room), paused = room.pausedReason !== null && !closed;
  const nextMember = room.members.find(m => m.sessionId === room.nextSessionId) ?? null;
  const answer = (member: RoomMember | null) => { nearEnd.current = true; composer.current?.reply(member?.handle ?? null); };
  const quick = async (member: RoomMember | null, text: string) => {
    if (observer) return;
    try { await api.postRoom(room.id, { text: member ? `@${member.handle} ${text}` : text, requestId: crypto.randomUUID() }); nearEnd.current = true; group.poll(); }
    catch { setFailed(fr ? 'La réponse n’a pas pu être envoyée. Réessayez.' : 'The reply could not be sent. Try again.'); }
  };
  const showAside = !compact && !side;
  return <section className={`group-pane${side ? ' has-side' : showAside ? ' has-order' : ''}${orderOpen ? ' shows-order' : ''}${compact ? ' group-pane--compact' : ''}`} aria-label={fr ? 'Conversation de groupe' : 'Group conversation'}>
    <div className="group-main">
      {compact ? null : <header className="group-head">
        <div className="group-head__bar">
          <span className="group-faces" aria-hidden="true">{room.members.slice(0, 3).map(m => <MemberFace key={m.sessionId} member={m} size={24} />)}</span>
          <div className="group-head__name">
            <h2 className="group-head__title"><GroupTitle title={room.title} /></h2>
            <span className="group-head__mode">{closed ? <><Lock size={14} aria-hidden="true" />{fr ? 'Fermé · lecture seule' : 'Closed · read-only'}</> : <>{round ? (fr ? 'Ordre de passage' : 'Round order') : (fr ? 'Libre' : 'Free')} · {room.members.length} {room.members.length === 1 ? 'agent' : 'agents'}</>}</span>
          </div>
          {waiting && !closed ? <span className="group-badge group-badge--you group-head__badge"><Hand size={14} aria-hidden="true" />{fr ? `${waiting} vous attend` : `${waiting} needs you`}</span> : null}
          {!closed ? <div className="group-head__acts">
            {round ? <button type="button" className="group-tb group-tb--next" disabled={observer} title={fr ? 'Passer à l’agent suivant dans l’ordre' : 'Skip to the next agent in the order'} onClick={() => void act(() => api.nextRoomSpeaker(room.id))}><SkipForward size={16} aria-hidden="true" />{fr ? 'Suivant' : 'Next'}</button> : null}
            {paused ? <button type="button" className="group-tb" disabled={observer} title={fr ? 'Reprendre le groupe' : 'Resume the group'} aria-label={fr ? 'Reprendre' : 'Resume'} onClick={() => void act(() => api.continueRoom(room.id))}><Play size={16} aria-hidden="true" /><span className="group-tb__word">{fr ? 'Reprendre' : 'Resume'}</span></button>
              : <button type="button" className="group-tb" disabled={observer} title={fr ? 'Mettre tout le groupe en pause' : 'Pause the whole group'} aria-label={fr ? 'Pause' : 'Pause'} onClick={() => void act(() => api.pauseRoom(room.id))}><Pause size={16} aria-hidden="true" /><span className="group-tb__word">Pause</span></button>}
          </div> : null}
          <button type="button" className="icon-btn group-head__order" aria-expanded={orderOpen} aria-label={fr ? 'Ordre de passage et membres' : 'Speaking order and members'} title={fr ? 'Ordre de passage' : 'Speaking order'} onClick={() => setOrderOpen(!orderOpen)}><Users size={18} aria-hidden="true" /></button>
          <button type="button" className="icon-btn group-head__more" aria-haspopup="menu" aria-expanded={menu !== null} aria-label={fr ? 'Actions du groupe' : 'Group actions'} title={fr ? 'Actions du groupe' : 'Group actions'}
            onClick={event => { const trigger = event.currentTarget; setMenu(menu ? null : { anchor: anchorOf(trigger), trigger }); }}>
            <Ellipsis size={18} aria-hidden="true" />
          </button>
        </div>
      </header>}
      {compact ? null : <T3CodeBanner />}
      {room.needsYou && !closed ? <HandBand room={room} onAnswer={answer} readOnly={observer} /> : null}
      {group.error ? <p className="group-note group-note--bar" role="status">{fr ? 'Les mises à jour sont en pause : le Board n’a pas répondu.' : 'Updates are paused: the Board did not answer.'} <button className="subtle-link" type="button" onClick={() => void group.reload()}>{fr ? 'Réessayer' : 'Try again'}</button></p> : null}
      {failed ? <p className="group-note group-note--bar" role="alert">{failed}</p> : null}
      <div ref={log} className="group-scroll" role="log" aria-label={fr ? 'Messages du groupe' : 'Group messages'} aria-live="polite"
        onScroll={event => { const el = event.currentTarget; nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        <div className="group-transcript">
          {closed ? <ClosedNote room={room} /> : null}
          {room.hasMore ? <p className="group-note group-note--center">{fr ? 'Les 200 derniers messages.' : 'Showing the latest 200 messages.'}</p> : null}
          {preparing ? <div className="group-joining"><strong>{fr ? 'Les agents arrivent' : 'The agents are joining'}</strong><p>{fr ? 'Le Board prépare chaque copie. La conversation principale d’une copie ne change pas.' : 'The Board prepares each copy. A copy’s main conversation is not changed.'}</p></div> : null}
          {!preparing && !room.messages.length ? <p className="group-note group-note--center">{closed ? (fr ? 'Aucun message dans ce groupe.' : 'No message was written in this group.') : round ? (fr ? 'Écrivez le premier message. Le premier agent de l’ordre répond.' : 'Write the first message. The first agent in the order answers.') : (fr ? 'Écrivez le premier message. Tapez @ pour choisir qui répond.' : 'Write the first message. Type @ to choose who answers.')}</p> : null}
          {room.messages.map((message, i) => <GroupRowItem key={message.seq} message={message} previous={room.messages[i - 1]} room={room} readOnly={observer || closed}
            onAnswer={answer} onQuick={(member, text) => void quick(member, text)} />)}
          {!closed ? replying.map(member => <Replying key={member.sessionId} member={member} readOnly={observer} onStop={() => void act(() => api.stopRoomMember(room.id, member.sessionId))} />) : null}
        </div>
      </div>
      {paused && !room.needsYou ? <p className="group-note group-note--bar group-paused" role="status"><Pause size={14} aria-hidden="true" />{room.pausedReason === ROOM_PAUSED_BY_YOU ? (fr ? 'Vous avez mis le groupe en pause. Reprenez pour continuer.' : 'You paused the group. Resume to go on.') : 'Paused after 12 agent messages. Send a message to start a new round.'}</p> : null}
      {closed ? null : <GroupComposer room={room} readOnly={observer} round={round} next={nextMember} handle={composer} onSent={() => { nearEnd.current = true; group.poll(); }} />}
    </div>
    {showAside ? <OrderList room={room} readOnly={observer || closed} act={act} onClose={() => setOrderOpen(false)} /> : null}
    {side === 'decisions' ? <DecisionsPane room={room} readOnly={observer || closed} onClose={() => setSide(null)} onSaved={group.replace} reload={group.reload} /> : null}
    {side === 'sent' ? <LastTurnPane room={room} onClose={() => setSide(null)} /> : null}
    {menu ? <ActionMenu anchor={menu.anchor} label={fr ? 'Actions du groupe' : 'Group actions'} entries={entries} align="end" onClose={focus => { const trigger = menu.trigger; setMenu(null); if (focus) trigger.focus(); }} /> : null}
    {closing ? <CloseGroupDialog room={room} onClose={() => setClosing(false)} onClosed={next => { setClosing(false); group.replace(next); }} /> : null}
  </section>;
}

/** A member's face: its team character when it is a known agent, else the default one. */
function MemberFace({ member, size = 28 }: { member: Pick<RoomMember, 'sessionId' | 'mainSessionId' | 'turn'>; size?: number }) {
  const team = useTeam()?.data;
  const node = team?.nodes.find(n => n.sessionId === (member.mainSessionId ?? member.sessionId));
  return <AgentCharacter family={team?.family} appearance={node?.appearance ?? defaultAppearance()} state={member.turn === 'thinking' ? 'working' : member.turn === 'needs-input' ? 'waiting' : member.turn === 'failed' ? 'failed' : 'ready'} size={size} helper />;
}

/**
 * @mentions in colour without touching the rendered markdown: one CSS highlight over the matching text
 * (`::highlight(group-mention)`). A browser without the Highlight API shows them plain.
 */
function useMentionHighlight(root: React.RefObject<HTMLElement | null>, handles: readonly string[], count: number) {
  const key = handles.join(' ');
  useEffect(() => {
    const registry = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;
    const HighlightClass = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    const element = root.current;
    if (!registry || !HighlightClass || !element) return;
    const known = [...ROOM_ALL_HANDLES, ...key.split(' ').filter(Boolean)].map(h => h.replace(/[^a-z0-9-]/gi, ''));
    const pattern = new RegExp(`(^|[^a-z0-9_.@-])(@(?:${known.join('|')}))(?![a-z0-9-])`, 'gi'), ranges: Range[] = [];
    for (const body of element.querySelectorAll('.tmsg__body, .tmsg__bubble, .group-handcard__q')) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node.parentElement?.closest('code, pre'))) continue;
        for (const match of (node.textContent ?? '').matchAll(pattern)) {
          const start = (match.index ?? 0) + match[1].length, range = document.createRange();
          range.setStart(node, start); range.setEnd(node, start + match[2].length); ranges.push(range);
        }
      }
    }
    registry.set('group-mention', new HighlightClass(...ranges));
    return () => { registry.delete('group-mention'); };
  });
  void count;
}

/** "<Agent> needs you": the band under the header while a hand is raised. */
function HandBand({ room, onAnswer, readOnly }: { room: RoomDetail; onAnswer: (member: RoomMember | null) => void; readOnly: boolean }) {
  const { fr } = useTeamWords();
  const member = room.members.find(m => m.sessionId === room.needsYou!.sessionId) ?? null;
  const speaking = room.members.find(m => m.sessionId === room.speakingSessionId && m.turn === 'thinking' && m.sessionId !== member?.sessionId) ?? null;
  return <div className="group-hand" role="status">
    <Hand size={18} aria-hidden="true" />
    <span className="group-hand__text"><strong>{member ? <MemberName member={member} /> : (fr ? 'Un agent' : 'An agent')} {fr ? 'vous attend.' : 'needs you.'}</strong>{' '}
      {speaking ? <>{fr ? 'Le tour attend après la réponse de ' : 'The round waits after '}<MemberName member={speaking} />{fr ? '.' : '’s reply.'}</> : (fr ? 'Le groupe attend votre réponse.' : 'The group waits for your answer.')}</span>
    {room.needsYou!.cardId ? <span className="group-hand__inbox">{fr ? 'Aussi dans Inbox' : 'Also in Inbox'}</span> : null}
    <button type="button" className="group-tb group-tb--primary" disabled={readOnly} onClick={() => onAnswer(member)}>{fr ? 'Répondre' : 'Answer'}</button>
  </div>;
}

function dayLabel(at: string, fr: boolean) {
  const day = new Date(at), today = new Date(), yesterday = new Date(today.getTime() - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(day, today)) return fr ? 'Aujourd’hui' : 'Today';
  if (same(day, yesterday)) return fr ? 'Hier' : 'Yesterday';
  return day.toLocaleDateString(fr ? 'fr-FR' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}
const noticeIcon = (text: string) => /skipped|passé/i.test(text) ? <SkipForward size={14} /> : /paused|pause/i.test(text) ? <Pause size={14} /> : /stopped|arrêté/i.test(text) ? <Square size={12} /> : /Inbox/.test(text) ? <Hand size={14} /> : null;

/** One thread row: a day line when the day changes, then a note, your bubble, an agent message or a hand-raise. */
function GroupRowItem({ message, previous, room, readOnly, onAnswer, onQuick }: { message: RoomMessage; previous: RoomMessage | undefined; room: RoomDetail; readOnly: boolean;
  onAnswer: (member: RoomMember | null) => void; onQuick: (member: RoomMember | null, text: string) => void }) {
  const { fr } = useTeamWords();
  const { masked } = usePrivateText([message.text]);
  const newDay = !previous || new Date(previous.createdAt).toDateString() !== new Date(message.createdAt).toDateString();
  const day = newDay ? <ThreadNote className="group-day">{dayLabel(message.createdAt, fr)}</ThreadNote> : null;
  const body = masked ? <p>{fr ? '[Contenu privé]' : '[Private content]'}</p> : <Markdown text={message.text} />;
  if (message.kind === 'notice' || message.from.kind === 'board') return <>{day}<ThreadNote icon={noticeIcon(message.text)} className="group-notice-line">{masked ? (fr ? '[Contenu privé]' : '[Private content]') : message.text}</ThreadNote></>;
  if (message.from.kind === 'owner') return <>{day}<ThreadMessage mine at={message.createdAt} data={{ seq: String(message.seq) }}>{body}</ThreadMessage></>;
  const sessionId = message.from.sessionId, member = room.members.find(m => m.sessionId === sessionId) ?? null;
  return <>{day}<AgentRow message={message} member={member} body={body} masked={masked} continued={!newDay && continuesRun(previous, message)} room={room} readOnly={readOnly} onAnswer={onAnswer} onQuick={onQuick} /></>;
}
function AgentRow({ message, member, body, masked, continued, room, readOnly, onAnswer, onQuick }: { message: RoomMessage; member: RoomMember | null; body: ReactNode; masked: boolean; continued: boolean; room: RoomDetail; readOnly: boolean;
  onAnswer: (member: RoomMember | null) => void; onQuick: (member: RoomMember | null, text: string) => void }) {
  const { fr } = useTeamWords();
  const name = useMemberName(member ?? { name: fr ? 'Ancien membre' : 'Former member', sessionId: message.from.kind === 'session' ? message.from.sessionId : '' });
  const author: ThreadAuthor = { name, face: member ? <MemberFace member={member} /> : undefined };
  const open = message.needsYou && room.needsYou?.messageId === message.id && room.status === 'open';
  const badge = message.needsYou ? <span className={`group-badge ${open ? 'group-badge--you' : 'group-badge--done'}`}><Hand size={14} aria-hidden="true" />{open ? (fr ? 'Vous attend' : 'Needs you') : (fr ? 'Question' : 'Asked you')}</span> : undefined;
  if (!open) return <ThreadMessage author={author} at={message.createdAt} badge={badge} continued={continued} className="group-tmsg" data={{ seq: String(message.seq) }}>{body}</ThreadMessage>;
  return <ThreadMessage author={author} at={message.createdAt} badge={badge} className="group-tmsg" data={{ seq: String(message.seq), 'needs-you': 'open' }}>
    <div className="group-handcard">
      <div className="group-handcard__q">{masked ? <p>{fr ? '[Contenu privé]' : '[Private content]'}</p> : <Markdown text={message.text} />}</div>
      <div className="group-handcard__row">
        <button type="button" className="group-tb group-tb--primary" disabled={readOnly} onClick={() => onAnswer(member)}>{fr ? 'Répondre' : 'Answer'}</button>
        <button type="button" className="group-tb group-tb--line" disabled={readOnly} onClick={() => onQuick(member, fr ? 'Oui.' : 'Yes.')}>{fr ? 'Oui' : 'Yes'}</button>
        <button type="button" className="group-tb group-tb--line" disabled={readOnly} onClick={() => onQuick(member, fr ? 'Pas maintenant.' : 'Not now.')}>{fr ? 'Pas maintenant' : 'Not now'}</button>
      </div>
    </div>
  </ThreadMessage>;
}

/** A member whose turn runs: its name, "replying", and Stop. No partial text is shown. */
function Replying({ member, readOnly, onStop }: { member: RoomMember; readOnly: boolean; onStop: () => void }) {
  const { fr } = useTeamWords();
  const name = useMemberName(member), needs = member.turn === 'needs-input';
  return <ThreadMessage author={{ name, face: <MemberFace member={member} /> }} extra={needs ? (fr ? 'attend votre accord' : 'waits for your approval') : (fr ? 'répond' : 'replying')} className="group-replying" role="status" data={{ replying: member.sessionId }}>
    {needs ? <p className="group-replying__line">{fr ? 'Il attend votre accord dans sa conversation.' : 'It waits for your approval in its chat.'}{member.chatPath ? <> <Link className="group-member__link" to={member.chatPath}>{fr ? 'Ouvrir la conversation' : 'Open chat'}</Link></> : null}</p>
      : <div className="group-replying__line"><span className="group-typing" aria-hidden="true"><i /><i /><i /></span>
        <button type="button" className="group-stop-pill" disabled={readOnly} aria-label={fr ? `Arrêter la réponse de ${name}` : `Stop ${name}’s reply`} onClick={onStop}><Square size={12} aria-hidden="true" />Stop</button></div>}
  </ThreadMessage>;
}

function ClosedNote({ room }: { room: RoomDetail }) {
  const { masked } = usePrivateText([room.conclusion ?? '']);
  return <div className="group-closed">
    <p className="group-closed__head"><Lock size={14} aria-hidden="true" />Conclusion · closed{room.closedAt ? ` ${new Date(room.closedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''}. It goes to each main session; the header shows where it is.</p>
    {room.conclusion ? <p className="group-closed__text">{masked ? '[Private content]' : room.conclusion}</p> : null}
  </div>;
}

/* ───────────── Speaking order ───────────── */

/** Round / Free, then each member in order: drag (or Alt+Arrow) to reorder, Mute, Stop while it replies; then the limits. */
function OrderList({ room, readOnly, act, onClose }: { room: RoomDetail; readOnly: boolean; act: (call: () => Promise<RoomDetail>) => Promise<void>; onClose: () => void }) {
  const { fr } = useTeamWords();
  const server = useMemo(() => room.members.map(m => m.sessionId), [room.members]);
  const [order, setOrder] = useState(server), [dragging, setDragging] = useState<string | null>(null);
  const latest = useRef(order), list = useRef<HTMLOListElement>(null), id = useId();
  const serverKey = server.join('\n');
  useEffect(() => { if (!dragging) { setOrder(server); latest.current = server; } }, [serverKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const members = order.map(sessionId => room.members.find(m => m.sessionId === sessionId)).filter((m): m is RoomMember => Boolean(m));
  // `base`: the order before this change (a key press, or the start of a drag). The server may still be one step behind.
  const commit = (next: string[], base: readonly string[]) => {
    latest.current = next; setOrder(next);
    if (next.join('\n') !== base.join('\n')) void act(() => api.setRoomOrder(room.id, next));
  };
  const move = (sessionId: string, delta: number) => { if (!readOnly) commit(moveIdBy(latest.current, sessionId, delta), latest.current); };
  const dragBase = useRef<string[]>([]);
  // While a row is dragged, the window follows the pointer: React moves the rows, and a moved row loses pointer capture.
  const commitRef = useRef(commit); commitRef.current = commit;
  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => {
      if (!list.current) return;
      const rows = [...list.current.querySelectorAll<HTMLElement>('[data-order-id]')].filter(row => row.dataset.orderId !== dragging);
      const to = rows.filter(row => { const r = row.getBoundingClientRect(); return r.top + r.height / 2 < event.clientY; }).length;
      const next = reorderIds(latest.current, dragging, to);
      if (next.join('\n') !== latest.current.join('\n')) { latest.current = next; setOrder(next); }
    };
    const drop = () => { setDragging(null); commitRef.current(latest.current, dragBase.current); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', drop); window.addEventListener('pointercancel', drop);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', drop); window.removeEventListener('pointercancel', drop); };
  }, [dragging]);
  const used = Math.min(room.agentPosts, room.agentPostLimit);
  return <aside className="group-order" aria-labelledby={`${id}-title`}>
    <header className="group-order__head"><h2 id={`${id}-title`}>{fr ? 'Ordre de passage' : 'Speaking order'}</h2>
      <button type="button" className="icon-btn group-order__close" aria-label={fr ? 'Fermer' : 'Close'} onClick={onClose}><X size={16} aria-hidden="true" /></button></header>
    <div className="group-seg" role="radiogroup" aria-label={fr ? 'Mode de parole' : 'Turn mode'}>
      {(['round', 'free'] as const).map(mode => <button key={mode} type="button" role="radio" aria-checked={room.turnMode === mode} disabled={readOnly}
        onClick={() => { if (room.turnMode !== mode) void act(() => api.setRoomMode(room.id, mode)); }}>{mode === 'round' ? (fr ? 'Tour' : 'Round') : (fr ? 'Libre' : 'Free')}</button>)}
    </div>
    <p className="group-order__help">{fr ? 'Tour : chaque agent répond une fois, dans cet ordre. Glissez pour réordonner. Libre : seule une mention réveille un agent.' : 'Round: each agent answers once, in this order. Drag to reorder. Free: only a mention wakes an agent.'}</p>
    <ol ref={list} className="group-order__list">
      {members.map((member, i) => <OrderRow key={member.sessionId} member={member} index={i} count={members.length} room={room} readOnly={readOnly} dragging={dragging === member.sessionId}
        onGrab={event => { if (readOnly || event.button !== 0) return; event.preventDefault(); dragBase.current = latest.current; setDragging(member.sessionId); }}
        onMove={delta => move(member.sessionId, delta)} act={act} />)}
    </ol>
    <div className="group-order__limits">
      <p className="group-meter"><span className="group-meter__bar" aria-hidden="true"><i style={{ width: `${(used / room.agentPostLimit) * 100}%` }} /></span>
        <span>{fr ? `${used} sur ${room.agentPostLimit} messages d’agents avant la pause automatique` : `${used} of ${room.agentPostLimit} agent messages before auto-pause`}</span></p>
      <p>{fr ? 'Limites : 12 messages d’agents, puis le groupe se met en pause. Un agent peut en réveiller un autre 6 fois en 10 min.' : 'Limits: 12 agent messages, then the group pauses. One agent may wake another 6 times in 10 min.'}</p>
    </div>
  </aside>;
}
function OrderRow({ member, index, count, room, readOnly, dragging, onGrab, onMove, act }: { member: RoomMember; index: number; count: number; room: RoomDetail; readOnly: boolean; dragging: boolean;
  onGrab: (event: React.PointerEvent<HTMLButtonElement>) => void; onMove: (delta: number) => void; act: (call: () => Promise<RoomDetail>) => Promise<void> }) {
  const { fr } = useTeamWords(), { f } = useI18n();
  const name = useMemberName(member);
  const state = orderRowState(member, room, fr);
  const now = room.speakingSessionId === member.sessionId || member.turn === 'thinking';
  const keys = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault(); onMove(event.key === 'ArrowUp' ? -1 : 1);
    const grip = event.currentTarget; requestAnimationFrame(() => grip.isConnected && grip.focus());
  };
  return <li className={`group-mem${now ? ' is-now' : ''}${member.muted ? ' is-muted' : ''}${dragging ? ' is-dragging' : ''}`} data-order-id={member.sessionId}>
    <button type="button" className="group-mem__grip" disabled={readOnly || count < 2} aria-label={fr ? `Déplacer ${name}, place ${index + 1} sur ${count}. Flèches haut et bas pour réordonner.` : `Move ${name}, place ${index + 1} of ${count}. Up and Down arrows reorder.`}
      title={fr ? 'Glisser, ou Alt+flèches' : 'Drag, or Alt+Arrow keys'} onPointerDown={onGrab} onKeyDown={keys}><GripVertical size={16} aria-hidden="true" /></button>
    <span className="group-mem__n">{index + 1}</span>
    <MemberFace member={member} size={24} />
    <span className="group-mem__who"><strong>{name}</strong>
      <span className={`group-mem__state is-${state.tone}`}>{state.tone === 'live' ? <i className="group-live-dot" aria-hidden="true" /> : state.tone === 'you' ? <Hand size={14} aria-hidden="true" /> : state.tone === 'answered' ? <Check size={14} aria-hidden="true" /> : null}
        {state.label}{state.at ? ` ${f.clockTime(state.at)}` : ''}</span>
      {state.detail ? <span className="group-mem__why">{state.detail}</span> : null}</span>
    <span className="group-mem__acts">
      {member.turn === 'thinking' && room.status === 'open' ? <button type="button" className="icon-btn group-mem__act" disabled={readOnly} aria-label={fr ? `Arrêter ${name}` : `Stop ${name}`} title={fr ? 'Arrêter sa réponse' : 'Stop its reply'} onClick={() => void act(() => api.stopRoomMember(room.id, member.sessionId))}><Square size={14} aria-hidden="true" /></button> : null}
      {member.turn === 'not-delivered' && room.status === 'open' ? <button type="button" className="icon-btn group-mem__act" disabled={readOnly} aria-label={fr ? `Renvoyer à ${name}` : `Retry ${name}`} title={state.detail ?? (fr ? 'Renvoyer' : 'Retry')} onClick={() => void act(() => api.retryRoomMember(room.id, member.sessionId))}><RotateCcw size={14} aria-hidden="true" /></button> : null}
      <button type="button" className={`icon-btn group-mem__act${member.muted ? ' is-on' : ''}`} disabled={readOnly} aria-pressed={member.muted}
        aria-label={member.muted ? (fr ? `Réactiver ${name}` : `Unmute ${name}`) : (fr ? `Rendre ${name} muet` : `Mute ${name}`)} title={member.muted ? (fr ? 'Réactiver' : 'Unmute') : (fr ? 'Muet : passé par le tour et les mentions' : 'Mute: skipped by the round and by mentions')}
        onClick={() => void act(() => api.setRoomMember(room.id, member.sessionId, { muted: !member.muted }))}>{member.muted ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}</button>
    </span>
  </li>;
}

/* ───────────── Composer ───────────── */

interface Choice { key: string; handle: string; member: RoomMember | null }
/** What the thread asks of the composer: Answer focuses it with a reply to one agent. */
interface ComposerHandle { reply: (handle: string | null) => void }

function GroupComposer({ room, readOnly, round, next, handle, onSent }: { room: RoomDetail; readOnly: boolean; round: boolean; next: RoomMember | null; handle: React.MutableRefObject<ComposerHandle | null>; onSent: () => void }) {
  const { fr } = useTeamWords();
  const [text, setText] = useState(''), [cursor, setCursor] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [active, setActive] = useState(0), [dismissed, setDismissed] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null), sending = useRef(false);
  const pending = useRef<{ text: string; requestId: string } | null>(null);
  const listId = useId(), hintId = useId(), mention = dismissed ? null : roomMention(text, cursor);
  const ready = useMemo(() => room.members.filter(m => m.joinState === 'ready'), [room.members]);
  const choices = useMemo<Choice[]>(() => [{ key: 'all', handle: 'all', member: null }, ...ready.map(m => ({ key: m.sessionId, handle: m.handle, member: m }))], [ready]);
  const matches = mention ? choices.filter(c => c.handle.startsWith(mention.query)).slice(0, 9) : [];
  const nobody = !round && text.trim() !== '' && roomMentionsIn(text, ready.map(m => m.handle)).length === 0;
  handle.current = {
    reply: replyTo => {
      const start = replyTo && !text.includes(`@${replyTo}`) ? `@${replyTo} ${text}` : text;
      setText(start); setCursor(start.length); setDismissed(true);
      requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(start.length, start.length); });
    },
  };
  const choose = (value: string) => {
    if (!mention) return;
    const nextText = insertRoomMention(text, mention, value); setText(nextText.text); setCursor(nextText.cursor); setActive(0); setDismissed(false);
    requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(nextText.cursor, nextText.cursor); });
  };
  function keys(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (matches.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(value => (value + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length); return; }
      if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); choose(matches[active % matches.length].handle); return; }
      if (event.key === 'Escape') { event.preventDefault(); setDismissed(true); return; }
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); }
  }
  async function send(event?: FormEvent) {
    event?.preventDefault(); if (readOnly || sending.current || !text.trim()) return;
    sending.current = true; setBusy(true); setError('');
    const input = pending.current?.text === text ? pending.current : { text, requestId: crypto.randomUUID() };
    pending.current = input;
    try { await api.postRoom(room.id, input); pending.current = null; setText(''); setCursor(0); onSent(); }
    catch { setError(fr ? 'Le message n’a pas pu être envoyé. Réessayez.' : 'The message could not be sent. Try again.'); }
    finally { sending.current = false; setBusy(false); requestAnimationFrame(() => textarea.current?.focus()); }
  }
  return <form className="group-foot" onSubmit={event => void send(event)}>
    {nobody ? <p className="group-hint" id={hintId}>{fr ? 'Aucun agent n’est mentionné. Le message est enregistré ; personne ne répond.' : 'No agent is mentioned. The message is saved; nobody answers.'}</p> : null}
    {readOnly ? <p className="group-hint">{fr ? 'Lecture seule : vous pouvez lire ce groupe, pas y écrire.' : 'Read-only view: you can read this group, not write in it.'}</p> : null}
    <div className="group-composer">
      <label className="sr-only" htmlFor={`${listId}-text`}>Message the group</label>
      <textarea ref={textarea} id={`${listId}-text`} value={text} maxLength={16_000} rows={2} disabled={busy || readOnly} placeholder={fr ? 'Écrire au groupe… @ pour mentionner un agent' : 'Message the group… @ to mention one agent'}
        aria-describedby={nobody ? hintId : undefined} role="combobox" aria-expanded={matches.length > 0} aria-controls={matches.length ? listId : undefined}
        aria-autocomplete="list" aria-activedescendant={matches.length ? `${listId}-${active % matches.length}` : undefined}
        onChange={event => { setText(event.target.value); setCursor(event.target.selectionStart); setActive(0); setDismissed(false); }}
        onSelect={event => setCursor(event.currentTarget.selectionStart)} onKeyDown={keys} />
      {matches.length ? <ul className="group-picker" id={listId} role="listbox" aria-label="Mention an agent">{matches.map((c, i) => <li key={c.key} role="option" id={`${listId}-${i}`} aria-selected={active % matches.length === i} className={c.member ? undefined : 'is-all'}>
        <button type="button" tabIndex={-1} onMouseDown={event => event.preventDefault()} onClick={() => choose(c.handle)}>
          {c.member ? <MemberFace member={c.member} size={20} /> : null}
          <span className="group-picker__handle">@{c.handle}</span>
          <span className="group-picker__name">{c.member ? <MemberName member={c.member} /> : (fr ? 'chaque agent prêt' : 'every ready agent')}</span>
        </button>
      </li>)}</ul> : null}
      <div className="group-composer__bar">
        {round && next ? <span className="group-composer__next">{fr ? 'Suivant :' : 'Next:'} <b><MemberName member={next} /></b></span> : null}
        <span className="group-composer__keys" aria-hidden="true">{fr ? '↵ envoyer · ⇧↵ nouvelle ligne' : '↵ send · ⇧↵ new line'}</span>
        <button className="group-send" type="submit" aria-label={busy ? (fr ? 'Envoi…' : 'Sending…') : 'Send'} title={fr ? 'Envoyer' : 'Send'} disabled={busy || readOnly || !text.trim()}><ArrowUp size={18} aria-hidden="true" /></button>
      </div>
    </div>
    {error ? <p role="alert" className="group-hint group-hint--error">{error}</p> : null}
  </form>;
}

/* ───────────── Goal and decisions ───────────── */

function DecisionsPane({ room, readOnly, onClose, onSaved, reload }: { room: RoomDetail; readOnly: boolean; onClose: () => void; onSaved: (room: RoomDetail) => void; reload: () => Promise<RoomDetail | null> }) {
  // The editor keeps the revision it opened from; a poll never moves it. Only Reload (or a 409) takes the saved version.
  const [editor, setEditor] = useState<DecisionsEditor>(() => openDecisionsEditor(room));
  const [busy, setBusy] = useState(false), [note, setNote] = useState(''), id = useId();
  const changes = decisionsEditorChanges(editor), dirty = changes.goal !== undefined || changes.decisions !== undefined;
  const elsewhere = decisionsChangedElsewhere(editor, room) || (room.goal ?? '') !== editor.base.goal;
  const take = (next: RoomDetail) => setEditor(openDecisionsEditor(next));
  async function explicitReload() { const next = await reload(); if (next) { take(next); setNote(''); } }
  async function save(event: FormEvent) {
    event.preventDefault(); if (busy || readOnly || !dirty) return;
    setBusy(true); setNote('');
    try {
      let next: RoomDetail | null = null;
      if (changes.goal !== undefined) next = await api.setRoomGoal(room.id, { goal: changes.goal });
      if (changes.decisions) next = await api.setRoomDecisions(room.id, changes.decisions);
      if (next) { take(next); onSaved({ ...next, messages: room.messages, hasMore: room.hasMore }); }
      setNote('Saved. Each agent gets them at the top of its next turn.');
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.status === 409 && failure.code === 'ROOM_DECISIONS_STALE') {
        const fresh = await reload();
        if (fresh) take(fresh);
        setNote('The decisions changed meanwhile. The list now shows the saved one; add your change again.');
      } else if (failure instanceof ApiFailure && failure.code === 'ROOM_CLOSED') setNote('This group is closed: the goal and decisions can no longer change.');
      else setNote('They could not be saved. Try again.');
    } finally { setBusy(false); }
  }
  return <aside className="group-side" aria-labelledby={`${id}-title`}>
    <header className="group-side__head"><h2 id={`${id}-title`}>Goal and decisions</h2><button type="button" className="icon-btn" aria-label="Close the pane" title="Close the pane" onClick={onClose}><X size={16} aria-hidden="true" /></button></header>
    <form className="group-side__body" onSubmit={event => void save(event)}>
      <p className="group-side__lead">Each agent gets the goal and the decisions at the top of its next turn.</p>
      <label className="group-field" htmlFor={`${id}-goal`}><span>Goal</span>
        <input id={`${id}-goal`} className="group-input" value={editor.goal} maxLength={2000} disabled={busy || readOnly} onChange={event => { const goal = event.target.value; setEditor(e => ({ ...e, goal })); }} placeholder="What should the group decide?" /></label>
      <label className="group-field" htmlFor={`${id}-decisions`}><span>Decisions · one per line</span>
        <textarea id={`${id}-decisions`} className="group-input group-input--area" rows={5} value={editor.text} disabled={busy || readOnly} onChange={event => { const text = event.target.value; setEditor(e => ({ ...e, text })); }} placeholder="– Ship option 1 on Monday" /></label>
      {elsewhere && !readOnly ? <p className="group-side__note" role="status">Someone saved a newer version. <button type="button" className="subtle-link" onClick={() => void explicitReload()}>Reload it</button>{dirty ? ' (your edits here are replaced)' : ''}</p> : null}
      {note ? <p className="group-side__note" role="status">{note}</p> : null}
      {readOnly ? null : <div className="group-side__foot">
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" className="btn btn--primary" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save'}</button>
      </div>}
    </form>
  </aside>;
}

/* ───────────── What each agent receives ───────────── */

/** The exact text the Board sent on each fork member's last turn (read-only). */
function LastTurnPane({ room, onClose }: { room: RoomDetail; onClose: () => void }) {
  const forks = room.members.filter(m => m.joinMode === 'fork');
  const [tab, setTab] = useState(() => forks[0]?.sessionId ?? '');
  const member = forks.find(m => m.sessionId === tab) ?? forks[0] ?? null;
  const { masked } = usePrivateText([member?.lastPrompt ?? '']);
  const id = useId();
  return <aside className="group-side" aria-labelledby={`${id}-title`}>
    <header className="group-side__head"><h2 id={`${id}-title`}>Last turn sent</h2><button type="button" className="icon-btn" aria-label="Close the pane" title="Close the pane" onClick={onClose}><X size={16} aria-hidden="true" /></button></header>
    <div className="group-side__body">
      {forks.length ? <div className="group-tabs" role="tablist" aria-label="Members">{forks.map(m => <button key={m.sessionId} type="button" role="tab" aria-selected={m === member} onClick={() => setTab(m.sessionId)}>
        <ProviderGlyph provider={m.provider} size={14} />@{m.handle}
      </button>)}</div> : <p className="group-side__lead">No member joined as a copy.</p>}
      {member ? <>
        <p className="group-ro"><Lock size={14} aria-hidden="true" />Read-only · the exact text the Board sent</p>
        {member.lastPrompt ? <pre className="group-sent" role="tabpanel">{masked ? '[Private content]' : member.lastPrompt}</pre> : <p className="group-sent group-sent--empty" role="tabpanel">No turn sent yet.</p>}
        <p className="group-side__lead">@{member.handle} has read up to #{member.cursorSeq}. Its own messages are not sent back to it. A failed turn is not sent again.</p>
      </> : null}
    </div>
  </aside>;
}

/* ───────────── Close ───────────── */

function CloseGroupDialog({ room, onClose, onClosed }: { room: RoomDetail; onClose: () => void; onClosed: (room: RoomDetail) => void }) {
  const [conclusion, setConclusion] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pending = useRef<{ text: string; requestId: string } | null>(null), id = useId();
  const { masked } = usePrivateText([room.title]);
  const targets = roomConclusionTargets(room.members);
  async function close(event: FormEvent) {
    event.preventDefault(); if (busy || !conclusion.trim()) return;
    setBusy(true); setError('');
    const input = pending.current?.text === conclusion ? pending.current : { text: conclusion, requestId: crypto.randomUUID() };
    pending.current = input;
    try { onClosed(await api.closeRoom(room.id, { conclusion: input.text, requestId: input.requestId })); }
    catch (failure) { setError(failure instanceof ApiFailure && failure.code === 'ROOM_CLOSED' ? 'This group is already closed.' : 'The group could not be closed. Try again.'); }
    finally { setBusy(false); }
  }
  return <Dialog className="group-dialog" open title={masked ? 'Close this group' : `Close “${room.title}”`} onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => void close(event)}><div className="dialog__body">
      <label className="group-field" htmlFor={`${id}-conclusion`}><span>Conclusion</span>
        <textarea id={`${id}-conclusion`} className="group-input group-input--area" data-autofocus rows={3} value={conclusion} maxLength={16_000} disabled={busy}
          placeholder="What the group decided, and why." onChange={event => setConclusion(event.target.value)} /></label>
      <div className="group-field"><span>Decisions · sent with it</span>
        {room.decisions.length ? <ul className="group-list">{room.decisions.map((d, i) => <li key={i}>– {d}</li>)}</ul> : <p className="group-list group-list--empty">None yet</p>}</div>
      <div className="group-field"><span>Goes to these main sessions</span>
        {targets.length ? <ul className="group-list group-list--rows">{targets.map(m => <li key={m.mainSessionId}><ProviderGlyph provider={m.provider} size={14} /><span className="group-list__name"><MemberName member={m} /></span><span className="group-list__meta">one message</span></li>)}</ul>
          : <p className="group-list group-list--empty">No member is ready: nothing is sent.</p>}</div>
      <p className="group-side__lead">Each message holds the title, the conclusion, the decisions and a link. The group becomes read-only.</p>
      {error ? <p className="group-hint group-hint--error" role="alert">{error}</p> : null}
    </div><footer className="dialog__foot">
      <button type="button" className="btn btn--ghost" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="submit" className="btn btn--primary" disabled={busy || !conclusion.trim()}>{busy ? 'Closing…' : 'Close group'}</button>
    </footer></form>
  </Dialog>;
}

/* ───────────── New group ───────────── */

/** A chosen row also shows how it joins: Real agent (default) or Copy. */
type JoinProps = { join: RoomJoin; onJoin: (join: RoomJoin) => void };
function AgentChoice({ session, checked, onChange, copyOf, join, onJoin }: { session: AgentSession; checked: boolean; onChange: () => void; copyOf?: string | null } & JoinProps) {
  const { fr } = useTeamWords();
  const name = useSessionName({ sessionId: roomSessionId(session), name: session.title });
  const now = useNow();
  const at = Date.parse(session.lastActivityAt ?? '');
  return <div className="group-pick-wrap"><label className={`group-pick${checked ? ' is-checked' : ''}`}>
    <input type="checkbox" className="sr-only" checked={checked} onChange={onChange} />
    <span className="group-check" aria-hidden="true"><Check size={12} strokeWidth={3} /></span>
    <ProviderGlyph provider={session.provider} size={14} />
    <span className="group-pick__name">{name}<small>{copyOf ? (fr ? `Copie de ${copyOf}` : `Copy of ${copyOf}`) : session.provider === 'claude' ? 'Claude' : session.provider === 'codex' ? 'Codex' : 'Session'}</small></span>
    <span className="group-pick__time">{Number.isFinite(at) ? shortAge(now - at) : ''}</span>
  </label>{checked ? <JoinChoice name={name} value={join} onChange={onJoin} busy={false} fr={fr} disabled={isObserver()} /> : null}</div>;
}
/** A main agent in the picker: its character and name, once; its earlier sessions are folded under it. */
function MainChoice({ node, checked, onChange, join, onJoin }: { node: TeamNode; checked: boolean; onChange: () => void } & JoinProps) {
  const team = useTeam()?.data, hidden = usePrivateNode(), { fr } = useTeamWords(), now = useNow();
  const name = hidden(node) ? (fr ? 'Agent privé' : 'Private agent') : nodeName(node), earlier = node.earlierSessionIds?.length ?? 0;
  const at = Date.parse(node.lastActivityAt ?? '');
  const sub = fr ? `Agent principal${earlier ? ` · ${earlier} session${earlier === 1 ? '' : 's'} antérieure${earlier === 1 ? '' : 's'}` : ''}`
    : `Main agent${earlier ? ` · ${earlier} earlier session${earlier === 1 ? '' : 's'}` : ''}`;
  return <div className="group-pick-wrap"><label className={`group-pick group-pick--main${checked ? ' is-checked' : ''}`} data-main={node.mainId ?? undefined}>
    <input type="checkbox" className="sr-only" checked={checked} onChange={onChange} />
    <span className="group-check" aria-hidden="true"><Check size={12} strokeWidth={3} /></span>
    <AgentCharacter appearance={node.appearance} family={team?.family} state={node.presence.state} size={26} />
    <span className="group-pick__name">{name}<small>{sub}</small></span>
    <span className="group-pick__time">{Number.isFinite(at) ? shortAge(now - at) : ''}</span>
  </label>{checked ? <JoinChoice name={name} value={join} onChange={onJoin} busy={busyNow(node)} fr={fr} disabled={isObserver()} /> : null}</div>;
}
const shortAge = (ms: number) => ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : ms < 86_400_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.round(ms / 86_400_000)} d`;

export function CreateGroupDialog({ selectedIds = [], onClose, onCreated }: { selectedIds?: string[]; onClose: () => void; onCreated: (id: string) => void }) {
  const { snapshot } = useWorkspace(), team = useTeam()?.data, { fr } = useTeamWords();
  const [firstMessage, setFirstMessage] = useState('');
  const [title, setTitle] = useState(''), [goal, setGoal] = useState(''), [selected, setSelected] = useState(() => new Set(selectedIds));
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [query, setQuery] = useState('');
  const [unreachable, setUnreachable] = useState<{ sessionId: string; text: string } | null>(null);
  // A refusal comes into view once, where he looks after Create; typing never moves it again.
  const refusal = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => { if (unreachable) refusal.current?.scrollIntoView({ block: 'nearest' }); }, [unreachable]);
  // Every member joins as the real agent unless its row says Copy.
  const [joins, setJoins] = useState<Record<string, RoomJoin>>({});
  const joinOf = (id: string): RoomJoin => joins[id] ?? 'direct', setJoin = (id: string) => (join: RoomJoin) => setJoins(previous => ({ ...previous, [id]: join }));
  const pending = useRef<{ payload: string; requestId: string } | null>(null), sending = useRef(false), id = useId();
  const all = snapshot?.sessions ?? [];
  // Real data has hundreds of chats: recent first, scheduled workers and archives out, search for the rest. Chosen ones stay listed.
  // Each main agent once (its earlier sessions folded), then the other chats.
  const { mains, others: found } = groupPickerRows(all, team, query);
  const mainIds = new Set((team?.nodes ?? []).filter(n => n.mainId).map(n => n.sessionId));
  const sessions = [...all.filter(s => selected.has(s.id) && !found.includes(s) && !mainIds.has(s.id)), ...found];
  // A Desktop fork of a main agent is its own conversation: it stays a row, named as a copy of that agent.
  const folded = new Map((team?.nodes ?? []).flatMap(n => [[n.sessionId, n] as const, ...(n.earlierSessionIds ?? []).map(id => [id, n] as const)]));
  const copyOf = (session: AgentSession) => { const parent = session.desktopConversation?.parent; const main = parent?.relation === 'fork' ? folded.get(parent.sessionId) : null; return main?.mainId ? nodeName(main) : null; };
  const toggle = (id: string) => setSelected(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else if (next.size < 30) next.add(id); return next; });
  async function create(event: FormEvent) {
    event.preventDefault(); if (sending.current || !selected.size || !title.trim() || !firstMessage.trim()) return;
    sending.current = true; setBusy(true); setError('');
    const sessionIds = [...selected].sort(), members = sessionIds.map(sessionId => ({ sessionId, join: joinOf(sessionId) }));
    const payload = JSON.stringify([title, goal, firstMessage, members]);
    const requestId = pending.current?.payload === payload ? pending.current.requestId : crypto.randomUUID();
    pending.current = { payload, requestId };
    try {
      const room = await api.createRoom({ firstMessage: firstMessage.trim(), title: title.trim(), goal: goal.trim() || null, members, requestId });
      onCreated(room.id);
    } catch (failure) {
      // #279: a session the Board cannot reach as the real agent. Its row can join as a copy in one click.
      const refused = failure instanceof ApiFailure && failure.code === 'ROOM_MEMBER_UNREACHABLE' && typeof failure.detail.sessionId === 'string' ? failure.detail.sessionId : null;
      setUnreachable(refused ? { sessionId: refused, text: failure instanceof ApiFailure ? failure.message.replace(/ Join as a copy instead\.$/, '') : '' } : null);
      setError(refused ? '' : 'The group could not be created. Try again.');
    }
    finally { sending.current = false; setBusy(false); }
  }
  return <Dialog className="group-dialog group-dialog--new" open title="New group" onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => void create(event)}><div className="dialog__body">
      <div className="group-row2">
        <label className="group-field" htmlFor={`${id}-title`}><span>Title</span><input className="group-input" data-autofocus id={`${id}-title`} value={title} maxLength={180} disabled={busy} onChange={event => setTitle(event.target.value)} /></label>
        <label className="group-field" htmlFor={`${id}-goal`}><span>Goal</span><input className="group-input" id={`${id}-goal`} value={goal} maxLength={2000} disabled={busy} placeholder="Optional" onChange={event => setGoal(event.target.value)} /></label>
      </div>
      <label className="group-field" htmlFor={`${id}-message`}><span>First message</span><textarea className="group-input" id={`${id}-message`} rows={3} value={firstMessage} maxLength={16000} disabled={busy} onChange={event => setFirstMessage(event.target.value)} required /></label>
      <fieldset className="group-field" disabled={busy}><legend>Members ({selected.size}/30)</legend>
        <div className="group-picklist">
          <label className="group-search"><Search size={14} aria-hidden="true" /><input type="search" placeholder="Search sessions" aria-label="Search sessions" value={query} onChange={event => setQuery(event.target.value)} /></label>
          {mains.length ? <p className="group-picklist__label">{fr ? 'Agents principaux' : 'Main agents'}</p> : null}
          {mains.map(node => <MainChoice key={node.sessionId} node={node} checked={selected.has(node.sessionId)} onChange={() => toggle(node.sessionId)} join={joinOf(node.sessionId)} onJoin={setJoin(node.sessionId)} />)}
          {mains.length && sessions.length ? <p className="group-picklist__label">{fr ? 'Autres conversations' : 'Other chats'}</p> : null}
          {sessions.map(session => <AgentChoice key={session.id} session={session} copyOf={copyOf(session)} checked={selected.has(session.id)} onChange={() => toggle(session.id)} join={joinOf(session.id)} onJoin={setJoin(session.id)} />)}
          {snapshot && !sessions.length && !mains.length ? <p className="group-list--empty">No session matches.</p> : null}
        </div>
      </fieldset>
      {!snapshot ? <p className="group-side__lead" role="status">Loading agents…</p> : null}
      <p className="group-side__lead">{fr ? 'Chaque agent rejoint en tant qu’agent réel. Choisissez Copie sur une ligne pour faire rejoindre une copie : sa conversation principale ne change pas.' : 'Each agent joins as the real agent. Choose Copy on a row to send a copy instead: its main conversation is not changed.'}</p>
      {error ? <p className="group-hint group-hint--error" role="alert">{error}</p> : null}
      {unreachable ? <p className="group-hint group-hint--error" role="alert" ref={refusal}>{unreachable.text}{' '}
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => { setJoin(unreachable.sessionId)('fork'); setUnreachable(null); }}>{fr ? 'Rejoindre comme copie' : 'Join as a copy'}</button></p> : null}
    </div><footer className="dialog__foot">
      <button type="button" className="btn btn--ghost" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="submit" className="btn btn--primary" disabled={busy || !title.trim() || !firstMessage.trim() || selected.size === 0}>{busy ? 'Creating…' : 'Create group'}</button>
    </footer></form>
  </Dialog>;
}
