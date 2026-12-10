import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FilePlus2,
  Focus,
  Maximize2,
  Network,
  RefreshCw,
  Search,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  WIKILINK_NODE_KINDS,
  fuzzyScore,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
  type KnowledgeGraphPayload,
  type NodeBacklinksPayload,
  type WikilinkLinkEntry,
  type WikilinkNodeKind,
} from '../../shared/wikilinks';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource, useStoredChoice } from '../lib/hooks';
import { usePrivacy } from '../lib/privacy';
import { refreshCatalogue } from '../lib/catalogue';
import { isObserver } from '../lib/uiTelemetry';
import { navigate } from '../router';
import '../styles/knowledge-graph.css';

interface SimNode extends KnowledgeGraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  pinned?: boolean;
}

interface ThemeColors {
  canvas: string;
  surface: string;
  ink: string;
  ink2: string;
  ink3: string;
  line: string;
  lineStrong: string;
  accent: string;
}

function readThemeColors(): ThemeColors {
  if (typeof window === 'undefined') {
    return {
      canvas: '#fcfbf8',
      surface: '#ffffff',
      ink: '#1a1917',
      ink2: '#54514b',
      ink3: '#858077',
      line: '#e6e2da',
      lineStrong: '#cfc9be',
      accent: '#2563eb',
    };
  }
  const styles = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    canvas: pick('--canvas', '#fcfbf8'),
    surface: pick('--surface', '#ffffff'),
    ink: pick('--ink', '#1a1917'),
    ink2: pick('--ink-2', '#54514b'),
    ink3: pick('--ink-3', '#858077'),
    line: pick('--line', '#e6e2da'),
    lineStrong: pick('--line-strong', '#cfc9be'),
    accent: pick('--accent', '#2563eb'),
  };
}

const KIND_PALETTE: Record<WikilinkNodeKind, string> = {
  wiki: '#10b981',
  document: '', // resolved dynamically to theme --accent
  page: '#6366f1',
  source: '#2563eb',
  project: '#d97706',
  ticket: '#e11d48',
  note: '#8b5cf6',
  unresolved: '#94a3b8',
};

function colorForKind(kind: WikilinkNodeKind, theme: ThemeColors): string {
  return KIND_PALETTE[kind] || theme.accent;
}

function kindLabel(kind: WikilinkNodeKind, fr: boolean): string {
  const map: Record<WikilinkNodeKind, [string, string]> = {
    wiki: ['Wiki', 'Wiki'],
    document: ['Docs', 'Docs'],
    page: ['Pages', 'Pages'],
    source: ['Sources', 'Sources'],
    project: ['Projets', 'Projects'],
    ticket: ['Tickets', 'Tickets'],
    note: ['Notes', 'Notes'],
    unresolved: ['Liens cassés', 'Unresolved'],
  };
  return fr ? map[kind][0] : map[kind][1];
}

function deterministicSeedPos(node: KnowledgeGraphNode, index: number, total: number, centerId: string | null): { x: number; y: number } {
  if (centerId && node.id === centerId) return { x: 0, y: 0 };
  const kindIdx = Math.max(0, WIKILINK_NODE_KINDS.indexOf(node.kind));
  const baseAngle = (kindIdx / WIKILINK_NODE_KINDS.length) * Math.PI * 2;
  const hash = ((index + 1) * 2654435761) % 1000;
  const angle = node.hop === 1 ? (index / Math.max(1, total)) * Math.PI * 2 : baseAngle + (hash / 1000 - 0.5) * 1.1;
  const ring = node.hop === 1 ? 115 : node.hop === 2 ? 210 : 90 + (index % 9) * 32;
  return { x: Math.cos(angle) * ring, y: Math.sin(angle) * ring };
}

function nodeRadius(node: KnowledgeGraphNode, isCenter: boolean): number {
  if (isCenter) return 11;
  if (node.kind === 'unresolved') return 5.5;
  const deg = node.inDegree + node.outDegree;
  return Math.min(13.5, 5.5 + Math.sqrt(deg) * 1.9);
}

/* ───────────── Interactive High-DPI Force-Directed Canvas ───────────── */

interface ForceGraphCanvasProps {
  nodes: readonly KnowledgeGraphNode[];
  edges: readonly KnowledgeGraphEdge[];
  centerId?: string | null;
  selectedId: string | null;
  hoveredId: string | null;
  query?: string;
  showLabels?: boolean;
  compact?: boolean;
  onSelect: (node: KnowledgeGraphNode | null) => void;
  onHover: (id: string | null) => void;
  onOpen: (node: KnowledgeGraphNode) => void;
  controlsRef?: React.MutableRefObject<{ zoomIn: () => void; zoomOut: () => void; fit: () => void } | null>;
}

