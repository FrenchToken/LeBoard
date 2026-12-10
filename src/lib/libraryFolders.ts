import type { CatalogueEntry } from '../../shared/catalogue';
import { domainLabel, libraryType, topicLabel } from '../../shared/artifact-library';
import { boardSettings } from '../../shared/board-settings';
import { folderSegments, fsFolderKey, normalizeFolderPath, type LibraryFolderRecord } from '../../shared/library-fs';
import { compareWorkspaceSiblings } from '../../shared/workspace-templates';

/*
 * #443 PR B + W5 Multi-View Notion Tree:
 * Pure reads of the catalogue rows the Library already shows.
 * Supports 5 switchable Notion-style nested views:
 * - `project` (default): Project › Kind › (auto Topic subfolder when > 6 entries & >= 2 topics) › Pages
 * - `agent`: Agent / Lead › Project › (auto Topic subfolder when > 6 entries) › Pages
 * - `courses`: Courses & Lessons › Project / Domain › Topic › Pages
 * - `deep-dives`: Deep Explanations & Audits › Project › Topic › Pages
 * - `kind`: Kind › Project › (auto Topic subfolder when > 6 entries) › Pages
 */

/** The five kinds of the tree, in the order the owner listed them. */
export const TREE_KINDS = ['decision', 'explanation', 'course', 'source', 'record'] as const;
export type TreeKind = typeof TREE_KINDS[number];

/** The five Library tree views (persisted in LibraryDisplay). */
export const TREE_VIEW_MODES = ['project', 'agent', 'courses', 'deep-dives', 'kind'] as const;
export type TreeViewMode = typeof TREE_VIEW_MODES[number];

/** Minimum entries in a bucket before auto-nesting Notion-style topic subfolders. */
export const TOPIC_SUBFOLDER_MIN_ENTRIES = 7;

/** Max unplaced direct pages in a local project before splitting by kind; small/medium local projects show pages directly like Notion. */
export const DIRECT_PROJECT_MAX_ENTRIES = 12;

/** A PR explainer explains; work notes are records; a resource is a source. */
export function treeKindOf(entry: Pick<CatalogueEntry, 'pullRequests' | 'reason' | 'kind'>): TreeKind {
  const type = libraryType(entry);
  if (type === 'decision' || type === 'course' || type === 'record') return type;
  if (type === 'notes') return 'record';
  if (type === 'resource') return 'source';
  return 'explanation';
}

export const time = (entry: Pick<CatalogueEntry, 'at'>) => Date.parse(entry.at) || 0;
export const newestFirst = (a: CatalogueEntry, b: CatalogueEntry) => time(b) - time(a) || a.key.localeCompare(b.key);

/**
 * A replaced, archived or quiet page stays out of the tree (it keeps its address, and the Table still lists it), unless a
 * card on it is still open: then it stays, marked « Needs you », like the Table's active section (librarySection).
 */
export const inTree = (entry: CatalogueEntry) => entry.openCards.length > 0 || (entry.tier !== 'quiet' && !entry.replacedBy && !entry.archivedAt);

/** A page linked to a private local project: masked in the tree until he reveals private rows. */
export const inPrivateProject = (entry: Pick<CatalogueEntry, 'localProjects'>) => !!entry.localProjects?.some(project => project.private);

