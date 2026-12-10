import type { CatalogueEntry } from '../../shared/catalogue';
import { LENSES, NO_DOMAIN, NO_TOPIC, TOPICS, domainLabel, matchesLibrary, projectLabel, topicLabel, type Lens, type LibraryFilters } from '../../shared/artifact-library';

export interface LibraryView extends LibraryFilters { lens: Lens | 'all'; query: string; hidden: boolean }
export const LIBRARY_VIEW_KEY = 'master-board:artifacts:library';
export const DEFAULT_LIBRARY_VIEW: LibraryView = { lens: 'all', query: '', hidden: false };

/**
 * Retired (owner, 15 Nov 2026: "I want it to show all"): every load starts on All with no filter.
 * The key held the last filter, topic and search; the Library deletes it on load and never writes it again.
 */
export function forgetSavedLibraryView(storage: Pick<Storage, 'removeItem'>) {
  try { storage.removeItem(LIBRARY_VIEW_KEY); } catch { /* Unavailable storage restores nothing either. */ }
}

/** One-shot hand-off for a link that opens the Library on a topic (a source page). It lives in memory, never in storage. */
let pendingTopic: string | null = null;
export function openLibraryOnTopic(topic: string) { pendingTopic = topic; }
/** Read without using it up, so a double render in development still sees it; the mount then calls `takeLibraryTopic`. */
export function peekLibraryTopic(): string | undefined {
  return pendingTopic && (pendingTopic === NO_TOPIC || TOPICS.some(item => item.id === pendingTopic)) ? pendingTopic : undefined;
}
export function takeLibraryTopic(): string | undefined {
  const topic = peekLibraryTopic(); pendingTopic = null;
  return topic;
}

export const libraryEntries = (entries: CatalogueEntry[]) => entries.filter(entry => !entry.private && entry.space !== 'private' && entry.store !== 'course' && !entry.isLesson);
export function libraryRows(entries: CatalogueEntry[], filters: LibraryFilters, hidden = false): CatalogueEntry[] {
  return libraryEntries(entries).filter(entry => (hidden || entry.tier !== 'quiet') && matchesLibrary(entry, filters))
    .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || a.key.localeCompare(b.key));
}

/** Keep a shared topic when changing lenses, and find its domain or sole project. */
export function switchLens(view: LibraryView, lens: Lens | 'all', entries: CatalogueEntry[]): LibraryView {
  const next: LibraryView = { ...view, lens, domain: undefined, project: undefined };
  if (lens === 'learning' && view.topic) next.domain = TOPICS.find(topic => topic.id === view.topic)?.domain ?? NO_DOMAIN;
  if (lens === 'work' && view.topic) {
    const projects = [...new Set(libraryRows(entries, { topic: view.topic, lens: 'work' }).flatMap(entry => entry.project ?? []))];
    if (projects.length === 1) next.project = projects[0];
  }
  return next;
}

export interface LibraryPlace { label: string; filters: LibraryFilters }
export function placesOf(entry: CatalogueEntry): LibraryPlace[] {
  if (entry.private || entry.space === 'private') return [];
  const topics = entry.topics.length ? entry.topics : [NO_TOPIC];
  return entry.lenses.flatMap<LibraryPlace>(lens => {
    if (lens === 'work') return topics.map(topic => ({ label: `Work › ${projectLabel(entry.project!)} › ${topicLabel(topic)}`, filters: { lens, project: entry.project!, topic } }));
    if (lens === 'learning') return topics.map(topic => {
      const domain = TOPICS.find(item => item.id === topic)?.domain ?? NO_DOMAIN;
      return { label: `Learning › ${domainLabel(domain)} › ${topicLabel(topic)}`, filters: { lens, domain, topic } };
    });
    return [{ label: 'Resources', filters: { lens } }];
  });
}

/** Needs you is reserved for an actual open card. Publication intent does not create one. */
export const LIBRARY_GROUPS = ['needs', 'new', 'earlier'] as const;
export type LibraryGroup = typeof LIBRARY_GROUPS[number];
export const libraryGroupOf = (entry: CatalogueEntry): LibraryGroup => entry.openCards.length ? 'needs' : entry.read ? 'earlier' : 'new';
export function libraryGroups(entries: CatalogueEntry[]) {
  const label: Record<LibraryGroup, string> = { needs: 'Needs you', new: 'New', earlier: 'Earlier' };
  return LIBRARY_GROUPS.map(id => ({ id, label: label[id], rows: entries.filter(entry => libraryGroupOf(entry) === id) })).filter(group => group.rows.length);
}
