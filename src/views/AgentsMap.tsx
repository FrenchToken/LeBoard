import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, LassoSelect, Minus, PanelLeft, Plus, RotateCcw, Users } from 'lucide-react';
import type { TeamNode } from '../../shared/agents-team';
import { AgentCharacter } from '../components/agents/AgentCharacter';
import { TeamStatus, nodeName, useNodeFields, useTeam, useTeamWords } from '../components/agents/TeamContext';
import { helpersOf, isActiveHelper, nextCheckIn } from '../components/agents/agentWords';
import { layoutMap, layoutGroups, placeMap, shiftMap, membersInside, mapEdges, groupEdges, fitView, zoomAround, levelOf, withinDepth, insidePolygon, NODE_W, MAIN_H, type Depth, type MapWorld } from '../components/agents/mapLayout';
import { mapMainKey, mapRegionKey, mapRoomKey, savedPoint, withMoved, type MapPoint } from '../../shared/agents-layout';
import { useMapPositions } from '../lib/mapPositions';
import { useUi } from '../state/ui';
import { chatDrop, chatTargetAt, dropOnChat, hasDockedChat, useChatDrop } from '../components/agents/dropToChat';
import { ReplayPanel } from '../components/agents/ReplayPanel';
import { CircleSheet } from '../components/agents/CircleSheet';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from '../components/ChatControls';
import { Dialog } from '../components/Dialog';
import { useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { privateName } from '../lib/privateName';
import { chatDock } from '../lib/chatDock';
import { useViewportWidth } from '../lib/dockLayout';
import { isObserver } from '../lib/uiTelemetry';
import { api } from '../api';
import { Link, paths } from '../router';
import '../styles/agents-map.css';

type Window = 'today' | '2h' | '7d';
type Show = 'main' | 'helpers' | 'all';
function bounds(window: Window) {
  const end = new Date(), start = new Date(end);
  if (window === 'today') start.setHours(0, 0, 0, 0);
  else start.setTime(end.getTime() - (window === '2h' ? 2 * 3600_000 : 7 * 86400_000));
  return { from: start.toISOString(), to: end.toISOString() };
}
const PHONE = 700, LONG_PRESS = 450;
type View = { s: number; tx: number; ty: number };
type Point = { x: number; y: number };
type Gesture =
  | { kind: 'pan'; x: number; y: number; tx: number; ty: number }
  | { kind: 'lasso'; x: number; y: number; ex: number; ey: number }
  | { kind: 'free'; points: Point[] }
  | { kind: 'carry'; id: string }
  | { kind: 'room'; id: string; x: number; y: number }
  | { kind: 'region'; key: string; x: number; y: number }
  | { kind: 'node'; id: string; x: number; y: number; shift: boolean; touch: boolean; held: boolean; character: boolean }
  | { kind: 'place'; nodes: string[]; regions: string[]; rooms: string[]; x: number; y: number; s: number }
  | { kind: 'pinch'; d: number; view: View }
  | { kind: 'wait'; x: number; y: number };

/** Small picker: a button with its current value, a menu of choices. */
function Picker({ label, value, entries, menuLabel }: { label: string; value: string; entries: MenuEntry[]; menuLabel: string }) {
  const [anchor, setAnchor] = useState<Anchor | null>(null), trigger = useRef<HTMLButtonElement>(null);
  return <><button ref={trigger} type="button" className="map-pick" aria-label={`${menuLabel}: ${value}`} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}>{label ? <span>{label}</span> : null}<b>{value}</b><ChevronDown size={14} aria-hidden="true" /></button>
    {anchor ? <ActionMenu anchor={anchor} align="start" label={menuLabel} entries={entries} onClose={focus => { setAnchor(null); if (focus) trigger.current?.focus(); }} /> : null}</>;
}

/**
 * The Map (#220): every agent on one canvas. Drag pans, the wheel and a pinch zoom, Fit shows all.
 * Filters choose which agents; "Cluster by ticket" puts agents on one ticket inside one labelled region.
 * A click opens the agent's docked chat. The Group tool (or shift-click, shift-drag, a long-press) selects agents for a group (a Room):
 * a click checks an agent, a free lasso drawn around agents checks them all. Open groups show as nodes linked to their members.
 * With a chat docked, dragging an agent's character onto a group chat adds it; onto a one-agent chat offers a group of both.
 * Dragging any node (a region by its label) places it; the places are saved per Board for every filter, and Reset positions undoes them.
 * On a phone, a long-press lifts a node: drag it to move it, or let go to select it.
 */
