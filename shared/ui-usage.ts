/*
 * What Owner actually uses on the Board (31/10: "a tracker on things I click,
 * things I don't click"). The browser records which section he views, for how
 * long, and which controls he clicks. Never typed text, never message content.
 * Everything stays in the local database. A browser in observer mode (a
 * simulated user, `?observer=1`) is recorded as `tester`, never as Owner.
 */

export type UiEventKind = 'view' | 'click' | 'dwell';
export interface UiEventInput { kind: UiEventKind; route: string; target?: string; ms?: number; at: string }
export type UiActor = 'owner' | 'tester';

export interface UiSectionUsage { section: string; views: number; ms: number; clicks: number; lastAt: string | null }
export interface UiControlUsage { section: string; target: string; clicks: number; lastAt: string }
export interface UiPageUsage { route: string; views: number; ms: number; lastAt: string }

export interface UiUsageReport {
  actor: UiActor; days: number; since: string; events: number;
  sections: UiSectionUsage[];
  controls: UiControlUsage[];
  /** Artifacts pages, with their reading time. */
  pages: UiPageUsage[];
  /** Main sections with no view in the period. */
  unused: string[];
}

/** The Board's main sections, to show which ones are never opened. */
export const UI_SECTIONS = ['today', 'work-board', 'inbox', 'agents', 'tickets', 'calendrier', 'notes', 'apprendre', 'artifacts', 'workflows', 'usage', 'reprise', 'matin', 'echanges', 'fils'] as const;

/** `/artifacts/abc/2` → `artifacts`; `/` → `today`. */
export function sectionOf(route: string): string {
  const first = route.split('?')[0].split('/').filter(Boolean)[0];
  return first ? decodeURIComponent(first).toLowerCase() : 'today';
}
