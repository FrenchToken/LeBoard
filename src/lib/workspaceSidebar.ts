import { useSyncExternalStore } from 'react';
import { displayPreferences } from './displayPreferences';
import { sidebarPreferences } from './sidebarPreferences';

export const WORKSPACE_SIDEBAR_KEY = 'master-board:workspace-sidebar:v1';

export const WORKSPACE_SECTION_IDS = ['nav', 'favorites', 'workspace', 'more', 'threads'] as const;
export type WorkspaceSectionId = typeof WORKSPACE_SECTION_IDS[number];

export interface WorkspaceSectionConfig {
  readonly id: WorkspaceSectionId;
  readonly visible: boolean;
  readonly collapsed: boolean;
}

export interface WorkspaceSidebarPreferences {
  readonly pinnedPages: readonly string[];
  readonly sections: readonly WorkspaceSectionConfig[];
  readonly expandedPages: readonly string[];
  readonly expandedProjects: readonly string[];
  readonly showSystemProjects: boolean;
  readonly showUnfiledPages: boolean;
  readonly workAsWorkspaceView: boolean;
}

export type WorkspaceSidebarPreset = 'default' | 'calm' | 'notion-fluid' | 'agent-cockpit' | 'classic';

const PAGE_KEY_RE = /^(page|artifact):[^\s]{1,200}$/;
const PROJECT_KEY_RE = /^[a-zA-Z0-9:_-]{1,120}$/;
const MAX_PINNED = 64;
const MAX_EXPANDED = 120;
const MAX_EXPANDED_PROJECTS = 64;

export const DEFAULT_WORKSPACE_SECTIONS: readonly WorkspaceSectionConfig[] = Object.freeze([
  Object.freeze({ id: 'nav', visible: true, collapsed: false }),
  Object.freeze({ id: 'favorites', visible: true, collapsed: false }),
  // Library owns projects & pages by default; users can opt into the sidebar tree in Customize.
  Object.freeze({ id: 'workspace', visible: false, collapsed: false }),
  Object.freeze({ id: 'more', visible: true, collapsed: false }),
  Object.freeze({ id: 'threads', visible: true, collapsed: false }),
]);

export const DEFAULT_WORKSPACE_SIDEBAR: WorkspaceSidebarPreferences = Object.freeze({
  pinnedPages: Object.freeze([]),
  sections: DEFAULT_WORKSPACE_SECTIONS,
  expandedPages: Object.freeze([]),
  expandedProjects: Object.freeze([]),
  showSystemProjects: false,
  showUnfiledPages: false,
  workAsWorkspaceView: false,
});

function sanitizeStringList(raw: unknown, re: RegExp, max: number): readonly string[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !re.test(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= max) break;
  }
  return Object.freeze(out);
}

function sanitizeSections(raw: unknown): readonly WorkspaceSectionConfig[] {
  if (!Array.isArray(raw)) return DEFAULT_WORKSPACE_SECTIONS;
  const seen = new Set<WorkspaceSectionId>();
  const out: WorkspaceSectionConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = (item as { id?: unknown }).id;
    if (typeof id !== 'string' || !WORKSPACE_SECTION_IDS.includes(id as WorkspaceSectionId)) continue;
    const typedId = id as WorkspaceSectionId;
    if (seen.has(typedId)) continue;
    seen.add(typedId);
    // Navigation keeps core Today/Inbox reachable; it is always visible.
    const visible = typedId === 'nav' ? true : (item as { visible?: unknown }).visible !== false;
    const collapsed = (item as { collapsed?: unknown }).collapsed === true;
    out.push(Object.freeze({ id: typedId, visible, collapsed }));
  }
  for (const fallback of DEFAULT_WORKSPACE_SECTIONS) {
    if (!seen.has(fallback.id)) out.push(fallback);
  }
  return Object.freeze(out);
}

