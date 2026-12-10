import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent, type WheelEvent } from 'react';
import { ExternalLink, FilePlus2, Folder, GitBranch, Maximize2, Network, Search, ZoomIn, ZoomOut } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { usePrivacy } from '../lib/privacy';
import { refreshCatalogue } from '../lib/catalogue';
import { navigate } from '../router';
import { folderSegments, type LibraryMapEdge, type LibraryMapNode, type LibraryMapPayload } from '../../shared/library-fs';
import { KnowledgeGraphView } from '../components/KnowledgeGraphView';
import '../styles/library-map.css';

type MapLayoutMode = 'structure' | 'graph';

interface RenderNode {
  id: string;
  label: string;
  sublabel?: string;
  kind: 'project' | 'folder' | 'doc';
  doc?: LibraryMapNode;
  x: number;
  y: number;
  radius: number;
  colorClass: string;
}

interface RenderEdge {
  id: string;
  source: string;
  target: string;
  kind: 'hierarchy' | 'parent' | 'link';
}

const KIND_COLOR: Record<string, string> = {
  decision: 'is-decision',
  explanation: 'is-explanation',
  course: 'is-course',
  resource: 'is-source',
  record: 'is-record',
};

/**
 * Pure hierarchical Notion-style left-to-right layout:
 * Project -> Nested Folders -> Root Docs -> Sub-pages.
 */
function buildStructureLayout(
  nodes: readonly LibraryMapNode[],
  edges: readonly LibraryMapEdge[],
  showLinks: boolean,
): { rNodes: RenderNode[]; rEdges: RenderEdge[] } {
  interface TreeNode {
    id: string;
    label: string;
    sublabel?: string;
    kind: 'project' | 'folder' | 'doc';
    doc?: LibraryMapNode;
    children: TreeNode[];
  }

  const byKey = new Map(nodes.map(n => [n.key, n]));
  const childDocs = new Map<string, LibraryMapNode[]>();
  for (const n of nodes) {
    if (n.parentKey && byKey.has(n.parentKey)) {
      const list = childDocs.get(n.parentKey) ?? [];
      list.push(n);
      childDocs.set(n.parentKey, list);
    }
  }

  const makeDocTree = (doc: LibraryMapNode, seen: Set<string>): TreeNode => {
    seen.add(doc.key);
    const kids = (childDocs.get(doc.key) ?? [])
      .filter(c => !seen.has(c.key))
      .map(c => makeDocTree(c, seen));
    return {
      id: doc.key,
      label: doc.title,
      sublabel: doc.folderPath ?? undefined,
      kind: 'doc',
      doc,
      children: kids,
    };
  };

  // Group top-level docs (those whose parentKey isn't in `nodes`) by project -> folderPath
  const projects = new Map<string, { label: string; rootDocs: LibraryMapNode[]; folders: Map<string, TreeNode> }>();
  for (const doc of nodes) {
    if (doc.parentKey && byKey.has(doc.parentKey)) continue;
    const pKey = doc.projectLabel || 'Sans projet';
    let proj = projects.get(pKey);
    if (!proj) {
      proj = { label: pKey, rootDocs: [], folders: new Map() };
      projects.set(pKey, proj);
    }
    proj.rootDocs.push(doc);
  }

  const seenDocs = new Set<string>();
  const forest: TreeNode[] = [];

  for (const [pKey, proj] of [...projects.entries()].sort((a, b) => b[1].rootDocs.length - a[1].rootDocs.length)) {
    const pNode: TreeNode = { id: `proj:${pKey}`, label: proj.label, kind: 'project', children: [] };
    const folderNodes = new Map<string, TreeNode>();

    const ensureFolder = (path: string): TreeNode => {
      const existing = folderNodes.get(path);
      if (existing) return existing;
      const segs = folderSegments(path);
      let parent = pNode;
      let acc = '';
      for (const seg of segs) {
        acc = acc ? `${acc}/${seg}` : seg;
        let f = folderNodes.get(acc);
        if (!f) {
          f = { id: `fold:${pKey}:${acc}`, label: seg, kind: 'folder', children: [] };
          folderNodes.set(acc, f);
          parent.children.push(f);
        }
        parent = f;
      }
      return parent;
    };

    for (const doc of proj.rootDocs) {
      if (seenDocs.has(doc.key)) continue;
      const tNode = makeDocTree(doc, seenDocs);
      if (doc.folderPath) {
        ensureFolder(doc.folderPath).children.push(tNode);
      } else {
        pNode.children.push(tNode);
      }
    }
    forest.push(pNode);
  }

  const rNodes: RenderNode[] = [];
  const rEdges: RenderEdge[] = [];
  const COL_X = 240;
  const ROW_Y = 58;
  let nextRow = 0;

  const place = (node: TreeNode, depth: number, parentId: string | null): number => {
    let y: number;
    if (!node.children.length) {
      y = nextRow * ROW_Y;
      nextRow += 1;
    } else {
      const ys = node.children.map(child => place(child, depth + 1, node.id));
      y = (ys[0] + ys[ys.length - 1]) / 2;
    }
    const radius = node.kind === 'project' ? 14 : node.kind === 'folder' ? 10 : Math.min(13, 7 + Math.sqrt((node.doc?.inDegree ?? 0) + (node.doc?.outDegree ?? 0)));
    const colorClass = node.kind === 'project'
      ? 'is-project'
      : node.kind === 'folder'
        ? 'is-folder'
        : KIND_COLOR[node.doc?.kind ?? 'explanation'] ?? 'is-explanation';
    rNodes.push({
      id: node.id,
      label: node.label,
      sublabel: node.sublabel,
      kind: node.kind,
      doc: node.doc,
      x: depth * COL_X + 80,
      y: y + 60,
      radius,
      colorClass,
    });
    if (parentId) {
      rEdges.push({
        id: `h:${parentId}->${node.id}`,
        source: parentId,
        target: node.id,
        kind: node.kind === 'doc' && byKey.has(parentId) ? 'parent' : 'hierarchy',
      });
    }
    return y;
  };

  for (const root of forest) {
    place(root, 0, null);
    nextRow += 0.9;
  }

  if (showLinks) {
    const present = new Set(rNodes.map(n => n.id));
    for (const edge of edges) {
      if (edge.kind === 'link' && present.has(edge.source) && present.has(edge.target)) {
        rEdges.push({ id: `l:${edge.source}->${edge.target}`, source: edge.source, target: edge.target, kind: 'link' });
      }
    }
  }

  return { rNodes, rEdges };
}

