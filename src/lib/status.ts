import { fold } from './text';

/**
 * Presentation-only reading of a status name. GitHub labels are never renamed;
 * the kind only drives the glyph and the "en cours" grouping on the entry view.
 */
export type StatusKind = 'none' | 'done' | 'review' | 'active' | 'todo' | 'other';

export function statusKind(status: string): StatusKind {
  const s = fold(status).trim();
  if (!s || /\b(sans statut|no status)\b/.test(s)) return 'none';
  if (/\b(termine|done|fini|ferme|closed|clos|complete|livre|shipped|resolu|resolved|merged|archive|annule|cancel)/.test(s)) return 'done';
  if (/\b(valid|review|revue|relecture|verif|tester|test|qa|approb|approval|recette)/.test(s)) return 'review';
  if (/\b(en cours|in progress|progress|doing|wip|actif|active|ongoing|current)/.test(s)) return 'active';
  if (/\b(backlog|todo|to do|a faire|idee|idea|inbox|triage|ready|pret|next|prochain|planned|planifie|nouveau|new)/.test(s)) return 'todo';
  return 'other';
}

export const isOngoing = (status: string) => {
  const kind = statusKind(status);
  return kind === 'active' || kind === 'review';
};

/** Position of the status in the board's own column order, from 0 to 1. */
export function statusProgress(status: string, order: string[]): number {
  const kind = statusKind(status);
  if (kind === 'done') return 1;
  if (kind === 'none') return 0;
  const columns = order.filter(name => {
    const k = statusKind(name);
    return k !== 'done' && k !== 'none';
  });
  const index = columns.indexOf(status);
  if (index <= 0 || columns.length < 2) return 0;
  return Math.min(0.75, index / columns.length);
}
