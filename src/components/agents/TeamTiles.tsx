import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import type { TeamNode } from '../../../shared/agents-team';
import { mainTileId, moveTile, type LayoutTile, type TileSize } from '../../../shared/agents-layout';
import { AgentCharacter } from './AgentCharacter';
import { AgentAppearance } from './AgentAppearance';
import { TeamComposer } from './TeamComposer';
import { buildManagerTelemetry } from '../../lib/missionControl';
import { MissionControlBar, MissionControlT3Section, useT3MissionOverview } from './MissionControlT3';
import { PinToggle } from './PinToggle';
import { PinnedRow } from './PinnedRow';
import { OtherAgents } from './OtherAgents';
import { TeamStatus, mapPath, nodeName, useNodeFields, useTeam, useTeamWords } from './TeamContext';
import { helpersOf, isActiveHelper, nextCheckIn, stamp, ticketLine } from './agentWords';
import { chatPath } from './chatPath';
import { chatDrop, chatTargetAt, dropOnChat } from './dropToChat';
import { useMainHistory } from '../RoleConversation';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from '../ChatControls';
import { Link, navigate, paths } from '../../router';
import { useAgentsLayout } from '../../lib/agentsLayout';
import { previewText, previewable } from '../../lib/messagePreview';
import { prepareTileMessages } from '../../lib/agentPreview';
import { Clock, Sparkles, TriangleAlert } from 'lucide-react';
import { useNow, useResource, useVisibleInterval } from '../../lib/hooks';
import { usePrivacy } from '../../lib/privacy';
import { privateRow } from '../../lib/todayPage';
import { privateName } from '../../lib/privateName';
import { isObserver } from '../../lib/uiTelemetry';
import { useWorkspace } from '../../state/workspace';
import { api } from '../../api';