function ForceGraphCanvas({
  nodes,
  edges,
  centerId = null,
  selectedId,
  hoveredId,
  query = '',
  showLabels = true,
  compact = false,
  onSelect,
  onHover,
  onOpen,
  controlsRef,
}: ForceGraphCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const simByIdRef = useRef<Map<string, SimNode>>(new Map());
  const simEdgesRef = useRef<{ a: SimNode; b: SimNode; edge: KnowledgeGraphEdge }[]>([]);
  const viewRef = useRef({ x: 0, y: 0, scale: 1 });
  const sizeRef = useRef({ w: 400, h: 300 });
  const alphaRef = useRef(1);
  const rafRef = useRef<number | null>(null);
  const themeRef = useRef<ThemeColors>(readThemeColors());
  const dragRef = useRef<{
    mode: 'pan' | 'node';
    node?: SimNode;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  const propsRef = useRef({ selectedId, hoveredId, query, showLabels, centerId, compact });
  propsRef.current = { selectedId, hoveredId, query, showLabels, centerId, compact };

  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const e of edges) {
      if (!map.has(e.source)) map.set(e.source, new Set());
      if (!map.has(e.target)) map.set(e.target, new Set());
      map.get(e.source)!.add(e.target);
      map.get(e.target)!.add(e.source);
    }
    return map;
  }, [edges]);
  const adjRef = useRef(adjacency);
  adjRef.current = adjacency;

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { w, h } = sizeRef.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const view = viewRef.current;
    const theme = themeRef.current;
    const { selectedId: sel, hoveredId: hov, query: q, showLabels: labelsOn, centerId: ctr, compact: isCompact } = propsRef.current;
    const focus = hov ?? sel;
    const focusNeighbors = focus ? adjRef.current.get(focus) ?? null : null;
    const qTrim = q.trim();

    ctx.translate(view.x, view.y);
    ctx.scale(view.scale, view.scale);

    // 1. Draw edges
    for (const { a, b, edge } of simEdgesRef.current) {
      const touchesFocus = focus ? edge.source === focus || edge.target === focus : false;
      const dimmed = Boolean(focus && !touchesFocus);
      const isUnlinked = edge.kind === 'unlinked_mention';
      const isWiki = edge.kind === 'wikilink';

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      if (isUnlinked) {
        ctx.setLineDash([3, 4]);
      } else if (edge.kind === 'url') {
        ctx.setLineDash([5, 3]);
      }
      ctx.strokeStyle = touchesFocus ? theme.accent : isWiki ? theme.lineStrong : theme.line;
      ctx.globalAlpha = dimmed ? 0.12 : touchesFocus ? 0.9 : isUnlinked ? 0.55 : 0.72;
      ctx.lineWidth = (touchesFocus ? 1.8 : isWiki ? 1.35 : 1.0) / Math.max(0.55, Math.min(1.4, view.scale));
      ctx.stroke();

      // Subtle directional arrowhead for explicit wikilinks when focused or zoomed
      if (!isUnlinked && (touchesFocus || view.scale >= 0.85)) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist > b.radius + a.radius + 10) {
          const ux = dx / dist;
          const uy = dy / dist;
          const tipX = b.x - ux * (b.radius + 3);
          const tipY = b.y - uy * (b.radius + 3);
          const arrowLen = touchesFocus ? 6.5 : 5;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(tipX - ux * arrowLen - uy * (arrowLen * 0.48), tipY - uy * arrowLen + ux * (arrowLen * 0.48));
          ctx.lineTo(tipX - ux * arrowLen + uy * (arrowLen * 0.48), tipY - uy * arrowLen - ux * (arrowLen * 0.48));
          ctx.closePath();
          ctx.fillStyle = touchesFocus ? theme.accent : theme.lineStrong;
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 2. Draw nodes & labels
    const fontSize = isCompact ? 11 : 11.5;
    ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'middle';

    for (const node of simNodesRef.current) {
      const isSelected = node.id === sel;
      const isHovered = node.id === hov;
      const isCenter = Boolean(ctr && node.id === ctr);
      const isNeighbor = Boolean(focus && (node.id === focus || focusNeighbors?.has(node.id)));
      const isMatch = qTrim ? fuzzyScore(qTrim, node.title, [node.rawId, node.project ?? '']) > 0 : false;
      const dimmed = (focus && !isNeighbor) || (qTrim && !isMatch);

      const fill = colorForKind(node.kind, theme);
      ctx.save();
      ctx.globalAlpha = dimmed ? 0.16 : 1;

      // Highlight halo for center / hovered / selected / search match
      if (isSelected || isHovered || isCenter || isMatch) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + (isSelected || isHovered ? 5 : 3.5), 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.globalAlpha = dimmed ? 0.08 : 0.2;
        ctx.fill();
        ctx.globalAlpha = dimmed ? 0.16 : 1;
      }

      ctx.beginPath();
      ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
      if (node.kind === 'unresolved') {
        ctx.fillStyle = theme.surface;
        ctx.fill();
        ctx.setLineDash([3, 2.5]);
        ctx.strokeStyle = theme.ink3;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = isSelected || isHovered || isCenter ? theme.ink : theme.surface;
        ctx.lineWidth = isSelected || isHovered || isCenter ? 2.2 : 1.5;
        ctx.stroke();
      }

      const shouldLabel =
        labelsOn &&
        (isHovered ||
          isSelected ||
          isCenter ||
          isMatch ||
          isCompact ||
          view.scale >= 0.9 ||
          node.inDegree + node.outDegree >= 3 ||
          simNodesRef.current.length <= 40);

      if (shouldLabel) {
        const raw = node.title.length > 30 ? `${node.title.slice(0, 29)}…` : node.title;
        ctx.fillStyle = isHovered || isSelected || isCenter ? theme.ink : theme.ink2;
        ctx.fillText(raw, node.x + node.radius + 6, node.y);
      }
      ctx.restore();
    }

    ctx.restore();
  }, []);

  const fitView = useCallback(() => {
    const list = simNodesRef.current;
    const { w, h } = sizeRef.current;
    if (!list.length || w < 20 || h < 20) return;
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const n of list) {
      minX = Math.min(minX, n.x - 40);
      maxX = Math.max(maxX, n.x + 120);
      minY = Math.min(minY, n.y - 36);
      maxY = Math.max(maxY, n.y + 36);
    }
    const bw = Math.max(120, maxX - minX);
    const bh = Math.max(120, maxY - minY);
    const pad = propsRef.current.compact ? 24 : 48;
    const scale = Math.max(0.24, Math.min(1.45, Math.min((w - pad) / bw, (h - pad) / bh)));
    viewRef.current = {
      scale,
      x: (w - bw * scale) / 2 - minX * scale,
      y: (h - bh * scale) / 2 - minY * scale,
    };
    draw();
  }, [draw]);

  const scheduleTick = useCallback(() => {
    if (rafRef.current !== null) return;
    const step = () => {
      rafRef.current = null;
      const list = simNodesRef.current;
      const n = list.length;
      const alpha = alphaRef.current;

      if (n > 0 && alpha > 0.008) {
        const repulsion = propsRef.current.compact ? 2400 : 3800;
        const maxPairs = n > 260 ? 260 : n;
        // Repulsion
        for (let i = 0; i < maxPairs; i += 1) {
          const a = list[i];
          for (let j = i + 1; j < maxPairs; j += 1) {
            const b = list[j];
            const dx = b.x - a.x || 0.1;
            const dy = b.y - a.y || 0.1;
            const d2 = Math.max(320, dx * dx + dy * dy);
            const f = (repulsion / d2) * alpha;
            const d = Math.sqrt(d2);
            const fx = (dx / d) * f;
            const fy = (dy / d) * f;
            if (!a.pinned) {
              a.vx -= fx;
              a.vy -= fy;
            }
            if (!b.pinned) {
              b.vx += fx;
              b.vy += fy;
            }
          }
        }
        // Spring edges
        for (const { a, b, edge } of simEdgesRef.current) {
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.max(1, Math.hypot(dx, dy));
          const target = edge.kind === 'unlinked_mention' ? 140 : propsRef.current.compact ? 88 : 112;
          const k = edge.kind === 'unlinked_mention' ? 0.02 : 0.055;
          const f = (d - target) * k * alpha;
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          if (!a.pinned) {
            a.vx += fx;
            a.vy += fy;
          }
          if (!b.pinned) {
            b.vx -= fx;
            b.vy -= fy;
          }
        }
        // Center gravity + integration
        const ctr = propsRef.current.centerId;
        for (const node of list) {
          if (node.pinned) continue;
          if (ctr && node.id === ctr) {
            node.vx += (0 - node.x) * 0.08 * alpha;
            node.vy += (0 - node.y) * 0.08 * alpha;
          } else {
            node.vx += (0 - node.x) * 0.012 * alpha;
            node.vy += (0 - node.y) * 0.012 * alpha;
          }
          node.x += node.vx * 0.6;
          node.y += node.vy * 0.6;
          node.vx *= 0.68;
          node.vy *= 0.68;
        }
        alphaRef.current *= 0.962;
        draw();
        rafRef.current = window.requestAnimationFrame(step);
      } else {
        draw();
      }
    };
    rafRef.current = window.requestAnimationFrame(step);
  }, [draw]);

  // Rebuild simulation when graph data changes (preserving coordinates of existing nodes!)
  useEffect(() => {
    const prevById = simByIdRef.current;
    const nextNodes: SimNode[] = nodes.map((node, i) => {
      const prev = prevById.get(node.id);
      const seed = deterministicSeedPos(node, i, nodes.length, centerId);
      return {
        ...node,
        x: prev ? prev.x : seed.x,
        y: prev ? prev.y : seed.y,
        vx: prev ? prev.vx * 0.3 : 0,
        vy: prev ? prev.vy * 0.3 : 0,
        radius: nodeRadius(node, Boolean(centerId && node.id === centerId)),
      };
    });
    const nextMap = new Map(nextNodes.map(n => [n.id, n]));
    const nextEdges = edges
      .map(edge => {
        const a = nextMap.get(edge.source);
        const b = nextMap.get(edge.target);
        return a && b ? { a, b, edge } : null;
      })
      .filter((x): x is { a: SimNode; b: SimNode; edge: KnowledgeGraphEdge } => x !== null);

    simNodesRef.current = nextNodes;
    simByIdRef.current = nextMap;
    simEdgesRef.current = nextEdges;

    // Warm-start layout synchronously for 36 steps so first paint is already clean & non-overlapping
    const warmSteps = Math.min(40, nextNodes.length > 180 ? 18 : 36);
    const repulsion = compact ? 2400 : 3800;
    const maxPairs = Math.min(nextNodes.length, 240);
    for (let s = 0; s < warmSteps; s += 1) {
      const aVal = 1 - s / warmSteps;
      for (let i = 0; i < maxPairs; i += 1) {
        const a = nextNodes[i];
        for (let j = i + 1; j < maxPairs; j += 1) {
          const b = nextNodes[j];
          const dx = b.x - a.x || 0.1;
          const dy = b.y - a.y || 0.1;
          const d2 = Math.max(320, dx * dx + dy * dy);
          const f = (repulsion / d2) * aVal;
          const d = Math.sqrt(d2);
          a.vx -= (dx / d) * f;
          a.vy -= (dy / d) * f;
          b.vx += (dx / d) * f;
          b.vy += (dy / d) * f;
        }
      }
      for (const { a, b, edge } of nextEdges) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.max(1, Math.hypot(dx, dy));
        const target = edge.kind === 'unlinked_mention' ? 140 : compact ? 88 : 112;
        const f = (d - target) * (edge.kind === 'unlinked_mention' ? 0.02 : 0.055) * aVal;
        a.vx += (dx / d) * f;
        a.vy += (dy / d) * f;
        b.vx -= (dx / d) * f;
        b.vy -= (dy / d) * f;
      }
      for (const node of nextNodes) {
        node.vx += (0 - node.x) * (centerId && node.id === centerId ? 0.1 : 0.015) * aVal;
        node.vy += (0 - node.y) * (centerId && node.id === centerId ? 0.1 : 0.015) * aVal;
        node.x += node.vx * 0.6;
        node.y += node.vy * 0.6;
        node.vx *= 0.65;
        node.vy *= 0.65;
      }
    }

    alphaRef.current = 0.45;
    fitView();
    scheduleTick();
  }, [nodes, edges, centerId, compact, fitView, scheduleTick]);

  // Redraw when visual selection/hover/query/label toggles change
  useEffect(() => {
    draw();
  }, [selectedId, hoveredId, query, showLabels, draw]);

  // Resize observer & theme observer (light/dark reactive!)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(([entry]) => {
      sizeRef.current = { w: Math.max(100, entry.contentRect.width), h: Math.max(100, entry.contentRect.height) };
      fitView();
    });
    ro.observe(canvas);
    const mo = new MutationObserver(() => {
      themeRef.current = readThemeColors();
      draw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
    return () => {
      ro.disconnect();
      mo.disconnect();
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    };
  }, [draw, fitView]);

  // Expose zoom/fit imperative helpers to parent toolbar
  useEffect(() => {
    if (!controlsRef) return;
    const zoomBy = (factor: number) => {
      const { w, h } = sizeRef.current;
      const v = viewRef.current;
      const nextScale = Math.max(0.18, Math.min(3.2, v.scale * factor));
      const ratio = nextScale / v.scale;
      viewRef.current = {
        scale: nextScale,
        x: w / 2 - (w / 2 - v.x) * ratio,
        y: h / 2 - (h / 2 - v.y) * ratio,
      };
      draw();
    };
    controlsRef.current = {
      zoomIn: () => zoomBy(1.22),
      zoomOut: () => zoomBy(0.82),
      fit: fitView,
    };
  }, [controlsRef, draw, fitView]);

  const hitTest = useCallback((clientX: number, clientY: number): SimNode | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const v = viewRef.current;
    const wx = (clientX - rect.left - v.x) / v.scale;
    const wy = (clientY - rect.top - v.y) / v.scale;
    let best: SimNode | null = null;
    let bestDist = Infinity;
    for (const node of simNodesRef.current) {
      const d = Math.hypot(node.x - wx, node.y - wy);
      const hitRadius = node.radius + 7 / Math.max(0.5, v.scale);
      if (d <= hitRadius && d < bestDist) {
        best = node;
        bestDist = d;
      }
    }
    return best;
  }, []);

  const onWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const v = viewRef.current;
    const nextScale = Math.max(0.18, Math.min(3.2, v.scale * factor));
    const ratio = nextScale / v.scale;
    viewRef.current = {
      scale: nextScale,
      x: mx - (mx - v.x) * ratio,
      y: my - (my - v.y) * ratio,
    };
    draw();
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const hit = hitTest(e.clientX, e.clientY);
    if (hit) {
      hit.pinned = true;
      dragRef.current = { mode: 'node', node: hit, startX: e.clientX, startY: e.clientY, origX: hit.x, origY: hit.y, moved: false };
    } else {
      const v = viewRef.current;
      dragRef.current = { mode: 'pan', startX: e.clientX, startY: e.clientY, origX: v.x, origY: v.y, moved: false };
    }
    setDragging(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      const hit = hitTest(e.clientX, e.clientY);
      const nextHover = hit?.id ?? null;
      if (nextHover !== propsRef.current.hoveredId) onHover(nextHover);
      return;
    }
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.hypot(dx, dy) > 3) drag.moved = true;
    if (drag.mode === 'pan') {
      viewRef.current = { ...viewRef.current, x: drag.origX + dx, y: drag.origY + dy };
      draw();
    } else if (drag.node) {
      drag.node.x = drag.origX + dx / viewRef.current.scale;
      drag.node.y = drag.origY + dy / viewRef.current.scale;
      drag.node.vx = 0;
      drag.node.vy = 0;
      alphaRef.current = Math.max(alphaRef.current, 0.25);
      scheduleTick();
    }
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!drag) return;
    if (drag.mode === 'node' && drag.node) {
      drag.node.pinned = false;
      if (!drag.moved) onSelect(drag.node);
    } else if (!drag.moved) {
      onSelect(null);
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = hitTest(e.clientX, e.clientY);
    if (hit) onOpen(hit);
  };

  return (
    <canvas
      ref={canvasRef}
      className={`kgraph__canvas${dragging ? ' is-dragging' : ''}${hoveredId ? ' is-hover-node' : ''}`}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => {
        if (!dragRef.current) onHover(null);
      }}
      onDoubleClick={onDoubleClick}
    />
  );
}