export function AgentsMap({ selectedId, newControl }: { selectedId: string | null; newControl?: ReactNode }) {
  const team = useTeam()?.data, { fr, state } = useTeamWords(), privacy = usePrivacy(), fields = useNodeFields(), now = useNow();
  const width = useViewportWidth(), phone = width <= PHONE, wide = width > 860;
  const [range, setRange] = useState<Window>('today'), [show, setShow] = useState<Show>('helpers'), [cluster, setCluster] = useState(true);
  const [project, setProject] = useState<string | null>(null), [ticket, setTicket] = useState<string | null>(null);
  const [sidebar, setSidebar] = useState(false), [replayOpen, setReplayOpen] = useState(false), [sheet, setSheet] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set()), [highlighted, setHighlighted] = useState(selectedId);
  const [view, setView] = useState<View>({ s: 0.8, tx: 20, ty: 10 }), [lasso, setLasso] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [panning, setPanning] = useState(false), [tool, setTool] = useState<'move' | 'group'>('move'), [depth, setDepth] = useState<Depth>(3);
  const [path, setPath] = useState<Point[] | null>(null), [carry, setCarry] = useState<{ id: string; x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<{ nodes: Set<string>; regions: Set<string>; rooms: Set<string>; dx: number; dy: number } | null>(null), [lifted, setLifted] = useState<string | null>(null);
  const observer = isObserver(), places = useMapPositions(), { notify } = useUi();
  const rooms = useResource('agent-rooms', (_key, signal) => api.rooms(signal));
  useVisibleInterval(rooms.refresh, 10_000);
  // An agent dropped on a group chat joined it: draw its outline and line at once.
  const dropNote = useChatDrop().note;
  useEffect(() => { if (dropNote?.key.startsWith('room:') && !dropNote.error) rooms.refresh(); }, [dropNote]);
  const replay = useResource(`replay:${range}`, () => { const b = bounds(range); return api.agentsReplay(b.from, b.to); });
  useVisibleInterval(replay.refresh, 15_000);
  const jobs = useResource('team-jobs', (_key, signal) => api.workflows(signal));
  const canvas = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), gesture = useRef<Gesture | null>(null), pointers = useRef(new Map<number, { x: number; y: number }>());
  const timer = useRef<number | null>(null), fitted = useRef(''), viewRef = useRef(view);
  viewRef.current = view;

  /* ── Which agents: main agents, their helpers active in the window, and the others ── */
  const visible = (n: TeamNode) => privacy.reveal || !privateRow(fields(n));
  const mains = useMemo(() => team ? team.directory.entries.flatMap(e => team.nodes.find(n => n.mainId === e.id) ?? []) : [], [team]);
  const recorded = useMemo(() => new Set([...replay.data?.spans.map(s => s.sessionId) ?? [], ...replay.data?.events.map(e => e.sessionId) ?? []]), [replay.data]);
  // In the window: live now, an active assignment, a turn the Board recorded, or native activity since the window start.
  const from = useMemo(() => Date.parse(bounds(range).from), [range, replay.data]);
  const inWindow = (n: TeamNode) => n.presence.state === 'working' || n.presence.state === 'waiting' || Boolean(n.assignmentActive) || recorded.has(n.sessionId)
    || Boolean(n.lastActivityAt && Date.parse(n.lastActivityAt) >= from);
  const mainIds = new Set(mains.map(m => m.sessionId));
  const byId = new Map((team?.nodes ?? []).map(n => [n.sessionId, n]));
  // Every main agent's helpers (helpers), plus the conversations without a main agent and their own helpers (all). Depth cuts the levels.
  const pool = (team?.nodes ?? []).filter(n => !n.mainId && !n.background && inWindow(n) && (show === 'all' || (show === 'helpers' && n.ownerId !== null && mainIds.has(n.ownerId)))
    && withinDepth(levelOf(n, byId), depth));
  const privateCount = pool.filter(n => !visible(n)).length + mains.filter(n => !visible(n)).length;
  const projects = [...new Set(pool.filter(visible).map(n => n.project).filter((p): p is string => Boolean(p)))].sort();
  const privateProjects = new Set(pool.filter(n => !visible(n)).map(n => n.project).filter(Boolean)).size;
  const tickets = [...new Map(pool.filter(visible).flatMap(n => n.ticket ? [[n.ticket.id, n.ticket] as const] : [])).values()].sort((a, b) => (b.number ?? 0) - (a.number ?? 0));
  const others = show === 'main' ? [] : pool.filter(n => visible(n) && (!project || n.project === project) && (!ticket || n.ticket?.id === ticket));
  const shownMains = mains.filter(m => visible(m) && ((!project && !ticket) || others.some(o => o.ownerId === m.sessionId) || (!ticket && m.project === project)));
  const layoutKey = `${shownMains.map(n => n.sessionId).join()}|${others.map(n => `${n.sessionId}:${n.ticket?.id}`).join()}|${cluster}|${show}`;
  const auto: MapWorld = useMemo(() => layoutMap(shownMains, others, cluster && show !== 'main'), [layoutKey]);
  /* ── The owner's places: a main agent by its directory entry, a conversation also by its earlier sessions ── */
  const placeKey = (id: string) => { const n = byId.get(id); return n?.mainId ? mapMainKey(n.mainId) : id; };
  const aliases = (id: string) => byId.get(id)?.earlierSessionIds ?? [];
  const nodePlace = (id: string) => savedPoint(places.positions, placeKey(id), aliases(id));
  const base: MapWorld = useMemo(() => placeMap(auto, { node: nodePlace, region: key => places.positions[mapRegionKey(key)] ?? null }), [auto, places.positions, team]);
  /* ── Open groups (Rooms) with a member on the map: a node each, a line to each member ── */
  const fold = new Map((team?.nodes ?? []).flatMap(n => (n.earlierSessionIds ?? []).map(id => [id, n.sessionId] as const)));
  const openRooms = (rooms.data?.rooms ?? []).filter(r => r.status === 'open').slice(-8)
    .map(r => ({ id: r.id, room: r, memberIds: r.members.map(m => { const id = m.mainSessionId ?? m.sessionId; return fold.get(id) ?? id; }) }));
  const roomsKey = openRooms.map(r => `${r.id}:${r.memberIds.join('+')}`).join();
  const groups = useMemo(() => layoutGroups(base, openRooms, id => places.positions[mapRoomKey(id)] ?? null), [base, roomsKey, places.positions]);
  const world: MapWorld = useMemo(() => ({ ...base, x0: groups.x0, y0: groups.y0, width: groups.width, height: groups.height }), [base, groups]);
  // A drag shows live: the moved boxes and every line to them, before the place is saved.
  const live = drag ? shiftMap(world, drag) : world;
  const liveGroups = drag ? groups.groups.map(g => drag.rooms.has(g.id) ? { ...g, x: g.x + drag.dx, y: g.y + drag.dy } : g) : groups.groups;
  const liveEdges = drag ? mapEdges(live) : world.edges, liveGroupEdges = drag ? groupEdges(live.nodes, liveGroups) : groups.edges;
  const placedCount = Object.keys(places.positions).length;
  const grouped = new Set(groups.groups.flatMap(g => g.members));
  const roomMasked = (room: (typeof openRooms)[number]['room']) => !privacy.reveal && (privateRow([room.title, room.goal, ...room.members.map(m => m.name)])
    || room.members.some(m => { const n = byId.get(fold.get(m.mainSessionId ?? m.sessionId) ?? m.mainSessionId ?? m.sessionId); return n ? !visible(n) : false; }));
  const selectedNodes = [...selected].flatMap(id => byId.get(id) ?? []);
  const projectCount = (p: string | null) => pool.filter(n => visible(n) && (!p || n.project === p)).length;

  /* ── Camera ── */
  const size = () => ({ w: canvas.current?.clientWidth ?? 800, h: canvas.current?.clientHeight ?? 600 });
  const floor = phone ? 0.55 : 0.25;
  const fit = () => { const { w, h } = size(); setView(fitView(world, w, h, floor)); };
  const zoomBy = (factor: number) => { const { w, h } = size(); setView(v => zoomAround(v, factor, w / 2, h / 2)); };
  // Fit once per filter set; the first time, centre on the agent the address names.
  const filterKey = `${show}|${project}|${ticket}|${cluster}|${range}|${depth}`;
  const ready = Boolean(team && replay.data && places.loaded);
  useLayoutEffect(() => {
    if (!ready || fitted.current === filterKey) return;
    const first = !fitted.current; fitted.current = filterKey;
    const target = first && selectedId ? world.nodes.find(n => n.id === selectedId) : null, { w, h } = size();
    if (target) setView({ s: 1, tx: w / 2 - (target.x + target.w / 2), ty: h / 3 - target.y });
    else setView(fitView(world, w, h, floor));
  }, [filterKey, ready, world]);
  useEffect(() => { setHighlighted(selectedId); }, [selectedId]);
  // On a phone or a narrow window the map takes the screen under the Board's top bar.
  const [top, setTop] = useState(0);
  useLayoutEffect(() => { if (!wide && frame.current) setTop(frame.current.getBoundingClientRect().top); }, [wide]);
  useEffect(() => {
    const element = canvas.current; if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) > Math.abs(event.deltaX)) setView(v => zoomAround(v, Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015)), event.clientX - rect.left, event.clientY - rect.top));
      else setView(v => ({ ...v, tx: v.tx - event.deltaX }));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [ready]);

  // Escape drops a carried character, then leaves the Group tool.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (gesture.current?.kind === 'carry') { gesture.current = null; setCarry(null); chatDrop.hover(null); return; }
      if (gesture.current?.kind === 'place') { gesture.current = null; setDrag(null); return; }
      if (tool === 'group' && !sheet) setTool('move');
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [tool, sheet]);

  /* ── Pointer: drag pans, pinch zooms; the Group tool, shift-drag or a long-press selects; a character carries to a chat ── */
  const clearTimer = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null; };
  const toggle = (id: string) => setSelected(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  function down(event: ReactPointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest('.map-overlay') || event.button > 0) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Already released. */ }
    clearTimer();
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { kind: 'pinch', d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), view: viewRef.current }; setLasso(null); setDrag(null); setLifted(null); return;
    }
    const node = (event.target as HTMLElement).closest<HTMLElement>('[data-node]'), touch = event.pointerType === 'touch', grouping = tool === 'group';
    if (node) {
      const character = !observer && !grouping && Boolean((event.target as HTMLElement).closest('.agent-character'));
      const g: Gesture = { kind: 'node', id: node.dataset.node!, x: event.clientX, y: event.clientY, shift: event.shiftKey || grouping, touch, held: false, character };
      gesture.current = g;
      // A long-press lifts the node: let go to select it, or drag to move it.
      if (touch && !grouping) timer.current = window.setTimeout(() => { if (gesture.current === g) { g.held = true; setLifted(g.id); navigator.vibrate?.(10); } }, LONG_PRESS);
      return;
    }
    const room = (event.target as HTMLElement).closest<HTMLElement>('[data-group]');
    if (room && !grouping) { gesture.current = { kind: 'room', id: room.dataset.group!, x: event.clientX, y: event.clientY }; return; }
    const label = (event.target as HTMLElement).closest<HTMLElement>('[data-region-label]');
    if (label && !grouping && !observer && !touch) { gesture.current = { kind: 'region', key: label.dataset.regionLabel!, x: event.clientX, y: event.clientY }; return; }
    if (event.shiftKey) { gesture.current = { kind: 'lasso', x: event.clientX, y: event.clientY, ex: event.clientX, ey: event.clientY }; return; }
    if (grouping) { gesture.current = { kind: 'free', points: [{ x: event.clientX, y: event.clientY }] }; return; }
    if (touch) {
      gesture.current = { kind: 'wait', x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(() => { const g = gesture.current; if (g?.kind === 'wait') { gesture.current = { kind: 'lasso', x: g.x, y: g.y, ex: g.x, ey: g.y }; navigator.vibrate?.(10); } }, LONG_PRESS);
      return;
    }
    gesture.current = { kind: 'pan', x: event.clientX, y: event.clientY, tx: viewRef.current.tx, ty: viewRef.current.ty }; setPanning(true);
  }
  function move(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const g = gesture.current, rect = event.currentTarget.getBoundingClientRect(); if (!g) return;
    if (g.kind === 'pinch') {
      if (pointers.current.size === 2) { const [a, b] = [...pointers.current.values()]; setView(zoomAround(g.view, Math.hypot(a.x - b.x, a.y - b.y) / g.d, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top)); }
      return;
    }
    if ((g.kind === 'node' || g.kind === 'wait' || g.kind === 'room' || g.kind === 'region') && Math.hypot(event.clientX - g.x, event.clientY - g.y) > 6 && !(g.kind === 'node' && g.held && observer)) {
      clearTimer();
      // A drag places: a node (or every selected node it belongs to), a group node, a region with the agents drawn inside it.
      const place = (nodes: string[], regions: string[] = [], rooms: string[] = []) => {
        gesture.current = { kind: 'place', nodes, regions, rooms, x: g.x, y: g.y, s: viewRef.current.s };
        setDrag({ nodes: new Set(nodes), regions: new Set(regions), rooms: new Set(rooms), dx: 0, dy: 0 }); setPanning(true);
      };
      const withSelection = (id: string) => selected.has(id) && selected.size > 1 ? [...selected].filter(other => world.nodes.some(n => n.id === other)) : [id];
      if (g.kind === 'node' && g.held) { setLifted(null); place(withSelection(g.id)); }
      else if (tool === 'group') { if (g.kind === 'node' && selected.has(g.id) && !observer) place(withSelection(g.id)); else gesture.current = { kind: 'free', points: [{ x: g.x, y: g.y }] }; }
      else if (g.kind === 'node' && g.character && hasDockedChat()) gesture.current = { kind: 'carry', id: g.id };
      else if (g.kind === 'node' && !observer && !g.touch) place(withSelection(g.id));
      else if (g.kind === 'room' && !observer && event.pointerType !== 'touch') place([], [], [g.id]);
      else if (g.kind === 'region') place(membersInside(world, g.key), [g.key]);
      else { gesture.current = { kind: 'pan', x: g.x, y: g.y, tx: viewRef.current.tx, ty: viewRef.current.ty }; setPanning(true); }
    }
    const now = gesture.current;
    if (now?.kind === 'free') {
      const last = now.points[now.points.length - 1];
      if (Math.hypot(event.clientX - last.x, event.clientY - last.y) > 3) { now.points.push({ x: event.clientX, y: event.clientY }); setPath(now.points.map(p => ({ x: p.x - rect.left, y: p.y - rect.top }))); }
    }
    if (now?.kind === 'carry') { setCarry({ id: now.id, x: event.clientX, y: event.clientY }); chatDrop.hover(chatTargetAt(event.clientX, event.clientY)); }
    if (now?.kind === 'place') { const dx = (event.clientX - now.x) / now.s, dy = (event.clientY - now.y) / now.s; setDrag(d => d ? { ...d, dx, dy } : d); }
    if (now?.kind === 'pan') setView(v => ({ ...v, tx: now.tx + event.clientX - now.x, ty: now.ty + event.clientY - now.y }));
    if (now?.kind === 'lasso') { now.ex = event.clientX; now.ey = event.clientY;
      setLasso({ x: Math.min(now.x, now.ex) - rect.left, y: Math.min(now.y, now.ey) - rect.top, w: Math.abs(now.ex - now.x), h: Math.abs(now.ey - now.y) }); }
  }
  /** Save where a drag left things: each moved node under its stable key, a region by its ticket, a group by its room. */
  function placeDone(g: Extract<Gesture, { kind: 'place' }>, event: ReactPointerEvent<HTMLDivElement>) {
    setDrag(null);
    const dx = (event.clientX - g.x) / g.s, dy = (event.clientY - g.y) / g.s;
    if (event.type !== 'pointerup' || observer || (!dx && !dy)) return;
    const at = (box: { x: number; y: number }): MapPoint => ({ x: box.x + dx, y: box.y + dy });
    const moved = [
      // A region carries its agents; those with no place of their own follow it, so only the others are saved.
      ...g.nodes.flatMap(id => { const box = world.nodes.find(n => n.id === id); return box && (!g.regions.length || nodePlace(id)) ? [{ key: placeKey(id), point: at(box), aliases: aliases(id) }] : []; }),
      ...g.regions.flatMap(key => { const region = world.regions.find(r => r.key === key); return region ? [{ key: mapRegionKey(key), point: at(region) }] : []; }),
      ...g.rooms.flatMap(id => { const box = groups.groups.find(b => b.id === id); return box ? [{ key: mapRoomKey(id), point: at(box) }] : []; }),
    ];
    if (moved.length) places.save(positions => withMoved(positions, moved));
  }
  function resetPlaces() {
    const previous = places.positions;
    places.save(() => ({}));
    notify({ tone: 'neutral', title: fr ? 'Positions réinitialisées' : 'Positions reset',
      action: { label: fr ? 'Annuler' : 'Undo', run: () => places.save(current => ({ ...previous, ...current })) } });
  }
  function up(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.delete(event.pointerId); clearTimer(); setLifted(null);
    const g = gesture.current;
    if (g?.kind === 'place') placeDone(g, event);
    else if (g?.kind === 'lasso') {
      const box = { left: Math.min(g.x, g.ex), right: Math.max(g.x, g.ex), top: Math.min(g.y, g.ey), bottom: Math.max(g.y, g.ey) };
      const hit = [...(canvas.current?.querySelectorAll<HTMLElement>('[data-node]') ?? [])].filter(element => { const r = element.getBoundingClientRect(); return r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top; }).map(element => element.dataset.node!);
      if (hit.length) setSelected(previous => new Set([...previous, ...hit]));
      setLasso(null);
    } else if (g?.kind === 'free') {
      // A free lasso: every agent whose centre is inside the drawn shape.
      const hit = g.points.length < 3 ? [] : [...(canvas.current?.querySelectorAll<HTMLElement>('[data-node]') ?? [])].filter(element => {
        const r = element.getBoundingClientRect(); return insidePolygon(r.left + r.width / 2, r.top + r.height / 2, g.points);
      }).map(element => element.dataset.node!);
      if (hit.length) setSelected(previous => new Set([...previous, ...hit]));
      setPath(null);
    } else if (g?.kind === 'room' && event.type === 'pointerup') {
      chatDock.openRoom(g.id);
    } else if (g?.kind === 'carry') {
      const target = event.type === 'pointerup' ? chatTargetAt(event.clientX, event.clientY) : null, node = byId.get(g.id);
      chatDrop.hover(null); setCarry(null);
      if (target && node) void dropOnChat(node, target, nodeName(node), fr);
    } else if (g?.kind === 'node' && event.type === 'pointerup') {
      if (g.held || g.shift || (g.touch && selected.size)) toggle(g.id); else chatDock.openAgent(g.id);
    }
    if (!pointers.current.size) { gesture.current = null; setPanning(false); }
  }

  /* ── Words ── */
  const mainSub = (main: TeamNode) => {
    const helpers = helpersOf(team?.nodes ?? [], main.sessionId), active = helpers.filter(isActiveHelper).length;
    if (show === 'main') return helpers.length ? (fr ? `${active} au travail · ${helpers.length - active} autres aides` : `${active} working · ${helpers.length - active} more helpers`) : (fr ? 'Pas d’aide' : 'No helpers');
    if (active) return fr ? `${active} aide${active === 1 ? '' : 's'} au travail` : `${active} helper${active === 1 ? '' : 's'} working`;
    if (helpers.length && !others.some(o => o.ownerId === main.sessionId)) return fr ? `${helpers.length} aide${helpers.length === 1 ? '' : 's'} · aucune sur cette période` : `${helpers.length} helper${helpers.length === 1 ? '' : 's'} · none in this window`;
    const next = nextCheckIn(team?.directory.entries.find(e => e.id === main.mainId), jobs.data?.routines, now, fr);
    return next ? next.text.replace(/\.$/, '') : null;
  };
  const showWords: Record<Show, [string, string]> = { main: [fr ? 'Agents principaux' : 'Main agents', fr ? 'Principaux' : 'Main'], helpers: [fr ? '+ leurs aides' : '+ their helpers', fr ? '+ Aides' : '+ Helpers'], all: [fr ? 'Tous les agents' : 'All agents', fr ? 'Tous' : 'All'] };
  const depthWords: Record<Depth, string> = { 1: fr ? 'Niveau 1' : 'Level 1', 2: fr ? 'Niveau 2' : 'Level 2', 3: fr ? 'Niveau 3+' : 'Level 3+' };
  const depthNotes: Record<Depth, string> = { 1: fr ? 'principaux' : 'main', 2: fr ? 'aides directes' : 'direct helpers', 3: fr ? 'tous' : 'all' };
  const windowWords: Record<Window, string> = { today: fr ? 'Aujourd’hui' : 'Today', '2h': fr ? '2 dernières heures' : 'Last 2 hours', '7d': fr ? '7 jours' : '7 days' };
  const projectEntries: MenuEntry[] = [
    { kind: 'radio', key: 'all', label: `${fr ? 'Tous les projets' : 'All projects'} · ${projectCount(null)}`, checked: !project, onSelect: () => setProject(null) },
    ...projects.map((p): MenuEntry => ({ kind: 'radio', key: p, label: `${privateName(p)} · ${projectCount(p)}`, checked: project === p, onSelect: () => setProject(p) })),
    ...(privateProjects ? [{ kind: 'separator', key: 'sep' } as MenuEntry, { kind: 'heading', key: 'private', label: `${privateProjects} ${fr ? (privateProjects === 1 ? 'projet privé' : 'projets privés') : (privateProjects === 1 ? 'private project' : 'private projects')}` } as MenuEntry] : [])];
  const ticketEntries: MenuEntry[] = [{ kind: 'radio', key: 'all', label: fr ? 'Tous les tickets' : 'All tickets', checked: !ticket, onSelect: () => setTicket(null) },
    ...tickets.map((t): MenuEntry => ({ kind: 'radio', key: t.id, label: `${privateName(t.title)}${t.number ? ` · #${t.number}` : ''}`, checked: ticket === t.id, onSelect: () => setTicket(t.id) }))];
  const chosenTicket = tickets.find(t => t.id === ticket);

  /* ── Mini-map ── */
  const mini = { w: 212, h: 132 }, k = Math.min(mini.w / world.width, mini.h / world.height);
  const cw = canvas.current?.clientWidth ?? 0, ch = canvas.current?.clientHeight ?? 0;
  const viewport = { x: (-view.tx / view.s - world.x0) * k, y: (-view.ty / view.s - world.y0) * k, w: cw / view.s * k, h: ch / view.s * k };
  const mx = (x: number) => (x - world.x0) * k, my = (y: number) => (y - world.y0) * k;

  return <div ref={frame} className={`agents-page agents-map${wide ? ' is-full' : ''}${wide && sidebar ? ' with-sidebar' : ''}`} style={!wide ? { height: `calc(100dvh - ${top}px)` } as CSSProperties : undefined}>
    <header className="map-bar">
      {wide ? <button type="button" className="icon-btn" aria-label={sidebar ? (fr ? 'Masquer la barre latérale' : 'Hide sidebar') : (fr ? 'Afficher la barre latérale' : 'Show sidebar')} aria-pressed={sidebar} onClick={() => setSidebar(!sidebar)}><PanelLeft size={18} aria-hidden="true" /></button> : null}
      <h1>Agents</h1>
      <nav className="map-tabs" aria-label={fr ? 'Vue des agents' : 'Agents view'}><Link to={paths.agents()}>{fr ? 'Équipe' : 'Team'}</Link><Link to={paths.agents(null, '?view=map')} aria-current="page">{fr ? 'Carte' : 'Map'}</Link></nav>
      <div className="map-bar__end">
        <button type="button" className={`map-tool${tool === 'group' ? ' is-on' : ''}`} aria-pressed={tool === 'group'} aria-label={fr ? 'Groupe' : 'Group'} disabled={observer}
          title={observer ? (fr ? 'Lecture seule' : 'Read-only view') : (fr ? 'Cliquez des agents ou entourez-les pour former un groupe' : 'Click agents or draw around them to make a group')}
          onClick={() => setTool(tool === 'group' ? 'move' : 'group')}><LassoSelect size={16} aria-hidden="true" /><span className="map-tool__label">{fr ? 'Groupe' : 'Group'}</span></button>
        {newControl}
      </div>
    </header>
    <div className="map-filters">
      <div className="map-seg" role="radiogroup" aria-label={fr ? 'Afficher' : 'Show'}>{(['main', 'helpers', 'all'] as const).map(value => <button key={value} type="button" role="radio" aria-checked={show === value} className={show === value ? 'is-on' : ''} onClick={() => setShow(value)}>{showWords[value][phone ? 1 : 0]}</button>)}</div>
      {show !== 'main' ? <Picker label={phone ? '' : fr ? 'Profondeur' : 'Depth'} value={depthWords[depth]} menuLabel={fr ? 'Profondeur' : 'Depth'}
        entries={([1, 2, 3] as const).map((value): MenuEntry => ({ kind: 'radio', key: String(value), label: `${depthWords[value]} · ${depthNotes[value]}`, checked: depth === value, onSelect: () => setDepth(value) }))} /> : null}
      <Picker label={fr ? 'Projet' : 'Project'} value={project ? privateName(project) : (fr ? 'Tous' : 'All')} entries={projectEntries} menuLabel={fr ? 'Projet' : 'Project'} />
      <Picker label="Ticket" value={chosenTicket?.number ? `#${chosenTicket.number}` : chosenTicket ? privateName(chosenTicket.title) : (fr ? 'Tous' : 'All')} entries={ticketEntries} menuLabel="Ticket" />
      <button type="button" className="map-switch" role="switch" aria-checked={cluster && show !== 'main'} disabled={show === 'main'} onClick={() => setCluster(!cluster)}><i aria-hidden="true" />{fr ? 'Grouper par ticket' : 'Cluster by ticket'}</button>
      <span className="map-filters__end">
        {phone ? null : <Picker label="" value={windowWords[range]} menuLabel={fr ? 'Période' : 'Time window'} entries={(Object.keys(windowWords) as Window[]).map((value): MenuEntry => ({ kind: 'radio', key: value, label: windowWords[value], checked: range === value, onSelect: () => setRange(value) }))} />}
        <button type="button" className="btn btn--secondary" disabled={!replay.data} onClick={() => setReplayOpen(true)}>{fr ? 'Relecture' : 'Replay'}</button>
      </span>
    </div>
    <div ref={canvas} className={`map-canvas${panning ? ' is-panning' : ''}${tool === 'group' ? ' is-grouping' : ''}${observer ? ' is-readonly' : ''}`} data-map-ready={ready ? 'true' : undefined} data-scale={view.s.toFixed(3)} aria-label={fr ? 'Carte des agents' : 'Agents map'}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {!ready ? <p className="map-status" role="status">{replay.error ? (fr ? 'L’activité enregistrée est indisponible.' : 'Recorded activity is unavailable.') : (fr ? 'Lecture de la carte…' : 'Reading the map…')}</p> : <>
        <div className="map-world" style={{ width: world.width, height: world.height, transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.s})` }}>
          {live.regions.map(region => <div key={region.key} className={`map-region${drag?.regions.has(region.key) ? ' is-dragging' : ''}`} data-region={region.key} style={{ left: region.x, top: region.y, width: region.w, height: region.h }}>
            <p className="map-region__label" data-region-label={region.key} title={observer ? undefined : fr ? 'Glissez pour déplacer la zone et ses agents' : 'Drag to move the region and its agents'}>{region.key === 'none' ? (fr ? 'Sans ticket' : 'No ticket') : `${privateName(region.title)}${region.number ? ` · #${region.number}` : ''}`}<span>{region.status ? `${region.status} · ` : ''}{region.count} {fr ? 'agents' : region.count === 1 ? 'agent' : 'agents'}</span></p>
          </div>)}
          <svg className="map-edges" width={world.width} height={world.height} aria-hidden="true">{liveEdges.map((d, i) => <path key={i} d={d} />)}
            {liveGroupEdges.map((d, i) => <path key={`g${i}`} className="map-edges__group" d={d} />)}</svg>
          {liveGroups.map(box => { const entry = openRooms.find(r => r.id === box.id)!, masked = roomMasked(entry.room);
            return <button type="button" key={box.id} data-group={box.id} className={`map-group${drag?.rooms.has(box.id) ? ' is-dragging' : ''}`} style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
              aria-label={`${fr ? 'Groupe' : 'Group'} ${masked ? (fr ? 'privé' : 'private') : privateName(entry.room.title)} · ${entry.room.members.length} ${fr ? 'membres' : 'members'}`}
              onClick={event => { if (event.detail === 0) chatDock.openRoom(box.id); }}>
              <span className="map-group__icon" aria-hidden="true"><Users size={18} /></span>
              <span className="map-group__text"><strong>{masked ? (fr ? 'Groupe privé' : 'Private group') : privateName(entry.room.title)}</strong>
                <small>{fr ? 'Groupe' : 'Group'} · {entry.room.members.length} {fr ? 'membres' : entry.room.members.length === 1 ? 'member' : 'members'}</small></span>
            </button>; })}
          {live.nodes.map(box => { const node = byId.get(box.id); if (!node) return null; const sub = box.main ? mainSub(node) : null;
            return <button type="button" key={box.id} data-node={box.id} className={`map-node${box.main ? ' map-node--main' : ''}${selected.has(box.id) ? ' is-selected' : ''}${grouped.has(box.id) ? ' is-grouped' : ''}${highlighted === box.id ? ' is-highlighted' : ''}${carry?.id === box.id ? ' is-carried' : ''}${drag?.nodes.has(box.id) || lifted === box.id ? ' is-dragging' : ''}`}
              style={{ left: box.x, top: box.y, width: NODE_W, minHeight: box.main ? MAIN_H : undefined }} aria-pressed={selected.size ? selected.has(box.id) : undefined}
              aria-label={`${nodeName(node)} · ${state[node.presence.state]}`}
              onClick={event => { if (event.detail === 0) { if (event.shiftKey || tool === 'group') toggle(box.id); else chatDock.openAgent(box.id); } }}>
              <AgentCharacter appearance={node.appearance} family={team?.family} state={node.presence.state} helper={!node.mainId} size={box.main ? 52 : 38} />
              <span className="map-node__text"><strong>{nodeName(node)}</strong><TeamStatus presence={node.presence} />{sub ? <small>{sub}</small> : null}</span>
            </button>; })}
        </div>
        {!world.nodes.length ? <p className="map-status" role="status">{fr ? 'Aucun agent ne correspond à ces filtres.' : 'No agent matches these filters.'}</p> : null}
        {lasso ? <div className="map-lasso" style={{ left: lasso.x, top: lasso.y, width: lasso.w, height: lasso.h }} /> : null}
        {path ? <svg className="map-free" aria-hidden="true"><polygon points={path.map(p => `${p.x},${p.y}`).join(' ')} /></svg> : null}
        {tool === 'group' ? <p className="map-hint map-hint--tool map-overlay">{fr ? 'Cliquez des agents ou entourez-les · Échap pour quitter' : 'Click agents or draw around them · Esc to leave'}</p>
          : selected.size || lasso ? <p className="map-hint map-overlay">{phone ? (fr ? 'Appui long pour choisir · touchez pour ajouter' : 'Long-press to select · tap to add more') : (fr ? 'Maj + glisser pour choisir · Maj + clic pour en ajouter un' : 'Shift-drag to select · Shift-click to add one')}</p> : null}
        {privateCount ? <p className="map-private map-overlay">{privateCount} {fr ? 'privés' : 'private'}</p> : null}
        <div className="map-zoom map-overlay"><button type="button" className="icon-btn" aria-label={fr ? 'Dézoomer' : 'Zoom out'} onClick={() => zoomBy(1 / 1.2)}><Minus size={16} aria-hidden="true" /></button>
          <span className="map-zoom__pct">{Math.round(view.s * 100)}%</span>
          <button type="button" className="icon-btn" aria-label={fr ? 'Zoomer' : 'Zoom in'} onClick={() => zoomBy(1.2)}><Plus size={16} aria-hidden="true" /></button>
          <button type="button" className="map-zoom__fit" onClick={fit}>{fr ? 'Ajuster' : 'Fit'}</button>
          {placedCount && !observer ? <button type="button" className="map-zoom__fit map-zoom__reset" onClick={resetPlaces} aria-label={fr ? 'Réinitialiser les positions' : 'Reset positions'}
            title={fr ? 'Revenir à la disposition automatique' : 'Back to the automatic layout'}><RotateCcw size={14} aria-hidden="true" /><span>{fr ? 'Réinitialiser les positions' : 'Reset positions'}</span></button> : null}</div>
        {!phone ? <svg className="map-mini map-overlay" width={mini.w} height={mini.h} role="img" aria-label={fr ? 'Vue d’ensemble' : 'Overview'} onPointerDown={event => {
          const rect = event.currentTarget.getBoundingClientRect(), x = (event.clientX - rect.left) / k + world.x0, y = (event.clientY - rect.top) / k + world.y0;
          setView(v => ({ ...v, tx: cw / 2 - x * v.s, ty: ch / 2 - y * v.s }));
        }}>
          {live.regions.map(r => <rect key={r.key} className="map-mini__region" x={mx(r.x)} y={my(r.y)} width={r.w * k} height={r.h * k} />)}
          {liveGroups.map(g => <rect key={g.id} className="map-mini__group" x={mx(g.x)} y={my(g.y)} width={g.w * k} height={g.h * k} />)}
          {live.nodes.map(n => <rect key={n.id} className={`map-mini__node${selected.has(n.id) ? ' is-selected' : byId.get(n.id)?.presence.state === 'working' ? ' is-working' : ''}`} x={mx(n.x)} y={my(n.y)} width={n.w * k} height={n.h * k} />)}
          <rect className="map-mini__view" x={Math.max(1, viewport.x)} y={Math.max(1, viewport.y)} width={Math.max(4, Math.min(mini.w - 2, viewport.w))} height={Math.max(4, Math.min(mini.h - 2, viewport.h))} />
        </svg> : null}
        {selected.size && !sheet ? <div className="map-selbar map-overlay" role="region" aria-label={fr ? 'Sélection' : 'Selection'}>
          <span className="map-selbar__faces">{selectedNodes.slice(0, 5).map(n => <AgentCharacter key={n.sessionId} appearance={n.appearance} family={team?.family} state={n.presence.state} helper={!n.mainId} size={26} />)}</span>
          <span className="map-selbar__count">{selected.size} {fr ? (selected.size === 1 ? 'choisi' : 'choisis') : 'selected'}</span>
          <button type="button" className="btn btn--primary" disabled={observer} onClick={() => setSheet(true)}>{fr ? 'Démarrer un groupe' : 'Start a group'}</button>
          <button type="button" className="btn btn--secondary" onClick={() => setSelected(new Set())}>{fr ? 'Effacer' : 'Clear'}</button>
        </div> : null}
        {sheet ? <div className="map-overlay map-sheet-wrap"><CircleSheet members={selectedNodes} candidates={[...shownMains, ...others]} onClose={() => setSheet(false)} onStarted={() => { setSheet(false); setSelected(new Set()); setTool('move'); rooms.refresh(); }} /></div> : null}
      </>}
    </div>
    {carry && byId.get(carry.id) ? createPortal(<div className="map-carry" style={{ left: carry.x, top: carry.y }} aria-hidden="true">
      <AgentCharacter appearance={byId.get(carry.id)!.appearance} family={team?.family} state={byId.get(carry.id)!.presence.state} helper={!byId.get(carry.id)!.mainId} size={44} />
      <span>{nodeName(byId.get(carry.id)!)} · {fr ? 'déposez sur un chat' : 'drop on a chat'}</span></div>, document.body) : null}
    {replayOpen && replay.data ? <Dialog open size="lg" className="map-replay-sheet" title={`${fr ? 'Relecture' : 'Replay'} · ${windowWords[range]}`} onClose={() => setReplayOpen(false)}>
      <div className="dialog__body"><ReplayPanel nodes={[...shownMains, ...others]} data={replay.data} highlighted={highlighted} onHighlight={setHighlighted} /></div>
    </Dialog> : null}
  </div>;
}