/** Only handle tree-row navigation/activation when the key event targets the row itself, not a focused child control (e.g. delete ×). */
export function shouldHandleTreeRowKey(event: { target: EventTarget | null; currentTarget: EventTarget | null; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): boolean {
  // The row itself, or its chevron (a mouse click can leave focus there); never the row's × or another control.
  const target = event.target as { classList?: { contains?: (name: string) => boolean } } | null;
  const onRow = event.target === event.currentTarget || Boolean(target?.classList?.contains?.('ltree__twist'));
  return onRow && !event.metaKey && !event.ctrlKey && !event.altKey;
}

/** Config project ids the Board ships with, for a Board whose settings give them no display name. */
const CONFIG_NAMES: Record<string, { en: string; fr: string }> = {
  learning: { en: 'Learning', fr: 'Apprentissage' },
  'master-board': { en: 'LeBoard', fr: 'LeBoard' },
};

/**
 * A config project's name, never its raw id (#443, owner's Library: « learning » beside « Learning system »): the display
 * name in the Board settings, else the built-in name, else the id as plain words (« sample-notes » reads « sample notes »;
 * a one-word id reads as that word).
 */
export function configProjectName(id: string, locale: string, settings: (id: string) => string | null | undefined = id => boardSettings().projects?.find(project => project.id === id)?.label): string {
  const named = settings(id)?.trim();
  if (named) return named;
  const known = CONFIG_NAMES[id];
  if (known) return locale === 'fr' ? known.fr : known.en;
  return id.replace(/[-_.]+/g, ' ').trim();
}

export interface TreeKindGroup { key: string; kind: TreeKind; entries: CatalogueEntry[] }
export interface TreeProject {
  /** `local:<id>`, `project:<id>`, `private` or `none`. */
  key: string;
  label: string | null;
  /** The config project id of a `project:<id>` folder; its name comes from `configProjectName` in his language. */
  configId: string | null;
  private: boolean;
  /** Its newest page, for the order of projects. */
  at: number;
  entries: CatalogueEntry[];
  kinds: TreeKindGroup[];
}
export interface LibraryFolders { recent: CatalogueEntry[]; projects: TreeProject[] }

export type TreeFolderIcon = 'folder' | 'private' | 'none' | 'agent' | 'topic' | TreeKind;

export type TreeFolderLabelKind =
  | 'none'
  | 'private'
  | 'kind'
  | 'config-project'
  | 'other-topics'
  | 'unknown-agent'
  | 'pull-requests';

export interface TreeFolderNode {
  /** Stable path key across folds & breadcrumbs. */
  key: string;
  /** Display label; resolved via i18n when `labelKind` requires localization. */
  label: string | null;
  labelKind?: TreeFolderLabelKind;
  kind?: TreeKind;
  configId?: string | null;
  icon: TreeFolderIcon;
  private: boolean;
  /** All entries under this folder (newest first, de-duplicated by key). */
  entries: CatalogueEntry[];
  /** Entries sitting directly inside this custom FS folder (when the folder also has nested subfolders). */
  directEntries?: CatalogueEntry[];
  /** Nested Notion-style child folders (empty when pages sit directly inside this folder). */
  children: TreeFolderNode[];
  /** Newest entry timestamp for ordering sibling folders. */
  at: number;
  /** Normalized nested FS path ("Architecture/Voice") when this node is a Notion-style custom folder. */
  fsPath?: string | null;
  /** Project bucket scope key (`local:<id>`, `project:<id>`, or `none`) for creating/moving items. */
  projectScope?: string | null;
  /** True when this node represents an explicit Notion FS folder (supports subfolders, rename, delete, drop). */
  isCustomFolder?: boolean;
  /** True when this node is a nested local sub-project (parentId -> child). */
  isSubproject?: boolean;
  /** Local project id (without `local:` prefix) when this node maps to a Board local project. */
  localProjectId?: string | null;
}

export interface LibraryTreeModel {
  view: TreeViewMode;
  recent: CatalogueEntry[];
  roots: TreeFolderNode[];
  total: number;
  /** Legacy projection for callers expecting LibraryFolders. */
  projects: TreeProject[];
  /** Notion-style document-under-document sub-page adjacency (parentKey -> direct child entries). */
  childrenByParent: Map<string, CatalogueEntry[]>;
  /** Fast lookup for visible entries by key. */
  entryByKey: Map<string, CatalogueEntry>;
}

export interface LibraryLocalProjectInput {
  id: string;
  title: string;
  parentId?: string | null;
  private?: boolean;
  slug?: string;
}

export interface LibraryTreeOptions {
  /** Whether private names/topics may be revealed (owner toggle). Never true for observers. */
  reveal?: boolean;
  /** Optional privacy redactor for free-text labels & raw IDs (agent leads, project IDs/titles, topic/domain IDs). */
  redactLabel?: (raw: string, kind?: 'project' | 'agent' | 'topic') => string | null;
  /** Whole-entry privacy predicate matching the tree row mask (entry.private || (!reveal && privateRow([entry]))). */
  isEntryPrivate?: (entry: CatalogueEntry) => boolean;
  /** Persisted custom folders (including empty ones created by the owner). */
  customFolders?: readonly LibraryFolderRecord[];
  /** Local projects metadata (with parentId) so sub-projects nest recursively under their parent project. */
  localProjects?: readonly LibraryLocalProjectInput[];
}

export const RECENT_DAYS = 7;
export const RECENT_MAX = 40;
const RECENT_MIN = 10;

const PROVIDER_LABELS: Record<'claude' | 'codex' | 'gemini', string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
};

const GENERIC_SUBJECTS = new Set(['general', 'other', 'untitled', 'misc', 'notes', 'default', 'none', 'autre', 'divers']);

/** Returns true if an entry belongs to the Courses view. */
export function isCourseEntry(entry: CatalogueEntry): boolean {
  return treeKindOf(entry) === 'course' || entry.isLesson || entry.purpose === 'teach' || entry.store === 'course';
}