const list = (names: string[], fr: boolean) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${fr ? 'et' : 'and'} ${names.at(-1)}`;
/** Hold the character this long, still, to lift its tile. A shorter press is a click: it opens the chat. */
export const HOLD_MS = 300;
const HOLD_SLOP = 8;

/** One sentence for the whole team, grouped by state: "Boardmanager is working with 4 helpers. Coach and Tutor are ready." */
export function teamSentence(mains: readonly TeamNode[], nodes: readonly TeamNode[], fr: boolean): string {
  const parts: string[] = [];
  for (const node of mains.filter(n => n.presence.state === 'working')) {
    const helpers = helpersOf(nodes, node.sessionId).filter(isActiveHelper).length;
    parts.push(fr ? `${nodeName(node)} travaille${helpers ? ` avec ${helpers} aide${helpers === 1 ? '' : 's'}` : ''}.` : `${nodeName(node)} is working${helpers ? ` with ${helpers} helper${helpers === 1 ? '' : 's'}` : ''}.`);
  }
  const by = (state: TeamNode['presence']['state']) => mains.filter(n => n.presence.state === state).map(nodeName);
  const say = (names: string[], en1: string, enN: string, fr1: string, frN: string) => { if (names.length) parts.push(`${list(names, fr)} ${fr ? (names.length === 1 ? fr1 : frN) : (names.length === 1 ? en1 : enN)}.`); };
  say(by('waiting'), 'waits for you', 'wait for you', 'attend votre réponse', 'attendent votre réponse');
  say(by('ready'), 'is ready', 'are ready', 'est prêt', 'sont prêts');
  say(by('elsewhere'), 'is open elsewhere', 'are open elsewhere', 'est ouvert ailleurs', 'sont ouverts ailleurs');
  say(by('failed'), 'needs checking', 'need checking', 'doit être vérifié', 'doivent être vérifiés');
  say(by('off'), 'is off', 'are off', 'est éteint', 'sont éteints');
  return parts.join(' ');
}

/** A plain count of private rows. A click reveals them, as everywhere on the Board; an observer only reads the count. */
function PrivateCount({ count, label }: { count: number; label?: string }) {
  const privacy = usePrivacy(), { fr } = useTeamWords();
  useEffect(() => { if (count) privacy.found(); }, [count, privacy.found]);
  if (!count) return null;
  const text = label ?? `${count} ${fr ? (count === 1 ? 'privé' : 'privés') : 'private'}`;
  return privacy.observer ? <span className="tile-quiet">{text}</span> : <button type="button" className="tile-quiet tile-quiet--button" onClick={privacy.toggle}>{text}</button>;
}

/** A helper row: opens its full chat; the pin keeps it at the top of the page. */
function HelperLine({ node, meta, level = 1 }: { node: TeamNode; meta: string; level?: number }) {
  const team = useTeam()?.data, { index } = useWorkspace();
  const indent = Math.min(Math.max(0, level - 1), 3);
  return <div className={`tile-row${indent > 0 ? ' tile-row--nested' : ''}`} style={indent > 0 ? { paddingLeft: `${indent * 16}px` } : undefined}>
    <Link className="tile-line" to={chatPath(node)}>
      <AgentCharacter appearance={node.appearance} family={team?.family} state={node.presence.state} helper={!node.mainId} size={30} />
      <span className="tile-line__col"><span className="tile-line__name">{nodeName(node)}</span><span className="tile-line__meta">{privateName(meta)}</span></span>
    </Link>
    <PinToggle session={index.sessions.get(node.sessionId) ?? null} name={nodeName(node)} />
  </div>;
}

function RecentMessages({ node }: { node: TeamNode }) {
  const team = useTeam()?.data, { fr } = useTeamWords(), privacy = usePrivacy(), now = useNow();
  const entry = team?.directory.entries.find(e => e.id === node.mainId);
  const history = useMainHistory(node.sessionId, entry?.backing.kind === 'role' ? entry.backing.role : null);
  useVisibleInterval(history.refresh, 5000);
  // Command wrappers and reminders are not words: a message with nothing else is skipped.
  const rawRecent = previewable(history.messages.filter(m => !m.activity && m.role !== 'system')).slice(-8).reverse();
  const hidden = rawRecent.slice(0, 3).filter(m => !privacy.reveal && privateRow([m.text]));
  const visibleRaw = rawRecent.filter(m => privacy.reveal || !privateRow([m.text])).map(m => ({
    id: m.id,
    role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
    text: previewText(m.text) ?? '',
    createdAt: m.createdAt,
  }));
  const messages = prepareTileMessages(visibleRaw, fr, 3);
  return <>
    <p className="tile-section">{fr ? 'Messages récents' : 'Recent messages'}</p>
    <div className="tile-feed">
      {messages.map(message => <Link key={message.id} className={`tile-line tile-line--message tile-line--${message.kind}`} to={chatPath(node, message.id)} data-message-link={message.id}>
        <span className="tile-line__time">{stamp(message.createdAt, now, fr)}</span>
        <span className="tile-line__body">
          {message.kind === 'compact' && <Sparkles size={14} className="tile-line__glyph" aria-hidden="true" />}
          {message.kind === 'alert' && <TriangleAlert size={14} className="tile-line__glyph" aria-hidden="true" />}
          <span className="tile-line__text">
            {message.role === 'user' && message.kind === 'message' ? <span className="tile-line__speaker">{fr ? 'Vous' : 'You'}</span> : null}
            {message.text}
          </span>
          {message.repeat > 1 ? <span className="tile-line__repeat" aria-label={`${message.repeat}×`}>×{message.repeat}</span> : null}
        </span>
      </Link>)}
      {hidden.length ? <Link className="tile-line tile-line--message" to={chatPath(node, hidden[0].id)}>
        <span className="tile-line__time">{stamp(hidden[0].createdAt, now, fr)}</span>
        <span className="tile-line__text tile-line__text--quiet">{hidden.length} {fr ? (hidden.length === 1 ? 'message privé' : 'messages privés') : (hidden.length === 1 ? 'private message' : 'private messages')}</span>
      </Link> : null}
      {!messages.length && !hidden.length ? <p className="tile-quiet">{history.loading ? (fr ? 'Lecture…' : 'Reading…') : (fr ? 'Aucun message pour l’instant.' : 'No message yet.')}</p> : null}
    </div>
  </>;
}

function TileMenu({ size, name, node, onSize, onFirst }: { size: TileSize; name: string; node: TeamNode; onSize: (size: TileSize) => void; onFirst: () => void }) {
  const { fr } = useTeamWords(), [anchor, setAnchor] = useState<Anchor | null>(null), [look, setLook] = useState(false), trigger = useRef<HTMLButtonElement>(null);
  // Every tile starts as one cell. "Whole column" spans two rows and the others flow around it.
  const sizes: [TileSize, string][] = [['normal', fr ? 'Une colonne' : 'One column'], ['tall', fr ? 'Colonne entière' : 'Whole column'], ['wide', fr ? 'Deux colonnes' : 'Two columns wide']];
  const entries: MenuEntry[] = [{ kind: 'heading', key: 'size', label: fr ? 'Taille' : 'Tile size' },
    ...sizes.map(([value, label]): MenuEntry => ({ kind: 'radio', key: value, label, checked: size === value, onSelect: () => onSize(value) })),
    { kind: 'separator', key: 'sep' },
    { kind: 'item', key: 'first', label: fr ? 'Mettre en premier' : 'Move to first place', onSelect: onFirst },
    { kind: 'item', key: 'look', label: fr ? 'Nom et apparence' : 'Name and appearance', disabled: isObserver(), onSelect: () => setLook(true) }];
  return <>
    <button ref={trigger} type="button" className="icon-btn" aria-haspopup="menu" aria-expanded={Boolean(anchor)} aria-label={`${fr ? 'Taille et place' : 'Tile size and position'} · ${name}`} disabled={isObserver()} onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}><Ellipsis size={16} aria-hidden="true" /></button>
    {anchor ? <ActionMenu anchor={anchor} align="end" label={fr ? 'Taille et place' : 'Tile size and position'} entries={entries} onClose={focus => { setAnchor(null); if (focus) trigger.current?.focus(); }} /> : null}
    {look ? <AgentAppearance node={node} onClose={() => setLook(false)} /> : null}
  </>;
}

function MainTile({ node, routines, character, menu }: { node: TeamNode; routines: ReturnType<typeof useRoutines>; character: ReactNode; menu: ReactNode }) {
  const team = useTeam()?.data!, { fr } = useTeamWords(), fields = useNodeFields(), privacy = usePrivacy(), now = useNow();
  const telemetry = buildManagerTelemetry(node, team.nodes, now, fr);
  const activeItems = telemetry.helpers.filter(item => item.branchActive);
  const shownActive = activeItems.filter(item => privacy.reveal || !privateRow(fields(item.node)));
  const earlierItems = telemetry.helpers.filter(item => !item.branchActive);
  const shownEarlier = earlierItems.filter(item => privacy.reveal || !privateRow(fields(item.node)));
  const entry = team.directory.entries.find(e => e.id === node.mainId);
  const next = nextCheckIn(entry, routines, now, fr);
  const name = nodeName(node);
  const workVisible = telemetry.workTitle && (privacy.reveal || !privateRow([telemetry.workTitle, telemetry.projectLabel]));
  const projectVisible = telemetry.projectLabel && (privacy.reveal || !privateRow([telemetry.projectLabel]));
  return <>
    <div className="tile__head">{character}
      <div className="tile__who">
        <h2><Link to={chatPath(node)} className="tile__name">{name}</Link></h2>
        <div className="tile__telemetry">
          <TeamStatus presence={node.presence} />
          {node.presence.state === 'working' && (
            <span className={`tile__clock${telemetry.stale ? ' is-stale' : ''}`}>
              {telemetry.elapsed ?? (fr ? 'Non mesuré' : 'Not measured')}
              {telemetry.stale ? (fr ? ' · signal ancien' : ' · stale') : ''}
            </span>
          )}
        </div>
      </div>
      <div className="tile__tools"><PinToggle mainId={node.mainId} name={name} />{menu}</div>
    </div>
    {(workVisible || projectVisible) && (
      <div className="tile__mission">
        {projectVisible && <span className="tile__project">{telemetry.projectLabel}</span>}
        {workVisible && <span className="tile__work">{telemetry.ticketNumber ? `#${telemetry.ticketNumber} · ` : ''}{telemetry.workTitle}</span>}
      </div>
    )}
    {next ? <p className="tile__next"><Clock size={14} aria-hidden="true" /><span>{next.text}</span></p> : null}
    {node.familyCardIds.length ? <Link className="team-cards" to={paths.inbox(null, `?cards=${encodeURIComponent(node.familyCardIds.join(','))}`)}>{node.familyCardIds.length} {fr ? (node.familyCardIds.length === 1 ? 'carte pour vous' : 'cartes pour vous') : (node.familyCardIds.length === 1 ? 'card for you' : 'cards for you')}</Link> : null}
    <RecentMessages node={node} />
    {activeItems.length ? (
      <details className="tile-helpers" open>
        <summary className="tile-section tile-helpers__summary">
          {fr ? 'Sous-agents actifs' : 'Active sub-agents'} · {activeItems.length}
        </summary>
        {shownActive.map(item => <HelperLine key={item.node.sessionId} node={item.node} level={item.level} meta={ticketLine(item.node, fr)} />)}
        <PrivateCount count={activeItems.length - shownActive.length} />
      </details>
    ) : null}
    {earlierItems.length ? (
      <details className="tile-helpers tile-helpers--earlier">
        <summary className="tile-quiet tile-helpers__summary">
          {earlierItems.length} {fr ? (earlierItems.length === 1 ? 'sous-agent précédent' : 'sous-agents précédents') : (earlierItems.length === 1 ? 'earlier sub-agent' : 'earlier sub-agents')} · <Link to={mapPath(node.sessionId)}>{fr ? 'voir sur la carte' : 'see on Map'}</Link>
        </summary>
        {shownEarlier.map(item => <HelperLine key={item.node.sessionId} node={item.node} level={item.level} meta={ticketLine(item.node, fr)} />)}
        <PrivateCount count={earlierItems.length - shownEarlier.length} />
      </details>
    ) : null}
    {/* A send opens the full chat (TeamComposer's default). */}
    <div className="tile__compose"><TeamComposer key={`tile:${node.sessionId}`} node={node} compact /></div>
  </>;
}

