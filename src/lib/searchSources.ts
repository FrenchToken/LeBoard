import { useSyncExternalStore } from 'react';
import { api } from '../api';
import type { LocalProject } from '../../shared/work-projects';
import type { LibraryTopic } from '../../shared/library';

/*
 * #556: the three lists the palette searches that no screen shares: projects, courses and Learn topics. One read each,
 * kept for the whole session and read again when the palette opens and the last read is older than STALE_MS. A read
 * that fails keeps what was known. Nothing here is polled.
 */

const STALE_MS = 30_000;

export interface SearchCourse { id: string; title: string; goal: string; summary: string }
export interface SearchSources { projects: LocalProject[]; courses: SearchCourse[]; topics: LibraryTopic[] }

let state: SearchSources = { projects: [], courses: [], topics: [] };
let readAt = 0;
let reading = false;
const listeners = new Set<() => void>();
const set = (next: Partial<SearchSources>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()); };

export function refreshSearchSources(force = false) {
  if (reading || (!force && Date.now() - readAt < STALE_MS)) return;
  reading = true;
  readAt = Date.now();
  void Promise.allSettled([
    api.workProjects().then(result => set({ projects: result.projects })),
    api.courses().then(result => set({ courses: result.courses.map(course => ({ id: course.id, title: course.title, goal: course.goal, summary: course.summary })) })),
    api.libraryTree().then(result => set({ topics: (result.tree?.topics ?? []).filter(topic => topic.kind === 'topic') })),
  ]).finally(() => { reading = false; });
}

export function useSearchSources(): SearchSources {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => state, () => state);
}