/** Returns true if an entry belongs to the Deep Dives view (substantive explanations, audits, consolidations). */
export function isDeepDiveEntry(entry: CatalogueEntry): boolean {
  if (treeKindOf(entry) !== 'explanation') return false;
  if (entry.reason === 'work-notes' || entry.reason === 'status') return false;
  if (entry.purpose === 'status' || entry.purpose === 'decide') return false;
  if (entry.reason === 'pr-explainer' || /^PR\s*#\d+/i.test(entry.title.trim())) return false;
  return true;
}

interface BucketSpec {
  id: string;
  label: string | null;
  labelKind?: TreeFolderLabelKind;
  configId?: string | null;
  icon: TreeFolderIcon;
  private: boolean;
}

const PRIVATE_BUCKET: BucketSpec = { id: 'private', label: null, labelKind: 'private', icon: 'private', private: true };

function entryIsMasked(entry: CatalogueEntry, options: LibraryTreeOptions): boolean {
  if (entry.private) return true;
  if (options.isEntryPrivate) return options.isEntryPrivate(entry);
  return !options.reveal && inPrivateProject(entry);
}

function redactPair(rawId: string, label: string, kind: 'project' | 'agent' | 'topic', options: LibraryTreeOptions): string | null {
  if (!options.redactLabel) return label;
  // Check BOTH raw identifier and visible label so private words never survive into folder keys (data-tree-folder).
  if (options.redactLabel(rawId, kind) === null) return null;
  const safeLabel = options.redactLabel(label, kind);
  return safeLabel === null ? null : safeLabel;
}

function projectBucketsOf(entry: CatalogueEntry, options: LibraryTreeOptions): BucketSpec[] {
  if (inPrivateProject(entry)) {
    return [PRIVATE_BUCKET];
  }
  const local = entry.localProjects ?? [];
  if (local.length) {
    return local.map(project => {
      const safe = redactPair(project.id, project.title, 'project', options);
      if (safe === null) return PRIVATE_BUCKET;
      return { id: `local:${project.id}`, label: safe, icon: 'folder', private: false };
    });
  }
  const cfg = entry.shelfProject ?? entry.project;
  if (cfg) {
    const label = configProjectName(cfg, 'en');
    if (redactPair(cfg, label, 'project', options) === null) return [PRIVATE_BUCKET];
    return [{
      id: `project:${cfg}`,
      label,
      labelKind: 'config-project',
      configId: cfg,
      icon: 'folder',
      private: false,
    }];
  }
  return [{ id: 'none', label: null, labelKind: 'none', icon: 'none', private: false }];
}

function agentBucketOf(entry: CatalogueEntry, options: LibraryTreeOptions): BucketSpec {
  // Whole-entry privacy decision BEFORE agent grouping so a unique lead never discloses a masked row's author.
  if (inPrivateProject(entry) || entryIsMasked(entry, options)) {
    return PRIVATE_BUCKET;
  }
  const leadLabel = entry.lead?.label?.trim();
  if (leadLabel) {
    const safe = options.redactLabel ? options.redactLabel(leadLabel, 'agent') : leadLabel;
    if (safe === null) return PRIVATE_BUCKET;
    if (safe.trim()) {
      const slug = safe.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent';
      return { id: `agent:lead:${slug}`, label: safe, icon: 'agent', private: false };
    }
  }
  const provider = entry.creator?.provider ?? entry.lead?.provider;
  if (provider && PROVIDER_LABELS[provider]) {
    return { id: `agent:provider:${provider}`, label: PROVIDER_LABELS[provider], icon: 'agent', private: false };
  }
  return { id: 'agent:unknown', label: null, labelKind: 'unknown-agent', icon: 'agent', private: false };
}

function courseGroupOf(entry: CatalogueEntry, options: LibraryTreeOptions): BucketSpec[] {
  if (inPrivateProject(entry) || entryIsMasked(entry, options)) {
    return [PRIVATE_BUCKET];
  }
  const projects = projectBucketsOf(entry, options);
  // If linked to a real project (local or config other than generic `learning`), keep it under that project.
  const concrete = projects.filter(p => p.id !== 'none' && p.id !== 'project:learning');
  if (concrete.length) return concrete;
  const primaryDomain = entry.domains?.[0]?.trim();
  if (primaryDomain) {
    const label = domainLabel(primaryDomain);
    if (redactPair(primaryDomain, label, 'topic', options) === null) return [PRIVATE_BUCKET];
    return [{
      id: `domain:${primaryDomain.toLowerCase()}`,
      label,
      icon: 'course',
      private: false,
    }];
  }
  return projects;
}

interface TopicSpec {
  id: string;
  label: string | null;
  labelKind?: TreeFolderLabelKind;
}

/**
 * Extracts a clean, privacy-safe Notion sub-folder topic for an entry.
 * Never exposes a private entry's subject/topic/domain ID or label when masked.
 */
function topicSpecOf(entry: CatalogueEntry, parentLabel: string | null, options: LibraryTreeOptions): TopicSpec | null {
  if (entryIsMasked(entry, options) || ((entry.private || inPrivateProject(entry)) && !options.reveal)) {
    return null;
  }
  const parentLower = (parentLabel ?? '').trim().toLowerCase();

  // 1. Primary curated topic
  const topicId = entry.topics?.[0]?.trim();
  if (topicId) {
    const label = topicLabel(topicId);
    const safe = redactPair(topicId, label, 'topic', options);
    if (safe === null) return null;
    if (safe.toLowerCase() !== parentLower && !GENERIC_SUBJECTS.has(safe.toLowerCase())) {
      return { id: `topic:${topicId.toLowerCase()}`, label: safe };
    }
  }

  // 2. Entry subject title (when distinct from project name and not generic)
  const subjectTitle = entry.subject?.title?.trim();
  if (subjectTitle && subjectTitle.length <= 48) {
    const lower = subjectTitle.toLowerCase();
    if (!GENERIC_SUBJECTS.has(lower) && lower !== parentLower) {
      const safe = options.redactLabel ? options.redactLabel(subjectTitle, 'topic') : subjectTitle;
      if (safe && safe.trim()) {
        const slug = safe.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        if (slug) return { id: `subject:${slug}`, label: safe.trim() };
      }
    }
  }

  // 3. Domain fallback
  const dom = entry.domains?.[0]?.trim();
  if (dom) {
    const label = domainLabel(dom);
    const safe = redactPair(dom, label, 'topic', options);
    if (safe === null) return null;
    if (safe.toLowerCase() !== parentLower) {
      return { id: `domain:${dom.toLowerCase()}`, label: safe };
    }
  }

  // 4. Pull-request explainers grouped cleanly out of general deep dives
  if (entry.pullRequests?.length > 0) {
    return { id: 'prs', label: null, labelKind: 'pull-requests' };
  }

  return null;
}

/**
 * Auto-splits a list of entries into Notion-style Topic subfolders when either `force` is true (with >= 2 topics)
 * or `entries.length >= TOPIC_SUBFOLDER_MIN_ENTRIES` and at least 2 distinct topics exist.
 */
function buildTopicSubfolders(
  parentKey: string,
  parentLabel: string | null,
  entries: CatalogueEntry[],
  options: LibraryTreeOptions,
  minEntries = TOPIC_SUBFOLDER_MIN_ENTRIES,
): TreeFolderNode[] {
  if (entries.length < minEntries) return [];
  const buckets = new Map<string, { spec: TopicSpec; entries: CatalogueEntry[]; at: number }>();
  const ungrouped: CatalogueEntry[] = [];

  for (const entry of entries) {
    const spec = topicSpecOf(entry, parentLabel, options);
    if (!spec) {
      ungrouped.push(entry);
      continue;
    }
    const existing = buckets.get(spec.id) ?? { spec, entries: [], at: 0 };
    if (!existing.entries.includes(entry)) existing.entries.push(entry);
    existing.at = Math.max(existing.at, time(entry));
    buckets.set(spec.id, existing);
  }

  // Keep topics that either have >= 2 pages or when total named buckets >= 2 and they cover enough entries.
  const multi = [...buckets.values()].filter(b => b.entries.length >= 2);
  const named = multi.length >= 2 ? multi : [...buckets.values()];
  if (named.length < 2) return [];

  // Roll singletons into ungrouped if we kept only multi-item topics so we don't create 20 1-item folders.
  const keptIds = new Set(named.map(b => b.spec.id));
  const rest = [...ungrouped];
  for (const [id, b] of buckets.entries()) {
    if (!keptIds.has(id)) {
      for (const e of b.entries) if (!rest.includes(e)) rest.push(e);
    }
  }

  const children: TreeFolderNode[] = named
    .sort((a, b) => b.entries.length - a.entries.length || b.at - a.at || (a.spec.label ?? '').localeCompare(b.spec.label ?? ''))
    .map(b => ({
      key: `${parentKey}/${b.spec.id}`,
      label: b.spec.label,
      labelKind: b.spec.labelKind,
      icon: 'topic',
      private: false,
      entries: [...b.entries].sort(newestFirst),
      children: [],
      at: b.at,
    }));

  if (rest.length > 0) {
    const sortedRest = [...rest].sort(newestFirst);
    children.push({
      key: `${parentKey}/other`,
      label: null,
      labelKind: 'other-topics',
      icon: 'topic',
      private: false,
      entries: sortedRest,
      children: [],
      at: sortedRest[0] ? time(sortedRest[0]) : 0,
    });
  }

  return children;
}

function rankRoot(node: TreeFolderNode): number {
  if (node.private || node.key === 'private') return 1;
  if (node.labelKind === 'none' || node.labelKind === 'unknown-agent' || node.key === 'none') return 2;
  return 0;
}

function groupByProjects(
  parentPrefix: string,
  entries: CatalogueEntry[],
  options: LibraryTreeOptions,
  autoSubtopics: boolean,
): TreeFolderNode[] {
  const map = new Map<string, TreeFolderNode>();
  for (const entry of entries) {
    for (const spec of projectBucketsOf(entry, options)) {
      const fullKey = parentPrefix ? `${parentPrefix}/${spec.id}` : spec.id;
      const node = map.get(fullKey) ?? {
        key: fullKey,
        label: spec.label,
        labelKind: spec.labelKind,
        configId: spec.configId,
        icon: spec.icon,
        private: spec.private,
        entries: [],
        children: [],
        at: 0,
      };
      if (!node.entries.includes(entry)) node.entries.push(entry);
      node.at = Math.max(node.at, time(entry));
      map.set(fullKey, node);
    }
  }
  const nodes = [...map.values()].sort((a, b) => rankRoot(a) - rankRoot(b) || b.at - a.at || (a.label ?? '').localeCompare(b.label ?? ''));
  for (const node of nodes) {
    node.entries.sort(newestFirst);
    if (autoSubtopics && !node.private) {
      node.children = buildTopicSubfolders(node.key, node.label, node.entries, options);
    }
  }
  return nodes;
}

/**
 * Legacy helper preserved 100% intact for callers & tests:
 * Recent + projects › kinds › pages.
 */
export function libraryFolders(rows: CatalogueEntry[], now: number): LibraryFolders {
  const shown = rows.filter(inTree).sort(newestFirst);
  const since = now - RECENT_DAYS * 864e5;
  const recent = shown.filter(entry => time(entry) >= since).slice(0, RECENT_MAX);
  const projects = new Map<string, TreeProject>();
  const add = (key: string, label: string | null, isPrivate: boolean, entry: CatalogueEntry, configId: string | null = null) => {
    const project = projects.get(key) ?? { key, label, configId, private: isPrivate, at: 0, entries: [], kinds: [] };
    if (!project.entries.includes(entry)) project.entries.push(entry);
    project.at = Math.max(project.at, time(entry));
    projects.set(key, project);
  };
  for (const entry of shown) {
    const local = entry.localProjects ?? [];
    if (inPrivateProject(entry)) add('private', null, true, entry);
    else if (local.length) for (const project of local) add(`local:${project.id}`, project.title, false, entry);
    // Its Board config project (`learning` included), shown by its display name; « No project » only when both are missing.
    else if (entry.shelfProject ?? entry.project) { const id = (entry.shelfProject ?? entry.project)!; add(`project:${id}`, configProjectName(id, 'en'), false, entry, id); }
    else add('none', null, false, entry);
  }
  for (const project of projects.values()) {
    project.kinds = TREE_KINDS.map(kind => ({ key: `${project.key}/${kind}`, kind, entries: project.entries.filter(entry => treeKindOf(entry) === kind) }))
      .filter(group => group.entries.length);
  }
  const rank = (project: TreeProject) => project.key === 'private' ? 2 : project.key === 'none' ? 1 : 0;
  return {
    recent: recent.length >= RECENT_MIN ? recent : shown.slice(0, RECENT_MIN),
    projects: [...projects.values()].sort((a, b) => rank(a) - rank(b) || b.at - a.at || (a.label ?? '').localeCompare(b.label ?? '')),
  };
}

/**
 * Multi-view Notion-style recursive Library tree model.
 * Default `project` view preserves exact `Project › Kind` ordering and auto-nests Topic subfolders
 * only when a kind bucket exceeds `TOPIC_SUBFOLDER_MIN_ENTRIES` (>= 7) across >= 2 topics.
 */
/** Builds an arbitrary-depth Notion-style nested FS folder hierarchy inside one project scope. */
function buildFsFolderTree(
  projectScope: string,
  entries: CatalogueEntry[],
  customPaths: string[],
  options: LibraryTreeOptions,
): { folders: TreeFolderNode[]; placedKeys: Set<string> } {
  interface MutableNode {
    segment: string;
    path: string;
    direct: CatalogueEntry[];
    all: CatalogueEntry[];
    children: Map<string, MutableNode>;
    at: number;
  }
  const top = new Map<string, MutableNode>();
  const ensure = (rawPath: string): MutableNode | null => {
    const segs = folderSegments(rawPath);
    if (!segs.length) return null;
    // Privacy redaction check on folder segments if configured
    if (options.redactLabel) {
      for (const seg of segs) {
        if (options.redactLabel(seg, 'topic') === null) return null;
      }
    }
    let map = top;
    let cur: MutableNode | null = null;
    let acc = '';
    for (const seg of segs) {
      acc = acc ? `${acc}/${seg}` : seg;
      let node = map.get(seg);
      if (!node) {
        node = { segment: seg, path: acc, direct: [], all: [], children: new Map(), at: 0 };
        map.set(seg, node);
      }
      cur = node;
      map = node.children;
    }
    return cur;
  };

  for (const raw of customPaths) ensure(raw);

  const placedKeys = new Set<string>();
  for (const entry of entries) {
    const fp = normalizeFolderPath(entry.folderPath);
    if (!fp) continue;
    const leaf = ensure(fp);
    if (!leaf) continue;
    placedKeys.add(entry.key);
    leaf.direct.push(entry);
    // Propagate entry upward into all ancestor folders for recursive counts & trail reveal
    let map = top;
    for (const seg of folderSegments(fp)) {
      const node = map.get(seg);
      if (!node) break;
      if (!node.all.includes(entry)) node.all.push(entry);
      node.at = Math.max(node.at, time(entry));
      map = node.children;
    }
  }

  const freeze = (map: Map<string, MutableNode>): TreeFolderNode[] =>
    [...map.values()]
      .sort((a, b) => a.segment.localeCompare(b.segment, undefined, { sensitivity: 'base' }))
      .map(node => ({
        key: fsFolderKey(projectScope, node.path),
        label: node.segment,
        icon: 'folder' as const,
        private: false,
        entries: [...node.all].sort(newestFirst),
        directEntries: [...node.direct].sort(newestFirst),
        children: freeze(node.children),
        at: node.at,
        fsPath: node.path,
        projectScope,
        isCustomFolder: true,
      }));

  return { folders: freeze(top), placedKeys };
}

function folderMatchesProjectScope(folderProject: string | null, projectScope: string, configId?: string | null): boolean {
  if (!folderProject) return projectScope === 'none';
  if (folderProject === projectScope) return true;
  if (configId && (folderProject === configId || folderProject === `project:${configId}`)) return true;
  return false;
}

/** Cycle-safe parentKey -> direct child entries map for Notion sub-page imbrication. */
function buildSubpageIndex(entries: readonly CatalogueEntry[]): { childrenByParent: Map<string, CatalogueEntry[]>; entryByKey: Map<string, CatalogueEntry> } {
  const entryByKey = new Map(entries.map(e => [e.key, e]));
  const childrenByParent = new Map<string, CatalogueEntry[]>();
  const createsCycle = (childKey: string, parentKey: string): boolean => {
    const seen = new Set<string>([childKey]);
    let cur: string | null | undefined = parentKey;
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = entryByKey.get(cur)?.parentKey;
    }
    return false;
  };
  for (const entry of entries) {
    const p = entry.parentKey;
    if (!p || !entryByKey.has(p) || createsCycle(entry.key, p)) continue;
    const list = childrenByParent.get(p) ?? [];
    list.push(entry);
    childrenByParent.set(p, list);
  }
  for (const list of childrenByParent.values()) list.sort(compareWorkspaceSiblings);
  return { childrenByParent, entryByKey };
}