/* ───────────── Full Interactive Knowledge Graph View ───────────── */

export function KnowledgeGraphView({
  initialCenter = null,
  onOpenUrl,
}: {
  initialCenter?: string | null;
  onOpenUrl?: (url: string) => void;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const privacy = usePrivacy();
  const includePrivate = !privacy.observer && privacy.reveal;

  const [center, setCenter] = useState<string | null>(initialCenter);
  const [hops, setHops] = useState<1 | 2>(1);
  const [activeKinds, setActiveKinds] = useState<Set<WikilinkNodeKind>>(() => new Set(WIKILINK_NODE_KINDS));
  const [includeOrphans, setIncludeOrphans] = useState(true);
  const [includeUnlinked, setIncludeUnlinked] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(initialCenter);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [creatingGhost, setCreatingGhost] = useState(false);
  const [reindexing, setReindexing] = useState(false);

  const controlsRef = useRef<{ zoomIn: () => void; zoomOut: () => void; fit: () => void } | null>(null);

  const typesKey = useMemo(() => [...activeKinds].sort().join(','), [activeKinds]);
  const graphRes = useResource<KnowledgeGraphPayload>(
    `knowledge-graph:${center ?? 'all'}:${hops}:${includeOrphans ? 1 : 0}:${includeUnlinked ? 1 : 0}:${includePrivate ? 1 : 0}:${typesKey}`,
    (_, signal) =>
      api.knowledgeGraph(
        {
          center,
          hops: center ? hops : null,
          types: activeKinds.size === WIKILINK_NODE_KINDS.length ? null : [...activeKinds],
          includeOrphans,
          includeUnlinked,
          includePrivate,
          limit: 600,
        },
        signal,
      ),
  );

  const nodes = graphRes.data?.nodes ?? [];
  const edges = graphRes.data?.edges ?? [];
  const stats = graphRes.data?.stats;

  const byId = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);
  const selectedNode = selectedId ? byId.get(selectedId) ?? null : null;

  const selectedNeighbors = useMemo(() => {
    if (!selectedNode) return [];
    const seen = new Set<string>();
    const list: KnowledgeGraphNode[] = [];
    for (const e of edges) {
      const otherId = e.source === selectedNode.id ? e.target : e.target === selectedNode.id ? e.source : null;
      if (!otherId || seen.has(otherId)) continue;
      seen.add(otherId);
      const n = byId.get(otherId);
      if (n) list.push(n);
    }
    return list.slice(0, 14);
  }, [selectedNode, edges, byId]);

  const toggleKind = (kind: WikilinkNodeKind) => {
    setActiveKinds(prev => {
      const next = new Set(prev);
      if (next.has(kind)) {
        if (next.size > 1) next.delete(kind);
      } else {
        next.add(kind);
      }
      return next;
    });
  };

  const openNode = useCallback(
    async (node: KnowledgeGraphNode) => {
      if (node.url) {
        if (onOpenUrl) onOpenUrl(node.url);
        else navigate(node.url);
        return;
      }
      if (node.kind === 'unresolved' && !isObserver() && !creatingGhost) {
        setCreatingGhost(true);
        try {
          const created = await api.createLibraryPage({ title: node.rawId, lang: fr ? 'fr' : 'en' });
          refreshCatalogue();
          if (onOpenUrl) onOpenUrl(created.url);
          else navigate(created.url);
        } finally {
          setCreatingGhost(false);
        }
      }
    },
    [onOpenUrl, creatingGhost, fr],
  );

  const handleReindex = async () => {
    if (isObserver() || reindexing) return;
    setReindexing(true);
    try {
      await api.wikilinkReindex();
      graphRes.reload();
    } finally {
      setReindexing(false);
    }
  };

  const theme = useMemo(() => readThemeColors(), []);

  return (
    <section className="kgraph" aria-label={fr ? 'Graphe de connaissances' : 'Knowledge Graph'}>
      <header className="kgraph__bar">
        <label className="kgraph__search">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && query.trim()) {
                const hit = nodes.find(n => fuzzyScore(query.trim(), n.title, [n.rawId]) > 0);
                if (hit) setSelectedId(hit.id);
              }
            }}
            placeholder={fr ? 'Filtrer un nœud…' : 'Find node…'}
          />
        </label>

        <div className="kgraph__filters" role="group" aria-label={fr ? 'Types de nœuds' : 'Node types'}>
          {WIKILINK_NODE_KINDS.map(kind => {
            const on = activeKinds.has(kind);
            const count = stats?.byKind[kind] ?? 0;
            return (
              <button
                key={kind}
                type="button"
                className={`kgraph__chip${on ? ' is-on' : ''}`}
                aria-pressed={on}
                onClick={() => toggleKind(kind)}
              >
                <span
                  className={`kgraph__dot${kind === 'unresolved' ? ' kgraph__dot--unresolved' : ''}`}
                  style={kind === 'unresolved' ? undefined : { background: colorForKind(kind, theme) }}
                  aria-hidden="true"
                />
                <span>{kindLabel(kind, fr)}</span>
                {count > 0 && <span className="muted">{count}</span>}
              </button>
            );
          })}
        </div>

        <div className="kgraph__toggles">
          <label className="kgraph__toggle">
            <input type="checkbox" checked={includeOrphans} onChange={e => setIncludeOrphans(e.target.checked)} />
            <span>{fr ? 'Orphelins' : 'Orphans'}</span>
          </label>
          <label className="kgraph__toggle">
            <input type="checkbox" checked={includeUnlinked} onChange={e => setIncludeUnlinked(e.target.checked)} />
            <span>{fr ? 'Mentions' : 'Mentions'}</span>
          </label>
          <label className="kgraph__toggle">
            <input type="checkbox" checked={showLabels} onChange={e => setShowLabels(e.target.checked)} />
            <span>{fr ? 'Titres' : 'Labels'}</span>
          </label>
          {center && (
            <div className="lkg__hop" role="group" aria-label={fr ? 'Profondeur locale' : 'Local hops'}>
              <button type="button" className={hops === 1 ? 'is-on' : undefined} onClick={() => setHops(1)}>
                1-hop
              </button>
              <button type="button" className={hops === 2 ? 'is-on' : undefined} onClick={() => setHops(2)}>
                2-hop
              </button>
              <button type="button" onClick={() => setCenter(null)}>
                {fr ? 'Global' : 'Global'}
              </button>
            </div>
          )}
        </div>

        <div className="kgraph__controls">
          {stats && (
            <span className="kgraph__stats">
              {stats.totalNodes} {fr ? 'nœuds' : 'nodes'} · {stats.explicitEdges} {fr ? 'liens' : 'links'}
              {stats.unlinkedEdges > 0 ? ` · ${stats.unlinkedEdges} ${fr ? 'mentions' : 'mentions'}` : ''}
            </span>
          )}
          <button type="button" className="icon-btn" title={fr ? 'Zoom +' : 'Zoom in'} onClick={() => controlsRef.current?.zoomIn()}>
            <ZoomIn size={15} />
          </button>
          <button type="button" className="icon-btn" title={fr ? 'Zoom −' : 'Zoom out'} onClick={() => controlsRef.current?.zoomOut()}>
            <ZoomOut size={15} />
          </button>
          <button type="button" className="icon-btn" title={fr ? 'Ajuster la vue' : 'Fit view'} onClick={() => controlsRef.current?.fit()}>
            <Maximize2 size={15} />
          </button>
          {!privacy.observer && (
            <button
              type="button"
              className="icon-btn"
              disabled={reindexing}
              title={fr ? 'Réindexer les [[wikilinks]]' : 'Reindex [[wikilinks]]'}
              onClick={() => void handleReindex()}
            >
              <RefreshCw size={14} className={reindexing ? 'spin' : undefined} />
            </button>
          )}
        </div>
      </header>

      <div className="kgraph__stage">
        {!graphRes.data && !graphRes.error ? (
          <p className="kgraph__empty" role="status">
            {fr ? 'Construction du graphe de connaissances…' : 'Building knowledge graph…'}
          </p>
        ) : nodes.length === 0 ? (
          <p className="kgraph__empty">
            {fr ? 'Aucun nœud visible avec ces filtres.' : 'No nodes match the current filters.'}
          </p>
        ) : (
          <ForceGraphCanvas
            nodes={nodes}
            edges={edges}
            centerId={center}
            selectedId={selectedId}
            hoveredId={hoveredId}
            query={query}
            showLabels={showLabels}
            onSelect={n => setSelectedId(n?.id ?? null)}
            onHover={setHoveredId}
            onOpen={n => void openNode(n)}
            controlsRef={controlsRef}
          />
        )}

        <div className="kgraph__legend" aria-hidden="true">
          <span className="kgraph__legend-item">
            <span className="kgraph__dot" style={{ background: colorForKind('wiki', theme) }} /> Wiki
          </span>
          <span className="kgraph__legend-item">
            <span className="kgraph__dot" style={{ background: colorForKind('document', theme) }} /> Doc
          </span>
          <span className="kgraph__legend-item">
            <span className="kgraph__dot" style={{ background: colorForKind('page', theme) }} /> Page
          </span>
          <span className="kgraph__legend-item">
            <span className="kgraph__dot" style={{ background: colorForKind('source', theme) }} /> Source
          </span>
          <span className="kgraph__legend-item">
            <span className="kgraph__dot" style={{ background: colorForKind('project', theme) }} /> {fr ? 'Projet' : 'Project'}
          </span>
          <span className="kgraph__legend-item">
            <span className="kgraph__dot" style={{ background: colorForKind('ticket', theme) }} /> Ticket
          </span>
        </div>

        {selectedNode && (
          <aside className="kgraph__inspector" aria-label={selectedNode.title}>
            <div className="kgraph__inspector-head">
              <div>
                <span className="kgraph__badge">
                  <span
                    className={`kgraph__dot${selectedNode.kind === 'unresolved' ? ' kgraph__dot--unresolved' : ''}`}
                    style={selectedNode.kind === 'unresolved' ? undefined : { background: colorForKind(selectedNode.kind, theme) }}
                  />
                  {kindLabel(selectedNode.kind, fr)}
                </span>
                <div className="kgraph__inspector-title">{selectedNode.title}</div>
              </div>
              <button type="button" className="icon-btn icon-btn--sm" aria-label={fr ? 'Fermer' : 'Close'} onClick={() => setSelectedId(null)}>
                ×
              </button>
            </div>
            {selectedNode.subtitle && <p className="kgraph__inspector-metrics">{selectedNode.subtitle}</p>}
            <p className="kgraph__inspector-metrics">
              {fr
                ? `${selectedNode.inDegree} backlink(s) · ${selectedNode.outDegree} sortant(s) · ${selectedNode.unlinkedMentionCount} mention(s)`
                : `${selectedNode.inDegree} backlinks · ${selectedNode.outDegree} outgoing · ${selectedNode.unlinkedMentionCount} unlinked mentions`}
            </p>
            <div className="kgraph__inspector-actions">
              {selectedNode.url ? (
                <button type="button" className="btn btn--primary btn--sm" onClick={() => void openNode(selectedNode)}>
                  <ExternalLink size={13} aria-hidden="true" />
                  <span>{fr ? 'Ouvrir' : 'Open'}</span>
                </button>
              ) : !privacy.observer ? (
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={creatingGhost}
                  onClick={() => void openNode(selectedNode)}
                >
                  <FilePlus2 size={13} aria-hidden="true" />
                  <span>{fr ? 'Créer cette page' : 'Create page'}</span>
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setCenter(prev => (prev === selectedNode.id ? null : selectedNode.id))}
              >
                <Focus size={13} aria-hidden="true" />
                <span>{center === selectedNode.id ? (fr ? 'Vue globale' : 'Global view') : fr ? 'Graphe local' : 'Local graph'}</span>
              </button>
            </div>
            {selectedNeighbors.length > 0 && (
              <div className="kgraph__neighbors">
                <p className="kgraph__neighbors-title">{fr ? 'Voisins directs' : 'Direct neighbors'}</p>
                <div className="kgraph__neighbors-list">
                  {selectedNeighbors.map(nb => (
                    <button key={nb.id} type="button" className="kgraph__neighbor-btn" onClick={() => setSelectedId(nb.id)}>
                      <span
                        className={`kgraph__dot${nb.kind === 'unresolved' ? ' kgraph__dot--unresolved' : ''}`}
                        style={nb.kind === 'unresolved' ? undefined : { background: colorForKind(nb.kind, theme) }}
                      />
                      <span>{nb.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}

/* ───────────── Compact Embeddable 1-hop / 2-hop Local Graph + Backlinks Widget ───────────── */

export function LocalKnowledgeGraph({
  nodeKey,
  onOpenFullGraph,
}: {
  nodeKey: string;
  onOpenFullGraph?: () => void;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const privacy = usePrivacy();
  const includePrivate = !privacy.observer && privacy.reveal;
  const [hops, setHops] = useState<1 | 2>(1);
  const [tab, setTab] = useState<'incoming' | 'outgoing' | 'unlinked'>('incoming');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [openState, setOpenState] = useStoredChoice('master-board.local-knowledge-graph', 'open', ['open', 'closed'] as const);
  const open = openState === 'open';

  const res = useResource<NodeBacklinksPayload>(
    `wikilinks-node:${nodeKey}:${hops}:${includePrivate ? 1 : 0}`,
    (_, signal) => api.wikilinkNode(nodeKey, { hops, includePrivate }, signal),
  );

  const data = res.data;
  const incoming = data?.incoming ?? [];
  const outgoing = data?.outgoing ?? [];
  const broken = data?.brokenOutgoing ?? [];
  const unlinked = data?.unlinkedMentions ?? [];
  const localNodes = data?.localGraph.nodes ?? [];
  const localEdges = data?.localGraph.edges ?? [];

  const totalCount = incoming.length + outgoing.length + broken.length + unlinked.length;
  // Hide completely when the node has no links at all and data has loaded (principle 11: no empty grey box).
  if (data && totalCount === 0 && localNodes.length <= 1) return null;

  const openEntry = async (entry: WikilinkLinkEntry, dir: 'in' | 'out') => {
    const url = dir === 'in' ? entry.sourceUrl : entry.targetUrl;
    if (url) {
      navigate(url);
      return;
    }
    if (dir === 'out' && !entry.resolved && !isObserver()) {
      const created = await api.createLibraryPage({ title: entry.rawTarget, lang: fr ? 'fr' : 'en' });
      refreshCatalogue();
      navigate(created.url);
    }
  };

  const shownList: { entry: WikilinkLinkEntry; dir: 'in' | 'out' }[] =
    tab === 'incoming'
      ? incoming.map(entry => ({ entry, dir: 'in' as const }))
      : tab === 'outgoing'
        ? [...outgoing, ...broken].map(entry => ({ entry, dir: 'out' as const }))
        : unlinked.map(entry => ({ entry, dir: 'in' as const }));

  return (
    <section className={`lkg${open ? ' is-open' : ''}`} data-local-knowledge-graph="" aria-label={fr ? 'Graphe local & Backlinks' : 'Local Graph & Backlinks'}>
      <header className="lkg__head">
        <button
          type="button"
          className="lkg__toggle"
          aria-expanded={open}
          onClick={() => setOpenState(open ? 'closed' : 'open')}
        >
          {open ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
          <Network size={15} aria-hidden="true" />
          <span>{fr ? 'Graphe local & Wikilinks' : 'Local Graph & Wikilinks'}</span>
          <span className="lkg__counts">
            {incoming.length} {fr ? 'entrants' : 'in'} · {outgoing.length + broken.length} {fr ? 'sortants' : 'out'}
            {unlinked.length > 0 ? ` · ${unlinked.length} ${fr ? 'mentions' : 'mentions'}` : ''}
          </span>
        </button>

        {open && (
          <div className="lkg__head-actions">
            <div className="lkg__hop" role="group" aria-label={fr ? 'Profondeur du voisinage' : 'Neighborhood hops'}>
              <button type="button" className={hops === 1 ? 'is-on' : undefined} onClick={() => setHops(1)}>
                1-hop
              </button>
              <button type="button" className={hops === 2 ? 'is-on' : undefined} onClick={() => setHops(2)}>
                2-hop
              </button>
            </div>
            {onOpenFullGraph && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={onOpenFullGraph}>
                <Network size={13} aria-hidden="true" />
                <span>{fr ? 'Graphe complet' : 'Full graph'}</span>
              </button>
            )}
          </div>
        )}
      </header>

      {open && (
        <div className="lkg__body">
          <div className="lkg__graph">
            {localNodes.length > 0 ? (
              <ForceGraphCanvas
                nodes={localNodes}
                edges={localEdges}
                centerId={nodeKey}
                selectedId={nodeKey}
                hoveredId={hoveredId}
                compact
                onSelect={n => {
                  if (n && n.id !== nodeKey && n.url) navigate(n.url);
                }}
                onHover={setHoveredId}
                onOpen={n => {
                  if (n.url) navigate(n.url);
                }}
              />
            ) : (
              <p className="kgraph__empty">{fr ? 'Chargement du voisinage…' : 'Loading neighborhood…'}</p>
            )}
          </div>

          <div className="lkg__lists">
            <div className="lkg__tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'incoming'}
                className={`lkg__tab${tab === 'incoming' ? ' is-on' : ''}`}
                onClick={() => setTab('incoming')}
              >
                {fr ? `Backlinks (${incoming.length})` : `Backlinks (${incoming.length})`}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'outgoing'}
                className={`lkg__tab${tab === 'outgoing' ? ' is-on' : ''}`}
                onClick={() => setTab('outgoing')}
              >
                {fr ? `Sortants (${outgoing.length + broken.length})` : `Outgoing (${outgoing.length + broken.length})`}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'unlinked'}
                className={`lkg__tab${tab === 'unlinked' ? ' is-on' : ''}`}
                onClick={() => setTab('unlinked')}
              >
                {fr ? `Mentions non liées (${unlinked.length})` : `Unlinked (${unlinked.length})`}
              </button>
            </div>

            {shownList.length === 0 ? (
              <p className="lkg__empty">
                {tab === 'incoming'
                  ? fr
                    ? 'Aucun backlink explicite pour le moment.'
                    : 'No explicit backlinks yet.'
                  : tab === 'outgoing'
                    ? fr
                      ? 'Aucun lien sortant dans cette page.'
                      : 'No outgoing links in this page.'
                    : fr
                      ? 'Aucune mention non liée détectée.'
                      : 'No unlinked mentions detected.'}
              </p>
            ) : (
              <ul className="lkg__list">
                {shownList.map(({ entry, dir }, i) => {
                  const title = dir === 'in' ? entry.sourceTitle : entry.alias || entry.targetTitle;
                  const kind = dir === 'in' ? entry.sourceKind : entry.targetKind;
                  const brokenOut = dir === 'out' && !entry.resolved;
                  return (
                    <li key={`${entry.sourceKey}:${entry.targetKey ?? entry.rawTarget}:${entry.linkKind}:${i}`} className="lkg__item">
                      <div className="lkg__item-row">
                        <button
                          type="button"
                          className={`lkg__item-link${brokenOut ? ' is-broken' : ''}`}
                          onClick={() => void openEntry(entry, dir)}
                        >
                          <span>{brokenOut ? `+ ${title}` : title}</span>
                        </button>
                        <span className="lkg__item-kind">{kindLabel(kind, fr)}</span>
                      </div>
                      {entry.snippet && <p className="lkg__snippet">{entry.snippet}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
