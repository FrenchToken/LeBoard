import { boardTimezone } from '../../shared/board-settings';
import { routinesEn } from '../i18n/routines.en';
import type { DataDefinition, GraphRun, GraphStatus, GraphStep, GraphWorkflow, WorkflowGraph, WorkflowPlace } from '../../shared/workflow-graph';

/*
 * The Workflows page (agora 2026-10-29, v5): a list of workflows with their last
 * runs, a data map of the data they share, and one page per workflow. Every word
 * on screen is plain: statuses, places, data labels from the registry's `_data.json`.
 */

/** Status in words. Grey ("Result not recorded") means the Board cannot read its result yet. */
export const STATUS_LABEL: Record<GraphStatus, string> = {
  ok: 'Works', failed: 'Failed', missing: 'Result missing', paused: 'Paused', waiting: 'Waiting',
  unknown: 'Result not recorded', scheduled: 'Not due yet', 'not-built': 'Not built yet',
};
export const ATTENTION: GraphStatus[] = ['failed', 'missing', 'waiting'];

export type StatusFilter = 'all' | 'attention' | 'works' | 'unrecorded';
export const STATUS_FILTERS: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'attention', label: 'Needs attention' }, { id: 'works', label: 'Works' }, { id: 'unrecorded', label: 'Result not recorded' },
];
export function statusGroup(status: GraphStatus): Exclude<StatusFilter, 'all'> | 'other' {
  if (ATTENTION.includes(status)) return 'attention';
  if (status === 'ok' || status === 'scheduled') return 'works';
  if (status === 'unknown') return 'unrecorded';
  return 'other';
}

export type PlaceFilter = 'all' | WorkflowPlace;
export const PLACE_LABEL: Record<WorkflowPlace, string> = { board: 'Board agent', codex: 'Codex cron job', launchd: 'Mac job', cloud: 'Cloud', 'claude-task': 'Claude task' };
export const placeText = (w: Pick<GraphWorkflow, 'where'>) => (w.where ?? []).map(p => PLACE_LABEL[p]).join(' + ') || 'Unknown';

export interface WorkflowFilters { status: StatusFilter; place: PlaceFilter }
export const matches = (w: GraphWorkflow, f: WorkflowFilters) =>
  (f.status === 'all' || workflowGroup(w) === f.status) && (f.place === 'all' || (w.where ?? []).includes(f.place));

/** Needs attention first, then works, then the rest. */
const ROW_RANK: Record<GraphStatus, number> = { failed: 0, missing: 1, waiting: 2, ok: 3, scheduled: 4, unknown: 5, 'not-built': 6, paused: 7 };
export interface WorkflowGroups { main: GraphWorkflow[]; paused: GraphWorkflow[]; other: GraphWorkflow[] }
/** Described workflows by need, paused ones apart, undescribed jobs apart. Ties keep registry order. */
export function groupWorkflows(graph: WorkflowGraph, filters: WorkflowFilters = { status: 'all', place: 'all' }): WorkflowGroups {
  const order = new Map(graph.workflows.map((w, i) => [w.id, i]));
  const sort = (list: GraphWorkflow[]) => [...list].sort((a, b) => ROW_RANK[a.status] - ROW_RANK[b.status] || order.get(a.id)! - order.get(b.id)!);
  const shown = graph.workflows.filter(w => matches(w, filters));
  return {
    main: sort(shown.filter(w => w.described && w.status !== 'paused')),
    paused: sort(shown.filter(w => w.status === 'paused')),
    other: sort(shown.filter(w => !w.described && w.status !== 'paused')),
  };
}

/**
 * What the row shows. A broken workflow under repair is amber "Repairing", not red:
 * the repair worker already handles it. It needs Owner only when the diagnosis says that only he can act: the Board
 * manager then asks him (#610), and the row says so.
 * A last run that finished only in part is amber "Partial", not red: its results exist.
 */
