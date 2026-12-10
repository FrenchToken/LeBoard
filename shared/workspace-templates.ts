/*
 * Pillar 1 — Notion-like Fluid Workspace:
 * Optional smart starter templates (never rigid cages), safe emoji/icon normalization,
 * and pure recursive page-tree + reorder utilities shared by server, UI, and tests.
 */

import type { CatalogueEntry } from './catalogue';

export const WORKSPACE_TEMPLATE_IDS = ['blank', 'spec', 'audit', 'project-home', 'work-tracker'] as const;
export type WorkspaceTemplateId = typeof WORKSPACE_TEMPLATE_IDS[number];

export interface WorkspaceTemplateMeta {
  id: WorkspaceTemplateId;
  icon: string;
  label: { fr: string; en: string };
  description: { fr: string; en: string };
  defaultPurpose: 'explain' | 'decide' | 'consolidate';
}

export const WORKSPACE_TEMPLATES: readonly WorkspaceTemplateMeta[] = Object.freeze([
  {
    id: 'blank',
    icon: '📄',
    label: { fr: 'Page vierge', en: 'Blank page' },
    description: { fr: 'Toile libre sans structure imposée.', en: 'Clean canvas with no imposed structure.' },
    defaultPurpose: 'explain',
  },
  {
    id: 'spec',
    icon: '📐',
    label: { fr: 'Spec technique', en: 'Spec' },
    description: { fr: 'Problème, architecture, décisions et critères.', en: 'Problem, architecture, decisions and criteria.' },
    defaultPurpose: 'explain',
  },
  {
    id: 'audit',
    icon: '🔍',
    label: { fr: 'Audit', en: 'Audit' },
    description: { fr: 'Périmètre, constats, preuves et recommandations.', en: 'Scope, findings, evidence and recommendations.' },
    defaultPurpose: 'consolidate',
  },
  {
    id: 'project-home',
    icon: '🏠',
    label: { fr: 'Accueil projet', en: 'Project Home' },
    description: { fr: 'Vue d’ensemble, objectifs, pages clés et liens.', en: 'Overview, goals, key pages and links.' },
    defaultPurpose: 'consolidate',
  },
  {
    id: 'work-tracker',
    icon: '📋',
    label: { fr: 'Suivi de travail', en: 'Work Tracker' },
    description: { fr: 'En cours, à suivre, bloqué et terminé — en page libre.', en: 'Active focus, up next, blocked and done — as a free page.' },
    defaultPurpose: 'explain',
  },
]);

export const WORKSPACE_TEMPLATE_BY_ID: Readonly<Record<WorkspaceTemplateId, WorkspaceTemplateMeta>> = Object.freeze(
  Object.fromEntries(WORKSPACE_TEMPLATES.map(tpl => [tpl.id, tpl])) as Record<WorkspaceTemplateId, WorkspaceTemplateMeta>,
);

/** Curated Notion-style emoji groups for fast picking without external dependencies. */
export const WORKSPACE_ICON_GROUPS: readonly { id: string; label: { fr: string; en: string }; icons: readonly string[] }[] = Object.freeze([
  {
    id: 'docs',
    label: { fr: 'Pages & travail', en: 'Pages & work' },
    icons: ['📄', '📝', '📐', '📋', '🗂️', '📚', '📌', '🔖'],
  },
  {
    id: 'ideas',
    label: { fr: 'Idées & réflexion', en: 'Ideas & thinking' },
    icons: ['💡', '🧠', '🔍', '🧭', '🎯', '⚡', '🧪', '🧩'],
  },
  {
    id: 'projects',
    label: { fr: 'Projets & systèmes', en: 'Projects & systems' },
    icons: ['🏠', '🚀', '🏗️', '🛠️', '📊', '🌐', '🤖', '🔗'],
  },
  {
    id: 'status',
    label: { fr: 'Repères', en: 'Markers' },
    icons: ['⭐', '🔥', '✅', '🌿', '🎓', '💬', '📅', '🔒'],
  },
]);