function useRoutines() {
  const jobs = useResource('team-jobs', (_key, signal) => api.workflows(signal));
  useVisibleInterval(jobs.refresh, 30_000);
  return jobs.data?.routines;
}

type Drag = { id: string; pointer: number; dx: number; dy: number; x: number; y: number; w: number; h: number; before: string | null; moved: boolean };

/**
 * The Agents home: pinned agents and conversations, one tile per main agent, then the other agents.
 * A click on an agent opens its full chat. Hold its character still for a moment to lift the tile and move it;
 * the order is saved for this Board.
 */
export function TeamTiles({ header, other }: { header: ReactNode; other: ReactNode }) {
  const resource = useTeam(), team = resource?.data, fields = useNodeFields(), privacy = usePrivacy(), { fr } = useTeamWords();
  const routines = useRoutines();
  const t3Overview = useT3MissionOverview();
  const mains = team ? team.directory.entries.flatMap(entry => team.nodes.find(n => n.mainId === entry.id) ?? []) : [];
  const visibleMains = mains.filter(n => privacy.reveal || !privateRow(fields(n)));
  const present = visibleMains.map(n => mainTileId(n.mainId!));
  const layout = useAgentsLayout(present);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null), grid = useRef<HTMLDivElement>(null), press = useRef<(() => void) | null>(null), lifted = useRef(false);
  const tiles = layout.tiles;
  const nameOf = (id: string) => { const node = visibleMains.find(n => mainTileId(n.mainId!) === id); return node ? nodeName(node) : ''; };
  const update = (next: Drag | null) => { dragRef.current = next; setDrag(next); };

  // While a tile is lifted, the page does not scroll under a finger.
  useEffect(() => {
    if (!drag) return;
    const stop = (event: TouchEvent) => { if (event.cancelable) event.preventDefault(); };
    document.addEventListener('touchmove', stop, { passive: false });
    return () => document.removeEventListener('touchmove', stop);
  }, [Boolean(drag)]);
  useEffect(() => () => press.current?.(), []);

  function lift(id: string, element: HTMLElement, event: { clientX: number; clientY: number; pointerId: number }) {
    const tile = element.closest<HTMLElement>('[data-tile]'); if (!tile) return;
    const rect = tile.getBoundingClientRect();
    try { element.setPointerCapture(event.pointerId); } catch { /* A finished pointer: the window handlers still end the drag. */ }
    update({ id, pointer: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top, x: event.clientX, y: event.clientY, w: rect.width, h: rect.height, before: tiles[tiles.findIndex(t => t.id === id) + 1]?.id ?? null, moved: false });
  }
  function target(x: number, y: number, current: Drag): string | null {
    const from = tiles.findIndex(t => t.id === current.id);
    for (const element of grid.current?.querySelectorAll<HTMLElement>('[data-tile]:not(.is-lifted)') ?? []) {
      const r = element.getBoundingClientRect();
      if (element.dataset.tile === current.id || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      const to = tiles.findIndex(t => t.id === element.dataset.tile);
      const rest = tiles.filter(t => t.id !== current.id);
      if (to < from) return tiles[to].id;
      const after = rest.findIndex(t => t.id === tiles[to].id) + 1;
      return rest[after]?.id ?? null;
    }
    return current.before;
  }
  useEffect(() => {
    if (!drag) return;
    const move = (event: PointerEvent) => { const current = dragRef.current; if (!current || event.pointerId !== current.pointer) return;
      // Over a docked chat, the tile is a character to drop there (#220), not a place in the grid.
      const chat = chatTargetAt(event.clientX, event.clientY); chatDrop.hover(chat);
      update({ ...current, x: event.clientX, y: event.clientY, moved: true, before: chat ? current.before : target(event.clientX, event.clientY, current) }); };
    const end = (event: PointerEvent) => { const current = dragRef.current; if (!current || event.pointerId !== current.pointer) return;
      update(null); chatDrop.hover(null);
      // The click that follows this release is not an "open": forget the lift only after it.
      window.setTimeout(() => { lifted.current = false; }, 0);
      const chat = event.type === 'pointerup' && current.moved ? chatTargetAt(event.clientX, event.clientY) : null;
      const dropped = chat ? visibleMains.find(n => mainTileId(n.mainId!) === current.id) : null;
      if (chat && dropped) { void dropOnChat(dropped, chat, nameOf(current.id), fr); return; }
      if (event.type === 'pointerup' && current.moved) { const next = moveTile(tiles, current.id, current.before); if (next.some((t, i) => t.id !== tiles[i].id)) void layout.save(next); } };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') update(null); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); window.removeEventListener('keydown', key); };
  }, [Boolean(drag), tiles]);

  // Press and hold the character (mouse or finger): after HOLD_MS without moving, the tile lifts. Moving earlier, or
  // letting go, is no drag: a short press is a click, and the click opens the chat.
  const hold = (id: string) => (event: ReactPointerEvent<HTMLElement>) => {
    if ((event.pointerType === 'mouse' && event.button !== 0) || isObserver()) return;
    press.current?.(); lifted.current = false;
    const start = { clientX: event.clientX, clientY: event.clientY, pointerId: event.pointerId }, element = event.currentTarget;
    const cancel = (next: PointerEvent) => { if (next.pointerId !== start.pointerId) return; if (next.type !== 'pointermove' || Math.hypot(next.clientX - start.clientX, next.clientY - start.clientY) > HOLD_SLOP) clear(); };
    const timer = window.setTimeout(() => { clear(); lifted.current = true; navigator.vibrate?.(10); lift(id, element, start); }, HOLD_MS);
    const clear = () => { window.clearTimeout(timer); press.current = null; window.removeEventListener('pointermove', cancel); window.removeEventListener('pointerup', cancel); window.removeEventListener('pointercancel', cancel); };
    window.addEventListener('pointermove', cancel); window.addEventListener('pointerup', cancel); window.addEventListener('pointercancel', cancel);
    press.current = clear;
  };
  const setTiles = (next: LayoutTile[]) => void layout.save(next);
  const nudge = (id: string, delta: -1 | 1) => { const at = tiles.findIndex(t => t.id === id), to = at + delta; if (to < 0 || to >= tiles.length) return;
    setTiles(moveTile(tiles, id, delta < 0 ? tiles[to].id : tiles[to + 1]?.id ?? null)); window.setTimeout(() => document.querySelector<HTMLElement>(`[data-grip="${CSS.escape(id)}"]`)?.focus()); };
  const keys = (id: string) => (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!(event.altKey || event.shiftKey) || isObserver()) return;
    if (['ArrowLeft', 'ArrowUp'].includes(event.key)) { event.preventDefault(); nudge(id, -1); }
    if (['ArrowRight', 'ArrowDown'].includes(event.key)) { event.preventDefault(); nudge(id, 1); }
  };

  if (!team) return <div className="team-home">{header}<p role="status">{resource?.error ? (fr ? 'L’équipe n’a pas pu être chargée.' : 'The team could not be loaded.') : (fr ? 'Lecture de l’équipe…' : 'Reading the team…')}</p><button className="btn btn--secondary" onClick={resource?.reload}>{fr ? 'Réessayer' : 'Try again'}</button></div>;
  const order = drag ? moveTile(tiles, drag.id, drag.before) : tiles;
  const dragged = drag ? tiles.find(t => t.id === drag.id) : null;
  const beforeName = drag?.before ? nameOf(drag.before) : null;
  return <div className="team-home team-tiles-page">{header}
    <div className="team-lead"><p>{teamSentence(visibleMains, team.nodes, fr)}</p>
      {!layout.isDefault ? <button type="button" className="tile-link team-lead__reset" disabled={isObserver()} onClick={() => void layout.reset()}>{fr ? 'Réinitialiser la disposition' : 'Reset layout'}</button> : null}</div>
    {layout.error ? <p className="team-secondary" role="status">{layout.error === 'changed' ? (fr ? 'La disposition a changé ailleurs. Voici la dernière version.' : 'The layout changed elsewhere. This is the latest one.') : (fr ? 'Disposition non enregistrée.' : 'Layout not saved.')}</p> : null}
    <MissionControlBar mains={visibleMains} allNodes={team.nodes} overview={t3Overview.data ?? null} onCreated={() => void t3Overview.refresh()} />
    <PinnedRow />
    {!mains.length ? <p className="team-secondary">{fr ? 'Ajoutez un agent permanent depuis le menu Nouveau.' : 'Add an always-on agent from New.'}</p> : null}
    {mains.length > visibleMains.length ? <PrivateCount count={mains.length - visibleMains.length} label={`${mains.length - visibleMains.length} ${fr ? 'agent privé' : 'private agent'}${mains.length - visibleMains.length === 1 ? '' : 's'}`} /> : null}
    <div ref={grid} className={`team-tiles${drag ? ' is-arranging' : ''}`}>
      {tiles.map(tile => {
        const node = visibleMains.find(n => mainTileId(n.mainId!) === tile.id);
        if (!node) return null;
        const up = drag?.id === tile.id && drag.moved, name = nameOf(tile.id);
        const character = <button type="button" className="tile__character" data-grip={tile.id} aria-label={`${fr ? 'Ouvrir le chat avec' : 'Open chat with'} ${name}`}
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight" title={isObserver() ? undefined : (fr ? 'Cliquer pour ouvrir · maintenir pour déplacer · Alt+flèches' : 'Click to open · hold to move · Alt+arrows')}
          onPointerDown={hold(tile.id)} onContextMenu={event => event.preventDefault()} onKeyDown={keys(tile.id)}
          onClick={event => { if (lifted.current) { event.preventDefault(); lifted.current = false; return; } navigate(chatPath(node)); }}>
          <AgentCharacter appearance={node.appearance} family={team.family} state={node.presence.state} size={56} />
        </button>;
        const menu = <TileMenu size={tile.size} name={name} node={node} onSize={size => setTiles(tiles.map(t => t.id === tile.id ? { ...t, size } : t))} onFirst={() => setTiles(moveTile(tiles, tile.id, tiles[0].id))} />;
        const style: CSSProperties = { order: order.findIndex(t => t.id === tile.id) * 2, ...(up ? { position: 'fixed', left: drag.x - drag.dx, top: drag.y - drag.dy, width: drag.w, height: drag.h } : {}) };
        return <section key={tile.id} data-tile={tile.id} data-agent-state={node.presence.state} className={`team-tile is-${tile.size}${up ? ' is-lifted' : ''}${drag?.id === tile.id ? ' is-held' : ''}`} style={style} aria-label={name}>
          <MainTile node={node} routines={routines} character={character} menu={menu} />
        </section>;
      })}
      {drag?.moved && dragged ? <div className={`team-tile-placeholder is-${dragged.size}`} style={{ order: order.findIndex(t => t.id === drag.id) * 2, minHeight: drag.h }} aria-hidden="true" /> : null}
      {drag?.moved ? <p className="team-drag-note" role="status" style={{ left: drag.x - drag.dx + 14, top: drag.y - drag.dy - 34 }}>{fr ? `Déplacement de ${nameOf(drag.id)} · ${beforeName ? `avant ${beforeName}` : 'à la fin'}` : `Moving ${nameOf(drag.id)} · drop to place it ${beforeName ? `before ${beforeName}` : 'at the end'}`}</p> : null}
    </div>
    <MissionControlT3Section overview={t3Overview.data ?? null} onRefresh={() => void t3Overview.refresh()} />
    <OtherAgents other={other} routines={routines} />
  </div>;
}