export function libraryTreeModel(
  rows: CatalogueEntry[],
  now: number,
  view: TreeViewMode = 'project',
  options: LibraryTreeOptions = {},
): LibraryTreeModel {
  const baseShown = rows.filter(inTree).sort(newestFirst);
  const scoped =
    view === 'courses'
      ? baseShown.filter(isCourseEntry)
      : view === 'deep-dives'
        ? baseShown.filter(isDeepDiveEntry)
        : baseShown;

  const since = now - RECENT_DAYS * 864e5;
  const recentRaw = scoped.filter(entry => time(entry) >= since).slice(0, RECENT_MAX);
  const recent = recentRaw.length >= RECENT_MIN ? recentRaw : scoped.slice(0, RECENT_MIN);
  const legacy = libraryFolders(rows, now);

  let roots: TreeFolderNode[] = [];

  const { childrenByParent, entryByKey } = buildSubpageIndex(scoped);
  const customFolders = options.customFolders ?? [];

  if (view === 'project') {
    const projectNodes = groupByProjects('', scoped, options, false);
    const localProjectsList = options.localProjects ?? [];

    // Ensure persisted empty folders under a scope that has no pages yet still appear
    const existingScopes = new Set(projectNodes.map(n => n.key));
    for (const folder of customFolders) {
      const scope = folder.project
        ? (folder.project.startsWith('local:') || folder.project.startsWith('project:') ? folder.project : `project:${folder.project}`)
        : 'none';
      if (existingScopes.has(scope)) continue;
      if (scope === 'none') {
        existingScopes.add('none');
        projectNodes.push({ key: 'none', label: null, labelKind: 'none', icon: 'none', private: false, entries: [], children: [], at: 0, projectScope: 'none' });
      } else if (scope.startsWith('project:')) {
        const cfg = scope.slice('project:'.length);
        existingScopes.add(scope);
        projectNodes.push({ key: scope, label: configProjectName(cfg, 'en'), labelKind: 'config-project', configId: cfg, icon: 'folder', private: false, entries: [], children: [], at: 0, projectScope: scope });
      }
    }

    // Build safe local-project lookup (respecting privacy redaction) for recursive parentId sub-project nesting
    const visibleLocalById = new Map<string, { id: string; label: string; parentId: string | null }>();
    for (const lp of localProjectsList) {
      if (lp.private && !options.reveal) continue;
      const safe = redactPair(lp.id, lp.title, 'project', options);
      if (safe === null) continue;
      visibleLocalById.set(lp.id, { id: lp.id, label: safe, parentId: lp.parentId ?? null });
    }
    const localChildrenByParent = new Map<string, string[]>();
    const hasLocalCycle = (childId: string, parentId: string): boolean => {
      const seen = new Set<string>([childId]);
      let cur: string | null | undefined = parentId;
      while (cur) {
        if (seen.has(cur)) return true;
        seen.add(cur);
        cur = visibleLocalById.get(cur)?.parentId ?? null;
      }
      return false;
    };
    for (const lp of visibleLocalById.values()) {
      if (lp.parentId && visibleLocalById.has(lp.parentId) && !hasLocalCycle(lp.id, lp.parentId)) {
        const list = localChildrenByParent.get(lp.parentId) ?? [];
        list.push(lp.id);
        localChildrenByParent.set(lp.parentId, list);
      }
    }

    // Ensure every visible local sub-project and its ancestor chain have a node when localProjects metadata is provided
    const nodeByKey = new Map<string, TreeFolderNode>(projectNodes.map(n => [n.key, n]));
    const ensureLocalNode = (id: string): TreeFolderNode | null => {
      const key = `local:${id}`;
      const existing = nodeByKey.get(key);
      if (existing) {
        existing.localProjectId = id;
        return existing;
      }
      const meta = visibleLocalById.get(id);
      if (!meta) return null;
      const created: TreeFolderNode = {
        key,
        label: meta.label,
        icon: 'folder',
        private: false,
        entries: [],
        children: [],
        at: 0,
        projectScope: key,
        localProjectId: id,
      };
      nodeByKey.set(key, created);
      projectNodes.push(created);
      return created;
    };
    for (const [parentId, childIds] of localChildrenByParent.entries()) {
      const parentKey = `local:${parentId}`;
      const hasAnyActivity = nodeByKey.has(parentKey) || childIds.some(cid => nodeByKey.has(`local:${cid}`));
      if (!hasAnyActivity) continue;
      ensureLocalNode(parentId);
      for (const cid of childIds) ensureLocalNode(cid);
    }

    const buildProjectBody = (projectNode: TreeFolderNode, isSubproject: boolean): TreeFolderNode => {
      const scope = projectNode.key;
      const localId = scope.startsWith('local:') ? scope.slice('local:'.length) : null;
      if (projectNode.private) return { ...projectNode, projectScope: scope };

      // Recursively build nested sub-project nodes first so entries already filed in a sub-project do not duplicate directly in the parent
      const childIds = localId ? (localChildrenByParent.get(localId) ?? []) : [];
      const subProjectNodes: TreeFolderNode[] = childIds
        .map(cid => nodeByKey.get(`local:${cid}`))
        .filter((n): n is TreeFolderNode => Boolean(n))
        .map(childNode => buildProjectBody(childNode, true))
        .sort((a, b) => b.at - a.at || (a.label ?? '').localeCompare(b.label ?? ''));

      const subProjectEntryKeys = new Set<string>();
      for (const sub of subProjectNodes) {
        for (const e of sub.entries) subProjectEntryKeys.add(e.key);
      }
      const ownEntries = projectNode.entries.filter(entry => !subProjectEntryKeys.has(entry.key));

      const matchingCustomPaths = customFolders
        .filter(f => folderMatchesProjectScope(f.project, scope, projectNode.configId))
        .map(f => f.path);
      const { folders: fsFolders, placedKeys } = buildFsFolderTree(scope, ownEntries, matchingCustomPaths, options);
      const unplaced = ownEntries.filter(entry => !placedKeys.has(entry.key));

      // For local projects with a manageable number of unplaced pages (<= 12), show pages directly like Notion
      // instead of forcing a Kind wall between the project and its pages/sub-pages.
      const directNotionMode = Boolean(localId && localProjectsList.length > 0 && unplaced.length <= DIRECT_PROJECT_MAX_ENTRIES);

      const kinds: TreeFolderNode[] = directNotionMode
        ? []
        : TREE_KINDS.map(kind => {
            const entries = unplaced.filter(entry => treeKindOf(entry) === kind);
            const key = `${projectNode.key}/${kind}`;
            const children = buildTopicSubfolders(key, projectNode.label, entries, options);
            return {
              key,
              label: null,
              labelKind: 'kind' as const,
              kind,
              icon: kind,
              private: false,
              entries,
              children,
              at: entries[0] ? time(entries[0]) : 0,
              projectScope: scope,
            };
          }).filter(group => group.entries.length > 0);

      // Merge sub-project entries into parent aggregate entries (de-duplicated) for accurate recursive counts & reveal
      const combinedEntries: CatalogueEntry[] = [...projectNode.entries];
      const seenKeys = new Set(combinedEntries.map(e => e.key));
      let maxAt = projectNode.at;
      for (const sub of subProjectNodes) {
        maxAt = Math.max(maxAt, sub.at);
        for (const e of sub.entries) {
          if (!seenKeys.has(e.key)) {
            seenKeys.add(e.key);
            combinedEntries.push(e);
          }
        }
      }
      combinedEntries.sort(newestFirst);

      return {
        ...projectNode,
        entries: combinedEntries,
        directEntries: directNotionMode ? [...unplaced].sort(newestFirst) : undefined,
        at: maxAt,
        projectScope: scope,
        localProjectId: localId,
        isSubproject,
        children: [...subProjectNodes, ...fsFolders, ...kinds],
      };
    };

    const nestedChildKeys = new Set<string>();
    for (const childIds of localChildrenByParent.values()) {
      for (const cid of childIds) nestedChildKeys.add(`local:${cid}`);
    }

    roots = projectNodes
      .filter(node => !nestedChildKeys.has(node.key))
      .map(projectNode => buildProjectBody(projectNode, false))
      .sort((a, b) => rankRoot(a) - rankRoot(b) || b.at - a.at || (a.label ?? '').localeCompare(b.label ?? ''));
  } else if (view === 'agent') {
    const map = new Map<string, TreeFolderNode>();
    for (const entry of scoped) {
      const spec = agentBucketOf(entry, options);
      const node = map.get(spec.id) ?? {
        key: spec.id,
        label: spec.label,
        labelKind: spec.labelKind,
        icon: spec.icon,
        private: spec.private,
        entries: [],
        children: [],
        at: 0,
      };
      if (!node.entries.includes(entry)) node.entries.push(entry);
      node.at = Math.max(node.at, time(entry));
      map.set(spec.id, node);
    }
    roots = [...map.values()]
      .sort((a, b) => rankRoot(a) - rankRoot(b) || b.entries.length - a.entries.length || b.at - a.at)
      .map(agentNode => {
        agentNode.entries.sort(newestFirst);
        if (agentNode.private) return agentNode;
        const projChildren = groupByProjects(agentNode.key, agentNode.entries, options, true);
        return { ...agentNode, children: projChildren.length > 1 ? projChildren : buildTopicSubfolders(agentNode.key, agentNode.label, agentNode.entries, options) };
      });
  } else if (view === 'courses') {
    const map = new Map<string, TreeFolderNode>();
    for (const entry of scoped) {
      for (const spec of courseGroupOf(entry, options)) {
        const node = map.get(spec.id) ?? {
          key: `courses:${spec.id}`,
          label: spec.label,
          labelKind: spec.labelKind,
          configId: spec.configId,
          icon: spec.icon,
          private: spec.private,
          entries: [],
          children: [],
          at: 0,
        };
        if (!node.entries.includes(entry)) node.entries.push(entry);
        node.at = Math.max(node.at, time(entry));
        map.set(spec.id, node);
      }
    }
    roots = [...map.values()]
      .sort((a, b) => rankRoot(a) - rankRoot(b) || b.at - a.at || (a.label ?? '').localeCompare(b.label ?? ''))
      .map(node => {
        node.entries.sort(newestFirst);
        if (node.private) return node;
        return { ...node, children: buildTopicSubfolders(node.key, node.label, node.entries, options, 4) };
      });
  } else if (view === 'deep-dives') {
    roots = groupByProjects('deep', scoped, options, false).map(projectNode => {
      if (projectNode.private) return projectNode;
      return { ...projectNode, children: buildTopicSubfolders(projectNode.key, projectNode.label, projectNode.entries, options, 4) };
    });
  } else {
    // `kind` view: Kind › Project › (auto Topic subfolder) › Pages
    roots = TREE_KINDS.map(kind => {
      const entries = scoped.filter(entry => treeKindOf(entry) === kind);
      const key = `kind:${kind}`;
      const children = groupByProjects(key, entries, options, true);
      return {
        key,
        label: null,
        labelKind: 'kind' as const,
        kind,
        icon: kind,
        private: false,
        entries,
        children,
        at: entries[0] ? time(entries[0]) : 0,
      };
    }).filter(group => group.entries.length > 0);
  }

  return {
    view,
    recent,
    roots,
    total: scoped.length,
    projects: legacy.projects,
    childrenByParent,
    entryByKey,
  };
}

