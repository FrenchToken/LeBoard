import { useId, useMemo, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Bot, Cloud, Cog, Database, FileText, GitBranch, ListOrdered, Monitor, Server, User, type LucideIcon } from 'lucide-react';
import { FIGURE_COLUMN, figureLayout, type CardDraw, type DrawKind, type DrawNode, type FigureDirection, type FigureLayout } from '../../shared/question-preview';

const ICON: Record<DrawKind, LucideIcon> = { server: Server, database: Database, cloud: Cloud, screen: Monitor, file: FileText, job: Cog, queue: ListOrdered, person: User, agent: Bot, code: GitBranch };

/** Labels are 14 px at full size: under this scale they stop being readable, so the drawing turns top to bottom instead. */
const MIN_SCALE = 0.93;
/** Even top to bottom, a very wide level may not fit: under this scale it scrolls instead of shrinking further. */
const FLOOR_SCALE = 0.75;

/**
 * Every scene in one frame of the same size, each centred across it and starting at the top. The frame is as wide as the
 * widest scene and as tall as the tallest: its viewBox never changes, so a morph never rescales the drawing.
 */
export function sceneFrames(all: CardDraw[], direction: FigureDirection, maxAcross = Number.POSITIVE_INFINITY) {
  const scenes = all.map(draw => ({ draw, layout: figureLayout([draw], direction, maxAcross) }));
  const width = Math.max(...scenes.map(scene => scene.layout.width)), height = Math.max(...scenes.map(scene => scene.layout.height));
  const placed = new Map(scenes.map(({ draw, layout }) => {
    const dx = (width - layout.width) / 2;
    const at = Object.fromEntries(Object.entries(layout.at).map(([id, spot]) => [id, { x: spot.x + dx, y: spot.y }]));
    return [draw, { ...layout, at } satisfies FigureLayout];
  }));
  return { width, height, placed, union: figureLayout(all, direction, maxAcross) };
}

const motionQuery = '(prefers-reduced-motion: reduce)';
function subscribeMotion(notify: () => void) {
  const media = window.matchMedia(motionQuery);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
}
/** Also stops a transition when the preference changes while the card is open. */
export function useReducedMotion() {
  return useSyncExternalStore(subscribeMotion, () => window.matchMedia(motionQuery).matches, () => true);
}

/** How a part differs from today: what the eye must find without reading. */
function nodeState(node: DrawNode | undefined, before: DrawNode | undefined, isToday: boolean) {
  if (!node) return 'absent';
  if (node.status === 'blocked') return 'blocked';
  if (node.status === 'off') return 'off';
  if (isToday) return 'same';
  if (!before) return 'new';
  return (before.value ?? '') !== (node.value ?? '') || (before.status ?? 'ok') !== (node.status ?? 'ok') ? 'changed' : 'same';
}

/**
 * The drawing keeps node identities across scenes. Their positions morph and their values cross-fade.
 * The union keeps disappearing nodes mounted until their fade finishes.
 */
