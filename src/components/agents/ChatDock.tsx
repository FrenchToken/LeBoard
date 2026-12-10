import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, MessageSquare, Minus, X } from 'lucide-react';
import type { TeamNode } from '../../../shared/agents-team';
import type { TranscriptMessage } from '../../../shared/contracts';
import { AgentCharacter } from './AgentCharacter';
import { TeamComposer } from './TeamComposer';
import { nodeName, nodePath, usePrivateNode, useTeam, useTeamWords } from './TeamContext';
import { helpersOf, isActiveHelper, stamp, ticketLine } from './agentWords';
import { useMainHistory } from '../RoleConversation';
import { Markdown } from '../Markdown';
import { ThreadMessage, ThreadNote } from '../chat/Thread';
import { GroupConversation } from '../../views/Rooms';
import { CircleSheet } from './CircleSheet';
import { chatDrop, useChatDrop } from './dropToChat';
import { isObserver } from '../../lib/uiTelemetry';
import { chatDock, dockKey, useChatDock, type DockItem } from '../../lib/chatDock';
import { useNow, useResource, useVisibleInterval } from '../../lib/hooks';
import { usePrivacy } from '../../lib/privacy';
import { privateRow } from '../../lib/todayPage';
import { privateName } from '../../lib/privateName';
import { useViewportWidth } from '../../lib/dockLayout';
import { api } from '../../api';
import { navigate, paths } from '../../router';
import '../../styles/chat-dock.css';

const SHOWN = 80;
const PHONE = 700;

/** The docked chats of the Agents page. Up to three panels side by side; on a phone one sheet and a row of chips. */
export function ChatDock({ chipsInHeader = false }: { chipsInHeader?: boolean }) {
  const dock = useChatDock(), phone = useViewportWidth() <= PHONE, team = useTeam()?.data, hidden = usePrivateNode();
  // "Start a group with X and Y", offered after a character was dropped on a one-agent chat.
  const [sheet, setSheet] = useState<TeamNode[] | null>(null);
  const shown = phone ? dock.open.slice(-1) : dock.open;
  // With a page header, minimised chats live in its "Chats" button: nothing floats over the composer (#220).
  const chips = chipsInHeader ? [] : dockChips(dock, phone);
  if (!shown.length && !chips.length && !sheet) return null;
  return <div className={`chat-dock${phone ? ' is-phone' : ''}${shown.length ? ' has-panels' : ''}`}>
    {chips.length ? <div className="chat-dock__chips" aria-label="Minimised chats">{chips.map(item => <DockChip key={dockKey(item)} item={item} />)}</div> : null}
    <div className="chat-dock__panels">{shown.map(item => item.kind === 'agent' ? <AgentPanel key={dockKey(item)} item={item} onGroup={setSheet} /> : <RoomPanel key={dockKey(item)} id={item.id} />)}</div>
    {sheet ? <div className="dock-sheet-wrap"><CircleSheet members={sheet} candidates={(team?.nodes ?? []).filter(n => !n.background && !hidden(n))}
      onClose={() => setSheet(null)} onStarted={() => { setSheet(null); chatDrop.clearOffer(); }} /></div> : null}
  </div>;
}

const dockChips = (dock: ReturnType<typeof useChatDock>, phone: boolean) => phone ? [...dock.open.slice(0, -1).reverse(), ...dock.minimised] : dock.minimised;

/** "Chats N" in the page's top row: the minimised chats, one click to bring one back. */
export function DockChats() {
  const dock = useChatDock(), phone = useViewportWidth() <= PHONE, { fr } = useTeamWords();
  const [open, setOpen] = useState(false), root = useRef<HTMLDivElement>(null);
  const chips = dockChips(dock, phone);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent | KeyboardEvent) => { if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  if (!chips.length) return null;
  return <div className="dock-chats" ref={root}>
    <button type="button" className="btn btn--ghost dock-chats__button" data-dock-chats="" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <MessageSquare size={16} aria-hidden="true" /><span className="dock-chats__label">{fr ? 'Chats' : 'Chats'}</span><span className="dock-chats__count">{chips.length}</span>
    </button>
    {open ? <div className="dock-chats__menu" role="group" aria-label={fr ? 'Chats réduits' : 'Minimised chats'} onClick={() => setOpen(false)}>{chips.map(item => <DockChip key={dockKey(item)} item={item} />)}</div> : null}
  </div>;
}

