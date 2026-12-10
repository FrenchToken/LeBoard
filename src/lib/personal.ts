import { boardTimezone } from '../../shared/board-settings';
import type { LearningAction, LearningSkill, PersonalText, WorkflowDefinition, WorkflowStage } from '../../shared/personal';
import type { Locale } from '../i18n/locale';

/*
 * Pure readings of the learning and workflow projections. Nothing here
 * invents a value: an unknown level stays unknown, a status is kept as
 * written, and a stage graph draws only the edges the definition or an
 * observation reports.
 */

export const personalText = (text: PersonalText, locale: Locale) => text[locale] || text.en || text.fr;

/* ───────────── Learning ───────────── */

/*
 * A status is closed only when it says the action is settled: done,
 * cancelled, or replaced/redirected into another action. It is matched on its
 * first word, accents and case aside, so "Remplacée par l'essai B" closes,
 * while "à préparer", "to-prepare", "reportée", "déplacée" (rescheduled) and
 * "pas faite" stay open.
 */
const CLOSED_WORDS = new Set([
  // Done.
  'done', 'complete', 'completed', 'finished', 'closed', 'resolved', 'validated', 'passed',
  'fait', 'faite', 'faits', 'faites', 'fini', 'finie', 'finis', 'finies', 'termine', 'terminee', 'termines', 'terminees',
  'accompli', 'accomplie', 'valide', 'validee', 'reussi', 'reussie', 'clos', 'cloture', 'cloturee',
  // Cancelled or dropped.
  'cancelled', 'canceled', 'skipped', 'abandoned', 'dropped', 'obsolete',
  'annule', 'annulee', 'annules', 'annulees', 'abandonne', 'abandonnee', 'supprime', 'supprimee', 'ignore', 'ignoree',
  // Replaced or redirected: the plan carries on in another action.
  'replaced', 'superseded', 'redirected', 'merged',
  'remplace', 'remplacee', 'remplaces', 'remplacees', 'redirige', 'redirigee', 'fusionne', 'fusionnee',
]);
const CLOSED_PHRASES = new Set(['won t do', 'wont do', 'not needed', 'sans objet']);
/** Combining marks, as NFD separates them from their letters. */
const DIACRITICS = /\p{M}/gu;