/**
 * Sanitizes a user-chosen emoji or short icon token.
 * Strips control characters, HTML angle brackets, and limits length to 16 code units.
 * Returns null if empty after sanitization.
 */
export function normalizeWorkspaceIcon(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>`"'\\]/g, '')
    .trim();
  if (!cleaned) return null;
  // Cap at 16 UTF-16 code units (plenty for ZWJ emoji sequences + skin tone modifiers, blocks abuse).
  const sliced = Array.from(cleaned).slice(0, 6).join('').slice(0, 16).trim();
  return sliced || null;
}

export interface GeneratedTemplateDoc {
  lead?: string;
  blocks: Array<{ id: string; type: 'heading'; level: 2 | 3; text: string } | { id: string; type: 'text'; markdown: string }>;
  defaultIcon: string;
  purpose: 'explain' | 'decide' | 'consolidate';
}

/** Builds clean native document blocks for any optional starter template. */
export function buildTemplateDocument(
  templateId: WorkspaceTemplateId | null | undefined,
  title: string,
  lang: string = 'fr',
  customLead?: string,
  customMarkdown?: string,
): GeneratedTemplateDoc {
  const id: WorkspaceTemplateId = templateId && templateId in WORKSPACE_TEMPLATE_BY_ID ? templateId : 'blank';
  const meta = WORKSPACE_TEMPLATE_BY_ID[id];
  const fr = lang.toLowerCase().startsWith('fr');

  // Explicit user markdown always takes precedence over starter boilerplate.
  if (customMarkdown && customMarkdown.trim()) {
    return {
      ...(customLead?.trim() ? { lead: customLead.trim() } : {}),
      blocks: [{ type: 'text', id: 'body-1', markdown: customMarkdown.trim() }],
      defaultIcon: meta.icon,
      purpose: meta.defaultPurpose,
    };
  }

  switch (id) {
    case 'spec':
      return {
        lead: customLead?.trim() || (fr ? `Spécification pour ${title}.` : `Specification for ${title}.`),
        defaultIcon: meta.icon,
        purpose: meta.defaultPurpose,
        blocks: [
          { type: 'heading', id: 'h-problem', level: 2, text: fr ? 'Problème & objectif' : 'Problem & goal' },
          { type: 'text', id: 't-problem', markdown: fr ? 'Décris le besoin utilisateur et le résultat attendu.' : 'Describe the user need and expected outcome.' },
          { type: 'heading', id: 'h-design', level: 2, text: fr ? 'Architecture & proposition' : 'Architecture & proposal' },
          { type: 'text', id: 't-design', markdown: fr ? '- Composants touchés\n- Modèle de données\n- Interactions clés' : '- Affected components\n- Data model\n- Key interactions' },
          { type: 'heading', id: 'h-questions', level: 2, text: fr ? 'Questions ouvertes' : 'Open questions' },
          { type: 'text', id: 't-questions', markdown: fr ? '- [ ] Arbitrage à trancher' : '- [ ] Decision to resolve' },
          { type: 'heading', id: 'h-criteria', level: 2, text: fr ? 'Critères de validation' : 'Acceptance criteria' },
          { type: 'text', id: 't-criteria', markdown: fr ? '- [ ] Vérifié en conditions réelles\n- [ ] Tests ciblés au vert' : '- [ ] Verified on real data\n- [ ] Targeted tests passing' },
        ],
      };
    case 'audit':
      return {
        lead: customLead?.trim() || (fr ? `Audit factuel : ${title}.` : `Factual audit: ${title}.`),
        defaultIcon: meta.icon,
        purpose: meta.defaultPurpose,
        blocks: [
          { type: 'heading', id: 'h-scope', level: 2, text: fr ? 'Périmètre' : 'Scope' },
          { type: 'text', id: 't-scope', markdown: fr ? 'Ce qui a été inspecté, à quelle date et sur quelles données.' : 'What was inspected, when, and on which data.' },
          { type: 'heading', id: 'h-findings', level: 2, text: fr ? 'Constats principaux' : 'Key findings' },
          { type: 'text', id: 't-findings', markdown: fr ? '- **Points forts** :\n- **Risques / manques** :' : '- **Strengths**:\n- **Risks / gaps**:' },
          { type: 'heading', id: 'h-evidence', level: 2, text: fr ? 'Preuves' : 'Evidence' },
          { type: 'text', id: 't-evidence', markdown: fr ? 'Sources, mesures et captures observées.' : 'Observed sources, measurements and captures.' },
          { type: 'heading', id: 'h-actions', level: 2, text: fr ? 'Recommandations' : 'Recommendations' },
          { type: 'text', id: 't-actions', markdown: fr ? '1. Action prioritaire\n2. Action suivante' : '1. Priority action\n2. Follow-up action' },
        ],
      };
    case 'project-home':
      return {
        lead: customLead?.trim() || (fr ? `Point d’entrée du projet ${title}.` : `Workspace home for ${title}.`),
        defaultIcon: meta.icon,
        purpose: meta.defaultPurpose,
        blocks: [
          { type: 'heading', id: 'h-overview', level: 2, text: fr ? 'Vue d’ensemble' : 'Overview' },
          { type: 'text', id: 't-overview', markdown: fr ? 'Vision, contexte et cap actuel du projet.' : 'Vision, context and current direction.' },
          { type: 'heading', id: 'h-goals', level: 2, text: fr ? 'Objectifs & jalons' : 'Goals & milestones' },
          { type: 'text', id: 't-goals', markdown: fr ? '- [ ] Jalon 1\n- [ ] Jalon 2' : '- [ ] Milestone 1\n- [ ] Milestone 2' },
          { type: 'heading', id: 'h-pages', level: 2, text: fr ? 'Pages clés' : 'Key pages' },
          { type: 'text', id: 't-pages', markdown: fr ? 'Ajoute des sous-pages depuis la barre latérale ou lie des pages avec `[[nom]]`.' : 'Add sub-pages from the sidebar or link pages with `[[name]]`.' },
          { type: 'heading', id: 'h-links', level: 2, text: fr ? 'Agents & ressources' : 'Agents & resources' },
          { type: 'text', id: 't-links', markdown: fr ? '- Dépôt / documentation\n- Agents actifs' : '- Repository / docs\n- Active agents' },
        ],
      };
    case 'work-tracker':
      return {
        lead: customLead?.trim() || (fr ? `Suivi de travail libre : ${title}.` : `Flexible work tracker: ${title}.`),
        defaultIcon: meta.icon,
        purpose: meta.defaultPurpose,
        blocks: [
          { type: 'heading', id: 'h-active', level: 2, text: fr ? 'En cours' : 'Active focus' },
          { type: 'text', id: 't-active', markdown: fr ? '- [ ] Tâche prioritaire' : '- [ ] Priority item' },
          { type: 'heading', id: 'h-next', level: 2, text: fr ? 'À suivre' : 'Up next' },
          { type: 'text', id: 't-next', markdown: fr ? '- [ ] Prochaine étape' : '- [ ] Next step' },
          { type: 'heading', id: 'h-blocked', level: 2, text: fr ? 'En attente / bloqué' : 'Waiting / blocked' },
          { type: 'text', id: 't-blocked', markdown: fr ? '- Aucun blocage pour le moment.' : '- No blockers right now.' },
          { type: 'heading', id: 'h-done', level: 2, text: fr ? 'Terminé' : 'Done' },
          { type: 'text', id: 't-done', markdown: fr ? '- [x] Espace créé' : '- [x] Tracker created' },
        ],
      };
    case 'blank':
    default:
      return {
        ...(customLead?.trim() ? { lead: customLead.trim() } : {}),
        defaultIcon: meta.icon,
        purpose: meta.defaultPurpose,
        blocks: [{ type: 'text', id: 'body-1', markdown: customLead?.trim() || '…' }],
      };
  }
}

/* ───────────── Pure Notion-like Nested Workspace Tree ───────────── */

export interface WorkspaceTreeNode {
  entry: CatalogueEntry;
  children: WorkspaceTreeNode[];
  depth: number;
}

/** Compares two sibling pages: explicit `sortOrder` first (ascending), then newest updated first, then key. */
export function compareWorkspaceSiblings(a: Pick<CatalogueEntry, 'sortOrder' | 'at' | 'key'>, b: Pick<CatalogueEntry, 'sortOrder' | 'at' | 'key'>): number {
  const aOrd = typeof a.sortOrder === 'number' && Number.isFinite(a.sortOrder) ? a.sortOrder : null;
  const bOrd = typeof b.sortOrder === 'number' && Number.isFinite(b.sortOrder) ? b.sortOrder : null;
  if (aOrd !== null && bOrd !== null && aOrd !== bOrd) return aOrd - bOrd;
  if (aOrd !== null && bOrd === null) return -1;
  if (aOrd === null && bOrd !== null) return 1;
  const diff = (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0);
  return diff !== 0 ? diff : a.key.localeCompare(b.key);
}

export interface BuildWorkspaceTreeOptions {
  /** Return true to hide private/masked pages completely from the DOM/tree. */
  isMasked?: (entry: CatalogueEntry) => boolean;
  /** Optional search filter (case-insensitive substring on title). */
  query?: string;
}

/**
 * Builds a cycle-safe recursive Notion-style page tree from CatalogueEntry items.
 * Excludes courses, archived, replaced, quiet (unless openCards), and masked entries.
 */
export function buildWorkspacePageTree(entries: readonly CatalogueEntry[], options: BuildWorkspaceTreeOptions = {}): WorkspaceTreeNode[] {
  const isMasked = options.isMasked ?? (entry => Boolean(entry.private || entry.space === 'private' || entry.localProjects?.some(p => p.private)));
  const eligible = entries.filter(entry => {
    if (entry.store === 'course') return false;
    if (entry.archivedAt || entry.replacedBy) return false;
    if (entry.tier === 'quiet' && entry.openCards.length === 0) return false;
    if (isMasked(entry)) return false;
    return true;
  });

  const byKey = new Map(eligible.map(e => [e.key, e]));
  const parentOf = new Map<string, string | null>();
  for (const entry of eligible) {
    const p = entry.parentKey && entry.parentKey !== entry.key && byKey.has(entry.parentKey) ? entry.parentKey : null;
    parentOf.set(entry.key, p);
  }
  // Break any cycle defensively so every eligible entry appears once.
  for (const entry of eligible) {
    const seen = new Set<string>([entry.key]);
    let cur = parentOf.get(entry.key) ?? null;
    while (cur) {
      if (seen.has(cur)) {
        parentOf.set(entry.key, null);
        break;
      }
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
  }

  const childrenMap = new Map<string, CatalogueEntry[]>();
  const rootEntries: CatalogueEntry[] = [];
  for (const entry of eligible) {
    const p = parentOf.get(entry.key) ?? null;
    if (p) {
      const list = childrenMap.get(p) ?? [];
      list.push(entry);
      childrenMap.set(p, list);
    } else {
      rootEntries.push(entry);
    }
  }

  rootEntries.sort(compareWorkspaceSiblings);
  for (const list of childrenMap.values()) list.sort(compareWorkspaceSiblings);

  const visited = new Set<string>();
  const build = (entry: CatalogueEntry, depth: number): WorkspaceTreeNode => {
    visited.add(entry.key);
    const kids = (childrenMap.get(entry.key) ?? [])
      .filter(child => !visited.has(child.key))
      .map(child => build(child, depth + 1));
    return { entry, children: kids, depth };
  };

  let roots = rootEntries.map(entry => build(entry, 0));
  for (const entry of eligible) {
    if (!visited.has(entry.key)) roots.push(build(entry, 0));
  }

  const q = options.query?.trim().toLowerCase() ?? '';
  if (q) {
    const filterTree = (nodes: WorkspaceTreeNode[]): WorkspaceTreeNode[] => {
      const out: WorkspaceTreeNode[] = [];
      for (const node of nodes) {
        const filteredChildren = filterTree(node.children);
        const matchesSelf = node.entry.title.toLowerCase().includes(q) || node.entry.id.toLowerCase().includes(q);
        if (matchesSelf || filteredChildren.length > 0) {
          out.push({ ...node, children: filteredChildren });
        }
      }
      return out;
    };
    roots = filterTree(roots);
  }

  return roots;
}

/** Returns true when `draggedKey` can be reparented under `targetParentKey` (null = root) without creating a cycle. */
export function canReparentPage(
  entries: readonly Pick<CatalogueEntry, 'key' | 'parentKey'>[],
  draggedKey: string,
  targetParentKey: string | null,
): boolean {
  if (!draggedKey) return false;
  if (targetParentKey === null) return true;
  if (draggedKey === targetParentKey) return false;
  const byKey = new Map(entries.map(e => [e.key, e]));
  if (!byKey.has(targetParentKey)) return false;
  const seen = new Set<string>([draggedKey]);
  let cur: string | null | undefined = targetParentKey;
  while (cur) {
    if (seen.has(cur)) return false;
    seen.add(cur);
    cur = byKey.get(cur)?.parentKey ?? null;
  }
  return true;
}

/**
 * Computes the new ordered sibling key list when dropping `draggedKey` before or after `targetKey`
 * inside `siblingKeys` (adding `draggedKey` if it is moving in from another parent).
 */
export function computeSiblingOrder(
  siblingKeys: readonly string[],
  draggedKey: string,
  targetKey: string,
  edge: 'before' | 'after',
): string[] {
  if (draggedKey === targetKey) return [...siblingKeys];
  const without = siblingKeys.filter(k => k !== draggedKey);
  const idx = without.indexOf(targetKey);
  if (idx < 0) return [...without, draggedKey];
  const insertAt = edge === 'after' ? idx + 1 : idx;
  without.splice(insertAt, 0, draggedKey);
  return without;
}

/* ───────────── Pure Project-Grouped Sidebar Model ───────────── */

export interface SidebarLocalProjectInput {
  id: string;
  title: string;
  slug: string;
  parentId?: string | null;
  private?: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
  counts?: { open?: number; pages?: number; tasks?: number } | null;
}

export interface SidebarProjectNode {
  /** Stable sidebar expansion key: `local:<id>`. */
  key: string;
  id: string;
  slug: string;
  title: string;
  private: boolean;
  depth: number;
  pages: WorkspaceTreeNode[];
  children: SidebarProjectNode[];
  directPages: number;
  totalPages: number;
  latestAt: number;
}

export interface SidebarSystemProjectGroup {
  /** Stable sidebar expansion key: `repo:<id>`. */
  key: string;
  id: string;
  label: string;
  pages: WorkspaceTreeNode[];
  totalPages: number;
  latestAt: number;
}

export interface SidebarProjectGroups {
  localProjects: SidebarProjectNode[];
  allLocalProjects: SidebarLocalProjectInput[];
  systemProjects: SidebarSystemProjectGroup[];
  systemPageCount: number;
  unfiled: WorkspaceTreeNode[];
  unfiledCount: number;
  totalEligiblePages: number;
}

export interface BuildSidebarProjectGroupsOptions {
  hiddenProjectIds?: readonly string[];
  isMasked?: (entry: CatalogueEntry) => boolean;
  isProjectMasked?: (project: SidebarLocalProjectInput) => boolean;
  formatSystemProjectName?: (id: string) => string;
}

const defaultEntryMasked = (entry: CatalogueEntry) =>
  Boolean(entry.private || entry.space === 'private' || entry.localProjects?.some(p => p.private));

const defaultProjectMasked = (project: SidebarLocalProjectInput) =>
  Boolean(project.private || project.slug?.startsWith('private:') || project.title === '[Private content]');

const defaultSystemLabel = (id: string) => {
  if (id === 'master-board') return 'La Régie';
  if (id === 'learning-system') return 'Learning system';
  if (id === 'learning') return 'Learning';
  return id.replace(/[-_.]+/g, ' ').trim();
};

const parseEpoch = (iso: string | null | undefined): number => {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
};

/**
 * Groups eligible catalogue pages into:
 * 1. Local Projects (hierarchical via `parentId`, each containing its `parentKey` page tree),
 * 2. Repos / System projects (configured repository buckets such as `master-board`, `learning`, etc.),
 * 3. Unfiled standalone pages (`parentKey` nesting preserved).
 * Strictly privacy-safe: masked/private entries and projects are excluded before grouping.
 */
export function buildSidebarProjectGroups(
  entries: readonly CatalogueEntry[],
  projects: readonly SidebarLocalProjectInput[],
  options: BuildSidebarProjectGroupsOptions = {},
): SidebarProjectGroups {
  const isMasked = options.isMasked ?? defaultEntryMasked;
  const isProjectMasked = options.isProjectMasked ?? defaultProjectMasked;
  const formatSystemName = options.formatSystemProjectName ?? defaultSystemLabel;
  const hiddenSet = new Set(options.hiddenProjectIds ?? []);

  const eligible = entries.filter(entry => {
    if (entry.store === 'course') return false;
    if (entry.archivedAt || entry.replacedBy) return false;
    if (entry.tier === 'quiet' && entry.openCards.length === 0) return false;
    if (isMasked(entry)) return false;
    return true;
  });

  const visibleProjects = projects.filter(p => !hiddenSet.has(p.id) && !isProjectMasked(p));
  const projectById = new Map(visibleProjects.map(p => [p.id, p]));
  const eligibleByKey = new Map(eligible.map(e => [e.key, e]));

  // Resolve local project ownership per entry, inheriting from parentKey ancestor when a sub-page omits localProjects.
  const resolveLocalProjectIds = (entry: CatalogueEntry): string[] => {
    const direct = (entry.localProjects ?? []).map(lp => lp.id).filter(id => projectById.has(id));
    if (direct.length > 0) return [...new Set(direct)];
    const seen = new Set<string>([entry.key]);
    let cur = entry.parentKey ?? null;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const parent = eligibleByKey.get(cur);
      if (!parent) break;
      const inherited = (parent.localProjects ?? []).map(lp => lp.id).filter(id => projectById.has(id));
      if (inherited.length > 0) return [...new Set(inherited)];
      cur = parent.parentKey ?? null;
    }
    return [];
  };

  const entriesByLocalProject = new Map<string, CatalogueEntry[]>();
  const entriesBySystemProject = new Map<string, CatalogueEntry[]>();
  const unfiledEntries: CatalogueEntry[] = [];

  for (const entry of eligible) {
    const localIds = resolveLocalProjectIds(entry);
    if (localIds.length > 0) {
      for (const pid of localIds) {
        const list = entriesByLocalProject.get(pid) ?? [];
        list.push(entry);
        entriesByLocalProject.set(pid, list);
      }
      continue;
    }
    const sysId = (entry.project && entry.project !== 'none' ? entry.project : null)
      ?? (entry.shelfProject && entry.shelfProject !== 'none' ? entry.shelfProject : null);
    if (sysId) {
      const list = entriesBySystemProject.get(sysId) ?? [];
      list.push(entry);
      entriesBySystemProject.set(sysId, list);
      continue;
    }
    unfiledEntries.push(entry);
  }

  // Cycle-safe parentId hierarchy for local projects.
  const parentProjectOf = new Map<string, string | null>();
  for (const project of visibleProjects) {
    const p = project.parentId && project.parentId !== project.id && projectById.has(project.parentId)
      ? project.parentId
      : null;
    parentProjectOf.set(project.id, p);
  }
  for (const project of visibleProjects) {
    const seen = new Set<string>([project.id]);
    let cur = parentProjectOf.get(project.id) ?? null;
    while (cur) {
      if (seen.has(cur)) {
        parentProjectOf.set(project.id, null);
        break;
      }
      seen.add(cur);
      cur = parentProjectOf.get(cur) ?? null;
    }
  }

  const childProjectsMap = new Map<string, SidebarLocalProjectInput[]>();
  const rootProjectInputs: SidebarLocalProjectInput[] = [];
  for (const project of visibleProjects) {
    const p = parentProjectOf.get(project.id) ?? null;
    if (p) {
      const list = childProjectsMap.get(p) ?? [];
      list.push(project);
      childProjectsMap.set(p, list);
    } else {
      rootProjectInputs.push(project);
    }
  }

  const visitedProjects = new Set<string>();
  const sortProjectNodes = (nodes: SidebarProjectNode[]) => {
    nodes.sort((a, b) =>
      (b.latestAt - a.latestAt)
      || (b.totalPages - a.totalPages)
      || a.title.localeCompare(b.title));
  };

  const buildProjectNode = (project: SidebarLocalProjectInput, depth: number): SidebarProjectNode => {
    visitedProjects.add(project.id);
    const directEntries = entriesByLocalProject.get(project.id) ?? [];
    const pages = buildWorkspacePageTree(directEntries, { isMasked: () => false });
    const children = (childProjectsMap.get(project.id) ?? [])
      .filter(child => !visitedProjects.has(child.id))
      .map(child => buildProjectNode(child, depth + 1));
    sortProjectNodes(children);

    let latestAt = Math.max(parseEpoch(project.updatedAt), parseEpoch(project.createdAt));
    for (const entry of directEntries) {
      const t = parseEpoch(entry.at);
      if (t > latestAt) latestAt = t;
    }
    for (const child of children) {
      if (child.latestAt > latestAt) latestAt = child.latestAt;
    }
    const totalPages = directEntries.length + children.reduce((sum, child) => sum + child.totalPages, 0);

    return {
      key: `local:${project.id}`,
      id: project.id,
      slug: project.slug,
      title: project.title,
      private: Boolean(project.private),
      depth,
      pages,
      children,
      directPages: directEntries.length,
      totalPages,
      latestAt,
    };
  };

  const localProjects = rootProjectInputs.map(p => buildProjectNode(p, 0));
  for (const p of visibleProjects) {
    if (!visitedProjects.has(p.id)) localProjects.push(buildProjectNode(p, 0));
  }
  sortProjectNodes(localProjects);

  const systemProjects: SidebarSystemProjectGroup[] = [];
  let systemPageCount = 0;
  for (const [id, bucket] of entriesBySystemProject.entries()) {
    const pages = buildWorkspacePageTree(bucket, { isMasked: () => false });
    let latestAt = 0;
    for (const entry of bucket) {
      const t = parseEpoch(entry.at);
      if (t > latestAt) latestAt = t;
    }
    systemPageCount += bucket.length;
    systemProjects.push({
      key: `repo:${id}`,
      id,
      label: formatSystemName(id),
      pages,
      totalPages: bucket.length,
      latestAt,
    });
  }
  systemProjects.sort((a, b) =>
    (b.latestAt - a.latestAt)
    || (b.totalPages - a.totalPages)
    || a.label.localeCompare(b.label));

  const unfiled = buildWorkspacePageTree(unfiledEntries, { isMasked: () => false });

  return {
    localProjects,
    allLocalProjects: visibleProjects,
    systemProjects,
    systemPageCount,
    unfiled,
    unfiledCount: unfiledEntries.length,
    totalEligiblePages: eligible.length,
  };
}