/**
 * Deterministic Obsidian-style spring-force layout clustering connected documents & projects.
 */
function buildObsidianGraphLayout(
  nodes: readonly LibraryMapNode[],
  edges: readonly LibraryMapEdge[],
): { rNodes: RenderNode[]; rEdges: RenderEdge[] } {
  const n = nodes.length;
  if (!n) return { rNodes: [], rEdges: [] };

  // Deterministic initial positions grouped by project around a circle
  const projects = [...new Set(nodes.map(node => node.projectLabel))];
  const projAngle = new Map(projects.map((p, i) => [p, (i / Math.max(1, projects.length)) * Math.PI * 2]));

  const pos = nodes.map((node, i) => {
    const base = projAngle.get(node.projectLabel) ?? 0;
    const jitter = ((i * 2654435761) % 1000) / 1000;
    const angle = base + (jitter - 0.5) * 0.9;
    const dist = 120 + (i % 7) * 34;
    return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist, vx: 0, vy: 0 };
  });

  const idxByKey = new Map(nodes.map((node, i) => [node.key, i]));
  const linkPairs: { a: number; b: number; strong: boolean }[] = [];
  for (const e of edges) {
    const a = idxByKey.get(e.source);
    const b = idxByKey.get(e.target);
    if (a !== undefined && b !== undefined && a !== b) {
      linkPairs.push({ a, b, strong: e.kind === 'parent' });
    }
  }

  const iterations = Math.min(120, n > 140 ? 60 : 120);
  const repulsion = 4200;
  for (let iter = 0; iter < iterations; iter++) {
    const alpha = 1 - iter / iterations;
    // Repulsion
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = pos[j].x - pos[i].x || 0.01;
        const dy = pos[j].y - pos[i].y || 0.01;
        const d2 = Math.max(400, dx * dx + dy * dy);
        const f = (repulsion / d2) * alpha;
        const d = Math.sqrt(d2);
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        pos[i].vx -= fx; pos[i].vy -= fy;
        pos[j].vx += fx; pos[j].vy += fy;
      }
    }
    // Spring edges
    for (const edge of linkPairs) {
      const dx = pos[edge.b].x - pos[edge.a].x;
      const dy = pos[edge.b].y - pos[edge.a].y;
      const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const targetDist = edge.strong ? 85 : 130;
      const k = edge.strong ? 0.09 : 0.045;
      const f = (d - targetDist) * k * alpha;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      pos[edge.a].vx += fx; pos[edge.a].vy += fy;
      pos[edge.b].vx -= fx; pos[edge.b].vy -= fy;
    }
    // Gentle center + project cluster gravity
    for (let i = 0; i < n; i++) {
      const a = projAngle.get(nodes[i].projectLabel) ?? 0;
      const cx = Math.cos(a) * 140;
      const cy = Math.sin(a) * 140;
      pos[i].vx += (cx - pos[i].x) * 0.012 * alpha;
      pos[i].vy += (cy - pos[i].y) * 0.012 * alpha;
      pos[i].x += pos[i].vx * 0.65;
      pos[i].y += pos[i].vy * 0.65;
      pos[i].vx *= 0.6;
      pos[i].vy *= 0.6;
    }
  }

  const rNodes: RenderNode[] = nodes.map((doc, i) => ({
    id: doc.key,
    label: doc.title,
    sublabel: doc.folderPath ?? doc.projectLabel,
    kind: 'doc',
    doc,
    x: pos[i].x,
    y: pos[i].y,
    radius: Math.min(16, 7 + Math.sqrt(doc.inDegree + doc.outDegree) * 2.2),
    colorClass: KIND_COLOR[doc.kind] ?? 'is-explanation',
  }));

  const rEdges: RenderEdge[] = edges.map(e => ({
    id: `${e.kind}:${e.source}->${e.target}`,
    source: e.source,
    target: e.target,
    kind: e.kind === 'parent' ? 'parent' : 'link',
  }));

  return { rNodes, rEdges };
}