export function parseWorkspaceSidebarPreferences(raw: string | null): WorkspaceSidebarPreferences {
  if (!raw || raw.length > 8192) return DEFAULT_WORKSPACE_SIDEBAR;
  try {
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved) || saved.version !== 1) {
      return DEFAULT_WORKSPACE_SIDEBAR;
    }
    const rawSections = sanitizeSections(saved.sections);
    // One-time migration: Library owns projects & pages by default. Older saved configs without `sidebarWorkspaceV2`
    // had `workspace` on by default; keep it hidden unless the user explicitly enables it afterwards.
    const sections = saved.sidebarWorkspaceV2 === true
      ? rawSections
      : Object.freeze(rawSections.map(s => s.id === 'workspace' ? Object.freeze({ ...s, visible: false }) : s));
    return Object.freeze({
      pinnedPages: sanitizeStringList(saved.pinnedPages, PAGE_KEY_RE, MAX_PINNED),
      sections,
      expandedPages: sanitizeStringList(saved.expandedPages, PAGE_KEY_RE, MAX_EXPANDED),
      expandedProjects: sanitizeStringList(saved.expandedProjects, PROJECT_KEY_RE, MAX_EXPANDED_PROJECTS),
      showSystemProjects: saved.showSystemProjects === true,
      showUnfiledPages: saved.showUnfiledPages === true,
      workAsWorkspaceView: saved.workAsWorkspaceView === true,
    });
  } catch {
    return DEFAULT_WORKSPACE_SIDEBAR;
  }
}

export function serializeWorkspaceSidebarPreferences(prefs: WorkspaceSidebarPreferences): string {
  return JSON.stringify({
    version: 1,
    sidebarWorkspaceV2: true,
    pinnedPages: [...prefs.pinnedPages],
    sections: prefs.sections.map(s => ({ id: s.id, visible: s.visible, ...(s.collapsed ? { collapsed: true } : {}) })),
    expandedPages: [...prefs.expandedPages],
    ...(prefs.expandedProjects.length > 0 ? { expandedProjects: [...prefs.expandedProjects] } : {}),
    ...(prefs.showSystemProjects ? { showSystemProjects: true } : {}),
    ...(prefs.showUnfiledPages ? { showUnfiledPages: true } : {}),
    ...(prefs.workAsWorkspaceView ? { workAsWorkspaceView: true } : {}),
  });
}

function sameWorkspaceSidebar(a: WorkspaceSidebarPreferences, b: WorkspaceSidebarPreferences): boolean {
  if (a.workAsWorkspaceView !== b.workAsWorkspaceView) return false;
  if (a.showSystemProjects !== b.showSystemProjects) return false;
  if (a.showUnfiledPages !== b.showUnfiledPages) return false;
  if (a.pinnedPages.length !== b.pinnedPages.length || a.pinnedPages.some((k, i) => b.pinnedPages[i] !== k)) return false;
  if (a.expandedPages.length !== b.expandedPages.length || a.expandedPages.some((k, i) => b.expandedPages[i] !== k)) return false;
  if (a.expandedProjects.length !== b.expandedProjects.length || a.expandedProjects.some((k, i) => b.expandedProjects[i] !== k)) return false;
  if (a.sections.length !== b.sections.length) return false;
  return a.sections.every((s, i) => s.id === b.sections[i].id && s.visible === b.sections[i].visible && s.collapsed === b.sections[i].collapsed);
}

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Shared Notion-like sidebar customization store:
 * - Pinned favorite pages (drag-reorderable)
 * - Collapsible, toggleable, reorderable sidebar sections
 * - Remembered expanded nodes in the nested sidebar page tree
 * - Persisted via `displayPreferences` (localStorage + SQLite server preferences).
 */
export class WorkspaceSidebarStore {
  private value: WorkspaceSidebarPreferences | null = null;
  private listeners = new Set<() => void>();
  private target: EventTarget | null = null;
  private memoryOnly = false;

  constructor(
    private storage: () => PreferenceStorage | null,
    private events: () => EventTarget | null,
  ) {}

  private read(): WorkspaceSidebarPreferences {
    try { return parseWorkspaceSidebarPreferences(this.storage()?.getItem(WORKSPACE_SIDEBAR_KEY) ?? null); }
    catch { return DEFAULT_WORKSPACE_SIDEBAR; }
  }

  getSnapshot = (): WorkspaceSidebarPreferences => this.value ??= this.read();

  private emit() { this.listeners.forEach(listener => listener()); }

  private receive = (event: Event) => {
    const change = event as StorageEvent;
    if (change.key !== null && change.key !== WORKSPACE_SIDEBAR_KEY) return;
    try {
      if (change.storageArea && change.storageArea !== (this.storage() === displayPreferences ? window.localStorage : this.storage())) return;
    } catch { return; }
    const next = change.key === null ? DEFAULT_WORKSPACE_SIDEBAR : parseWorkspaceSidebarPreferences(change.newValue);
    if (sameWorkspaceSidebar(this.getSnapshot(), next)) return;
    this.value = next;
    this.memoryOnly = false;
    this.emit();
  };