export function shownStatus(w: Pick<GraphWorkflow, 'status' | 'reason' | 'repair'> & Partial<Pick<GraphWorkflow, 'runs' | 'enabled'>>,
  labels: Pick<typeof routinesEn, 'offByDefault' | 'offByDefaultHint' | 'needsYou' | 'needsYouHint' | 'notYetSent' | 'seeCard' | 'sentToManager' | 'youAnswered' | 'awaitingRepair' | 'repairing' | 'noRepairRunning' | 'repairQueued'> = routinesEn): { status: GraphStatus; label: string; reason: string | null; attention: boolean } {
  if (w.enabled === false && w.status === 'not-built') return { status: w.status, label: labels.offByDefault, reason: labels.offByDefaultHint, attention: false };
  const r = w.repair;
  if (r && (w.status === 'failed' || w.status === 'missing')) {
    // #610: the hint says the manager asks him only once the hand-off left; a card on the incident is named instead.
    if (r.state === 'needs-owner' || r.state === 'fix-ready') return { status: 'waiting', label: labels.needsYou, attention: true,
      reason: `${r.text} ${r.askedBy === 'manager' ? (r.answered ? labels.youAnswered : labels.needsYouHint) : r.cardId ? labels.seeCard
        : r.state !== 'needs-owner' ? labels.needsYouHint : !r.delivery || r.delivery === 'not-sent' || r.delivery === 'failed' ? labels.notYetSent : labels.sentToManager}` };
    if (r.state === 'gave-up') return { status: 'paused', label: 'Ignored', reason: r.text, attention: false };
    // The hand-off never reached a manager turn: nobody is repairing it, so it is not "Repairing".
    if (r.state === 'with-manager' && r.delivery === 'failed') return { status: 'failed', label: 'Not delivered', reason: r.text, attention: true };
    if(r.active===true&&r.worker?.state==='started')return { status: 'waiting', label: labels.repairing, reason: r.text, attention: false };
    if(w.runs?.[0]?.result==='partial')return { status: 'waiting', label: 'Partial', reason: w.reason, attention: false };
    return { status: 'waiting', label: labels.awaitingRepair, reason: r.worker?.state==='queued'?labels.repairQueued:labels.noRepairRunning, attention: true };
  }
  if (w.status === 'failed' && w.runs?.[0]?.result === 'partial') return { status: 'waiting', label: 'Partial', reason: w.reason, attention: false };
  return { status: w.status, label: STATUS_LABEL[w.status], reason: w.reason, attention: ATTENTION.includes(w.status) };
}
/** The filter group of a workflow, by what its row shows: one under repair or partial is not "Needs attention". */
export function workflowGroup(w: GraphWorkflow): Exclude<StatusFilter, 'all'> | 'other' {
  const group = statusGroup(w.status);
  return group === 'attention' && !shownStatus(w).attention ? 'other' : group;
}

/** Workflows (not steps) that need attention: failed, result missing or waiting, and not already under repair. Paused ones are a choice, not a problem. */
export function attentionWorkflows(graph: WorkflowGraph): GraphWorkflow[] {
  const { main, other } = groupWorkflows(graph);
  return [...main, ...other].filter(w => shownStatus(w).attention);
}

/* ---------- Runs ---------- */

export type SquareKind = 'ok' | 'failed' | 'amber' | 'running' | 'hollow' | 'empty';
export interface RunSquare { kind: SquareKind; title: string }
export const RUN_WORDS: Record<GraphRun['result'], string> = {
  ok: 'Worked', failed: 'Failed', partial: 'Finished only in part', running: 'Running now', waiting: 'Waiting to retry', unrecorded: 'Result not recorded',
};
/** "Document available · result not recorded" only when a document exists; a run without one reads "Run seen · result not recorded". */
export function runWords(run: GraphRun): string {
  if (run.result === 'unrecorded') return run.document ? 'Document available · result not recorded' : 'Run seen · result not recorded';
  return RUN_WORDS[run.result];
}
export function dayText(at: string | null): string {
  if (!at) return 'Date not recorded';
  const d = new Date(at.length === 10 ? `${at}T12:00:00Z` : at);
  if (Number.isNaN(d.getTime())) return 'Date not recorded';
  const date = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: boardTimezone() }).format(d);
  if (at.length === 10) return date;
  return `${date}, ${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: boardTimezone() }).format(d)}`;
}
/**
 * The last `n` runs as squares, oldest left, newest right. Filled green = worked, red = failed,
 * amber = in part or waiting to retry, grey ring with a dot = running now, hollow = a run seen whose result is not recorded, empty = no run seen.
 */