export function LibraryMap({
  onOpenUrl,
  onMutated,
  initialLayout = 'structure',
}: {
  onOpenUrl: (url: string) => void;
  onMutated: () => void;
  initialLayout?: MapLayoutMode;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const privacy = usePrivacy();
  const includePrivate = !privacy.observer && privacy.reveal;
  const mapRes = useResource<LibraryMapPayload>(
    `library-map:${includePrivate ? 'all' : 'public'}`,
    (_, signal) => api.libraryMap(includePrivate, signal),
  );

  const [layout, setLayout] = useState<MapLayoutMode>(initialLayout);
  useEffect(() => { setLayout(initialLayout); }, [initialLayout]);
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [showLinks, setShowLinks] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [newSubTitle, setNewSubTitle] = useState('');
  const [creatingSub, setCreatingSub] = useState(false);

  // Pan & zoom state
  const [view, setView] = useState({ x: 40, y: 40, scale: 0.9 });
  const dragRef = useRef<{ mode: 'pan' | 'node'; nodeId?: string; startX: number; startY: number; origX: number; origY: number } | null>(null);
  const [overrides, setOverrides] = useState<Record<string, { x: number; y: number }>>({});
  const svgRef = useRef<SVGSVGElement>(null);

  const projects = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of mapRes.data?.nodes ?? []) {
      counts.set(n.projectLabel, (counts.get(n.projectLabel) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [mapRes.data?.nodes]);

  const scopedData = useMemo(() => {
    const allNodes = mapRes.data?.nodes ?? [];
    const allEdges = mapRes.data?.edges ?? [];
    const nodes = projectFilter === 'all' ? allNodes : allNodes.filter(n => n.projectLabel === projectFilter);
    const keep = new Set(nodes.map(n => n.key));
    const edges = allEdges.filter(e => keep.has(e.source) && keep.has(e.target));
    return { nodes, edges };
  }, [mapRes.data, projectFilter]);

  const computed = useMemo(() => {
    return layout === 'structure'
      ? buildStructureLayout(scopedData.nodes, scopedData.edges, showLinks)
      : buildObsidianGraphLayout(scopedData.nodes, showLinks ? scopedData.edges : scopedData.edges.filter(e => e.kind === 'parent'));
  }, [scopedData, layout, showLinks]);

  useEffect(() => { setOverrides({}); }, [layout, projectFilter, mapRes.data?.generatedAt]);

  const rNodes = useMemo(
    () => computed.rNodes.map(n => (overrides[n.id] ? { ...n, x: overrides[n.id].x, y: overrides[n.id].y } : n)),
    [computed.rNodes, overrides],
  );
  const byId = useMemo(() => new Map(rNodes.map(n => [n.id, n])), [rNodes]);

  const fitView = useCallback(() => {
    const el = svgRef.current;
    if (!el || !rNodes.length) return;
    const rect = el.getBoundingClientRect();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of rNodes) {
      minX = Math.min(minX, n.x - 100);
      maxX = Math.max(maxX, n.x + 180);
      minY = Math.min(minY, n.y - 40);
      maxY = Math.max(maxY, n.y + 40);
    }
    const w = Math.max(200, maxX - minX);
    const h = Math.max(200, maxY - minY);
    const scale = Math.max(0.3, Math.min(1.15, Math.min((rect.width - 48) / w, (rect.height - 48) / h)));
    setView({
      scale,
      x: (rect.width - w * scale) / 2 - minX * scale,
      y: (rect.height - h * scale) / 2 - minY * scale,
    });
  }, [rNodes]);

  useEffect(() => {
    const timer = window.setTimeout(fitView, 30);
    return () => window.clearTimeout(timer);
  }, [layout, projectFilter, mapRes.data?.generatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const neighbors = useMemo(() => {
    const focus = hoveredId ?? selectedId;
    if (!focus) return null;
    const set = new Set<string>([focus]);
    for (const e of computed.rEdges) {
      if (e.source === focus) set.add(e.target);
      if (e.target === focus) set.add(e.source);
    }
    return set;
  }, [hoveredId, selectedId, computed.rEdges]);

  const qLow = query.trim().toLowerCase();
  const selectedNode = selectedId ? byId.get(selectedId) ?? null : null;

  const onWheel = (e: WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.9;
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    setView(v => {
      const nextScale = Math.max(0.22, Math.min(2.6, v.scale * factor));
      const ratio = nextScale / v.scale;
      return { scale: nextScale, x: mx - (mx - v.x) * ratio, y: my - (my - v.y) * ratio };
    });
  };

  const onBgDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if ((e.target as Element).closest('[data-map-node]')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { mode: 'pan', startX: e.clientX, startY: e.clientY, origX: view.x, origY: view.y };
  };

  const onNodeDown = (e: PointerEvent<SVGGElement>, node: RenderNode) => {
    e.stopPropagation();
    setSelectedId(node.id);
    dragRef.current = { mode: 'node', nodeId: node.id, startX: e.clientX, startY: e.clientY, origX: node.x, origY: node.y };
  };

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.mode === 'pan') {
      setView(v => ({ ...v, x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) }));
    } else if (d.nodeId) {
      const nx = d.origX + (e.clientX - d.startX) / view.scale;
      const ny = d.origY + (e.clientY - d.startY) / view.scale;
      setOverrides(prev => ({ ...prev, [d.nodeId!]: { x: nx, y: ny } }));
    }
  };

  const onUp = () => { dragRef.current = null; };

  const handleCreateSubpage = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedNode?.doc || !newSubTitle.trim() || creatingSub) return;
    setCreatingSub(true);
    try {
      const created = await api.createLibraryPage({
        title: newSubTitle.trim(),
        parentKey: selectedNode.doc.key,
        folderPath: selectedNode.doc.folderPath ?? null,
        project: selectedNode.doc.project ?? null,
        localProject: selectedNode.doc.localProjectIds[0] ?? null,
        lang: fr ? 'fr' : 'en',
      });
      setNewSubTitle('');
      refreshCatalogue();
      onMutated();
      mapRes.reload();
      setSelectedId(created.key);
    } finally {
      setCreatingSub(false);
    }
  };

  const linkCount = scopedData.edges.filter(e => e.kind === 'link').length;
  const parentCount = scopedData.edges.filter(e => e.kind === 'parent').length;

  if (layout === 'graph') {
    return (
      <section className="lmap lmap--knowledge" aria-label={fr ? 'Graphe de connaissances Obsidian' : 'Obsidian Knowledge Graph'}>
        <header className="lmap__bar">
          <div className="lmap__group">
            <button type="button" className="lmap__pill" onClick={() => setLayout('structure')}>
              <GitBranch size={14} aria-hidden="true" />
              <span>{fr ? 'Structure (Notion)' : 'Structure (Notion)'}</span>
            </button>
            <button type="button" className="lmap__pill is-on" onClick={() => setLayout('graph')}>
              <Network size={14} aria-hidden="true" />
              <span>{fr ? 'Graphe (Obsidian)' : 'Graph (Obsidian)'}</span>
            </button>
          </div>
        </header>
        <div className="lmap__stage lmap__stage--knowledge">
          <KnowledgeGraphView onOpenUrl={onOpenUrl} />
        </div>
      </section>
    );
  }

  return (
    <section className="lmap" aria-label={fr ? 'Carte de la Bibliothèque' : 'Library Map'}>
      <header className="lmap__bar">
        <div className="lmap__group">
          <button type="button" className="lmap__pill is-on" onClick={() => setLayout('structure')}>
            <GitBranch size={14} aria-hidden="true" />
            <span>{fr ? 'Structure (Notion)' : 'Structure (Notion)'}</span>
          </button>
          <button type="button" className="lmap__pill" onClick={() => setLayout('graph')}>
            <Network size={14} aria-hidden="true" />
            <span>{fr ? 'Graphe (Obsidian)' : 'Graph (Obsidian)'}</span>
          </button>
        </div>

        <select
          className="lmap__select"
          aria-label={fr ? 'Filtrer par projet' : 'Filter by project'}
          value={projectFilter}
          onChange={e => setProjectFilter(e.target.value)}
        >
          <option value="all">{fr ? `Tous les projets (${mapRes.data?.nodes.length ?? 0})` : `All projects (${mapRes.data?.nodes.length ?? 0})`}</option>
          {projects.map(([name, count]) => (
            <option key={name} value={name}>{name} ({count})</option>
          ))}
        </select>

        <label className="lmap__search">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={fr ? 'Surligner un doc…' : 'Highlight doc…'}
          />
        </label>

        <label className="lmap__toggle">
          <input type="checkbox" checked={showLinks} onChange={e => setShowLinks(e.target.checked)} />
          <span>{fr ? `Liens (${linkCount})` : `Links (${linkCount})`}</span>
        </label>

        <span className="lmap__stats">
          {scopedData.nodes.length} {fr ? 'docs' : 'docs'} · {parentCount} {fr ? 'sous-pages' : 'sub-pages'}
        </span>

        <div className="lmap__zoom">
          <button type="button" className="icon-btn" title={fr ? 'Zoom +' : 'Zoom in'} onClick={() => setView(v => ({ ...v, scale: Math.min(2.6, v.scale * 1.2) }))}><ZoomIn size={15} /></button>
          <button type="button" className="icon-btn" title={fr ? 'Zoom −' : 'Zoom out'} onClick={() => setView(v => ({ ...v, scale: Math.max(0.22, v.scale / 1.2) }))}><ZoomOut size={15} /></button>
          <button type="button" className="icon-btn" title={fr ? 'Ajuster' : 'Fit to view'} onClick={fitView}><Maximize2 size={15} /></button>
        </div>
      </header>

      <div className="lmap__stage">
        {!mapRes.data && !mapRes.error ? (
          <p className="lmap__empty" role="status">{fr ? 'Construction de la carte…' : 'Building map…'}</p>
        ) : scopedData.nodes.length === 0 ? (
          <p className="lmap__empty">{fr ? 'Aucun document dans ce filtre.' : 'No documents in this filter.'}</p>
        ) : (
          <svg
            ref={svgRef}
            className="lmap__svg"
            onWheel={onWheel}
            onPointerDown={onBgDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            <g transform={`translate(${view.x}, ${view.y}) scale(${view.scale})`}>
              {computed.rEdges.map(edge => {
                const a = byId.get(edge.source);
                const b = byId.get(edge.target);
                if (!a || !b) return null;
                const dimmed = neighbors && !(neighbors.has(edge.source) && neighbors.has(edge.target));
                if (layout === 'structure' && edge.kind !== 'link') {
                  const midX = (a.x + b.x) / 2;
                  return (
                    <path
                      key={edge.id}
                      d={`M ${a.x} ${a.y} C ${midX} ${a.y}, ${midX} ${b.y}, ${b.x} ${b.y}`}
                      className={`lmap__edge is-${edge.kind}${dimmed ? ' is-dim' : ''}`}
                    />
                  );
                }
                return (
                  <line
                    key={edge.id}
                    x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                    className={`lmap__edge is-${edge.kind}${dimmed ? ' is-dim' : ''}`}
                  />
                );
              })}

              {rNodes.map(node => {
                const isSelected = selectedId === node.id;
                const isMatch = qLow ? node.label.toLowerCase().includes(qLow) : false;
                const dimmed = (neighbors && !neighbors.has(node.id)) || (qLow && !isMatch);
                const short = node.label.length > 34 ? `${node.label.slice(0, 33)}…` : node.label;
                return (
                  <g
                    key={node.id}
                    data-map-node={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    className={`lmap__node ${node.colorClass}${isSelected ? ' is-selected' : ''}${isMatch ? ' is-match' : ''}${dimmed ? ' is-dim' : ''}`}
                    onPointerDown={e => onNodeDown(e, node)}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId(prev => (prev === node.id ? null : prev))}
                    onDoubleClick={() => { if (node.doc) onOpenUrl(node.doc.url); }}
                  >
                    {node.kind === 'project' ? (
                      <rect x={-12} y={-12} width={24} height={24} rx={6} className="lmap__shape" />
                    ) : node.kind === 'folder' ? (
                      <rect x={-9} y={-9} width={18} height={18} rx={4} className="lmap__shape" />
                    ) : (
                      <circle r={node.radius} className="lmap__shape" />
                    )}
                    <text x={node.radius + 7} y={4} className="lmap__label">{short}</text>
                  </g>
                );
              })}
            </g>
          </svg>
        )}

        {selectedNode && selectedNode.doc && (
          <aside className="lmap__card" aria-label={selectedNode.doc.title}>
            <div className="lmap__card-head">
              <strong>{selectedNode.doc.title}</strong>
              <button type="button" className="icon-btn icon-btn--sm" onClick={() => setSelectedId(null)} aria-label="Fermer">×</button>
            </div>
            <p className="lmap__card-meta">
              <span>{selectedNode.doc.projectLabel}</span>
              {selectedNode.doc.folderPath && <><Folder size={12} aria-hidden="true" /><span>{selectedNode.doc.folderPath}</span></>}
            </p>
            <p className="lmap__card-links">
              {fr
                ? `${selectedNode.doc.inDegree} lien(s) entrant(s) · ${selectedNode.doc.outDegree} sortant(s)`
                : `${selectedNode.doc.inDegree} incoming · ${selectedNode.doc.outDegree} outgoing`}
            </p>
            <div className="lmap__card-actions">
              <button type="button" className="btn btn--primary btn--sm" onClick={() => onOpenUrl(selectedNode.doc!.url)}>
                <ExternalLink size={13} aria-hidden="true" />
                <span>{fr ? 'Ouvrir le document' : 'Open document'}</span>
              </button>
              {selectedNode.doc.parentKey && byId.get(selectedNode.doc.parentKey)?.doc && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => navigate(byId.get(selectedNode.doc!.parentKey!)!.doc!.url)}
                >
                  {fr ? 'Aller au parent ↑' : 'Go to parent ↑'}
                </button>
              )}
            </div>
            {!privacy.observer && (
              <form className="lmap__subform" onSubmit={e => void handleCreateSubpage(e)}>
                <input
                  type="text"
                  value={newSubTitle}
                  disabled={creatingSub}
                  placeholder={fr ? '+ Imbriquer une sous-page…' : '+ Nest a sub-page…'}
                  onChange={e => setNewSubTitle(e.target.value)}
                />
                <button type="submit" className="btn btn--sm btn--secondary" disabled={creatingSub || !newSubTitle.trim()}>
                  <FilePlus2 size={13} aria-hidden="true" />
                </button>
              </form>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}