function DockChip({ item }: { item: DockItem }) {
  const team = useTeam()?.data, { fr } = useTeamWords();
  const node = item.kind === 'agent' ? team?.nodes.find(n => n.sessionId === item.id) : undefined;
  const room = useRoomHead(item.kind === 'room' ? item.id : null), hidden = usePrivateNode(), privacy = usePrivacy();
  const masked = node ? hidden(node) : item.kind === 'room' && !privacy.reveal && privateRow([room?.title, room?.goal]);
  const name = masked ? (fr ? 'Conversation privée' : 'Private conversation') : node ? nodeName(node) : item.kind === 'room' ? privateName(room?.title ?? (fr ? 'Groupe' : 'Group')) : (fr ? 'Conversation' : 'Conversation');
  return <div className="chat-chip"><span className="chat-chip__label">{name}</span>
    <button type="button" className="chat-chip__button" aria-label={`${fr ? 'Ouvrir le chat avec' : 'Open chat with'} ${name}`} onClick={() => chatDock.restore(dockKey(item))}>
      {node ? <AgentCharacter appearance={node.appearance} family={team?.family} state={node.presence.state} helper={!node.mainId} size={38} /> : <span className="chat-chip__room" aria-hidden="true">{name.slice(0, 1)}</span>}
      {node?.presence.state === 'working' ? <i className="chat-chip__dot" aria-hidden="true" /> : null}
    </button>
  </div>;
}

function PanelHead({ face, title, status, onOpen, openLabel, item }: { face: ReactNode; title: string; status: ReactNode; onOpen: () => void; openLabel: string; item: DockItem }) {
  const { fr } = useTeamWords();
  return <header className="chat-panel__head">{face}<div className="chat-panel__who"><strong>{title}</strong>{status}</div>
    <button type="button" className="icon-btn" aria-label={fr ? 'Réduire' : 'Minimise'} title={fr ? 'Réduire' : 'Minimise'} onClick={() => chatDock.minimise(dockKey(item))}><Minus size={16} aria-hidden="true" /></button>
    <button type="button" className="icon-btn" aria-label={openLabel} title={openLabel} onClick={onOpen}><ExternalLink size={16} aria-hidden="true" /></button>
    <button type="button" className="icon-btn" aria-label={fr ? 'Fermer' : 'Close'} title={fr ? 'Fermer' : 'Close'} onClick={() => chatDock.close(dockKey(item))}><X size={16} aria-hidden="true" /></button>
  </header>;
}

/** While a character is dragged over this chat: a drop highlight and what the drop does. After it: one result line. */
function DropLayer({ dockId, room }: { dockId: string; room: boolean }) {
  const drop = useChatDrop(), { fr } = useTeamWords();
  return <>
    {drop.hover === dockId ? <div className="chat-drop" aria-hidden="true"><span>{room ? (fr ? 'Déposez pour l’ajouter au groupe' : 'Drop to add it to this group') : (fr ? 'Déposez pour démarrer un groupe' : 'Drop to start a group')}</span></div> : null}
    {drop.note?.key === dockId ? <p className={`chat-drop-note${drop.note.error ? ' is-error' : ''}`} role="status">{drop.note.text}
      {drop.note.action ? <> <button type="button" className="subtle-link chat-drop-note__action" onClick={drop.note.action.run}>{drop.note.action.label}</button></> : null}</p> : null}
  </>;
}
const useDropClass = (dockId: string) => useChatDrop().hover === dockId ? ' is-drop' : '';

