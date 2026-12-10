import { Select } from './Select';
import { useI18n } from '../i18n';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import type { GraphWorkflow, WorkflowGraph } from '../../shared/workflow-graph';
import { Link, paths } from '../router';
import {
  edgePath, focusOf, layoutMap, mapGraph, sharedData, shownStatus, workflowGroup,
  type MapLayout, type PlacedNode, type SharedData, type StatusFilter,
} from '../lib/workflowGraph';
import { Dot, StatusChips } from './WorkflowList';
import { ColumnLayout } from './ColumnLayout';

/*
 * The data map (Owner's mock-up, 29/10): workflows as boxes, data they share as
 * dashed pills, thin lines from writer to data to reader, top to bottom. A click
 * lights up a node's direct links and dims the rest; the panel says what it is
 * in plain words. Data used by one workflow only stays on that workflow's page.
 */

export interface DataMapProps {
  graph: WorkflowGraph;
  /** Selected node: a workflow id or a data id (`data:<label>`). */
  focus: string | null;
  /** "Show only": one workflow and its direct neighbours. */
  only: string | null;
  onFocus: (id: string | null) => void;
  onOnly: (id: string | null) => void;
}

const MIN_WIDTH = 560;

export function DataMap({ graph, focus, only, onFocus, onOnly }: DataMapProps) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [status, setStatus] = useState<StatusFilter>('all');
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(MIN_WIDTH, Math.floor(el.clientWidth)));
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, []);
  const onlyId = only && graph.workflows.some(w => w.id === only && w.described) ? only : null;
  const input = useMemo(() => mapGraph(graph, onlyId), [graph, onlyId]);
  const layout = useMemo(() => layoutMap(input, width), [input, width]);
  const selected = focus && input.nodes.some(n => n.id === focus) ? focus : null;
  const lit = useMemo(() => focusOf(input.edges, selected), [input, selected]);
  const described = useMemo(() => graph.workflows.filter(w => w.described), [graph]);
  const count = (s: StatusFilter) => described.filter(w => s === 'all' || workflowGroup(w) === s).length;

  return (
    <div className="wm">
      <div className="wm-tools">
        <StatusChips value={status} count={count} onChange={setStatus} />
        <label className="wg-select">Show only
          <Select value={onlyId ?? ''} onChange={e => onOnly(e.target.value || null)}>
            <option value="">All workflows</option>
            {described.map(w => <option key={w.id} value={w.id}>{w.title}</option>)}
          </Select>
        </label>
      </div>
      <ColumnLayout column="workflows" className="wm-body" right side={
        selected ? <MapPanel graph={graph} id={selected} onClose={() => onFocus(null)} onFocus={onFocus} onOnly={onOnly} /> : (
          <aside className="wm-panel wm-panel--hint" aria-label="How to read the map">
            <p>Boxes are workflows. Dashed pills are data that two or more workflows share.</p>
            <p>A line goes from the workflow that writes a piece of data to the workflows that read it.</p>
            <p>Click a box or a pill to see what it is.</p>
          </aside>
        )}>
        <div className="wm-canvas" ref={box}>
          <MapCanvas layout={layout} lit={lit} status={status} selected={selected} onFocus={onFocus} />
          <Legend />
        </div>
      </ColumnLayout>
    </div>
  );
}

export function MapCanvas({ layout, lit, status, selected, onFocus }: {
  layout: MapLayout; lit: ReturnType<typeof focusOf>; status: StatusFilter; selected: string | null; onFocus: (id: string | null) => void;
}) {
  const { t } = useI18n();
  const at = new Map(layout.nodes.map(p => [p.node.id, p]));
  const dimmed = (p: PlacedNode) => (lit ? !lit.nodes.has(p.node.id) : false)
    || (status !== 'all' && p.node.kind === 'workflow' && workflowGroup(p.node.workflow) !== status);
  return (
    <div className="wm-map" style={{ width: layout.width, height: layout.height }} onClick={e => { if (e.target === e.currentTarget) onFocus(null); }}>
      <svg className="wm-lines" width={layout.width} height={layout.height} aria-hidden="true">
        <defs>
          <marker id="wm-head" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" /></marker>
        </defs>
        {layout.edges.filter(e => !lit?.edges.has(e.id)).map(e => {
          const a = at.get(e.from), b = at.get(e.to);
          return a && b ? <path key={e.id} d={edgePath(a, b)} className={`wm-line${lit ? ' is-dim' : ''}`} markerEnd="url(#wm-head)" /> : null;
        })}
      </svg>
      {layout.nodes.map(p => {
        const style = { left: p.x, top: p.y, width: p.w, height: p.h };
        const cls = `${dimmed(p) ? ' is-dim' : ''}${selected === p.node.id ? ' is-selected' : ''}`;
        if (p.node.kind === 'workflow') {
          const w = p.node.workflow;
          return (
            <button key={p.node.id} type="button" className={`wm-wf${cls}`} style={style} data-id={w.id} aria-pressed={selected === w.id}
              title={`${w.title}: ${shownStatus(w, t.routines).label}`} onClick={() => onFocus(selected === w.id ? null : w.id)}>
              <Dot status={shownStatus(w).status} /><span className="wm-wf__title">{w.title}</span>
            </button>
          );
        }
        const d = p.node.data;
        return (
          <button key={p.node.id} type="button" className={`wm-data${cls}`} style={style} data-id={d.id} aria-pressed={selected === d.id}
            title={d.info.what || d.label} onClick={() => onFocus(selected === d.id ? null : d.id)}>
            {d.label}
          </button>
        );
      })}
      {lit ? (
        // The lit lines go over the boxes, so a path is never cut by a box it passes behind.
        <svg className="wm-lines wm-lines--lit" width={layout.width} height={layout.height} aria-hidden="true">
          <defs><marker id="wm-head-lit" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" /></marker></defs>
          {layout.edges.filter(e => lit.edges.has(e.id)).map(e => {
            const a = at.get(e.from), b = at.get(e.to);
            return a && b ? <path key={e.id} d={edgePath(a, b)} className="wm-line is-lit" markerEnd="url(#wm-head-lit)" /> : null;
          })}
        </svg>
      ) : null}
    </div>
  );
}