export function runSquares(runs: GraphRun[] | undefined, n = 7): RunSquare[] {
  const recent = (runs ?? []).slice(0, n).reverse();
  const squares: RunSquare[] = recent.map(run => ({
    kind: run.result === 'ok' ? 'ok' : run.result === 'failed' ? 'failed' : run.result === 'unrecorded' ? 'hollow' : run.result === 'running' ? 'running' : 'amber',
    title: run.at ? `${dayText(run.at)} · ${runWords(run)}` : runWords(run),
  }));
  while (squares.length < n) squares.unshift({ kind: 'empty', title: 'No run seen' });
  return squares;
}

/* ---------- Data ---------- */

export function dataInfo(graph: Pick<WorkflowGraph, 'data'>, name: string): DataDefinition {
  return graph.data?.[name] ?? { label: name, what: '', example: null };
}
export const dataLabel = (graph: Pick<WorkflowGraph, 'data'>, name: string) => dataInfo(graph, name).label;

export interface SharedData {
  /** The plain label: names with the same label are one piece of data. */
  id: string; label: string; names: string[]; info: DataDefinition;
  writers: string[]; readers: string[]; everyAgent: boolean;
}
/**
 * Data used by more than one described workflow (or read by every agent). Data used by one
 * workflow only stays inside that workflow's page. A writer that also reads it counts as a writer.
 */
export function sharedData(graph: WorkflowGraph): SharedData[] {
  const described = new Set(graph.workflows.filter(w => w.described).map(w => w.id));
  const byLabel = new Map<string, SharedData>();
  for (const step of graph.steps) {
    if (!described.has(step.workflowId) || step.status === 'not-built') continue;
    for (const [names, role] of [[step.writes, 'writers'], [step.reads, 'readers']] as const) for (const name of names) {
      const info = dataInfo(graph, name);
      const entry = byLabel.get(info.label) ?? { id: 'data:' + info.label, label: info.label, names: [], info, writers: [], readers: [], everyAgent: false };
      if (!entry.names.includes(name)) entry.names.push(name);
      if (info.what && !entry.info.what) entry.info = info;
      if (info.everyAgent) entry.everyAgent = true;
      if (!entry[role].includes(step.workflowId)) entry[role].push(step.workflowId);
      byLabel.set(info.label, entry);
    }
  }
  return [...byLabel.values()].map(d => ({ ...d, readers: d.readers.filter(r => !d.writers.includes(r)) }))
    .filter(d => d.everyAgent || new Set([...d.writers, ...d.readers]).size > 1);
}

/* ---------- Data map ---------- */

export type MapNode = { id: string; kind: 'workflow'; workflow: GraphWorkflow } | { id: string; kind: 'data'; data: SharedData };
export interface MapEdge { id: string; from: string; to: string }
export interface PlacedNode { node: MapNode; x: number; y: number; w: number; h: number; layer: number }
export interface MapLayout { nodes: PlacedNode[]; edges: MapEdge[]; width: number; height: number }

export const WF_W = 124, WF_H = 48, DATA_H = 36, GAP_X = 12, ROW_H = 80;
/** Pills wrap to two lines past 120 px. */
export const dataWidth = (label: string) => Math.min(120, Math.max(84, Math.round(label.length * 7) + 24));

/** Workflows and shared data on one map; `only` keeps one workflow, its shared data and its direct neighbours. */
export function mapGraph(graph: WorkflowGraph, only: string | null = null): { nodes: MapNode[]; edges: MapEdge[] } {
  let data = sharedData(graph);
  let workflows = graph.workflows.filter(w => w.described);
  if (only) {
    data = data.filter(d => d.writers.includes(only) || d.readers.includes(only));
    const near = new Set([only, ...data.flatMap(d => [...d.writers, ...d.readers])]);
    workflows = workflows.filter(w => near.has(w.id));
  }
  const ids = new Set(workflows.map(w => w.id));
  const nodes: MapNode[] = [...workflows.map(w => ({ id: w.id, kind: 'workflow' as const, workflow: w })), ...data.map(d => ({ id: d.id, kind: 'data' as const, data: d }))];
  const edges: MapEdge[] = [];
  for (const d of data) {
    for (const w of d.writers) if (ids.has(w)) edges.push({ id: `${w}>${d.id}`, from: w, to: d.id });
    for (const r of d.readers) if (ids.has(r)) edges.push({ id: `${d.id}>${r}`, from: d.id, to: r });
  }
  return { nodes, edges };
}