/** Finds a folder node and its full ancestor breadcrumb trail from roots. */
export function findTreeTrail(roots: readonly TreeFolderNode[], folderKey: string): TreeFolderNode[] {
  for (const node of roots) {
    if (node.key === folderKey) return [node];
    if (node.children.length) {
      const trail = findTreeTrail(node.children, folderKey);
      if (trail.length) return [node, ...trail];
    }
  }
  return [];
}

/** The ancestor folder keys that hold a page, from top to deepest folder: to auto-reveal when opened from elsewhere. */
export function foldersOfModel(model: Pick<LibraryTreeModel, 'roots'>, pageKey: string): string[] {
  const walk = (nodes: readonly TreeFolderNode[]): string[] => {
    for (const node of nodes) {
      if (!node.entries.some(entry => entry.key === pageKey)) continue;
      if (node.children.length) {
        const sub = walk(node.children);
        if (sub.length) return [node.key, ...sub];
      }
      return [node.key];
    }
    return [];
  };
  return walk(model.roots);
}

/** Legacy helper: the folders that hold a page, from the top. */
export function foldersOf(folders: LibraryFolders, key: string): string[] {
  for (const project of folders.projects) for (const group of project.kinds) {
    if (group.entries.some(entry => entry.key === key)) return [project.key, group.key];
  }
  return [];
}