function Legend() {
  return (
    <dl className="wm-legend" aria-label="Legend">
      <div><dt><Dot status="ok" /></dt><dd>Works: its last result was seen.</dd></div>
      <div><dt><Dot status="failed" /></dt><dd>Failed, or its result is missing.</dd></div>
      <div><dt><Dot status="waiting" /></dt><dd>Waiting: running, retrying, or waiting for you.</dd></div>
      <div><dt><Dot status="unknown" /></dt><dd>Grey: the Board cannot read its result yet.</dd></div>
      <div><dt><Dot status="paused" /></dt><dd>Paused: turned off on purpose.</dd></div>
      <div><dt><span className="wm-legend__pill" /></dt><dd>Dashed pill: data shared by workflows.</dd></div>
      <div><dt><span className="wm-legend__line" /></dt><dd>Line: from the workflow that writes to the one that reads.</dd></div>
    </dl>
  );
}

function MapPanel({ graph, id, onClose, onFocus, onOnly }: { graph: WorkflowGraph; id: string; onClose: () => void; onFocus: (id: string) => void; onOnly: (id: string | null) => void }) {
  const byId = new Map(graph.workflows.map(w => [w.id, w]));
  const data = id.startsWith('data:') ? sharedData(graph).find(d => d.id === id) ?? null : null;
  const workflow = data ? null : byId.get(id) ?? null;
  const names = (ids: string[]) => ids.map(x => byId.get(x)).filter((w): w is GraphWorkflow => !!w);
  return (
    <aside className="wm-panel" aria-label={data ? data.label : workflow?.title}>
      <div className="wm-panel__head">
        <p className="wm-panel__kind">{data ? 'Data' : 'Workflow'}</p>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} aria-hidden="true" /></button>
      </div>
      {data ? <DataPanel data={data} writers={names(data.writers)} readers={names(data.readers)} onFocus={onFocus} />
        : workflow ? <WorkflowPanel graph={graph} workflow={workflow} onOnly={onOnly} /> : null}
    </aside>
  );
}

function WorkflowLinks({ list, onFocus }: { list: GraphWorkflow[]; onFocus: (id: string) => void }) {
  return <ul className="wm-who">{list.map(w => <li key={w.id}><button type="button" className="wg-textlink" onClick={() => onFocus(w.id)}><Dot status={shownStatus(w).status} />{w.title}</button></li>)}</ul>;
}

export function DataPanel({ data, writers, readers, onFocus }: { data: SharedData; writers: GraphWorkflow[]; readers: GraphWorkflow[]; onFocus: (id: string) => void }) {
  return (
    <>
      <h2 className="wm-panel__title">{data.label}</h2>
      <p className="wm-panel__what">{data.info.what || 'No plain definition yet.'}</p>
      {data.info.example ? <p className="wm-panel__example"><span>Example</span>{data.info.example}</p> : null}
      <h3 className="wm-panel__h">Written by</h3>
      {writers.length ? <WorkflowLinks list={writers} onFocus={onFocus} /> : <p className="wm-panel__quiet">No workflow writes it.</p>}
      <h3 className="wm-panel__h">Read by</h3>
      {readers.length ? <WorkflowLinks list={readers} onFocus={onFocus} /> : null}
      {data.everyAgent ? <p className="wm-panel__every">{readers.length ? 'and every agent when it starts.' : 'Every agent, when it starts.'}</p> : null}
      {!readers.length && !data.everyAgent ? <p className="wm-panel__quiet">No workflow reads it.</p> : null}
    </>
  );
}

export function WorkflowPanel({ graph, workflow, onOnly }: { graph: WorkflowGraph; workflow: GraphWorkflow; onOnly: (id: string | null) => void }) {
  const { t } = useI18n();
  const shown = shownStatus(workflow, t.routines);
  const steps = graph.steps.filter(s => s.workflowId === workflow.id);
  return (
    <>
      <h2 className="wm-panel__title">{workflow.title}</h2>
      <p className={`wg-state wg-state--${shown.status}`}><Dot status={shown.status} />{shown.label}</p>
      {workflow.enabled === false && workflow.status === 'not-built' ? <p className="wm-panel__reason">{shown.reason}</p> : null}
      {workflow.reason && workflow.status !== 'ok' ? <p className="wm-panel__reason">{workflow.reason}</p> : null}
      <p className="wm-panel__what">{workflow.purpose}</p>
      <h3 className="wm-panel__h">Steps</h3>
      <ol className="wm-steps">{steps.map(s => <li key={s.id}>{s.title}</li>)}</ol>
      <div className="wm-panel__actions">
        <Link to={paths.workflows(workflow.id)} className="btn btn--primary btn--sm">Open workflow<ArrowUpRight size={13} aria-hidden="true" /></Link>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => onOnly(workflow.id)}>Show only this one</button>
      </div>
    </>
  );
}