/**
 * A layered top-to-bottom layout: cycles are broken by a depth-first search (a back edge
 * does not push layers), each node goes one layer below its lowest parent, and nodes are
 * ordered by the mean position of their parents. A layer too wide for `width` wraps.
 */
export function layoutMap(input: { nodes: MapNode[]; edges: MapEdge[] }, width: number): MapLayout {
  const { nodes, edges } = input;
  const out = new Map<string, string[]>(), inc = new Map<string, string[]>();
  for (const n of nodes) { out.set(n.id, []); inc.set(n.id, []); }
  for (const e of edges) { out.get(e.from)?.push(e.to); inc.get(e.to)?.push(e.from); }
  // Back edges by DFS, starting from nodes nobody feeds, in input order.
  const state = new Map<string, 0 | 1 | 2>(), back = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const to of out.get(id) ?? []) {
      if (state.get(to) === 1) back.add(`${id}>${to}`);
      else if (!state.get(to)) visit(to);
    }
    state.set(id, 2);
  };
  const roots = nodes.filter(n => (inc.get(n.id) ?? []).length === 0);
  for (const n of [...roots, ...nodes]) if (!state.get(n.id)) visit(n.id);
  const forward = edges.filter(e => !back.has(`${e.from}>${e.to}`));
  const parents = new Map<string, string[]>(nodes.map(n => [n.id, []]));
  for (const e of forward) parents.get(e.to)!.push(e.from);
  const layer = new Map<string, number>();
  const depth = (id: string, seen = new Set<string>()): number => {
    if (layer.has(id)) return layer.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const ps = parents.get(id) ?? [];
    let value = ps.length ? Math.max(...ps.map(p => depth(p, seen))) + 1 : 0;
    // Rows alternate: workflows on even rows, data on odd rows, so a row holds one kind only.
    if ((value % 2 === 1) !== (kind.get(id) === 'data')) value++;
    layer.set(id, value);
    return value;
  };
  const kind = new Map(nodes.map(n => [n.id, n.kind]));
  for (const n of nodes) depth(n.id);
  // A workflow that only feeds others sits just above its first data, not at the top.
  for (const n of nodes) {
    if ((parents.get(n.id) ?? []).length) continue;
    const kids = forward.filter(e => e.from === n.id).map(e => layer.get(e.to)!);
    if (kids.length) layer.set(n.id, Math.max(n.kind === 'data' ? 1 : 0, Math.min(...kids) - 1));
  }
  const byLayer = new Map<number, MapNode[]>();
  for (const n of nodes) { const l = layer.get(n.id)!; byLayer.set(l, [...(byLayer.get(l) ?? []), n]); }
  const size = (n: MapNode) => n.kind === 'workflow' ? { w: WF_W, h: WF_H } : { w: dataWidth(n.data.label), h: DATA_H };
  // Fewer crossings: sweep down (mean position of parents) and up (mean position of children), a few times.
  const layers = [...byLayer.keys()].sort((a, b) => a - b);
  const pos = new Map<string, number>();
  const index = () => { for (const l of layers) byLayer.get(l)!.forEach((n, i) => pos.set(n.id, (i + .5) / byLayer.get(l)!.length)); };
  index();
  const neighbours = (id: string, up: boolean) => edges.filter(e => (up ? e.to === id : e.from === id)).map(e => pos.get(up ? e.from : e.to)!).filter(x => x !== undefined);
  for (let pass = 0; pass < 6; pass++) {
    const up = pass % 2 === 0;
    for (const l of up ? layers : [...layers].reverse()) {
      const list = byLayer.get(l)!, current = new Map(list.map((n, i) => [n.id, i]));
      const key = (n: MapNode) => { const xs = neighbours(n.id, up); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : pos.get(n.id)!; };
      byLayer.set(l, [...list].sort((a, b) => key(a) - key(b) || current.get(a.id)! - current.get(b.id)!));
      byLayer.get(l)!.forEach((n, i) => pos.set(n.id, (i + .5) / byLayer.get(l)!.length));
    }
  }
  const placed: PlacedNode[] = [];
  let row = 0;
  for (const l of layers) {
    const list = byLayer.get(l)!;
    // Wrap a layer wider than the map.
    const lines: MapNode[][] = [[]];
    let used = 0;
    for (const n of list) {
      const w = size(n).w;
      if (lines[lines.length - 1].length && used + GAP_X + w > width) { lines.push([]); used = 0; }
      used += (lines[lines.length - 1].length ? GAP_X : 0) + w;
      lines[lines.length - 1].push(n);
    }
    for (const line of lines) {
      const total = line.reduce((a, n) => a + size(n).w, 0) + GAP_X * (line.length - 1);
      let x = Math.max(0, (width - total) / 2);
      for (const n of line) {
        const { w, h } = size(n);
        placed.push({ node: n, x, y: row * ROW_H + (WF_H - h) / 2, w, h, layer: l });
        x += w + GAP_X;
      }
      row++;
    }
  }
  return { nodes: placed, edges, width, height: Math.max(row, 1) * ROW_H - (ROW_H - WF_H) };
}