/** The status line under a name: the state word, then helpers, the ticket, or nothing invented. */
function statusDetail(node: TeamNode, nodes: readonly TeamNode[], fr: boolean): string | null {
  if (node.mainId) { const active = helpersOf(nodes, node.sessionId).filter(isActiveHelper).length; return active ? `${active} ${fr ? (active === 1 ? 'aide' : 'aides') : (active === 1 ? 'helper' : 'helpers')}` : null; }
  return node.ownerId || node.ticket ? ticketLine(node, fr) : null;
}

function AgentPanel({ item, onGroup }: { item: Extract<DockItem, { kind: 'agent' }>; onGroup: (members: TeamNode[]) => void }) {
  const drop = useChatDrop(), dropClass = useDropClass(dockKey(item));
  const team = useTeam()?.data, { fr, state } = useTeamWords(), privacy = usePrivacy(), now = useNow();
  const node = team?.nodes.find(n => n.sessionId === item.id);
  const entry = team?.directory.entries.find(e => e.id === node?.mainId);
  const role = entry?.backing.kind === 'role' ? entry.backing.role : null;
  const history = useMainHistory(item.id, role);
  useVisibleInterval(history.refresh, 4000);
  const body = useRef<HTMLDivElement>(null), nearEnd = useRef(true);
  const messages = history.messages.filter(m => !m.activity && m.role !== 'system' && m.text.trim()).slice(-SHOWN);
  const parent = node?.parentId ? team?.nodes.find(n => n.sessionId === node.parentId) : undefined;
  const firstBrief = parent ? messages.find(m => m.role === 'user')?.id : undefined;
  const ready = messages.length > 0 || !history.loading;
  // The clicked message, once its page is read; otherwise the newest message while you read near the end.
  useLayoutEffect(() => {
    const element = body.current; if (!element || !ready) return;
    const target = item.focus ? element.querySelector<HTMLElement>(`[data-message="${CSS.escape(item.focus)}"]`) : null;
    if (target) { element.scrollTop = target.offsetTop - element.offsetTop - 12; nearEnd.current = false; }
    else element.scrollTop = element.scrollHeight;
  }, [item.nonce, ready]);
  useEffect(() => { const element = body.current; if (element && nearEnd.current) element.scrollTop = element.scrollHeight; }, [messages.length]);
  const hiddenNode = usePrivateNode(), masked = Boolean(node && hiddenNode(node));
  const name = masked ? (fr ? 'Conversation privée' : 'Private conversation') : node ? nodeName(node) : fr ? 'Conversation' : 'Conversation';
  const detail = node && team && !masked ? statusDetail(node, team.nodes, fr) : null;
  const rows: ReactNode[] = [];
  let hidden: TranscriptMessage[] = [];
  const flush = (key: string) => {
    if (!hidden.length) return;
    const first = stamp(hidden[0].createdAt, now, fr), last = stamp(hidden.at(-1)!.createdAt, now, fr);
    const range = first && last && first !== last ? ` · ${first}–${last}` : first ? ` · ${first}` : '';
    rows.push(<div className="chat-private" key={key}><span>{hidden.length} {fr ? (hidden.length === 1 ? 'message privé' : 'messages privés') : (hidden.length === 1 ? 'private message' : 'private messages')}{range}</span>
      {privacy.observer ? null : <button type="button" onClick={privacy.toggle}>{fr ? 'Afficher' : 'Show'}</button>}</div>);
    hidden = [];
  };
  for (const message of messages) {
    if (!privacy.reveal && privateRow([message.text])) { hidden.push(message); continue; }
    flush(`private-${message.id}`);
    const focused = item.focus === message.id;
    const mine = message.role === 'user' && message.id !== firstBrief;
    const by = message.role === 'user' ? parent : node;
    const previous = messages[messages.indexOf(message) - 1];
    const continued = !mine && previous !== undefined && previous.role === message.role && !(previous.role === 'user' && previous.id !== firstBrief) && rows.length > 0;
    const author = mine ? null : {
      name: message.role === 'user' ? `${fr ? 'Consigne de' : 'Brief from'} ${parent ? nodeName(parent) : ''}` : name,
      face: by ? <AgentCharacter appearance={by.appearance} family={team?.family} state="ready" helper={!by.mainId} size={20} /> : undefined,
    };
    rows.push(<div key={message.id} data-message={message.id} className={`chat-msg${mine ? ' chat-msg--you' : ''}${focused ? ' is-focus' : ''}`}>
      <ThreadMessage mine={mine} author={author} at={message.createdAt} continued={continued}><Markdown text={message.text} /></ThreadMessage>
    </div>);
  }
  flush('private-end');
  const helper = Boolean(node && !node.mainId && node.parentId);
  const offer = drop.offer?.chatId === item.id && !isObserver() ? drop.offer.members.flatMap(id => team?.nodes.find(n => n.sessionId === id) ?? []) : [];
  const offerNames = offer.map(n => hiddenNode(n) ? (fr ? 'un agent privé' : 'a private agent') : nodeName(n));
  return <section className={`chat-panel${dropClass}`} aria-label={`${fr ? 'Chat avec' : 'Chat with'} ${name}`} data-chat={item.id}>
    <DropLayer dockId={dockKey(item)} room={false} />
    <PanelHead item={item} title={name} openLabel={fr ? 'Ouvrir en pleine page' : 'Open full page'} onOpen={() => node && navigate(nodePath(node))}
      face={node ? <AgentCharacter appearance={node.appearance} family={team?.family} state={node.presence.state} helper={!node.mainId} size={30} /> : null}
      status={node ? <span className={`team-status is-${node.presence.state}`}><i aria-hidden="true" /><span>{state[node.presence.state]}{detail ? ` · ${privateName(detail)}` : ''}</span></span> : null} />
    <div ref={body} className="chat-panel__body" role="log" aria-label={fr ? 'Messages' : 'Messages'} onScroll={event => { const el = event.currentTarget; nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      {history.hasMore && messages.length >= SHOWN ? <p className="chat-sys">{fr ? 'Les messages plus anciens sont sur la page complète.' : 'Older messages are on the full page.'}</p> : null}
      {masked ? <PrivateNote /> : rows}
      {masked ? null : !messages.length ? <p className="chat-sys" role="status">{history.loading ? (fr ? 'Lecture…' : 'Reading…') : history.error ? (fr ? 'Le fil n’a pas pu être lu.' : 'The thread could not be read.') : (fr ? 'Aucun message pour l’instant.' : 'No message yet.')}</p> : null}
      {!masked && node?.presence.state === 'working' && messages.length ? <ThreadNote>{fr ? 'Au travail. Ses étapes apparaissent ici.' : 'Working. Its steps appear here as they happen.'}</ThreadNote> : null}
    </div>
    {offer.length === 2 ? <div className="chat-offer" role="group" aria-label={fr ? 'Proposition de groupe' : 'Group offer'}>
      <span>{fr ? `Démarrer un groupe avec ${offerNames[0]} et ${offerNames[1]} ?` : `Start a group with ${offerNames[0]} and ${offerNames[1]}?`}</span>
      <button type="button" className="btn btn--primary" onClick={() => onGroup(offer)}>{fr ? 'Démarrer un groupe' : 'Start a group'}</button>
      <button type="button" className="icon-btn" aria-label={fr ? 'Pas maintenant' : 'Not now'} title={fr ? 'Pas maintenant' : 'Not now'} onClick={() => chatDrop.clearOffer()}><X size={16} aria-hidden="true" /></button>
    </div> : null}
    <div className="chat-panel__foot">{masked ? null : node ? <>
      {helper && !node.taskOnly ? <p className="chat-panel__note">{fr ? 'Écrire ici, c’est participer. Parent non averti.' : 'Writing here steps in. Parent not notified.'}</p> : null}
      <TeamComposer key={node.sessionId} node={node} compact intervention={helper} onAccepted={() => { nearEnd.current = true; history.refresh(); }} />
    </> : <p className="chat-sys" role="status">{fr ? 'Lecture de l’équipe…' : 'Reading the team…'}</p>}</div>
  </section>;
}

function useRoomHead(id: string | null) {
  const room = useResource(id ? `room-head:${id}` : null, (key, signal) => api.room(key.slice('room-head:'.length), signal, Number.MAX_SAFE_INTEGER));
  useVisibleInterval(room.refresh, 10_000, Boolean(id));
  return room.data;
}

/** A circle is a Room: the same thread as in Rooms, docked. */
function RoomPanel({ id }: { id: string }) {
  const team = useTeam()?.data, { fr } = useTeamWords(), room = useRoomHead(id);
  const item: DockItem = { kind: 'room', id };
  const members = room?.members ?? [];
  const faces = members.slice(0, 4).map(member => team?.nodes.find(n => n.sessionId === (member.mainSessionId ?? member.sessionId))).filter(Boolean) as TeamNode[];
  const busy = members.filter(m => m.turn === 'thinking').length, privacy = usePrivacy();
  // The group's own words, and each member's names, decide; until the head is read the group stays closed.
  const hidden = usePrivateNode();
  const masked = !privacy.reveal && (!room || privateRow([room.title, room.goal, ...members.map(m => m.name)]) || members.some(m => { const n = team?.nodes.find(x => x.sessionId === (m.mainSessionId ?? m.sessionId)); return n ? hidden(n) : false; }));
  const dropClass = useDropClass(dockKey(item));
  return <section className={`chat-panel chat-panel--room${dropClass}`} aria-label={`${fr ? 'Groupe' : 'Group'} ${room?.title ?? ''}`} data-room={id}>
    <DropLayer dockId={dockKey(item)} room />
    <PanelHead item={item} title={masked ? (room ? (fr ? 'Groupe privé' : 'Private group') : (fr ? 'Groupe' : 'Group')) : privateName(room?.title ?? (fr ? 'Groupe' : 'Group'))} openLabel={fr ? 'Ouvrir dans Groupes' : 'Open in Rooms'} onOpen={() => navigate(paths.rooms(id))}
      face={<span className="chat-panel__faces">{faces.map(node => <AgentCharacter key={node.sessionId} appearance={node.appearance} family={team?.family} state={node.presence.state} helper={!node.mainId} size={26} />)}</span>}
      status={<span className={`team-status is-${busy ? 'working' : 'ready'}`}><i aria-hidden="true" /><span>{fr ? 'Groupe' : 'Room'} · {members.length} {fr ? 'agents' : members.length === 1 ? 'agent' : 'agents'}{busy ? ` · ${busy} ${fr ? 'au travail' : 'working'}` : ''}</span></span>} />
    <div className="chat-panel__room">{masked ? <div className="chat-panel__body">{room ? <PrivateNote /> : <p className="chat-sys" role="status">{fr ? 'Lecture du groupe…' : 'Reading the group…'}</p>}</div> : <GroupConversation id={id} compact />}</div>
  </section>;
}

/** A private conversation stays closed in a docked chat: no name, no message, no composer. A click reveals, as everywhere. */
function PrivateNote() {
  const privacy = usePrivacy(), { fr } = useTeamWords();
  useEffect(() => { privacy.found(); }, [privacy.found]);
  return <div className="chat-private"><span>{fr ? 'Cette conversation est privée.' : 'This conversation is private.'}</span>{privacy.observer ? null : <button type="button" onClick={privacy.toggle}>{fr ? 'Afficher' : 'Show'}</button>}</div>;
}
