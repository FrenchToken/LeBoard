import { useCallback, useState } from 'react';
import { displayPreferences } from './displayPreferences';
import type { ProjectHomeTask } from '../../shared/work-projects';
import type { BoardRequest, TaskDoneBy, TaskOrigin } from '../../shared/work-board';

/*
 * #365: who acts on a task is its owner. No owner: his (he ticks it). An owner: that agent's (it starts, finishes or
 * drops it). His group and « Aux agents » read the same tasks; the Inbox reads the same rows.
 */
export const hisTasks = <T extends Pick<ProjectHomeTask, 'owner'>>(tasks: T[]): T[] => tasks.filter(task => !task.owner);
export const agentTasks = <T extends Pick<ProjectHomeTask, 'owner'>>(tasks: T[]): T[] => tasks.filter(task => !!task.owner);

/** One agent's line in « Aux agents »: its tasks, open first, and how many are to do, in progress and done. */
export interface AgentTaskGroup { owner: { id: string; name: string }; tasks: ProjectHomeTask[]; todo: number; active: number; done: number }
export function agentGroups(tasks: ProjectHomeTask[]): AgentTaskGroup[] {
  const groups = new Map<string, AgentTaskGroup>();
  for (const task of agentTasks(tasks)) {
    const group = groups.get(task.owner!.id) ?? { owner: task.owner!, tasks: [], todo: 0, active: 0, done: 0 };
    group.tasks.push(task);
    if (task.state === 'done') group.done++; else if (task.state === 'in-progress') group.active++; else group.todo++;
    groups.set(task.owner!.id, group);
  }
  const rank = { 'in-progress': 0, todo: 1, done: 2 } as const;
  for (const group of groups.values())
    group.tasks.sort((a, b) => rank[a.state] - rank[b.state] || (b.doneAt ?? '').localeCompare(a.doneAt ?? '') || a.title.localeCompare(b.title));
  return [...groups.values()].sort((a, b) => Number(b.active > 0) - Number(a.active > 0) || a.owner.name.localeCompare(b.owner.name));
}

/** The four parts and the proof of a task, from a project row or a To-dos row. */
export interface TaskParts {
  id: string; title: string; state: 'todo' | 'in-progress' | 'done'; due: string | null; doneAt: string | null;
  owner: { id: string; name: string } | null; why: string | null; origin: TaskOrigin | null; doneWhen: string | null; result: string | null;
  proof: string[]; files: string[]; doneBy: TaskDoneBy | null; createdBy: { sessionId: string; name: string } | null; label: string | null;
}
export function taskParts(row: ProjectHomeTask | BoardRequest): TaskParts {
  const owner = 'kind' in row && row.kind === 'agent' ? row.owner : (row as ProjectHomeTask).owner ?? null;
  return { id: row.id, title: row.title, state: row.state, due: row.due, doneAt: row.doneAt, owner: owner ?? null, why: row.why ?? null, origin: row.origin ?? null,
    doneWhen: row.doneWhen ?? null, result: row.result ?? null, proof: row.proof ?? [], files: row.files ?? [], doneBy: row.doneBy ?? null,
    createdBy: row.createdBy ?? null, label: row.label ?? null };
}
/** A proof or a file as a link the page can open: a Board path or an http(s) address; a local path is shown, not linked. */
export function linkOf(value: string): { href: string | null; label: string } {
  if (/^https?:\/\//.test(value)) {
    try { const url = new URL(value); return { href: url.href, label: `${url.host}${url.pathname.length > 1 ? url.pathname : ''}`.slice(0, 80) }; } catch { return { href: null, label: value }; }
  }
  if (/^\/(?:artifacts|projects|work|inbox|pages)\//.test(value)) return { href: value, label: value.replace(/^\/artifacts\//, 'Page ') };
  const name = value.replace(/\/+$/, '').split('/').pop() || value;
  return { href: null, label: name };
}

/** #365: the open folds of a list (one agent line each), remembered like the other folds. */
export function useStoredSet(key: string): [Set<string>, (id: string) => void] {
  const [value, setValue] = useState<Set<string>>(() => {
    try { return new Set((displayPreferences.getItem(key) ?? '').split('|').filter(Boolean)); } catch { return new Set(); }
  });
  const toggle = useCallback((id: string) => setValue(old => {
    const next = new Set(old);
    if (next.has(id)) next.delete(id); else next.add(id);
    try { displayPreferences.setItem(key, [...next].join('|')); } catch { /* In-memory only. */ }
    return next;
  }), [key]);
  return [value, toggle];
}