/** Lower case, no accents, words separated by single spaces. */
const words = (status: string) => status.normalize('NFD').replace(DIACRITICS, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function isClosedStatus(status: string): boolean {
  const text = words(status);
  return CLOSED_WORDS.has(text.split(' ')[0] ?? '') || CLOSED_PHRASES.has(text);
}

/** A known level on the registry's scale: assessed or estimated with a number. "Not assessed" and a missing number are never zero. */
export const knownLevel = (skill: LearningSkill): number | null =>
  skill.assessment !== 'unassessed' && typeof skill.level === 'number' && Number.isFinite(skill.level) ? skill.level : null;

const PARIS_DAY = () => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' });
/** The Paris calendar day of a timestamp (`YYYY-MM-DD`), like the daily counts the sources keep. */
export function parisDay(iso: string): string | null {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : PARIS_DAY().format(new Date(time));
}

/** The plan day of an action date: a `YYYY-MM-DD` as written, a timestamp as its Paris day, anything else none. */
export function actionDay(date: string | null): string | null {
  if (!date) return null;
  const value = date.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return parisDay(value);
}

export interface ActionPlan {
  /** The Paris day of the snapshot's read (`observedAt`), the reference for "today". */
  sourceDay: string | null;
  /** Open, planned for the source day, in the plan's order. */
  today: LearningAction[];
  /** Open, planned after it, soonest first, then the plan's order. */
  upcoming: LearningAction[];
  /** Open, planned before it and never settled: backlog, most recent first. Never offered as the next step. */
  overdue: LearningAction[];
  /** Open, without a readable date, in the plan's order. Never offered as the next step. */
  undated: LearningAction[];
  /** The next step: today's first action, else the soonest upcoming one; null when neither exists. */
  next: LearningAction | null;
  /** Every open action for one list: today, upcoming, undated, then the backlog. */
  ordered: LearningAction[];
}

/**
 * Sorts open actions around the day the sources were read. The plan is never
 * changed: an unresolved older action stays in the backlog as written, it is
 * just not called the next assignment. Without a readable source day, nothing
 * can be "today" or "overdue": dated actions are all upcoming, by date.
 */
export function planActions(actions: LearningAction[], observedAt: string): ActionPlan {
  const sourceDay = parisDay(observedAt);
  const open = actions.map((action, index) => ({ action, index, day: actionDay(action.date) })).filter(({ action }) => !isClosedStatus(action.status));
  type Entry = (typeof open)[number];
  const soonest = (a: Entry, b: Entry) => (a.day! < b.day! ? -1 : a.day! > b.day! ? 1 : 0) || a.index - b.index;
  const latest = (a: Entry, b: Entry) => (a.day! > b.day! ? -1 : a.day! < b.day! ? 1 : 0) || a.index - b.index;
  const today = open.filter(entry => entry.day !== null && sourceDay !== null && entry.day === sourceDay);
  const upcoming = open.filter(entry => entry.day !== null && (sourceDay === null || entry.day > sourceDay)).sort(soonest);
  const overdue = open.filter(entry => entry.day !== null && sourceDay !== null && entry.day < sourceDay).sort(latest);
  const undated = open.filter(entry => entry.day === null);
  const plain = (list: Entry[]) => list.map(entry => entry.action);
  return {
    sourceDay, today: plain(today), upcoming: plain(upcoming), overdue: plain(overdue), undated: plain(undated),
    next: today[0]?.action ?? upcoming[0]?.action ?? null,
    ordered: plain([...today, ...upcoming, ...undated, ...overdue]),
  };
}

/** Every day from the first recorded one to the last, at most `max` days back from the last; a day absent from the counts is "none recorded". */
export function dayRange(days: string[], max = 42): string[] {
  const sorted = [...new Set(days)].filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort();
  if (!sorted.length) return [];
  const last = Date.parse(`${sorted[sorted.length - 1]}T12:00:00Z`);
  const first = Math.max(Date.parse(`${sorted[0]}T12:00:00Z`), last - (max - 1) * 86_400_000);
  const out: string[] = [];
  for (let at = first; at <= last; at += 86_400_000) out.push(new Date(at).toISOString().slice(0, 10));
  return out;
}

/* ───────────── Workflow stages ───────────── */

export const NODE_W = 196;
export const NODE_H = 72;
const GAP_X = 56;
const GAP_Y = 18;

export interface StageNode { stage: WorkflowStage; x: number; y: number; layer: number }
export interface StageEdge { from: string; to: string; basis: 'definition' | 'observation'; path: string }
export interface StageLayout {
  nodes: StageNode[];
  edges: StageEdge[];
  width: number;
  height: number;
  /** Stages each stage leads to, by the reported edges. */
  next: Map<string, string[]>;
  linked: boolean;
}

/**
 * Columns by longest reported path from a stage with no incoming edge; within
 * a column, the definition's own order. A loop in the reported edges is drawn
 * but not followed for placement. Without any edge, stages sit in one row in
 * their defined order and no arrow is drawn.
 */
export function layoutStages(workflow: WorkflowDefinition): StageLayout {
  const stages = workflow.stages;
  const order = new Map(stages.map((stage, index) => [stage.id, index] as const));
  const edges = workflow.edges.filter(edge => order.has(edge.from) && order.has(edge.to) && edge.from !== edge.to);
  const incoming = new Map<string, string[]>();
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    incoming.set(edge.to, [...(incoming.get(edge.to) ?? []), edge.from]);
    next.set(edge.from, [...new Set([...(next.get(edge.from) ?? []), edge.to])]);
  }
  const layerOf = new Map<string, number>();
  const visit = (id: string, trail: Set<string>): number => {
    const known = layerOf.get(id);
    if (known !== undefined) return known;
    let layer = 0;
    for (const from of incoming.get(id) ?? []) {
      if (trail.has(from)) continue;
      layer = Math.max(layer, visit(from, new Set(trail).add(from)) + 1);
    }
    layerOf.set(id, layer);
    return layer;
  };
  if (edges.length) stages.forEach(stage => visit(stage.id, new Set([stage.id])));
  else stages.forEach((stage, index) => layerOf.set(stage.id, index));

  const rows = new Map<number, number>();
  const nodes: StageNode[] = [...stages]
    .sort((a, b) => (layerOf.get(a.id)! - layerOf.get(b.id)!) || (order.get(a.id)! - order.get(b.id)!))
    .map(stage => {
      const layer = layerOf.get(stage.id)!;
      const row = rows.get(layer) ?? 0;
      rows.set(layer, row + 1);
      return { stage, layer, x: layer * (NODE_W + GAP_X), y: row * (NODE_H + GAP_Y) };
    });
  const at = new Map(nodes.map(node => [node.stage.id, node] as const));
  const drawn: StageEdge[] = edges.map(edge => {
    const a = at.get(edge.from)!;
    const b = at.get(edge.to)!;
    const x1 = a.x + NODE_W;
    const y1 = a.y + NODE_H / 2;
    const x2 = b.x;
    const y2 = b.y + NODE_H / 2;
    // Forward: a smooth curve. Backward or same column: around below, so it never hides a stage.
    const path = x2 > x1
      ? `M ${x1} ${y1} C ${x1 + GAP_X / 2} ${y1}, ${x2 - GAP_X / 2} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1 + 40} ${y1 + NODE_H}, ${x2 - 40} ${y2 + NODE_H}, ${x2} ${y2}`;
    return { from: edge.from, to: edge.to, basis: edge.basis, path };
  });
  const width = nodes.reduce((max, node) => Math.max(max, node.x + NODE_W), 0);
  // Room below for an edge that goes back around.
  const loops = edges.some(edge => at.get(edge.to)!.x <= at.get(edge.from)!.x);
  const height = nodes.reduce((max, node) => Math.max(max, node.y + NODE_H), 0) + (loops ? NODE_H : 0);
  return { nodes, edges: drawn, width, height, next, linked: edges.length > 0 };
}

/** Stages waiting for you across one routine. */
export const waitingStages = (workflow: WorkflowDefinition) => workflow.stages.filter(stage => stage.state === 'waiting-human').length;

export type ScheduleState = 'enabled' | 'paused' | 'unknown';
export const scheduleState = (workflow: WorkflowDefinition): ScheduleState =>
  workflow.enabled === true ? 'enabled' : workflow.enabled === false ? 'paused' : 'unknown';
