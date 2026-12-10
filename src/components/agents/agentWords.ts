import type { TeamNode } from '../../../shared/agents-team';
import type { RoutineSummary } from '../../../shared/workflow-details';
import type { MainAgentEntry } from '../../../shared/main-agents';

const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
const clock = (value: Date, fr: boolean) => value.toLocaleTimeString(fr ? 'fr-FR' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
const date = (value: Date, fr: boolean) => value.toLocaleDateString(fr ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'short' }).replace('.', '');

/** A message stamp in a list: the clock time today, the day before that. */
export function stamp(iso: string | null | undefined, now: number, fr: boolean): string {
  const value = iso ? new Date(iso) : null;
  if (!value || Number.isNaN(value.getTime())) return '';
  return day(value) === day(new Date(now)) ? clock(value, fr) : date(value, fr);
}
export const clockOf = (iso: string | null | undefined, fr: boolean) => { const value = iso ? new Date(iso) : null; return value && !Number.isNaN(value.getTime()) ? clock(value, fr) : ''; };

/** "today at 19:00", "tomorrow at 08:00", "on 17 Nov at 08:00". */
export function when(iso: string, now: number, fr: boolean): string {
  const value = new Date(iso), gap = Math.round((day(value) - day(new Date(now))) / 86_400_000);
  const at = clock(value, fr);
  if (gap === 0) return fr ? `aujourd’hui à ${at}` : `today at ${at}`;
  if (gap === 1) return fr ? `demain à ${at}` : `tomorrow at ${at}`;
  return fr ? `le ${date(value, fr)} à ${at}` : `on ${date(value, fr)} at ${at}`;
}

/** The next scheduled turn of a role agent, from the workflow schedules. Never a guess: no schedule, no line. */
export function nextCheckIn(entry: MainAgentEntry | undefined, routines: readonly RoutineSummary[] | undefined, now: number, fr: boolean): { text: string; at: string } | null {
  const role = entry?.backing.kind === 'role' ? entry.backing.role : null;
  if (!role || !routines) return null;
  // Explicit: the Skills editor has no routine and no check-in; it wakes on feedback and messages only.
  const ids: RoutineSummary['id'][] = role === 'coach' ? ['coach'] : role === 'tutor' ? ['tutor', 'evening-course'] : role === 'editor' ? [] : [];
  const next = routines.filter(r => ids.includes(r.id) && r.enabled !== false && r.schedule.nextAt && Date.parse(r.schedule.nextAt) > now - 60_000)
    .sort((a, b) => Date.parse(a.schedule.nextAt!) - Date.parse(b.schedule.nextAt!))[0];
  if (!next) return null;
  const at = when(next.schedule.nextAt!, now, fr);
  const text = next.id === 'evening-course' ? (fr ? `Prochain : cours du soir ${at}.` : `Next: evening course ${at}.`) : (fr ? `Prochain point ${at}.` : `Next check-in ${at}.`);
  return { text, at: next.schedule.nextAt! };
}

/** Helpers on a main agent's team now: working, or waiting for you. Finished and quiet helpers are earlier helpers. */
export const isActiveHelper = (node: TeamNode) => node.presence.state === 'working' || node.presence.state === 'waiting';
export const helpersOf = (nodes: readonly TeamNode[], owner: string) => nodes.filter(n => n.ownerId === owner && !n.mainId && !n.background);

/** "Agents page redesign · #220", or "No ticket". The work name first, then the number. */
export function ticketLine(node: TeamNode, fr: boolean): string {
  const ticket = node.ticket;
  if (!ticket) return fr ? 'Sans ticket' : 'No ticket';
  return ticket.number ? `${ticket.title} · #${ticket.number}` : ticket.title;
}