/** An SVG path between two placed nodes: bottom of the higher one to the top of the lower one. */
export function edgePath(a: PlacedNode, b: PlacedNode): string {
  const ax = a.x + a.w / 2, bx = b.x + b.w / 2;
  const down = b.y >= a.y;
  const y1 = down ? a.y + a.h : a.y, y2 = down ? b.y : b.y + b.h;
  const bend = Math.max(24, Math.abs(y2 - y1) / 2) * (down ? 1 : -1);
  return `M${ax.toFixed(1)},${y1.toFixed(1)} C${ax.toFixed(1)},${(y1 + bend).toFixed(1)} ${bx.toFixed(1)},${(y2 - bend).toFixed(1)} ${bx.toFixed(1)},${y2.toFixed(1)}`;
}

/** What a click lights up: the node, its direct data or workflows, and the edges between them. */
export function focusOf(edges: MapEdge[], id: string | null): { nodes: Set<string>; edges: Set<string> } | null {
  if (!id) return null;
  const nodes = new Set([id]), lit = new Set<string>();
  for (const e of edges) if (e.from === id || e.to === id) { nodes.add(e.from); nodes.add(e.to); lit.add(e.id); }
  return { nodes, edges: lit };
}

/* ---------- One workflow ---------- */

export type ChainItem = { kind: 'step'; step: GraphStep } | { kind: 'data'; names: string[] };
/**
 * A workflow's own steps in registry order, as one left-to-right chain. Between two
 * steps, the data the first writes and the second reads; an empty list means a plain arrow.
 */
export function workflowChain(graph: WorkflowGraph, workflowId: string): ChainItem[] {
  const steps = graph.steps.filter(s => s.workflowId === workflowId), items: ChainItem[] = [];
  steps.forEach((step, i) => {
    if (i > 0) { const prev = steps[i - 1]; items.push({ kind: 'data', names: prev.writes.filter(w => step.reads.includes(w)) }); }
    items.push({ kind: 'step', step });
  });
  return items;
}

/** What a workflow takes from outside and what it leaves for others or for you. */
export function workflowIO(graph: WorkflowGraph, workflowId: string): { uses: string[]; makes: string[] } {
  const steps = graph.steps.filter(s => s.workflowId === workflowId);
  const written = new Set(steps.flatMap(s => s.writes)), read = new Set(steps.flatMap(s => s.reads));
  const uniq = (names: string[]) => [...new Set(names)];
  return { uses: uniq(steps.flatMap(s => s.reads).filter(r => !written.has(r))), makes: uniq(steps.flatMap(s => s.writes).filter(w => !read.has(w))) };
}

/** `model:gpt-6-luna` → "gpt-6-luna (model)". */
export function actorText(actor: string): string {
  const [kind, ...rest] = actor.split(':'), name = rest.join(':');
  if (kind === 'agent' && name === 'owner') return 'You';
  return kind === 'model' ? `${name} (model)` : kind === 'script' ? `${name} (script)` : kind === 'agent' ? `${name} (agent)` : actor;
}