  subscribe = (listener: () => void) => {
    if (this.listeners.size === 0) {
      this.target = this.events();
      this.target?.addEventListener('storage', this.receive);
      if (!this.memoryOnly) this.value = this.read();
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        this.target?.removeEventListener('storage', this.receive);
        this.target = null;
      }
    };
  };

  private save(next: WorkspaceSidebarPreferences) {
    if (sameWorkspaceSidebar(this.getSnapshot(), next)) return;
    this.value = next;
    try {
      const storage = this.storage();
      this.memoryOnly = !storage;
      storage?.setItem(WORKSPACE_SIDEBAR_KEY, serializeWorkspaceSidebarPreferences(next));
    } catch {
      this.memoryOnly = true;
    }
    this.emit();
  }

  isPinned = (key: string): boolean => this.getSnapshot().pinnedPages.includes(key);

  pinPage = (key: string) => {
    if (!PAGE_KEY_RE.test(key)) return;
    const current = this.getSnapshot();
    if (current.pinnedPages.includes(key) || current.pinnedPages.length >= MAX_PINNED) return;
    // Automatically reveal the Favorites section when pinning a page.
    const sections = current.sections.map(s => s.id === 'favorites' ? Object.freeze({ ...s, visible: true, collapsed: false }) : s);
    this.save(Object.freeze({
      ...current,
      pinnedPages: Object.freeze([...current.pinnedPages, key]),
      sections: Object.freeze(sections),
    }));
  };

  unpinPage = (key: string) => {
    const current = this.getSnapshot();
    if (!current.pinnedPages.includes(key)) return;
    this.save(Object.freeze({
      ...current,
      pinnedPages: Object.freeze(current.pinnedPages.filter(k => k !== key)),
    }));
  };

  togglePinPage = (key: string) => {
    if (this.isPinned(key)) this.unpinPage(key);
    else this.pinPage(key);
  };

  reorderPinnedPages = (draggedKey: string, targetKey: string, edge: 'before' | 'after' = 'before') => {
    if (draggedKey === targetKey) return;
    const current = this.getSnapshot();
    if (!current.pinnedPages.includes(draggedKey) || !current.pinnedPages.includes(targetKey)) return;
    const next = current.pinnedPages.filter(k => k !== draggedKey);
    const idx = next.indexOf(targetKey);
    if (idx < 0) return;
    next.splice(edge === 'after' ? idx + 1 : idx, 0, draggedKey);
    this.save(Object.freeze({ ...current, pinnedPages: Object.freeze(next) }));
  };

  setSectionVisible = (id: WorkspaceSectionId, visible: boolean) => {
    if (id === 'nav' && !visible) return;
    const current = this.getSnapshot();
    const sections = current.sections.map(s => s.id === id ? Object.freeze({ ...s, visible }) : s);
    this.save(Object.freeze({ ...current, sections: Object.freeze(sections) }));
  };

  setSectionCollapsed = (id: WorkspaceSectionId, collapsed: boolean) => {
    const current = this.getSnapshot();
    const sections = current.sections.map(s => s.id === id ? Object.freeze({ ...s, collapsed }) : s);
    this.save(Object.freeze({ ...current, sections: Object.freeze(sections) }));
  };

  toggleSectionCollapsed = (id: WorkspaceSectionId) => {
    const section = this.getSnapshot().sections.find(s => s.id === id);
    if (!section) return;
    this.setSectionCollapsed(id, !section.collapsed);
  };

  moveSection = (id: WorkspaceSectionId, targetId: WorkspaceSectionId, edge: 'before' | 'after' = 'before') => {
    if (id === targetId) return;
    const current = this.getSnapshot();
    const moving = current.sections.find(s => s.id === id);
    if (!moving) return;
    const rest = current.sections.filter(s => s.id !== id);
    const idx = rest.findIndex(s => s.id === targetId);
    if (idx < 0) return;
    rest.splice(edge === 'after' ? idx + 1 : idx, 0, moving);
    this.save(Object.freeze({ ...current, sections: Object.freeze(rest) }));
  };

  togglePageExpanded = (key: string, force?: boolean) => {
    if (!PAGE_KEY_RE.test(key)) return;
    const current = this.getSnapshot();
    const has = current.expandedPages.includes(key);
    const want = force ?? !has;
    if (want === has) return;
    const next = want
      ? [...current.expandedPages, key].slice(-MAX_EXPANDED)
      : current.expandedPages.filter(k => k !== key);
    this.save(Object.freeze({ ...current, expandedPages: Object.freeze(next) }));
  };

  expandPages = (keys: readonly string[]) => {
    const valid = keys.filter(k => PAGE_KEY_RE.test(k));
    if (!valid.length) return;
    const current = this.getSnapshot();
    if (valid.every(k => current.expandedPages.includes(k))) return;
    const next = [...new Set([...current.expandedPages, ...valid])].slice(-MAX_EXPANDED);
    this.save(Object.freeze({ ...current, expandedPages: Object.freeze(next) }));
  };

  toggleProjectExpanded = (projectKey: string, force?: boolean) => {
    if (!PROJECT_KEY_RE.test(projectKey)) return;
    const current = this.getSnapshot();
    const has = current.expandedProjects.includes(projectKey);
    const want = force ?? !has;
    if (want === has) return;
    const next = want
      ? [...current.expandedProjects, projectKey].slice(-MAX_EXPANDED_PROJECTS)
      : current.expandedProjects.filter(k => k !== projectKey);
    this.save(Object.freeze({ ...current, expandedProjects: Object.freeze(next) }));
  };

  expandProjects = (projectKeys: readonly string[]) => {
    const valid = projectKeys.filter(k => PROJECT_KEY_RE.test(k));
    if (!valid.length) return;
    const current = this.getSnapshot();
    if (valid.every(k => current.expandedProjects.includes(k))) return;
    const next = [...new Set([...current.expandedProjects, ...valid])].slice(-MAX_EXPANDED_PROJECTS);
    this.save(Object.freeze({ ...current, expandedProjects: Object.freeze(next) }));
  };

  setShowSystemProjects = (show: boolean) => {
    const current = this.getSnapshot();
    if (current.showSystemProjects === show) return;
    this.save(Object.freeze({ ...current, showSystemProjects: show }));
  };

  toggleShowSystemProjects = () => {
    this.setShowSystemProjects(!this.getSnapshot().showSystemProjects);
  };

  setShowUnfiledPages = (show: boolean) => {
    const current = this.getSnapshot();
    if (current.showUnfiledPages === show) return;
    this.save(Object.freeze({ ...current, showUnfiledPages: show }));
  };

  toggleShowUnfiledPages = () => {
    this.setShowUnfiledPages(!this.getSnapshot().showUnfiledPages);
  };

  setWorkAsWorkspaceView = (enabled: boolean, syncNav = true) => {
    const current = this.getSnapshot();
    this.save(Object.freeze({ ...current, workAsWorkspaceView: enabled }));
    if (syncNav) {
      sidebarPreferences.set('tickets', enabled ? 'hidden' : 'main');
    }
  };

  applyPreset = (preset: WorkspaceSidebarPreset, syncNav = true) => {
    const current = this.getSnapshot();
    if (preset === 'default' || preset === 'classic') {
      const sections: WorkspaceSectionConfig[] = [
        Object.freeze({ id: 'nav', visible: true, collapsed: false }),
        Object.freeze({ id: 'favorites', visible: true, collapsed: false }),
        Object.freeze({ id: 'workspace', visible: false, collapsed: false }),
        Object.freeze({ id: 'more', visible: true, collapsed: false }),
        Object.freeze({ id: 'threads', visible: true, collapsed: false }),
      ];
      this.save(Object.freeze({
        ...current,
        sections: Object.freeze(sections),
        showSystemProjects: false,
        showUnfiledPages: false,
        workAsWorkspaceView: false,
      }));
      if (syncNav) {
        sidebarPreferences.applyPlacements(
          {
            today: 'main',
            inbox: 'main',
            tickets: 'main',
            agents: 'main',
            library: 'main',
            calendar: 'main',
            apprendre: 'main',
            workflowGraph: 'main',
            notes: 'main',
            workBoard: 'hidden',
            briefing: 'hidden',
            workBrief: 'hidden',
            threads: 'hidden',
            exchanges: 'hidden',
            usage: 'hidden',
          },
          ['today', 'inbox', 'tickets', 'agents', 'library', 'calendar', 'apprendre', 'workflowGraph', 'notes'],
        );
      }
      return;
    }
    if (preset === 'calm') {
      const sections: WorkspaceSectionConfig[] = [
        Object.freeze({ id: 'nav', visible: true, collapsed: false }),
        Object.freeze({ id: 'favorites', visible: true, collapsed: false }),
        Object.freeze({ id: 'workspace', visible: false, collapsed: false }),
        Object.freeze({ id: 'more', visible: true, collapsed: false }),
        Object.freeze({ id: 'threads', visible: true, collapsed: false }),
      ];
      this.save(Object.freeze({
        ...current,
        sections: Object.freeze(sections),
        showSystemProjects: false,
        showUnfiledPages: false,
        workAsWorkspaceView: false,
      }));
      if (syncNav) {
        sidebarPreferences.applyPlacements(
          {
            today: 'main',
            inbox: 'main',
            tickets: 'main',
            library: 'main',
            agents: 'more',
            calendar: 'more',
            apprendre: 'more',
            workflowGraph: 'more',
            notes: 'more',
            workBoard: 'hidden',
            briefing: 'hidden',
            workBrief: 'hidden',
            threads: 'hidden',
            exchanges: 'hidden',
            usage: 'hidden',
          },
          ['today', 'inbox', 'tickets', 'library', 'agents', 'calendar', 'apprendre', 'workflowGraph', 'notes'],
        );
      }
      return;
    }
    if (preset === 'notion-fluid') {
      // Keeps core Today/Inbox + Learn + Library + Agents, makes Work optional, elevates Favorites & Projects.
      const sections: WorkspaceSectionConfig[] = [
        Object.freeze({ id: 'nav', visible: true, collapsed: false }),
        Object.freeze({ id: 'favorites', visible: true, collapsed: false }),
        Object.freeze({ id: 'workspace', visible: true, collapsed: false }),
        Object.freeze({ id: 'more', visible: false, collapsed: false }),
        Object.freeze({ id: 'threads', visible: false, collapsed: false }),
      ];
      this.save(Object.freeze({ ...current, sections: Object.freeze(sections), workAsWorkspaceView: true }));
      if (syncNav) {
        sidebarPreferences.applyPlacements({
          today: 'main',
          inbox: 'main',
          tickets: 'hidden',
          library: 'main',
          apprendre: 'main',
          agents: 'main',
          notes: 'more',
          calendar: 'more',
          workflowGraph: 'more',
        });
      }
      return;
    }
    if (preset === 'agent-cockpit') {
      const sections: WorkspaceSectionConfig[] = [
        Object.freeze({ id: 'nav', visible: true, collapsed: false }),
        Object.freeze({ id: 'favorites', visible: true, collapsed: false }),
        Object.freeze({ id: 'workspace', visible: false, collapsed: false }),
        Object.freeze({ id: 'more', visible: true, collapsed: false }),
        Object.freeze({ id: 'threads', visible: true, collapsed: false }),
      ];
      this.save(Object.freeze({ ...current, sections: Object.freeze(sections), workAsWorkspaceView: false }));
      if (syncNav) {
        sidebarPreferences.applyPlacements({
          today: 'main',
          inbox: 'main',
          tickets: 'main',
          agents: 'main',
          apprendre: 'main',
          library: 'main',
          calendar: 'main',
          notes: 'more',
          workflowGraph: 'more',
        });
      }
    }
  };

  reset = () => {
    this.value = DEFAULT_WORKSPACE_SIDEBAR;
    try {
      const storage = this.storage();
      this.memoryOnly = !storage;
      storage?.removeItem(WORKSPACE_SIDEBAR_KEY);
    } catch {
      this.memoryOnly = true;
    }
    this.emit();
  };
}

export const workspaceSidebar = new WorkspaceSidebarStore(
  () => typeof window === 'undefined' ? null : displayPreferences,
  () => typeof window === 'undefined' ? null : window,
);

export const useWorkspaceSidebar = () => useSyncExternalStore(
  workspaceSidebar.subscribe,
  workspaceSidebar.getSnapshot,
  () => DEFAULT_WORKSPACE_SIDEBAR,
);