export function CardFigure({ draw, today, all, label, still = false }: { still?: boolean; draw: CardDraw; today: CardDraw; all: CardDraw[]; label: string }) {
  const scroll = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    setBox(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setBox(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const rows = useMemo(() => sceneFrames(all, 'row'), [all]);
  // How many parts fit side by side at full size; a wider level stacks (leave room for the gutter).
  const across = box === null ? Number.POSITIVE_INFINITY : Math.max(1, Math.floor((box - 2 * FIGURE_COLUMN.pad - FIGURE_COLUMN.gutter + FIGURE_COLUMN.gapX) / (FIGURE_COLUMN.nodeWidth + FIGURE_COLUMN.gapX)));
  const columns = useMemo(() => sceneFrames(all, 'column', across), [all, across]);
  // Left to right while the labels stay readable; top to bottom on a narrow card.
  const frames = box !== null && box / rows.width < MIN_SCALE ? columns : rows;
  const scene = frames.placed.get(draw) ?? { ...figureLayout([draw], frames.union.direction) };
  const first = frames.placed.get(today);
  // A part that is not in this scene fades where it last stood: today's place, or the first scene that has it.
  const placeOf = (id: string) => scene.at[id] ?? first?.at[id] ?? [...frames.placed.values()].find(item => item.at[id])?.at[id] ?? frames.union.at[id];
  const layout = { ...frames.union, at: Object.fromEntries(frames.union.nodes.map(id => [id, placeOf(id)])), width: frames.width, height: frames.height };
  const scale = box === null ? null : Math.max(FLOOR_SCALE, Math.min(1, box / frames.width));
  const column = frames.union.direction === 'column';
  const root = useRef<SVGSVGElement>(null);
  const previous = useRef(new Map<string, { content: string; picture: Element }>());
  const reduced = useReducedMotion() || still;
  useLayoutEffect(() => {
    const animations: Animation[] = [], ghosts: Element[] = [];
    const next = new Map<string, { content: string; picture: Element }>();
    for (const node of draw.nodes) {
      const group = [...root.current?.querySelectorAll('.cfig-node') ?? []].find(group => group.getAttribute('data-node') === node.id);
      const picture = group?.querySelector('foreignObject');
      if (!picture) continue;
      const content = JSON.stringify([node.kind, node.label, node.value, node.status]);
      const last = previous.current.get(node.id);
      next.set(node.id, { content, picture: picture.cloneNode(true) as Element });
      if (reduced || !last || last.content === content) continue;
      const ghost = last.picture;
      ghost.setAttribute('aria-hidden', 'true');
      group!.append(ghost);
      ghosts.push(ghost);
      const timing = { duration: 280, easing: 'ease-out' };
      animations.push(picture.animate([{ opacity: 0 }, { opacity: 1 }], timing));
      const fade = ghost.animate([{ opacity: 1 }, { opacity: 0 }], timing);
      fade.onfinish = () => ghost.remove();
      animations.push(fade);
    }
    previous.current = next;
    return () => { animations.forEach(animation => animation.cancel()); ghosts.forEach(ghost => ghost.remove()); };
  }, [draw, reduced]);
  const marker = useId().replace(/:/g, '');
  const isToday = draw === today;
  const nodes = new Map(draw.nodes.map(node => [node.id, node]));
  const before = new Map(today.nodes.map(node => [node.id, node]));
  const edges = new Map((draw.edges ?? []).map(edge => [`${edge.from}>${edge.to}`, edge]));
  const beforeEdges = new Map((today.edges ?? []).map(edge => [`${edge.from}>${edge.to}`, edge]));
  const { nodeWidth: W, nodeHeight: H } = frames.union;
  return (
    <div ref={scroll} className="cfig-scroll">
    {/* The frame shows only this scene's height: no empty band under a short scene. It grows and shrinks with the morph. */}
    <div className={`cfig-frame is-${frames.union.direction}`} style={scale === null ? undefined : { height: Math.ceil(scene.height * scale) }}>
    <svg ref={root} className="cfig" viewBox={`0 0 ${layout.width} ${layout.height}`} role="img" aria-label={label}
      style={scale === null ? { maxWidth: layout.width } : { width: layout.width * scale, height: layout.height * scale }}>
      <defs>
        {['line', 'blocked', 'new'].map(kind => (
          <marker key={kind} id={`${marker}-${kind}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className={`cfig__head cfig__head--${kind}`} />
          </marker>
        ))}
      </defs>
      {layout.edges.map(({ key, from, to }) => {
        const edge = edges.get(key), a = layout.at[from], b = layout.at[to];
        // An arrow that leaves keeps its label while it fades, like a node that leaves.
        const line = edge ?? beforeEdges.get(key) ?? all.flatMap(item => item.edges ?? []).find(item => `${item.from}>${item.to}` === key);
        let x1: number, y1: number, x2: number, y2: number, c1: { x: number; y: number }, c2: { x: number; y: number };
        // The next row down: a straight drop. Any other row: round the left side, through the gutter.
        const gutter = column && Math.abs(b.y - a.y - H - FIGURE_COLUMN.gapY) > 1;
        if (gutter) {
          const gx = Math.min(a.x, b.x) - FIGURE_COLUMN.gutter + 8;
          x1 = a.x; y1 = a.y + H / 2; x2 = b.x; y2 = b.y + H / 2;
          c1 = { x: gx, y: y1 }; c2 = { x: gx, y: y2 };
        } else if (column) {
          const down = a.y < b.y;
          x1 = a.x + W / 2; y1 = down ? a.y + H : a.y; x2 = b.x + W / 2; y2 = down ? b.y : b.y + H;
          const bend = Math.max(24, Math.abs(y2 - y1) / 2) * (down ? 1 : -1);
          c1 = { x: x1, y: y1 + bend }; c2 = { x: x2, y: y2 - bend };
        } else {
          const forward = a.x < b.x;
          x1 = forward ? a.x + W : a.x; y1 = a.y + H / 2; x2 = forward ? b.x : b.x + W; y2 = b.y + H / 2;
          const bend = Math.max(36, Math.abs(x2 - x1) / 2) * (forward ? 1 : -1);
          c1 = { x: x1 + bend, y: y1 }; c2 = { x: x2 - bend, y: y2 };
        }
        const status = edge?.status ?? 'ok';
        const state = !edge ? 'absent' : status === 'blocked' ? 'blocked' : status === 'off' ? 'off' : !isToday && (!beforeEdges.has(key) || (beforeEdges.get(key)!.status ?? 'ok') !== 'ok') ? 'new' : 'line';
        // A gutter arrow is labelled just above the part it enters.
        const mid = gutter ? { x: x2, y: b.y } : { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
        const d = `M ${x1} ${y1} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${x2} ${y2}`;
        // The CSS `d` follows the nodes as they glide (same commands in every scene, so the curve interpolates).
        // A browser without CSS `d` keeps the attribute and draws the new curve at once.
        return (
          <g key={key} className={`cfig-edge is-${state}`} data-edge={key}>
            <path d={d} style={{ d: `path("${d}")` } as CSSProperties} fill="none" markerEnd={`url(#${marker}-${state === 'blocked' ? 'blocked' : state === 'new' ? 'new' : 'line'})`} />
            <g className="cfig-edge__mid" style={{ transform: `translate(${mid.x}px, ${mid.y}px)` }}>
              {line?.label && (gutter ? <text x={4} y={-8} textAnchor="start">{line.label}</text> : column ? <text x={8} y={5} textAnchor="start">{line.label}</text> : <text x={0} y={-8} textAnchor="middle">{line.label}</text>)}
              {state === 'blocked' && <g transform="translate(0 2)" className="cfig-edge__stop"><circle r="9" /><path d="M -3.5 -3.5 L 3.5 3.5 M 3.5 -3.5 L -3.5 3.5" /></g>}
            </g>
          </g>
        );
      })}
      {layout.nodes.map(id => {
        const node = nodes.get(id), was = before.get(id), at = layout.at[id];
        const shown = node ?? was ?? all.flatMap(item => item.nodes).find(item => item.id === id)!;
        const state = nodeState(node, was, isToday);
        const Icon = ICON[shown.kind];
        return (
          <g key={id} className={`cfig-node is-${state}`} data-node={id} style={{ transform: `translate(${at.x}px, ${at.y}px)` }}>
            {shown.kind === 'database'
              ? <path d={`M 0.5 12 C 0.5 3, ${W - 0.5} 3, ${W - 0.5} 12 V ${H - 8} C ${W - 0.5} ${H + 1}, 0.5 ${H + 1}, 0.5 ${H - 8} Z M 0.5 12 C 0.5 21, ${W - 0.5} 21, ${W - 0.5} 12`} className="cfig-node__box" />
              : <rect x="0.5" y="0.5" width={W - 1} height={H - 1} rx={0} className="cfig-node__box" />}
            <foreignObject x="0" y={shown.kind === 'database' ? 12 : 0} width={W} height={shown.kind === 'database' ? H - 16 : H}>
              <div className="cfig-node__text">
                <div className="cfig-node__label"><Icon size={14} aria-hidden="true" /><span>{shown.label}</span></div>
                {state === 'changed' && was?.value && was.value !== node?.value && <div className="cfig-node__was">{was.value}</div>}
                {node?.value && <div className="cfig-node__value">{node.value}</div>}
              </div>
            </foreignObject>
          </g>
        );
      })}
    </svg>
    </div>
    </div>
  );
}