export function relativeTime(at: string | null, now = Date.now()): string | null {
  if (!at) return null;
  const minutes = Math.round((now - Date.parse(at)) / 60_000);
  if (!Number.isFinite(minutes)) return null;
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

/** A workflow by its own id, or by the Board routine behind it (`/workflows/watch` opens the tech watch). */
export const findWorkflow = (graph: WorkflowGraph, id: string) =>
  graph.workflows.find(w => w.id === id) ?? graph.workflows.find(w => w.routineId === id) ?? null;

/** Recorded error codes in plain words (the same codes the server explains). */
const CAUSES: Record<string, string> = {
  MEMORY_PUBLICATION_PENDING: 'The notes were consolidated but not published.', MEMORY_PREPARATION_ABORTED: 'The consolidator stopped before it read anything.',
  WORK_JOB_FAILED: 'The job stopped with an error.', WORK_MODEL_FAILED: 'The model failed while writing.', WORK_MODEL_TIMEOUT: 'The model took too long.',
  NEWS_JOB_FAILED: 'The job stopped with an error.', READER_SOURCE_ERRORS: 'Some conversations could not be read.', READER_DEFERRED_BATCHES: 'Some batches were left for the next pass.',
  // Evening course (15/11): the same words as the server's receipt reason.
  COURSE_MATERIAL_TOO_LARGE: 'Too much material for one pass — split it.', ROUTINE_PREPARED_SUMMARY_TOO_LARGE: 'Too much material for one pass — split it.',
  COURSE_READER_FAILED: 'The small reader could not summarize the new material.', COURSE_READER_TIMEOUT: 'The small reader took too long.',
  COURSE_READER_INVALID_OUTPUT: 'The small reader returned an unreadable summary.', COURSE_MODEL_FAILED: 'The model failed while consolidating the courses.',
  COURSE_INVALID_OUTPUT: 'The model returned an unreadable proposal.', COURSE_RUN_BUSY: 'Another evening course run was still in progress.',
  CLAUDE_PLAN_LIMIT_REACHED: 'The Claude plan limit was reached.',
};
export function causeText(cause: string | null): string | null {
  if (!cause) return null;
  const c = cause.trim();
  if (CAUSES[c]) return CAUSES[c];
  const exit = c.match(/^(?:CLAUDE|VEILLE)_EXIT_(\d+)$/);
  if (exit) return `The program exited with code ${exit[1]}.`;
  if (/^[A-Z0-9_]+$/.test(c)) return `Recorded error: ${c.toLowerCase().replace(/_/g, ' ')}.`;
  // Notes the server writes when it has nothing to explain are not shown as causes.
  if (/non enregistr|not recorded/i.test(c)) return null;
  return c.length > 200 ? c.slice(0, 199) + '…' : c;
}

/* ---------- Cache ---------- */

let cached: { at: number; graph: Promise<WorkflowGraph> } | null = null;
/** One graph shared by the list, the map and every workflow page; a refresh or 30 s forces a new read. */
export function loadGraph(fetch: (refresh: boolean) => Promise<WorkflowGraph>, refresh = false): Promise<WorkflowGraph> {
  if (!refresh && cached && Date.now() - cached.at < 30_000) return cached.graph;
  const graph = fetch(refresh);
  cached = { at: Date.now(), graph };
  graph.catch(() => { if (cached?.graph === graph) cached = null; });
  return graph;
}

/** A Board run outcome in plain terms (same rule as the server's list squares). */
export function outcomeResult(outcome: string): GraphRun['result'] {
  return outcome === 'complete' ? 'ok' : outcome === 'failed' || outcome === 'interrupted' ? 'failed' : outcome === 'partial' ? 'partial' : outcome === 'running' ? 'running' : outcome === 'retrying' ? 'waiting' : 'unrecorded';
}
/** The document key in a run's output link (`…?document=<key>`). */
export function documentKey(href: string | null | undefined): string | null {
  if (!href) return null;
  try { return new URL(href, 'http://board.local').searchParams.get('document'); } catch { return null; }
}
