import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Bot,
  ChevronRight,
  Clock,
  Copy,
  CornerLeftUp,
  ExternalLink,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  GraduationCap,
  Hash,
  Layers,
  Link2,
  Lock,
  MessageSquare,
  MoreHorizontal,
  Network,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Scale,
  Search,
  SlidersHorizontal,
  Smile,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { WORKSPACE_TEMPLATES, type WorkspaceTemplateId } from '../../shared/workspace-templates';
import { WorkspaceIconPicker } from '../components/WorkspaceIconPicker';
import { useWorkspaceSidebar, workspaceSidebar } from '../lib/workspaceSidebar';
import { folderSegments, fsFolderKey } from '../../shared/library-fs';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from '../components/ChatControls';
import { copyText } from '../components/Copy';
import { useUi } from '../state/ui';
import { folderCopyPath, folderSupportsFsCreate, resolveFolderRenamePath } from '../lib/contextMenuHelpers';
import { api } from '../api';
import { refreshCatalogue } from '../lib/catalogue';
import type { CatalogueEntry } from '../../shared/catalogue';
import { boardTimezone } from '../../shared/board-settings';
import type { LocalProject } from '../../shared/work-projects';
import { useI18n } from '../i18n';
import { Link, navigate, paths } from '../router';
import { usePrivacy } from '../lib/privacy';
import { catalogueOpenUrl, subLine } from '../lib/catalogueList';
import { useDayName } from '../components/CatalogueRow';
import { PrivateGroup } from '../components/PrivateRows';
import { catalogueDeleteTarget, useLibraryItemDelete } from '../components/LibraryDelete';
import { TalkToAgentButton } from '../components/TalkToAgent';
import { privateRow } from '../lib/todayPage';
import { NoteOutboxRowCount } from '../components/NoteOutbox';
import { useNoteOutbox } from '../lib/useNoteOutbox';
import { columnStore, useFolded } from '../lib/columns';
import { observerLock, unlessObserver } from '../lib/observerLock';
import { projectHomePath } from '../lib/projectHome';
import {
  configProjectName,
  findTreeTrail,
  foldersOfModel,
  inPrivateProject,
  shouldHandleTreeRowKey,
  TREE_VIEW_MODES,
  treeKindOf,
  type LibraryFolders,
  type LibraryTreeModel,
  type TreeFolderIcon,
  type TreeFolderNode,
  type TreeProject,
  type TreeViewMode,
} from '../lib/libraryFolders';
import '../styles/library-tree.css';

/*
 * Executive Editorial Library Rail + Sectioned Space Overview:
 * - Calm 2-row rail (~84px): Row 1 (Library title + `+`, `⋯`, FoldButton), Row 2 (refined Search + inline Filter).
 * - Refined 13.5px tree rows with hover-only `+` / `⋯` overlay actions and 12px tabular-nums counts.
 * - Editorial Space Overview: Serif H1, 1 quiet metadata line, `+ New page`, `+ Section`, `Open in Work ↗`,
 *   followed by clean hairline-grouped Subsection blocks with crisp 1-line scannable rows.
 */

const SECTION_PREVIEW_LIMIT = 8;

function KindIcon({ kind, size = 14 }: { kind: string; size?: number }) {
  switch (kind) {
    case 'decision': return <Scale size={size} aria-hidden="true" />;
    case 'explanation': return <BookOpen size={size} aria-hidden="true" />;
    case 'course': return <GraduationCap size={size} aria-hidden="true" />;
    case 'source': return <Globe size={size} aria-hidden="true" />;
    default: return <FileText size={size} aria-hidden="true" />;
  }
}

function FolderGlyph({ icon, expanded, size = 14 }: { icon: TreeFolderIcon; expanded?: boolean; size?: number }) {
  switch (icon) {
    case 'folder':
    case 'none':
      return expanded ? <FolderOpen size={size} aria-hidden="true" /> : <Folder size={size} aria-hidden="true" />;
    case 'private':
      return <Lock size={Math.max(12, size - 1)} aria-hidden="true" />;
    case 'agent':
      return <Bot size={size} aria-hidden="true" />;
    case 'topic':
      return <Hash size={Math.max(12, size - 1)} aria-hidden="true" />;
    default:
      return <KindIcon kind={icon} size={size} />;
  }
}

function ViewIcon({ view }: { view: TreeViewMode }) {
  switch (view) {
    case 'project': return <Folder size={13} aria-hidden="true" />;
    case 'agent': return <Bot size={13} aria-hidden="true" />;
    case 'courses': return <GraduationCap size={13} aria-hidden="true" />;
    case 'deep-dives': return <BookOpen size={13} aria-hidden="true" />;
    case 'kind': return <Layers size={13} aria-hidden="true" />;
  }
}

const OPEN_KEY = 'master-board:library:tree-open';
const LEAVES = 8;

function readOpen(): Set<string> {
  try { const saved = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]'); return new Set(Array.isArray(saved) ? saved.filter(item => typeof item === 'string') : []); }
  catch { return new Set(); }
}

/** Open folders, remembered (design direction: remember each fold's state). */
export function useTreeFolds() {
  const [open, setOpen] = useState(readOpen);
  const save = (next: Set<string>) => { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...next])); } catch { /* This visit still works. */ } return next; };
  const toggle = useCallback((key: string, value?: boolean) => setOpen(old => {
    const want = value ?? !old.has(key);
    if (want === old.has(key)) return old;
    const next = new Set(old);
    if (want) next.add(key); else next.delete(key);
    return save(next);
  }), []);
  const reveal = useCallback((keys: string[]) => setOpen(old => keys.every(key => old.has(key)) ? old : save(new Set([...old, ...keys]))), []);
  return { open, toggle, reveal };
}

type Row =
  | { id: string; type: 'recent'; level: 1; count: number; search: boolean }
  | { id: string; type: 'folder'; level: number; parent: string | null; node: TreeFolderNode; expanded: boolean; locked: boolean }
  | { id: string; type: 'page'; level: number; parent: string; entry: CatalogueEntry; hasChildren: boolean; expanded: boolean }
  | { id: string; type: 'more'; level: number; parent: string; hidden: number; all: boolean }
  | { id: string; type: 'private'; level: number; parent: string; count: number };

/** Resolves a TreeFolderNode's localized label, masking private names when private rows are hidden. */
function useNodeLabel() {
  const { t } = useI18n(), T = t.catalogue.tree;
  const privacy = usePrivacy();
  return useCallback((node: TreeFolderNode): { label: string; locked: boolean } => {
    if (node.private || node.labelKind === 'private') return { label: T.privateProject, locked: !privacy.reveal };
    if (node.labelKind === 'none') return { label: T.noProject, locked: false };
    if (node.labelKind === 'kind' && node.kind) return { label: T.kinds[node.kind] ?? node.kind, locked: false };
    if (node.labelKind === 'other-topics') return { label: T.otherTopics, locked: false };
    if (node.labelKind === 'unknown-agent') return { label: T.unknownAgent, locked: false };
    if (node.labelKind === 'pull-requests') return { label: T.pullRequests, locked: false };
    const raw = node.configId ? configProjectName(node.configId, t.locale) : node.label ?? '';
    if (!privacy.reveal && privateRow([raw, node.configId])) {
      return { label: T.privateProject, locked: true };
    }
    return { label: raw, locked: false };
  }, [T, t.locale, privacy.reveal]);
}

/** Legacy helper preserved for callers: resolves pages for a folder key against LibraryFolders. */
export function folderPages(folders: LibraryFolders, folder: string): { entries: CatalogueEntry[]; project: TreeProject | null; kind: string | null } {
  if (folder === 'recent') return { entries: folders.recent, project: null, kind: null };
  const [projectKey, kind] = folder.split('/') as [string, string | undefined];
  const project = folders.projects.find(item => item.key === projectKey) ?? null;
  if (!project) return { entries: [], project: null, kind: null };
  if (!kind) return { entries: project.entries, project, kind: null };
  return { entries: project.kinds.find(group => group.kind === kind)?.entries ?? [], project, kind };
}

export interface LibraryFsHandlers {
  onMutated: () => void;
  onCreatedPage?: (url: string) => void;
}

export interface LibraryRailControls {
  query: string;
  onQuery: (next: string) => void;
  filterCount: number;
  filterOpen: boolean;
  onOpenFilter: () => void;
  tokensNode?: ReactNode;
  alertsNode?: ReactNode;
  deletedCount: number;
  outboxCount: number;
  onOpenOutbox: () => void;
  sourcesCount: number;
  onOpenSources: () => void;
  onDisplayMode: (mode: 'tree' | 'map' | 'table') => void;
}

type InlinePrompt =
  | { kind: 'page'; projectScope: string | null; folderPath: string | null; parentKey: string | null; label: string; template?: WorkspaceTemplateId; switchable?: boolean }
  | { kind: 'folder'; projectScope: string | null; parentPath: string | null; label: string; switchable?: boolean }
  | { kind: 'rename-folder'; projectScope: string | null; oldPath: string; initialValue: string; label: string }
  | { kind: 'rename-page'; pageKey: string; initialValue: string; label: string };

interface ContextMenuState {
  anchor: Anchor;
  label: string;
  entries: MenuEntry[];
  rowId: string;
}

interface PageRowDeleteHandle {
  canDelete: boolean;
  busy: boolean;
  remove: () => Promise<void>;
}

function eventContextAnchor(event: MouseEvent<HTMLElement>): Anchor | null {
  if ((event.target as HTMLElement).closest('input, textarea, [contenteditable]')) return null;
  event.preventDefault();
  event.stopPropagation();
  const keyboard = event.clientX === 0 && event.clientY === 0;
  return keyboard
    ? anchorOf(event.currentTarget)
    : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY };
}

function scopeToApiProject(scope: string | null | undefined): { project?: string | null; localProject?: string | null } {
  if (!scope || scope === 'none') return {};
  if (scope.startsWith('local:')) return { localProject: scope.slice('local:'.length) };
  if (scope.startsWith('project:')) return { project: scope.slice('project:'.length) };
  return { project: scope };
}

export function LibraryTreePane({
  model,
  treeView,
  onTreeView,
  folder,
  opened,
  searching,
  controls,
  folds,
  onFolder,
  onOpen,
  fsHandlers,
}: {
  model: LibraryTreeModel;
  treeView: TreeViewMode;
  onTreeView: (view: TreeViewMode) => void;
  folder: string;
  opened: string | null;
  searching: boolean;
  controls: LibraryRailControls;
  folds: ReturnType<typeof useTreeFolds>;
  onFolder: (key: string) => void;
  onOpen: (entry: CatalogueEntry) => void;
  fsHandlers?: LibraryFsHandlers;
}) {
  const { t } = useI18n(), T = t.catalogue.tree, D = t.catalogue.deletion;
  const fr = t.locale.startsWith('fr');
  const privacy = usePrivacy();
  const { notify } = useUi();
  const canEditFs = !privacy.observer && Boolean(fsHandlers);
  const nodeLabel = useNodeLabel();
  const [all, setAll] = useState<Set<string>>(() => new Set());
  const [prompt, setPrompt] = useState<InlinePrompt | null>(null);
  const [promptValue, setPromptValue] = useState('');
  const [promptTemplate, setPromptTemplate] = useState<WorkspaceTemplateId>('blank');
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [iconPicker, setIconPicker] = useState<{ entry: CatalogueEntry; anchor: Anchor } | null>(null);
  const wsPrefs = useWorkspaceSidebar();
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [addAnchor, setAddAnchor] = useState<Anchor | null>(null);
  const [optionsAnchor, setOptionsAnchor] = useState<Anchor | null>(null);
  const promptInputRef = useRef<HTMLInputElement>(null);

  const copyWithToast = useCallback((text: string, kind: 'path' | 'link') => {
    void copyText(text).then(ok => {
      notify({
        tone: ok ? 'success' : 'danger',
        title: ok
          ? (kind === 'path' ? (fr ? 'Chemin copié' : 'Path copied') : (fr ? 'Lien copié' : 'Link copied'))
          : (fr ? 'Impossible de copier' : 'Could not copy'),
      });
    });
  }, [notify, fr]);

  useEffect(() => {
    if (prompt) {
      setPromptValue(prompt.kind === 'rename-folder' || prompt.kind === 'rename-page' ? prompt.initialValue : '');
      setPromptTemplate(prompt.kind === 'page' && prompt.template ? prompt.template : 'blank');
      setPromptError(null);
      window.setTimeout(() => {
        promptInputRef.current?.focus();
        if (prompt.kind === 'rename-folder' || prompt.kind === 'rename-page') promptInputRef.current?.select();
      }, 0);
    }
  }, [prompt]);

  const openContextualPrompt = (kind: 'page' | 'folder', template: WorkspaceTemplateId = 'blank') => {
    const activeNode = folder !== 'recent' && folder !== 'sources' ? findTreeTrail(model.roots, folder).at(-1) : null;
    if (kind === 'folder') {
      setPrompt({
        kind: 'folder',
        projectScope: activeNode?.projectScope ?? 'none',
        parentPath: activeNode?.fsPath ?? null,
        label: activeNode?.fsPath
          ? (fr ? `Sous-dossier dans ${activeNode.fsPath}` : `Subfolder in ${activeNode.fsPath}`)
          : activeNode
            ? (fr ? `Section dans ${nodeLabel(activeNode).label}` : `Section in ${nodeLabel(activeNode).label}`)
            : (fr ? 'Nouveau dossier' : 'New folder'),
        switchable: true,
      });
    } else {
      setPrompt({
        kind: 'page',
        projectScope: activeNode?.projectScope ?? null,
        folderPath: activeNode?.fsPath ?? null,
        parentKey: null,
        template,
        label: activeNode?.fsPath
          ? (fr ? `Nouvelle page dans ${activeNode.fsPath}` : `New page in ${activeNode.fsPath}`)
          : activeNode
            ? (fr ? `Nouvelle page dans ${nodeLabel(activeNode).label}` : `New page in ${nodeLabel(activeNode).label}`)
            : (fr ? 'Nouvelle page' : 'New page'),
        switchable: true,
      });
    }
  };

  const submitPrompt = async (event: FormEvent) => {
    event.preventDefault();
    if (!prompt || promptBusy) return;
    const value = promptValue.trim();
    if (!value) return;
    setPromptBusy(true);
    setPromptError(null);
    try {
      if (prompt.kind === 'rename-page') {
        if (value === prompt.initialValue) {
          setPrompt(null);
          return;
        }
        await api.organizeCatalogueItem({ key: prompt.pageKey, customTitle: value });
        setPrompt(null);
        refreshCatalogue();
        fsHandlers?.onMutated();
      } else if (prompt.kind === 'rename-folder') {
        const nextPath = resolveFolderRenamePath(prompt.oldPath, value);
        if (!nextPath) {
          setPromptError(fr ? 'Nom de dossier invalide.' : 'Invalid folder name.');
          return;
        }
        if (nextPath === prompt.oldPath) {
          setPrompt(null);
          return;
        }
        const proj = prompt.projectScope && prompt.projectScope !== 'none' ? prompt.projectScope : null;
        await api.mutateLibraryFolder({ action: 'rename', project: proj, oldPath: prompt.oldPath, newPath: nextPath });
        setPrompt(null);
        const scopeKey = prompt.projectScope ?? 'none';
        const oldKey = fsFolderKey(scopeKey, prompt.oldPath);
        const nextKey = fsFolderKey(scopeKey, nextPath);
        if (folder === oldKey) onFolder(nextKey);
        refreshCatalogue();
        fsHandlers?.onMutated();
      } else if (prompt.kind === 'folder') {
        const path = prompt.parentPath ? `${prompt.parentPath}/${value}` : value;
        const proj = prompt.projectScope && prompt.projectScope !== 'none' ? prompt.projectScope : null;
        await api.mutateLibraryFolder({ action: 'create', project: proj, path });
        if (prompt.projectScope) folds.toggle(prompt.projectScope, true);
        setPrompt(null);
        fsHandlers?.onMutated();
      } else {
        const projArgs = scopeToApiProject(prompt.projectScope);
        const created = await api.createLibraryPage({
          title: value,
          parentKey: prompt.parentKey,
          folderPath: prompt.folderPath,
          ...projArgs,
          lang: fr ? 'fr' : 'en',
          template: promptTemplate,
        });
        if (prompt.parentKey) folds.toggle(`page:${prompt.parentKey}`, true);
        setPrompt(null);
        refreshCatalogue();
        fsHandlers?.onMutated();
        if (fsHandlers?.onCreatedPage) fsHandlers.onCreatedPage(created.url);
        else navigate(created.url);
      }
    } catch {
      setPromptError(fr ? 'Impossible d’enregistrer.' : 'Could not save.');
    } finally {
      setPromptBusy(false);
    }
  };

  const handleDropOnFolder = async (node: TreeFolderNode, droppedKey: string) => {
    if (!canEditFs || !droppedKey || node.private) return;
    const patch: { key: string; folderPath?: string | null; parentKey?: string | null; project?: string | null; localProject?: string | null } = {
      key: droppedKey,
      parentKey: null,
    };
    if (node.isCustomFolder) {
      patch.folderPath = node.fsPath ?? null;
      if (node.projectScope?.startsWith('local:')) patch.localProject = node.projectScope.slice('local:'.length);
    } else if (node.localProjectId) {
      patch.folderPath = null;
      patch.localProject = node.localProjectId;
    } else if (node.projectScope === node.key) {
      patch.folderPath = null;
      if (node.configId) patch.project = node.configId;
    }
    try {
      await api.organizeCatalogueItem(patch);
      folds.toggle(node.key, true);
      refreshCatalogue();
      fsHandlers?.onMutated();
    } catch { /* ignore invalid drops */ }
  };

  const handleDropOnPage = async (targetEntry: CatalogueEntry, droppedKey: string) => {
    if (!canEditFs || !droppedKey || droppedKey === targetEntry.key) return;
    try {
      await api.organizeCatalogueItem({ key: droppedKey, parentKey: targetEntry.key });
      folds.toggle(`page:${targetEntry.key}`, true);
      refreshCatalogue();
      fsHandlers?.onMutated();
    } catch { /* ignore cycle or private target */ }
  };

  const handleDeleteCustomFolder = async (node: TreeFolderNode) => {
    if (!canEditFs || !node.isCustomFolder || !node.fsPath) return;
    const proj = node.projectScope && node.projectScope !== 'none' ? node.projectScope : null;
    try {
      await api.mutateLibraryFolder({ action: 'delete', project: proj, path: node.fsPath });
      refreshCatalogue();
      fsHandlers?.onMutated();
    } catch { /* ignore */ }
  };

  const masked = useCallback(
    (entry: CatalogueEntry) => entry.private || (!privacy.reveal && (inPrivateProject(entry) || privateRow([entry]))),
    [privacy.reveal],
  );
  const isOpen = (key: string) => searching || folds.open.has(key);

  const rows = useMemo(() => {
    const list: Row[] = [{ id: 'recent', type: 'recent', level: 1, count: model.recent.length, search: searching }];

    const appendPageRecursive = (parentRowId: string, entry: CatalogueEntry, level: number, seen: Set<string>) => {
      if (seen.has(entry.key)) return;
      seen.add(entry.key);
      const rawChildren = (model.childrenByParent.get(entry.key) ?? []).filter(c => !masked(c));
      const hasChildren = rawChildren.length > 0;
      const pageFoldKey = `page:${entry.key}`;
      const expanded = hasChildren && (searching || folds.open.has(pageFoldKey) || rawChildren.some(c => c.key === opened));
      const rowId = `${parentRowId}|${entry.key}`;
      list.push({ id: rowId, type: 'page', level, parent: parentRowId, entry, hasChildren, expanded });
      if (expanded) {
        for (const child of rawChildren) appendPageRecursive(rowId, child, level + 1, seen);
      }
    };

    const appendLeaves = (parentKey: string, entries: CatalogueEntry[], level: number) => {
      const visible = entries.filter(entry => !masked(entry));
      const hidden = entries.length - visible.length;
      const visibleSet = new Set(visible.map(e => e.key));
      const topLevel = visible.filter(e => {
        if (!e.parentKey) return true;
        if (visibleSet.has(e.parentKey)) return false;
        const parentEntry = model.entryByKey.get(e.parentKey);
        return !(parentEntry && !masked(parentEntry));
      });
      const every = searching || all.has(parentKey);
      const shown = every ? topLevel : topLevel.filter((entry, index) => index < LEAVES || entry.key === opened);
      const seen = new Set<string>();
      for (const entry of shown) appendPageRecursive(parentKey, entry, level, seen);
      if (topLevel.length > LEAVES && !searching) {
        list.push({ id: `${parentKey}|more`, type: 'more', level, parent: parentKey, hidden: topLevel.length - shown.length, all: every });
      }
      if (hidden) list.push({ id: `${parentKey}|private`, type: 'private', level, parent: parentKey, count: hidden });
    };

    const visit = (node: TreeFolderNode, level: number, parent: string | null) => {
      const { locked } = nodeLabel(node);
      const expanded = !locked && isOpen(node.key);
      list.push({ id: node.key, type: 'folder', level, parent, node, expanded, locked });
      if (!expanded) return;
      if (node.children.length > 0) {
        for (const child of node.children) visit(child, level + 1, node.key);
        if (node.directEntries && node.directEntries.length > 0) {
          appendLeaves(node.key, node.directEntries, level + 1);
        }
      } else {
        appendLeaves(node.key, node.directEntries ?? node.entries, level + 1);
      }
    };

    for (const root of model.roots) visit(root, 1, null);
    return list;
  }, [model, folds.open, searching, all, opened, masked, nodeLabel]); // eslint-disable-line react-hooks/exhaustive-deps

  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    if (!opened) {
      shownFor.current = null;
      return;
    }
    const path = foldersOfModel(model, opened);
    const parentFolds: string[] = [];
    let cur = model.entryByKey.get(opened);
    const guard = new Set<string>();
    while (cur?.parentKey && !guard.has(cur.parentKey)) {
      guard.add(cur.parentKey);
      parentFolds.push(`page:${cur.parentKey}`);
      cur = model.entryByKey.get(cur.parentKey);
    }
    const toReveal = [...path, ...parentFolds];
    if (!toReveal.length) return;
    const token = `${opened}|${toReveal.join('>')}`;
    if (shownFor.current === token) return;
    shownFor.current = token;
    folds.reveal(toReveal);
  }, [opened, model, folds.reveal]); // eslint-disable-line react-hooks/exhaustive-deps

  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!opened) return;
    const node = scroller.current?.querySelector<HTMLElement>(`[data-tree-page="${CSS.escape(opened)}"]`);
    const box = scroller.current;
    if (!node || !box) return;
    const top = node.offsetTop - box.offsetTop, bottom = top + node.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = top - 8;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight + 8;
  }, [opened, rows.length]);

  const current = opened ? rows.find(row => row.type === 'page' && row.entry.key === opened)?.id : undefined;
  const [focus, setFocus] = useState<string | null>(null);
  const tabStop = rows.some(row => row.id === focus) ? focus : current ?? rows.find(row => row.id === folder)?.id ?? 'recent';
  const refs = useRef(new Map<string, HTMLDivElement>());
  const move = (id: string | undefined) => { if (!id) return; setFocus(id); refs.current.get(id)?.focus(); };
  const activate = (row: Row) => {
    if (row.type === 'page') { const path = foldersOfModel(model, row.entry.key); shownFor.current = `${row.entry.key}|${path.join('>')}`; onOpen(row.entry); }
    else if (row.type === 'more') setAll(old => { const next = new Set(old); if (row.all) next.delete(row.parent); else next.add(row.parent); return next; });
    else if (row.type === 'recent') onFolder('recent');
    else if (row.type === 'private') { if (!privacy.observer) privacy.toggle(); }
    else { onFolder(row.id); if (!row.locked) folds.toggle(row.id, true); }
  };
  const key = (event: KeyboardEvent<HTMLDivElement>, row: Row, index: number) => {
    if (!shouldHandleTreeRowKey(event)) return;
    const expandable = (row.type === 'folder' && !row.locked) || (row.type === 'page' && row.hasChildren);
    const expanded = row.type === 'folder' ? row.expanded : row.type === 'page' ? row.expanded : false;
    const foldKey = row.type === 'page' ? `page:${row.entry.key}` : row.id;
    const parent = 'parent' in row ? row.parent : null;
    const handled = () => { event.preventDefault(); event.stopPropagation(); };
    switch (event.key) {
      case 'ArrowDown': case 'j': handled(); move(rows[index + 1]?.id); break;
      case 'ArrowUp': case 'k': handled(); move(rows[index - 1]?.id); break;
      case 'Home': handled(); move(rows[0]?.id); break;
      case 'End': handled(); move(rows.at(-1)?.id); break;
      case 'ArrowRight': handled();
        if (expandable && !expanded && !searching) folds.toggle(foldKey, true);
        else if (expandable && expanded) move(rows[index + 1]?.id);
        break;
      case 'ArrowLeft': handled();
        if (expandable && expanded && !searching) folds.toggle(foldKey, false);
        else if (parent) move(parent);
        break;
      case 'Enter': case ' ': handled(); activate(row); break;
    }
  };

  const addMenuEntries: MenuEntry[] = useMemo(() => [
    {
      kind: 'item',
      key: 'new-page',
      label: fr ? 'Nouvelle page' : 'New page',
      icon: <FilePlus2 size={14} />,
      disabled: !canEditFs,
      onSelect: () => openContextualPrompt('page', 'blank'),
    },
    {
      kind: 'item',
      key: 'new-folder',
      label: fr ? 'Nouveau dossier / section' : 'New folder / section',
      icon: <FolderPlus size={14} />,
      disabled: !canEditFs,
      onSelect: () => openContextualPrompt('folder'),
    },
    { kind: 'separator', key: 'sep-templates' },
    { kind: 'heading', key: 'h-templates', label: fr ? 'Modèles de page' : 'Page templates' },
    ...WORKSPACE_TEMPLATES.filter(tpl => tpl.id !== 'blank').map(tpl => ({
      kind: 'item' as const,
      key: `tpl-${tpl.id}`,
      label: fr ? tpl.label.fr : tpl.label.en,
      icon: <span aria-hidden="true">{tpl.icon}</span>,
      disabled: !canEditFs,
      onSelect: () => openContextualPrompt('page', tpl.id),
    })),
  ], [fr, canEditFs, folder, model.roots]); // eslint-disable-line react-hooks/exhaustive-deps

  const optionsMenuEntries: MenuEntry[] = useMemo(() => [
    { kind: 'heading', key: 'h-view-by', label: fr ? 'Grouper par' : 'View by' },
    ...TREE_VIEW_MODES.map(mode => ({
      kind: 'radio' as const,
      key: `view-${mode}`,
      label: T.views[mode],
      icon: <ViewIcon view={mode} />,
      checked: treeView === mode,
      onSelect: () => onTreeView(mode),
    })),
    { kind: 'separator', key: 'sep-display' },
    { kind: 'heading', key: 'h-display', label: fr ? 'Affichage' : 'Display' },
    {
      kind: 'radio',
      key: 'display-tree',
      label: fr ? 'Arborescence' : 'Tree',
      icon: <Folder size={13} />,
      checked: true,
      onSelect: () => controls.onDisplayMode('tree'),
    },
    {
      kind: 'radio',
      key: 'display-map',
      label: fr ? 'Carte / Graphe de connaissances' : 'Map / Knowledge Graph',
      icon: <Network size={13} />,
      checked: false,
      onSelect: () => controls.onDisplayMode('map'),
    },
    {
      kind: 'radio',
      key: 'display-table',
      label: T.table,
      icon: <Table2 size={13} />,
      checked: false,
      onSelect: () => controls.onDisplayMode('table'),
    },
    { kind: 'separator', key: 'sep-tools' },
    { kind: 'heading', key: 'h-tools', label: fr ? 'Outils' : 'Tools' },
    {
      kind: 'item',
      key: 'tool-sources',
      label: t.catalogue.library.sources,
      icon: <Globe size={13} />,
      tag: controls.sourcesCount > 0 ? String(controls.sourcesCount) : undefined,
      onSelect: controls.onOpenSources,
    },
    {
      kind: 'item',
      key: 'tool-decisions',
      label: fr ? 'Journal des décisions' : 'Decision log',
      icon: <Scale size={13} />,
      onSelect: () => navigate(paths.library(null, '?view=decisions')),
    },
    {
      kind: 'item',
      key: 'tool-feedback',
      label: fr ? 'Retours' : 'Feedback',
      icon: <MessageSquare size={13} />,
      onSelect: () => navigate(paths.library(null, '?view=feedback')),
    },
    {
      kind: 'item',
      key: 'tool-deleted',
      label: t.catalogue.deletion.deletedTab,
      icon: <Trash2 size={13} />,
      tag: controls.deletedCount > 0 ? String(controls.deletedCount) : undefined,
      onSelect: () => navigate(paths.library(null, '?view=deleted')),
    },
    ...(controls.outboxCount > 0 ? [{
      kind: 'item' as const,
      key: 'tool-outbox',
      label: fr ? 'Commentaires en attente' : 'Pending comments',
      icon: <MessageSquare size={13} />,
      tag: String(controls.outboxCount),
      onSelect: controls.onOpenOutbox,
    }] : []),
  ], [fr, T, t.catalogue.library.sources, t.catalogue.deletion.deletedTab, treeView, onTreeView, controls]);

  const buildFolderMenuEntries = (row: Extract<Row, { type: 'folder' }>, label: string): MenuEntry[] => {
    const canCreateInFolder = folderSupportsFsCreate(row.node, row.locked);
    const isCustomFs = Boolean(row.node.isCustomFolder && row.node.fsPath);
    const trail = findTreeTrail(model.roots, row.node.key);
    const pathText = folderCopyPath(row.node, trail.map(n => nodeLabel(n).label));
    return [
      { kind: 'item', key: 'open', label: fr ? 'Ouvrir' : 'Open', icon: <FolderOpen size={14} />, onSelect: () => activate(row) },
      ...(!row.locked ? [{
        kind: 'item' as const,
        key: 'toggle',
        label: row.expanded ? (fr ? 'Replier' : 'Collapse') : (fr ? 'Déplier' : 'Expand'),
        icon: <ChevronRight size={14} />,
        disabled: searching,
        onSelect: () => folds.toggle(row.id),
      }] : []),
      { kind: 'separator', key: 'sep-create' },
      {
        kind: 'item',
        key: 'new-page',
        label: fr ? 'Nouvelle page ici' : 'New page here',
        icon: <FilePlus2 size={14} />,
        disabled: !canEditFs || !canCreateInFolder,
        onSelect: () => setPrompt({
          kind: 'page',
          projectScope: row.node.projectScope ?? row.node.key,
          folderPath: row.node.fsPath ?? null,
          parentKey: null,
          label: fr ? `Nouvelle page dans ${label}` : `New page in ${label}`,
        }),
      },
      {
        kind: 'item',
        key: 'new-folder',
        label: fr ? 'Nouveau sous-dossier' : 'New subfolder',
        icon: <FolderPlus size={14} />,
        disabled: !canEditFs || !canCreateInFolder,
        onSelect: () => setPrompt({
          kind: 'folder',
          projectScope: row.node.projectScope ?? row.node.key,
          parentPath: row.node.fsPath ?? null,
          label: fr ? `Sous-dossier dans ${label}` : `Subfolder in ${label}`,
        }),
      },
      ...(isCustomFs ? [{
        kind: 'item' as const,
        key: 'rename-folder',
        label: fr ? 'Renommer le dossier…' : 'Rename folder…',
        icon: <Pencil size={14} />,
        disabled: !canEditFs,
        onSelect: () => setPrompt({
          kind: 'rename-folder',
          projectScope: row.node.projectScope ?? 'none',
          oldPath: row.node.fsPath!,
          initialValue: folderSegments(row.node.fsPath!).at(-1) ?? row.node.fsPath!,
          label: fr ? `Renommer « ${label} »` : `Rename "${label}"`,
        }),
      }] : []),
      { kind: 'separator', key: 'sep-util' },
      {
        kind: 'item',
        key: 'copy-path',
        label: fr ? 'Copier le chemin' : 'Copy path',
        icon: <Copy size={14} />,
        onSelect: () => copyWithToast(pathText, 'path'),
      },
      ...(isCustomFs ? [{
        kind: 'item' as const,
        key: 'delete-folder',
        label: fr ? 'Supprimer le dossier' : 'Delete folder',
        icon: <Trash2 size={14} />,
        danger: true,
        disabled: !canEditFs,
        onSelect: () => void handleDeleteCustomFolder(row.node),
      }] : []),
    ];
  };

  const buildPageMenuEntries = (row: Extract<Row, { type: 'page' }>, anchor: Anchor, del: PageRowDeleteHandle): MenuEntry[] => {
    const entry = row.entry;
    const pageUrl = catalogueOpenUrl(entry);
    const fullUrl = new URL(pageUrl, window.location.origin).href;
    return [
      { kind: 'item', key: 'open', label: fr ? 'Ouvrir' : 'Open', icon: <FileText size={14} />, onSelect: () => activate(row) },
      {
        kind: 'item',
        key: 'open-tab',
        label: fr ? 'Ouvrir dans un nouvel onglet' : 'Open in new tab',
        icon: <ExternalLink size={14} />,
        onSelect: () => { window.open(pageUrl, '_blank', 'noopener,noreferrer'); },
      },
      {
        kind: 'item',
        key: 'new-subpage',
        label: fr ? 'Nouvelle sous-page' : 'New subpage',
        icon: <FilePlus2 size={14} />,
        disabled: !canEditFs,
        onSelect: () => setPrompt({
          kind: 'page',
          projectScope: entry.localProjects?.[0]?.id ? `local:${entry.localProjects[0].id}` : entry.project ? `project:${entry.project}` : null,
          folderPath: entry.folderPath ?? null,
          parentKey: entry.key,
          label: fr ? `Sous-page de « ${entry.title} »` : `Sub-page under "${entry.title}"`,
        }),
      },
      {
        kind: 'item',
        key: 'rename-page',
        label: fr ? 'Renommer…' : 'Rename…',
        icon: <Pencil size={14} />,
        disabled: !canEditFs,
        onSelect: () => setPrompt({
          kind: 'rename-page',
          pageKey: entry.key,
          initialValue: entry.title,
          label: fr ? `Renommer « ${entry.title} »` : `Rename "${entry.title}"`,
        }),
      },
      {
        kind: 'item',
        key: 'change-icon',
        label: fr ? 'Changer l’icône…' : 'Change icon…',
        icon: <Smile size={14} />,
        disabled: !canEditFs,
        onSelect: () => setIconPicker({ entry, anchor }),
      },
      {
        kind: 'item',
        key: 'pin-sidebar',
        label: wsPrefs.pinnedPages.includes(entry.key)
          ? (fr ? 'Retirer de la barre latérale' : 'Unpin from sidebar')
          : (fr ? 'Épingler dans la barre latérale' : 'Pin to sidebar'),
        icon: wsPrefs.pinnedPages.includes(entry.key) ? <PinOff size={14} /> : <Pin size={14} />,
        disabled: !canEditFs,
        onSelect: () => workspaceSidebar.togglePinPage(entry.key),
      },
      ...(entry.parentKey ? [{
        kind: 'item' as const,
        key: 'unnest',
        label: fr ? 'Déplacer à la racine' : 'Move to root',
        icon: <CornerLeftUp size={14} />,
        disabled: !canEditFs,
        onSelect: () => {
          void api.organizeCatalogueItem({ key: entry.key, parentKey: null }).then(() => {
            refreshCatalogue();
            fsHandlers?.onMutated();
          });
        },
      }] : []),
      { kind: 'separator', key: 'sep-page' },
      {
        kind: 'item',
        key: 'copy-link',
        label: fr ? 'Copier le lien' : 'Copy link',
        icon: <Link2 size={14} />,
        onSelect: () => copyWithToast(fullUrl, 'link'),
      },
      {
        kind: 'item',
        key: 'delete',
        label: D.delete,
        icon: <Trash2 size={14} />,
        danger: true,
        disabled: !del.canDelete || del.busy,
        onSelect: () => void del.remove(),
      },
    ];
  };

  const level1 = rows.filter(row => row.level === 1);
  return <div className="ltree">
    {/* Calm 2-row executive rail header (~84px total). FoldButton sits on Row 1 right via ColumnLayout. */}
    <div className="ltree__head" data-guide-id="library-header">
      <div className="ltree__bar">
        <div className="ltree__bar-left">
          <h1 className="ltree__title">{t.catalogue.library.title}</h1>
          {treeView !== 'project' && (
            <button
              type="button"
              className="ltree__view-tag"
              title={T.viewsLabel}
              onClick={e => setOptionsAnchor(anchorOf(e.currentTarget))}
            >
              {T.views[treeView]}
            </button>
          )}
        </div>
        <div className="ltree__bar-actions">
          <button
            type="button"
            data-guide-id="new-page"
            className={`ltree__icon-btn${addAnchor || prompt ? ' is-on' : ''}`}
            aria-haspopup="menu"
            aria-expanded={Boolean(addAnchor || prompt)}
            title={fr ? 'Nouvelle page ou section' : 'New page or folder'}
            aria-label={fr ? 'Nouvelle page ou section' : 'New page or folder'}
            {...observerLock('Read-only')}
            onClick={unlessObserver(e => { const anchor = anchorOf(e.currentTarget); setAddAnchor(old => old ? null : anchor); })}
          >
            <Plus size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            data-guide-id="library-options"
            className={`ltree__icon-btn${optionsAnchor ? ' is-on' : ''}`}
            aria-haspopup="menu"
            aria-expanded={Boolean(optionsAnchor)}
            title={fr ? 'Options de la bibliothèque' : 'Library options'}
            aria-label={fr ? 'Options de la bibliothèque' : 'Library options'}
            onClick={e => { const anchor = anchorOf(e.currentTarget); setOptionsAnchor(old => old ? null : anchor); }}
          >
            <MoreHorizontal size={15} aria-hidden="true" />
            {controls.outboxCount > 0 && <span className="ltree__dot" aria-hidden="true" />}
          </button>
        </div>
      </div>

      <div className="ltree__search-wrap">
        <Search size={13} className="ltree__search-icon" aria-hidden="true" />
        <input
          type="search"
          data-guide-id="library-search"
          className="ltree__search-input"
          aria-label="Search pages"
          placeholder={t.catalogue.searchPlaceholder}
          value={controls.query}
          onChange={event => controls.onQuery(event.target.value)}
        />
        {controls.query && (
          <button
            type="button"
            className="ltree__search-clear"
            aria-label={fr ? 'Effacer la recherche' : 'Clear search'}
            onClick={() => controls.onQuery('')}
          >
            <X size={12} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          data-guide-id="library-filter"
          className={`ltree__filter-btn${controls.filterCount > 0 ? ' is-on' : ''}`}
          aria-expanded={controls.filterOpen}
          aria-label={t.catalogue.library.filter}
          title={t.catalogue.library.filter}
          onClick={controls.onOpenFilter}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
          {controls.filterCount > 0 && <span className="ltree__filter-dot">{controls.filterCount}</span>}
        </button>
      </div>

      {controls.tokensNode}
      {controls.alertsNode}
    </div>

    {prompt && (
      <form className="ltree__prompt" onSubmit={event => void submitPrompt(event)}>
        <div className="ltree__prompt-head">
          <label className="ltree__prompt-label">{prompt.label}</label>
          {'switchable' in prompt && prompt.switchable && (
            <div className="ltree__prompt-switch" role="group" aria-label={fr ? 'Type' : 'Type'}>
              <button
                type="button"
                className={prompt.kind === 'page' ? 'is-on' : undefined}
                aria-pressed={prompt.kind === 'page'}
                onClick={() => openContextualPrompt('page', promptTemplate)}
              >Page</button>
              <button
                type="button"
                className={prompt.kind === 'folder' ? 'is-on' : undefined}
                aria-pressed={prompt.kind === 'folder'}
                onClick={() => openContextualPrompt('folder')}
              >{fr ? 'Dossier' : 'Folder'}</button>
            </div>
          )}
        </div>
        <div className="ltree__prompt-row">
          <input
            ref={promptInputRef}
            type="text"
            className="ltree__prompt-input"
            value={promptValue}
            disabled={promptBusy}
            placeholder={
              prompt.kind === 'rename-folder'
                ? (fr ? 'Nouveau nom du dossier…' : 'New folder name…')
                : prompt.kind === 'rename-page'
                  ? (fr ? 'Nouveau titre de la page…' : 'New page title…')
                  : prompt.kind === 'folder'
                    ? (fr ? 'Nom ou chemin/imbriqué' : 'Name or nested/path')
                    : (fr ? 'Titre du document…' : 'Document title…')
            }
            onChange={e => setPromptValue(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setPrompt(null); } }}
          />
          <button type="submit" className="btn btn--sm btn--primary" disabled={promptBusy || !promptValue.trim()}>
            {prompt.kind === 'rename-folder' || prompt.kind === 'rename-page' ? (fr ? 'Renommer' : 'Rename') : (fr ? 'Créer' : 'Create')}
          </button>
          <button type="button" className="btn btn--sm btn--ghost" disabled={promptBusy} onClick={() => setPrompt(null)} aria-label={fr ? 'Fermer' : 'Close'}>×</button>
        </div>
        {prompt.kind === 'page' && (
          <div className="ws-create-form__templates" role="group" aria-label={fr ? 'Modèle optionnel' : 'Optional template'}>
            {WORKSPACE_TEMPLATES.map(tpl => (
              <button
                key={tpl.id}
                type="button"
                className={`ws-template-chip${promptTemplate === tpl.id ? ' is-on' : ''}`}
                aria-pressed={promptTemplate === tpl.id}
                title={fr ? tpl.description.fr : tpl.description.en}
                onClick={() => setPromptTemplate(tpl.id)}
              >
                <span aria-hidden="true">{tpl.icon}</span>
                <span>{fr ? tpl.label.fr : tpl.label.en}</span>
              </button>
            ))}
          </div>
        )}
        {promptError && <p className="ltree__prompt-err" role="alert">{promptError}</p>}
      </form>
    )}

    <div className="ltree__scroll" ref={scroller}>
      <div role="tree" aria-label={T.label} className="ltree__tree">
        {rows.map((row, index) => {
          const selected = row.type === 'page' ? row.entry.key === opened : !opened && row.id === folder;
          const common = {
            ref: (node: HTMLDivElement | null) => { if (node) refs.current.set(row.id, node); else refs.current.delete(row.id); },
            role: 'treeitem', 'aria-level': row.level, 'aria-selected': selected, tabIndex: row.id === tabStop ? 0 : -1,
            onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => key(event, row, index), onFocus: () => setFocus(row.id),
          } as const;
          const depthStyle = { '--tree-depth': row.level } as CSSProperties;
          if (row.type === 'recent') return <div key={row.id} {...common} className={`ltree__row ltree__row--recent${selected ? ' is-on' : ''}`}
            data-menu-open={ctxMenu?.rowId === row.id ? '' : undefined}
            aria-setsize={level1.length} aria-posinset={1} onClick={() => activate(row)}
            onContextMenu={event => {
              const anchor = eventContextAnchor(event);
              if (!anchor) return;
              const label = row.search ? T.results : T.recent;
              setCtxMenu({
                rowId: row.id,
                anchor,
                label,
                entries: [
                  { kind: 'item', key: 'open', label: fr ? 'Ouvrir' : 'Open', icon: <FolderOpen size={14} />, onSelect: () => activate(row) },
                  { kind: 'separator', key: 'sep-create' },
                  {
                    kind: 'item',
                    key: 'new-page',
                    label: fr ? 'Nouvelle page ici' : 'New page here',
                    icon: <FilePlus2 size={14} />,
                    disabled: !canEditFs,
                    onSelect: () => setPrompt({
                      kind: 'page',
                      projectScope: null,
                      folderPath: null,
                      parentKey: null,
                      label: fr ? 'Nouvelle page' : 'New page',
                    }),
                  },
                  {
                    kind: 'item',
                    key: 'new-folder',
                    label: fr ? 'Nouveau sous-dossier' : 'New subfolder',
                    icon: <FolderPlus size={14} />,
                    disabled: !canEditFs,
                    onSelect: () => setPrompt({
                      kind: 'folder',
                      projectScope: 'none',
                      parentPath: null,
                      label: fr ? 'Nouveau dossier' : 'New folder',
                    }),
                  },
                  { kind: 'separator', key: 'sep-util' },
                  {
                    kind: 'item',
                    key: 'copy-path',
                    label: fr ? 'Copier le chemin' : 'Copy path',
                    icon: <Copy size={14} />,
                    onSelect: () => copyWithToast('/bibliotheque', 'path'),
                  },
                ],
              });
            }}>
            <span className="ltree__icon" aria-hidden="true">{row.search ? <Search size={14} /> : <Clock size={14} />}</span>
            <span className="ltree__label"><span className="ltree__name">{row.search ? T.results : T.recent}</span></span>
            <span className="ltree__count">{row.count}</span>
          </div>;
          if (row.type === 'folder') {
            const { label } = nodeLabel(row.node);
            const depthClass = row.level === 1
              ? `ltree__row--project${row.node.labelKind === 'none' ? ' is-none' : ''}`
              : row.level === 2
                ? 'ltree__row--kind'
                : 'ltree__row--sub';
            const iconClass = row.node.kind
              ? `ltree__icon--kind ltree__icon--${row.node.kind}`
              : row.node.icon === 'topic'
                ? 'ltree__icon--topic'
                : 'ltree__icon--folder';
            const canCreateInFolder = folderSupportsFsCreate(row.node, row.locked);
            const acceptsDrop = canEditFs && canCreateInFolder;
            return <div key={row.id} {...common} aria-expanded={row.locked ? undefined : row.expanded} data-tree-folder={row.id}
              data-menu-open={ctxMenu?.rowId === row.id ? '' : undefined}
              style={depthStyle}
              className={`ltree__row ${depthClass}${row.node.isCustomFolder ? ' is-fs-folder' : ''}${row.node.isSubproject ? ' is-subproject' : ''}${selected ? ' is-on' : ''}${dropTarget === row.id ? ' is-drop-target' : ''}`}
              onContextMenu={event => {
                const anchor = eventContextAnchor(event);
                if (!anchor) return;
                setCtxMenu({ rowId: row.id, anchor, label, entries: buildFolderMenuEntries(row, label) });
              }}
              onDragOver={acceptsDrop ? (e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dropTarget !== row.id) setDropTarget(row.id); } : undefined}
              onDragLeave={acceptsDrop ? () => { if (dropTarget === row.id) setDropTarget(null); } : undefined}
              onDrop={acceptsDrop ? (e: DragEvent) => {
                e.preventDefault();
                setDropTarget(null);
                const dropped = e.dataTransfer.getData('text/x-mb-page-key') || dragKey;
                setDragKey(null);
                if (dropped) void handleDropOnFolder(row.node, dropped);
              } : undefined}
            >
              {row.locked ? <span className="ltree__twist" aria-hidden="true"><Lock size={12} /></span>
                : <button type="button" tabIndex={-1} className="ltree__twist" aria-hidden="true" onClick={() => !searching && folds.toggle(row.id)}><ChevronRight size={13} /></button>}
              <span className="ltree__label" onClick={() => activate(row)}>
                <span className={`ltree__icon ${iconClass}`} aria-hidden="true">
                  <FolderGlyph icon={row.node.icon} expanded={row.expanded} size={14} />
                </span>
                <span className="ltree__name">{label}</span>
              </span>
              <span className="ltree__count">{row.node.entries.length}</span>
              {!row.locked && (
                <span className="ltree__row-actions" onClick={e => e.stopPropagation()}>
                  {canEditFs && canCreateInFolder && (
                    <button
                      type="button"
                      className="ltree__mini-btn"
                      title={fr ? 'Nouvelle page ici' : 'New page here'}
                      aria-label={fr ? 'Nouvelle page ici' : 'New page here'}
                      onClick={() => setPrompt({
                        kind: 'page',
                        projectScope: row.node.projectScope ?? row.node.key,
                        folderPath: row.node.fsPath ?? null,
                        parentKey: null,
                        label: fr ? `Nouvelle page dans ${label}` : `New page in ${label}`,
                      })}
                    ><Plus size={13} /></button>
                  )}
                  <button
                    type="button"
                    className="ltree__mini-btn"
                    title={fr ? 'Options du dossier' : 'Folder actions'}
                    aria-label={fr ? 'Options du dossier' : 'Folder actions'}
                    onClick={e => setCtxMenu({ rowId: row.id, anchor: anchorOf(e.currentTarget), label, entries: buildFolderMenuEntries(row, label) })}
                  ><MoreHorizontal size={13} /></button>
                </span>
              )}
            </div>;
          }
          if (row.type === 'private') return <div key={row.id} {...common} style={depthStyle} className="ltree__row ltree__row--more ltree__row--private" onClick={() => activate(row)}>
            <span className="ltree__label"><PrivateGroup count={row.count} as="span" /></span>
          </div>;
          if (row.type === 'more') return <div key={row.id} {...common} style={depthStyle} className="ltree__row ltree__row--more" onClick={() => activate(row)}>
            <span className="ltree__label"><span className="ltree__name">{row.all ? T.fewer : T.more(row.hidden)}</span></span>
          </div>;
          const entry = row.entry;
          return (
            <LibraryTreePageRow
              key={row.id}
              rowProps={common}
              level={row.level}
              entry={entry}
              selected={selected}
              hasChildren={row.hasChildren}
              expanded={row.expanded}
              onToggleChildren={() => folds.toggle(`page:${entry.key}`)}
              needsLabel={t.catalogue.library.needs}
              onActivate={() => activate(row)}
              canEditFs={canEditFs}
              isDropTarget={dropTarget === row.id}
              menuOpen={ctxMenu?.rowId === row.id}
              onContextMenu={(event, del) => {
                const anchor = eventContextAnchor(event);
                if (!anchor) return;
                setCtxMenu({ rowId: row.id, anchor, label: entry.title, entries: buildPageMenuEntries(row, anchor, del) });
              }}
              onOpenMenu={(anchor, del) => {
                setCtxMenu({ rowId: row.id, anchor, label: entry.title, entries: buildPageMenuEntries(row, anchor, del) });
              }}
              onCreateSubpage={canEditFs ? () => setPrompt({
                kind: 'page',
                projectScope: entry.localProjects?.[0]?.id ? `local:${entry.localProjects[0].id}` : entry.project ? `project:${entry.project}` : null,
                folderPath: entry.folderPath ?? null,
                parentKey: entry.key,
                label: fr ? `Sous-page de « ${entry.title} »` : `Sub-page under "${entry.title}"`,
              }) : undefined}
              onDragStart={canEditFs ? (e: DragEvent) => {
                setDragKey(entry.key);
                e.dataTransfer.setData('text/x-mb-page-key', entry.key);
                e.dataTransfer.effectAllowed = 'move';
              } : undefined}
              onDragEnd={canEditFs ? () => { setDragKey(null); setDropTarget(null); } : undefined}
              onDragOver={canEditFs ? (e: DragEvent) => {
                if (dragKey === entry.key) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dropTarget !== row.id) setDropTarget(row.id);
              } : undefined}
              onDragLeave={canEditFs ? () => { if (dropTarget === row.id) setDropTarget(null); } : undefined}
              onDrop={canEditFs ? (e: DragEvent) => {
                e.preventDefault();
                setDropTarget(null);
                const dropped = e.dataTransfer.getData('text/x-mb-page-key') || dragKey;
                setDragKey(null);
                if (dropped && dropped !== entry.key) void handleDropOnPage(entry, dropped);
              } : undefined}
            />
          );
        })}
      </div>
    </div>

    {/* Whisper-quiet rail footer: dedicated Sources entry + crisp Map/Table guide targets. */}
    <footer className="ltree__foot">
      <button
        type="button"
        className={`ltree__foot-link${folder === 'sources' && !opened ? ' is-on' : ''}`}
        onClick={controls.onOpenSources}
      >
        <Globe size={13} aria-hidden="true" />
        <span>{t.catalogue.library.sources}</span>
        {controls.sourcesCount > 0 && <span className="ltree__count">{controls.sourcesCount}</span>}
      </button>
      <div className="ltree__foot-views">
        <button
          type="button"
          data-guide-id="open-knowledge-graph"
          className="ltree__icon-btn ltree__icon-btn--sm"
          title={fr ? 'Carte structure & graphe Obsidian' : 'Map & Knowledge Graph'}
          aria-label={fr ? 'Carte' : 'Map'}
          onClick={() => controls.onDisplayMode('map')}
        >
          <Network size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          data-guide-id="library-table-view"
          className="ltree__icon-btn ltree__icon-btn--sm"
          title={T.tableTitle}
          aria-label={T.table}
          onClick={() => controls.onDisplayMode('table')}
        >
          <Table2 size={13} aria-hidden="true" />
        </button>
      </div>
    </footer>

    {addAnchor && (
      <ActionMenu
        anchor={addAnchor}
        align="end"
        label={fr ? 'Créer' : 'Create'}
        entries={addMenuEntries}
        onClose={() => setAddAnchor(null)}
      />
    )}
    {optionsAnchor && (
      <ActionMenu
        anchor={optionsAnchor}
        align="end"
        label={fr ? 'Options de la bibliothèque' : 'Library options'}
        entries={optionsMenuEntries}
        onClose={() => setOptionsAnchor(null)}
      />
    )}
    {ctxMenu && (
      <ActionMenu
        anchor={ctxMenu.anchor}
        align="start"
        label={ctxMenu.label}
        className="todo-menu"
        entries={ctxMenu.entries}
        onClose={() => setCtxMenu(null)}
      />
    )}
    {iconPicker && (
      <WorkspaceIconPicker
        anchor={iconPicker.anchor}
        currentIcon={iconPicker.entry.icon}
        onSelect={icon => {
          void api.organizeCatalogueItem({ key: iconPicker.entry.key, icon }).then(() => {
            refreshCatalogue();
            fsHandlers?.onMutated();
          });
        }}
        onClose={() => setIconPicker(null)}
      />
    )}
  </div>;
}

interface VisiblePageNode {
  entry: CatalogueEntry;
  children: VisiblePageNode[];
}

function buildVisiblePageTree(entries: CatalogueEntry[]): VisiblePageNode[] {
  const byKey = new Map(entries.map(e => [e.key, e]));
  const childMap = new Map<string, CatalogueEntry[]>();
  const roots: CatalogueEntry[] = [];

  const parentOf = new Map<string, string | null>();
  for (const entry of entries) {
    const parent = entry.parentKey && entry.parentKey !== entry.key && byKey.has(entry.parentKey) ? entry.parentKey : null;
    parentOf.set(entry.key, parent);
  }
  for (const entry of entries) {
    const seen = new Set<string>([entry.key]);
    let cur = parentOf.get(entry.key) ?? null;
    while (cur) {
      if (seen.has(cur)) { parentOf.set(entry.key, null); break; }
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
  }
  for (const entry of entries) {
    const pKey = parentOf.get(entry.key);
    if (pKey) {
      const list = childMap.get(pKey) ?? [];
      list.push(entry);
      childMap.set(pKey, list);
    } else {
      roots.push(entry);
    }
  }

  const visited = new Set<string>();
  const toNode = (entry: CatalogueEntry): VisiblePageNode => {
    visited.add(entry.key);
    const kids = (childMap.get(entry.key) ?? []).filter(c => !visited.has(c.key)).map(toNode);
    return { entry, children: kids };
  };
  const tree = roots.map(toNode);
  for (const entry of entries) {
    if (!visited.has(entry.key)) tree.push(toNode(entry));
  }
  return tree;
}

/** Sectioned Editorial Space Overview: serif header, right action bar (+ New page, + Section, Open in Work ↗), and hairline-grouped subsection blocks with crisp 1-line rows. */
export function LibraryFolderList({ model, folder, searching, waiting, opened, before, back, localProjects = [], onFolder, onOpen, fsHandlers }: {
  model: LibraryTreeModel; folder: string; searching: boolean; waiting: boolean; opened: string | null;
  before?: ReactNode; back?: ReactNode; localProjects?: readonly LocalProject[]; onFolder?: (key: string) => void; onOpen: (entry: CatalogueEntry) => void;
  fsHandlers?: { onMutated: () => void; onCreatedPage?: (url: string) => void };
}) {
  const { t } = useI18n(), T = t.catalogue.tree, L = t.catalogue.library, D = t.catalogue.deletion;
  const fr = t.locale.startsWith('fr');
  const privacy = usePrivacy();
  const { notify } = useUi();
  const wsPrefs = useWorkspaceSidebar();
  const nodeLabel = useNodeLabel();
  const outbox = useNoteOutbox();
  const treeFolded = useFolded('library');
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [collapsedPages, setCollapsedPages] = useState<Set<string>>(() => new Set());
  const [expandedSections, setExpandedSections] = useState<Set<string>>(() => new Set());
  const [quickPrompt, setQuickPrompt] = useState<
    | { kind: 'folder'; projectScope: string | null; parentPath: string | null; label: string }
    | { kind: 'page'; projectScope: string | null; folderPath: string | null; parentKey: string | null; label: string }
    | { kind: 'rename-folder'; projectScope: string | null; oldPath: string; initialValue: string; label: string }
    | null
  >(null);
  const [quickValue, setQuickValue] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);

  const copyWithToast = useCallback((text: string, kind: 'path' | 'link') => {
    void copyText(text).then(ok => {
      notify({
        tone: ok ? 'success' : 'danger',
        title: ok
          ? (kind === 'path' ? (fr ? 'Chemin copié' : 'Path copied') : (fr ? 'Lien copié' : 'Link copied'))
          : (fr ? 'Impossible de copier' : 'Could not copy'),
      });
    });
  }, [notify, fr]);

  useEffect(() => {
    if (quickPrompt) {
      setQuickValue(quickPrompt.kind === 'rename-folder' ? quickPrompt.initialValue : '');
      setQuickError(null);
      window.setTimeout(() => {
        quickInputRef.current?.focus();
        if (quickPrompt.kind === 'rename-folder') quickInputRef.current?.select();
      }, 0);
    }
  }, [quickPrompt]);

  useEffect(() => {
    setKindFilter('all');
    setExpandedSections(new Set());
  }, [folder, model.view]);

  const trail = useMemo(() => (folder === 'recent' ? [] : findTreeTrail(model.roots, folder)), [model.roots, folder]);
  const current = trail.at(-1) ?? null;
  const entries = folder === 'recent' || !current ? model.recent : current.entries;

  const day = useDayName(Date.now());
  const clock = new Intl.DateTimeFormat(t.locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: boardTimezone() });
  const when = (at: string) => Number.isFinite(Date.parse(at)) ? `${day(at)} ${clock.format(new Date(at))}` : '';
  const placeOf = (entry: CatalogueEntry) => {
    const local = entry.localProjects ?? [];
    if (inPrivateProject(entry)) return T.privateProject;
    if (local.length) return !privacy.reveal && privateRow([local.map(project => project.title)]) ? T.privateProject : local[0].title;
    const cfg = entry.shelfProject ?? entry.project;
    if (!cfg) return '';
    const name = configProjectName(cfg, t.locale);
    return !privacy.reveal && privateRow([name, cfg]) ? T.privateProject : name;
  };

  const title = searching
    ? T.results
    : current
      ? nodeLabel(current).label
      : model.view === 'project'
        ? T.recent
        : `${T.views[model.view]} · ${T.recent}`;

  const kindCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const k = treeKindOf(entry);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [entries]);

  const filteredEntries = useMemo(
    () => (kindFilter === 'all' ? entries : entries.filter(e => treeKindOf(e) === kindFilter)),
    [entries, kindFilter],
  );

  const entryMasked = useCallback(
    (entry: CatalogueEntry) => entry.private || (!privacy.reveal && (inPrivateProject(entry) || privateRow([entry]))),
    [privacy.reveal],
  );

  const pageTree = useMemo(() => {
    const visible = filteredEntries.filter(e => !entryMasked(e));
    return buildVisiblePageTree(visible);
  }, [filteredEntries, entryMasked]);

  const maskedCount = useMemo(() => filteredEntries.filter(entryMasked).length, [filteredEntries, entryMasked]);

  const togglePageChildren = (key: string) => {
    setCollapsedPages(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const submitQuickPrompt = async (event: FormEvent) => {
    event.preventDefault();
    if (!quickPrompt || quickBusy) return;
    const value = quickValue.trim();
    if (!value) return;
    setQuickBusy(true);
    setQuickError(null);
    try {
      if (quickPrompt.kind === 'rename-folder') {
        const nextPath = resolveFolderRenamePath(quickPrompt.oldPath, value);
        if (!nextPath) {
          setQuickError(fr ? 'Nom de dossier invalide.' : 'Invalid folder name.');
          return;
        }
        if (nextPath === quickPrompt.oldPath) {
          setQuickPrompt(null);
          return;
        }
        const proj = quickPrompt.projectScope && quickPrompt.projectScope !== 'none' ? quickPrompt.projectScope : null;
        await api.mutateLibraryFolder({ action: 'rename', project: proj, oldPath: quickPrompt.oldPath, newPath: nextPath });
        setQuickPrompt(null);
        refreshCatalogue();
        fsHandlers?.onMutated();
      } else if (quickPrompt.kind === 'folder') {
        const path = quickPrompt.parentPath ? `${quickPrompt.parentPath}/${value}` : value;
        const proj = quickPrompt.projectScope && quickPrompt.projectScope !== 'none' ? quickPrompt.projectScope : null;
        await api.mutateLibraryFolder({ action: 'create', project: proj, path });
        setQuickPrompt(null);
        fsHandlers?.onMutated();
      } else {
        const projArgs = scopeToApiProject(quickPrompt.projectScope);
        const created = await api.createLibraryPage({
          title: value,
          parentKey: quickPrompt.parentKey,
          folderPath: quickPrompt.folderPath,
          ...projArgs,
          lang: fr ? 'fr' : 'en',
        });
        setQuickPrompt(null);
        refreshCatalogue();
        fsHandlers?.onMutated();
        if (fsHandlers?.onCreatedPage) fsHandlers.onCreatedPage(created.url);
        else navigate(created.url);
      }
    } catch {
      setQuickError(fr ? 'Impossible d’enregistrer.' : 'Could not save.');
    } finally {
      setQuickBusy(false);
    }
  };

  const list = useRef<HTMLDivElement>(null);
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || !['j', 'k', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const links = [...list.current?.querySelectorAll<HTMLAnchorElement>('.alibrary__title') ?? []];
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    const next = event.key === 'j' || event.key === 'ArrowDown' ? Math.min(links.length - 1, at + 1) : Math.max(0, at - 1);
    if (!links[next]) return;
    event.preventDefault(); links[next].focus();
  };

  const canEditFs = Boolean(!privacy.observer && fsHandlers && model.view === 'project' && !searching);

  const handleDeleteSubfolder = async (node: TreeFolderNode) => {
    if (!canEditFs || !node.isCustomFolder || !node.fsPath) return;
    const proj = node.projectScope && node.projectScope !== 'none' ? node.projectScope : null;
    try {
      await api.mutateLibraryFolder({ action: 'delete', project: proj, path: node.fsPath });
      refreshCatalogue();
      fsHandlers?.onMutated();
    } catch { /* ignore */ }
  };

  // Resolve "Open in Work ↗" link from current node or its Space ancestor
  const workHref = useMemo(() => {
    const spaceNode = [...trail].reverse().find(n => n.localProjectId || n.configId) ?? null;
    if (!spaceNode || spaceNode.private) return null;
    if (spaceNode.localProjectId) {
      const lp = localProjects.find(p => p.id === spaceNode.localProjectId);
      if (lp) return projectHomePath(lp);
      return `/projects/${encodeURIComponent(spaceNode.localProjectId)}`;
    }
    if (spaceNode.configId) {
      return `/tickets?projet=${encodeURIComponent(spaceNode.configId)}&vue=board`;
    }
    return null;
  }, [trail, localProjects]);

  const renderPageNode = (node: VisiblePageNode, depth = 0, showSpaceTag = false): ReactNode => {
    const entry = node.entry;
    const sub = searching ? subLine(entry) : null;
    const entryKind = treeKindOf(entry);
    const place = showSpaceTag ? placeOf(entry) : '';
    const totalChildCount = Math.max(node.children.length, (model.childrenByParent.get(entry.key) ?? []).length);
    const subTag = totalChildCount > 0 ? (fr ? `${totalChildCount} sous-page${totalChildCount > 1 ? 's' : ''}` : `${totalChildCount} sub-page${totalChildCount > 1 ? 's' : ''}`) : '';
    const inlineTag = [place, subTag].filter(Boolean).join(' · ');
    const hasVisibleChildren = node.children.length > 0;
    const expanded = hasVisibleChildren && !collapsedPages.has(entry.key);
    const isPinned = wsPrefs.pinnedPages.includes(entry.key);
    const onCreateSubpage = canEditFs ? () => setQuickPrompt({
      kind: 'page',
      projectScope: entry.localProjects?.[0]?.id ? `local:${entry.localProjects[0].id}` : entry.project ? `project:${entry.project}` : null,
      folderPath: entry.folderPath ?? null,
      parentKey: entry.key,
      label: fr ? `Sous-page de « ${entry.title} »` : `Sub-page under "${entry.title}"`,
    }) : undefined;

    return (
      <LibraryFolderRow
        key={entry.key}
        entry={entry}
        entryKind={entryKind}
        isOpen={entry.key === opened}
        isPinned={isPinned}
        canEditFs={canEditFs}
        onTogglePin={() => workspaceSidebar.togglePinPage(entry.key)}
        whenText={when(entry.at)}
        sub={sub}
        inlineTag={inlineTag}
        needsLabel={L.needs}
        outboxData={outbox.data}
        onOpen={onOpen}
        depth={depth}
        hasChildren={hasVisibleChildren}
        expanded={expanded}
        onToggleChildren={() => togglePageChildren(entry.key)}
        onCreateSubpage={onCreateSubpage}
        menuOpen={ctxMenu?.rowId === `row:${entry.key}`}
        onContextMenu={(event, del) => {
          const anchor = eventContextAnchor(event);
          if (!anchor) return;
          const pageUrl = catalogueOpenUrl(entry);
          const fullUrl = new URL(pageUrl, window.location.origin).href;
          setCtxMenu({
            rowId: `row:${entry.key}`,
            anchor,
            label: entry.title,
            entries: [
              { kind: 'item', key: 'open', label: fr ? 'Ouvrir' : 'Open', icon: <FileText size={14} />, onSelect: () => onOpen(entry) },
              {
                kind: 'item',
                key: 'open-tab',
                label: fr ? 'Ouvrir dans un nouvel onglet' : 'Open in new tab',
                icon: <ExternalLink size={14} />,
                onSelect: () => { window.open(pageUrl, '_blank', 'noopener,noreferrer'); },
              },
              {
                kind: 'item',
                key: 'pin',
                label: isPinned ? (fr ? 'Retirer de la barre latérale' : 'Unpin') : (fr ? 'Épingler' : 'Pin'),
                icon: isPinned ? <PinOff size={14} /> : <Pin size={14} />,
                disabled: !canEditFs,
                onSelect: () => workspaceSidebar.togglePinPage(entry.key),
              },
              {
                kind: 'item',
                key: 'new-subpage',
                label: fr ? 'Nouvelle sous-page' : 'New subpage',
                icon: <FilePlus2 size={14} />,
                disabled: !onCreateSubpage,
                onSelect: () => onCreateSubpage?.(),
              },
              {
                kind: 'item',
                key: 'copy-link',
                label: fr ? 'Copier le lien' : 'Copy link',
                icon: <Link2 size={14} />,
                onSelect: () => copyWithToast(fullUrl, 'link'),
              },
              { kind: 'separator', key: 'sep-delete' },
              {
                kind: 'item',
                key: 'delete',
                label: D.delete,
                icon: <Trash2 size={14} />,
                danger: true,
                disabled: !del.canDelete || del.busy,
                onSelect: () => void del.remove(),
              },
            ],
          });
        }}
      >
        {expanded ? (
          <ol className="ltree-folder__children">
            {node.children.map(child => renderPageNode(child, depth + 1, false))}
          </ol>
        ) : null}
      </LibraryFolderRow>
    );
  };

  const currentLocked = current ? nodeLabel(current).locked : false;
  const visibleChildren = current && !currentLocked ? current.children : [];
  const isSectionedOverview = Boolean(!searching && onFolder && current && visibleChildren.length > 0);
  const showKindPills = !isSectionedOverview && !current?.kind && kindCounts.length > 1;
  const currentCanCreate = Boolean(canEditFs && current && !currentLocked && !current.private && !current.kind && current.icon !== 'topic');
  const canCreatePageHere = Boolean(canEditFs && (!current || currentCanCreate));

  // Direct pages sitting at Space root (outside any child subsection)
  const directRootTree = useMemo(() => {
    if (!isSectionedOverview || !current) return [];
    const childKeys = new Set<string>();
    for (const child of visibleChildren) {
      for (const e of child.entries) childKeys.add(e.key);
    }
    const direct = entries.filter(e => !childKeys.has(e.key) && !entryMasked(e));
    return buildVisiblePageTree(direct);
  }, [isSectionedOverview, current, visibleChildren, entries, entryMasked]);

  const openSectionMenu = (child: TreeFolderNode, anchor: Anchor) => {
    const info = nodeLabel(child);
    const canCreateChild = folderSupportsFsCreate(child, info.locked);
    const isCustomChild = Boolean(child.isCustomFolder && child.fsPath);
    const childTrail = findTreeTrail(model.roots, child.key);
    const pathText = folderCopyPath(child, childTrail.map(n => nodeLabel(n).label));
    setCtxMenu({
      rowId: `sub:${child.key}`,
      anchor,
      label: info.label,
      entries: [
        { kind: 'item', key: 'open', label: fr ? 'Ouvrir' : 'Open', icon: <FolderOpen size={14} />, onSelect: () => onFolder?.(child.key) },
        { kind: 'separator', key: 'sep-create' },
        {
          kind: 'item',
          key: 'new-page',
          label: fr ? 'Nouvelle page ici' : 'New page here',
          icon: <FilePlus2 size={14} />,
          disabled: !canEditFs || !canCreateChild,
          onSelect: () => setQuickPrompt({
            kind: 'page',
            projectScope: child.projectScope ?? child.key,
            folderPath: child.fsPath ?? null,
            parentKey: null,
            label: fr ? `Nouvelle page dans ${info.label}` : `New page in ${info.label}`,
          }),
        },
        {
          kind: 'item',
          key: 'new-folder',
          label: fr ? 'Nouveau sous-dossier' : 'New subfolder',
          icon: <FolderPlus size={14} />,
          disabled: !canEditFs || !canCreateChild,
          onSelect: () => setQuickPrompt({
            kind: 'folder',
            projectScope: child.projectScope ?? child.key,
            parentPath: child.fsPath ?? null,
            label: fr ? `Sous-dossier dans ${info.label}` : `Subfolder in ${info.label}`,
          }),
        },
        ...(isCustomChild ? [{
          kind: 'item' as const,
          key: 'rename-folder',
          label: fr ? 'Renommer la section…' : 'Rename section…',
          icon: <Pencil size={14} />,
          disabled: !canEditFs,
          onSelect: () => setQuickPrompt({
            kind: 'rename-folder',
            projectScope: child.projectScope ?? 'none',
            oldPath: child.fsPath!,
            initialValue: folderSegments(child.fsPath!).at(-1) ?? child.fsPath!,
            label: fr ? `Renommer « ${info.label} »` : `Rename "${info.label}"`,
          }),
        }] : []),
        { kind: 'separator', key: 'sep-util' },
        {
          kind: 'item',
          key: 'copy-path',
          label: fr ? 'Copier le chemin' : 'Copy path',
          icon: <Copy size={14} />,
          onSelect: () => copyWithToast(pathText, 'path'),
        },
        ...(isCustomChild ? [{
          kind: 'item' as const,
          key: 'delete-folder',
          label: fr ? 'Supprimer la section' : 'Delete section',
          icon: <Trash2 size={14} />,
          danger: true,
          disabled: !canEditFs,
          onSelect: () => void handleDeleteSubfolder(child),
        }] : []),
      ],
    });
  };

  const sectionCountLabel = isSectionedOverview
    ? (fr
      ? `${visibleChildren.length} section${visibleChildren.length > 1 ? 's' : ''}`
      : `${visibleChildren.length} section${visibleChildren.length > 1 ? 's' : ''}`)
    : null;

  const metaLine = [
    folder === 'recent' && !searching ? T.recentWhy : null,
    T.folderOf(filteredEntries.length),
    sectionCountLabel,
  ].filter(Boolean).join(' · ');

  const showSpaceTagOnRows = folder === 'recent' || model.view !== 'project' || !current;

  return <section className="ltree-folder" aria-label={title} ref={list} onKeyDown={keys}>
    <header className="ltree-folder__head">
      {back}
      {onFolder && trail.length > 0 && (
        <nav className="ltree-crumbs" aria-label={T.libraryRoot}>
          <button type="button" className="ltree-crumb" onClick={() => onFolder('recent')}>{T.libraryRoot}</button>
          {trail.map((crumb, idx) => {
            const isLast = idx === trail.length - 1;
            const label = nodeLabel(crumb).label;
            return (
              <span key={crumb.key} className="ltree-crumb__item">
                <ChevronRight size={12} aria-hidden="true" className="ltree-crumb__sep" />
                {isLast
                  ? <span className="ltree-crumb is-current">{label}</span>
                  : <button type="button" className="ltree-crumb" onClick={() => onFolder(crumb.key)}>{label}</button>}
              </span>
            );
          })}
        </nav>
      )}
      <div className="ltree-folder__bar">
        <div className="ltree-folder__titles">
          <div className="ltree-folder__heading-row">
            {treeFolded && !back && (
              <button
                type="button"
                className="ltree-open-rail"
                onClick={() => columnStore.setFolded('library', false)}
                title={fr ? 'Afficher l’arborescence des projets' : 'Show library sidebar'}
              >
                <PanelLeftOpen size={14} aria-hidden="true" />
                <span>{fr ? 'Navigation' : 'Sidebar'}</span>
              </button>
            )}
            <h2 className="ltree-folder__title">{title}</h2>
          </div>
          <p className="ltree-folder__subtitle">{metaLine}</p>
        </div>

        {(canCreatePageHere || currentCanCreate || workHref) && (
          <div className="ltree-folder__actions">
            {canCreatePageHere && (
              <button
                type="button"
                className="ltree-action-btn ltree-action-btn--primary"
                onClick={() => setQuickPrompt({
                  kind: 'page',
                  projectScope: current?.projectScope ?? null,
                  folderPath: current?.fsPath ?? null,
                  parentKey: null,
                  label: current
                    ? (fr ? `Nouvelle page dans ${nodeLabel(current).label}` : `New page in ${nodeLabel(current).label}`)
                    : (fr ? 'Nouvelle page' : 'New page'),
                })}
              >
                <Plus size={14} aria-hidden="true" />
                <span>{fr ? 'Nouvelle page' : 'New page'}</span>
              </button>
            )}
            {currentCanCreate && current && (
              <button
                type="button"
                className="ltree-action-btn"
                onClick={() => setQuickPrompt({
                  kind: 'folder',
                  projectScope: current.projectScope ?? null,
                  parentPath: current.fsPath ?? null,
                  label: fr ? `Nouvelle section dans ${nodeLabel(current).label}` : `New section in ${nodeLabel(current).label}`,
                })}
              >
                <FolderPlus size={14} aria-hidden="true" />
                <span>{fr ? 'Section' : 'Section'}</span>
              </button>
            )}
            {workHref && (
              <Link className="ltree-action-btn ltree-action-btn--work" to={workHref}>
                <span>{fr ? 'Ouvrir dans Travail' : 'Open in Work'}</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </Link>
            )}
          </div>
        )}
      </div>

      {quickPrompt && (
        <form className="ltree-folder__prompt" onSubmit={submitQuickPrompt}>
          <span className="ltree__prompt-label">{quickPrompt.label}</span>
          <div className="ltree__prompt-row">
            <input
              ref={quickInputRef}
              type="text"
              className="ltree__prompt-input"
              value={quickValue}
              onChange={e => setQuickValue(e.target.value)}
              placeholder={
                quickPrompt.kind === 'rename-folder'
                  ? (fr ? 'Nouveau nom de la section…' : 'New section name…')
                  : quickPrompt.kind === 'folder'
                    ? (fr ? 'Nom de la section…' : 'Section name…')
                    : (fr ? 'Titre de la page…' : 'Page title…')
              }
              disabled={quickBusy}
              onKeyDown={e => { if (e.key === 'Escape') setQuickPrompt(null); }}
            />
            <button type="submit" className="btn btn--primary btn--sm" disabled={quickBusy || !quickValue.trim()}>
              {quickBusy ? '…' : quickPrompt.kind === 'rename-folder' ? (fr ? 'Renommer' : 'Rename') : (fr ? 'Créer' : 'Create')}
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setQuickPrompt(null)}>
              {fr ? 'Annuler' : 'Cancel'}
            </button>
          </div>
          {quickError && <p className="ltree__prompt-err">{quickError}</p>}
        </form>
      )}

      {showKindPills && (
        <div className="ltree-kind-pills" role="group" aria-label={T.subfolders}>
          <button type="button" className="ltree-kind-pill" aria-pressed={kindFilter === 'all'} onClick={() => setKindFilter('all')}>
            {T.allKinds}<span>{entries.length}</span>
          </button>
          {kindCounts.map(([k, count]) => (
            <button key={k} type="button" className="ltree-kind-pill" aria-pressed={kindFilter === k} onClick={() => setKindFilter(k)}>
              <KindIcon kind={k} size={13} />{T.kinds[k] ?? k}<span>{count}</span>
            </button>
          ))}
        </div>
      )}
    </header>

    {before}
    {waiting && <p className="ltree-folder__empty" role="status">{T.searching}</p>}

    {isSectionedOverview ? (
      <div className="ltree-sections">
        {directRootTree.length > 0 && (
          <section className="ltree-section ltree-section--root">
            <header className="ltree-section__head">
              <span className="ltree-section__title is-static">
                <span>{fr ? 'Pages générales' : 'Overview'}</span>
                <span className="ltree-section__count">{directRootTree.length}</span>
              </span>
            </header>
            <ol className="ltree-folder__rows ltree-section__rows alibrary__rows">
              {directRootTree.map(node => renderPageNode(node, 0, false))}
            </ol>
          </section>
        )}

        {visibleChildren.map(child => {
          const info = nodeLabel(child);
          const canCreateChild = folderSupportsFsCreate(child, info.locked);
          const visibleSectionEntries = child.entries.filter(e => !entryMasked(e));
          const sectionTree = buildVisiblePageTree(visibleSectionEntries);
          const isExpanded = expandedSections.has(child.key);
          const shownNodes = isExpanded ? sectionTree : sectionTree.slice(0, SECTION_PREVIEW_LIMIT);
          const remaining = sectionTree.length - shownNodes.length;
          const subCount = info.locked ? 0 : child.children.length;

          return (
            <section
              key={child.key}
              className={`ltree-section${child.isSubproject ? ' is-subproject' : ''}`}
              data-menu-open={ctxMenu?.rowId === `sub:${child.key}` ? '' : undefined}
              onContextMenu={event => {
                const anchor = eventContextAnchor(event);
                if (!anchor) return;
                openSectionMenu(child, anchor);
              }}
            >
              <header className="ltree-section__head">
                <button
                  type="button"
                  className="ltree-section__title"
                  onClick={() => onFolder?.(child.key)}
                >
                  <span className="ltree-section__icon" aria-hidden="true">
                    <FolderGlyph icon={child.icon} size={14} />
                  </span>
                  <span className="ltree-section__name">{info.label}</span>
                  <span className="ltree-section__count">{child.entries.length}</span>
                  {subCount > 0 && (
                    <span className="ltree-section__subhint">
                      · {fr ? `${subCount} sous-section${subCount > 1 ? 's' : ''}` : `${subCount} subsection${subCount > 1 ? 's' : ''}`}
                    </span>
                  )}
                </button>
                <span className="ltree-section__actions">
                  {canEditFs && canCreateChild && (
                    <button
                      type="button"
                      className="ltree__mini-btn"
                      title={fr ? `Nouvelle page dans ${info.label}` : `New page in ${info.label}`}
                      aria-label={fr ? `Nouvelle page dans ${info.label}` : `New page in ${info.label}`}
                      onClick={() => setQuickPrompt({
                        kind: 'page',
                        projectScope: child.projectScope ?? child.key,
                        folderPath: child.fsPath ?? null,
                        parentKey: null,
                        label: fr ? `Nouvelle page dans ${info.label}` : `New page in ${info.label}`,
                      })}
                    >
                      <Plus size={14} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="ltree__mini-btn"
                    title={fr ? 'Options de la section' : 'Section actions'}
                    aria-label={fr ? 'Options de la section' : 'Section actions'}
                    onClick={e => openSectionMenu(child, anchorOf(e.currentTarget))}
                  >
                    <MoreHorizontal size={14} aria-hidden="true" />
                  </button>
                </span>
              </header>

              {info.locked ? (
                <p className="ltree-section__empty">
                  <PrivateGroup count={child.entries.length} as="span" />
                </p>
              ) : shownNodes.length > 0 ? (
                <>
                  <ol className="ltree-folder__rows ltree-section__rows alibrary__rows">
                    {shownNodes.map(node => renderPageNode(node, 0, false))}
                  </ol>
                  {remaining > 0 && (
                    <div className="ltree-section__more-bar">
                      <button
                        type="button"
                        className="ltree-section__more"
                        onClick={() => setExpandedSections(prev => new Set([...prev, child.key]))}
                      >
                        {fr ? `Afficher les ${remaining} autres pages` : `Show ${remaining} more page${remaining > 1 ? 's' : ''}`}
                      </button>
                      <button
                        type="button"
                        className="ltree-section__more ltree-section__more--open"
                        onClick={() => onFolder?.(child.key)}
                      >
                        {fr ? 'Ouvrir la section →' : 'Open section →'}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="ltree-section__empty">
                  <span>{fr ? 'Aucune page dans cette section.' : 'No pages in this section yet.'}</span>
                  {canEditFs && canCreateChild && (
                    <button
                      type="button"
                      className="ltree-section__empty-add"
                      onClick={() => setQuickPrompt({
                        kind: 'page',
                        projectScope: child.projectScope ?? child.key,
                        folderPath: child.fsPath ?? null,
                        parentKey: null,
                        label: fr ? `Nouvelle page dans ${info.label}` : `New page in ${info.label}`,
                      })}
                    >
                      + {fr ? 'Ajouter une page' : 'Add page'}
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}

        {maskedCount > 0 && (
          <div className="ltree-section__private">
            <PrivateGroup count={maskedCount} as="div" />
          </div>
        )}
      </div>
    ) : (
      <>
        {!waiting && !filteredEntries.length && <p className="ltree-folder__empty">{searching ? T.noMatch : T.empty}</p>}
        <ol className="ltree-folder__rows alibrary__rows">
          {pageTree.map(node => renderPageNode(node, 0, showSpaceTagOnRows))}
          {maskedCount > 0 && (
            <PrivateGroup count={maskedCount} as="li" />
          )}
        </ol>
      </>
    )}

    {ctxMenu && (
      <ActionMenu
        anchor={ctxMenu.anchor}
        align="start"
        label={ctxMenu.label}
        className="todo-menu"
        entries={ctxMenu.entries}
        onClose={() => setCtxMenu(null)}
      />
    )}
  </section>;
}

/** Opens a page in the Library's right side; the address is the page's own. */
export const openInLibrary = (entry: CatalogueEntry) => navigate(catalogueOpenUrl(entry));

function LibraryTreePageRow({
  rowProps, level, entry, selected, hasChildren, expanded, onToggleChildren,
  needsLabel, onActivate, canEditFs, isDropTarget, menuOpen, onContextMenu, onOpenMenu, onCreateSubpage,
  onDragStart, onDragEnd, onDragOver, onDragLeave, onDrop,
}: {
  rowProps: {
    ref: (node: HTMLDivElement | null) => void;
    role: 'treeitem';
    'aria-level': number;
    'aria-selected': boolean;
    tabIndex: number;
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
    onFocus: () => void;
  };
  level: number;
  entry: CatalogueEntry;
  selected: boolean;
  hasChildren: boolean;
  expanded: boolean;
  onToggleChildren: () => void;
  needsLabel: string;
  onActivate: () => void;
  canEditFs: boolean;
  isDropTarget: boolean;
  menuOpen?: boolean;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>, del: PageRowDeleteHandle) => void;
  onOpenMenu?: (anchor: Anchor, del: PageRowDeleteHandle) => void;
  onCreateSubpage?: () => void;
  onDragStart?: (e: DragEvent) => void;
  onDragEnd?: () => void;
  onDragOver?: (e: DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (e: DragEvent) => void;
}) {
  const target = catalogueDeleteTarget(entry);
  const { deleteButton, busy, remove } = useLibraryItemDelete(target);
  const canDelete = Boolean(deleteButton);
  const depthStyle = { '--tree-depth': level } as CSSProperties;
  const delHandle: PageRowDeleteHandle = { canDelete, busy, remove };

  return (
    <div
      {...rowProps}
      data-deletable-card={canDelete ? '' : undefined}
      data-menu-open={menuOpen ? '' : undefined}
      aria-expanded={hasChildren ? expanded : undefined}
      data-tree-page={entry.key}
      title={entry.title}
      style={depthStyle}
      draggable={canEditFs}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onContextMenu={onContextMenu ? event => onContextMenu(event, delHandle) : undefined}
      className={`ltree__row ltree__row--page${hasChildren ? ' has-subpages' : ''}${selected ? ' is-on' : ''}${isDropTarget ? ' is-drop-target' : ''}`}
      onClick={onActivate}
    >
      {hasChildren && (
        <button
          type="button"
          tabIndex={-1}
          className="ltree__twist"
          aria-hidden="true"
          onClick={e => { e.stopPropagation(); onToggleChildren(); }}
        >
          <ChevronRight size={13} />
        </button>
      )}
      <span className="ltree__label">
        <span className="ltree__icon ltree__icon--page" aria-hidden="true">
          {entry.icon ? <span className="ws-tree__emoji">{entry.icon}</span> : <FileText size={13} />}
        </span>
        <span className="ltree__name">{entry.title}</span>
      </span>
      {entry.openCards.length > 0 && <span className="ltree__need" role="img" aria-label={needsLabel} title={needsLabel} />}
      <span className="ltree__row-actions" onClick={e => e.stopPropagation()}>
        {onCreateSubpage && (
          <button type="button" className="ltree__mini-btn" title="+ Sub-page" aria-label="+ Sub-page" onClick={onCreateSubpage}>
            <Plus size={13} />
          </button>
        )}
        {onOpenMenu && (
          <button
            type="button"
            className="ltree__mini-btn"
            title="Actions"
            aria-label="Actions"
            onClick={e => onOpenMenu(anchorOf(e.currentTarget), delHandle)}
          >
            <MoreHorizontal size={13} />
          </button>
        )}
      </span>
    </div>
  );
}

function LibraryFolderRow({
  entry, entryKind, isOpen, isPinned, canEditFs, onTogglePin, whenText, sub, inlineTag, needsLabel, outboxData, onOpen,
  depth = 0, hasChildren = false, expanded = false, onToggleChildren, onCreateSubpage, menuOpen, onContextMenu, children,
}: {
  entry: CatalogueEntry; entryKind: string; isOpen: boolean; isPinned: boolean; canEditFs: boolean; onTogglePin: () => void;
  whenText: string; sub: string | null; inlineTag: string; needsLabel: string;
  outboxData: ReturnType<typeof useNoteOutbox>['data']; onOpen: (entry: CatalogueEntry) => void;
  depth?: number; hasChildren?: boolean; expanded?: boolean; onToggleChildren?: () => void; onCreateSubpage?: () => void;
  menuOpen?: boolean; onContextMenu?: (event: MouseEvent<HTMLLIElement>, del: PageRowDeleteHandle) => void; children?: ReactNode;
}) {
  const target = catalogueDeleteTarget(entry);
  const { deleteButton, busy, remove } = useLibraryItemDelete(target);
  const canDelete = Boolean(deleteButton);
  return (
    <li
      data-key={entry.key}
      data-kind={entryKind}
      data-depth={depth}
      data-deletable-card={canDelete ? '' : undefined}
      data-menu-open={menuOpen ? '' : undefined}
      className={`ltree-folder__row${isOpen ? ' is-open' : ''}${entry.openCards.length > 0 ? ' has-need' : ''}${depth > 0 ? ' is-nested-page' : ''}${hasChildren ? ' has-children' : ''}`}
      onContextMenu={onContextMenu ? event => onContextMenu(event, { canDelete, busy, remove }) : undefined}
    >
      <div className="ltree-folder__top">
        {hasChildren && onToggleChildren && (
          <button
            type="button"
            className="ltree-folder__twist"
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse sub-pages' : 'Expand sub-pages'}
            onClick={onToggleChildren}
          >
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        )}
        <span className={`ltree-folder__icon ltree__icon--${entryKind}`} aria-hidden="true">
          {entry.icon ? <span className="ws-tree__emoji">{entry.icon}</span> : <KindIcon kind={entryKind} size={14} />}
        </span>
        <a className="alibrary__title" href={catalogueOpenUrl(entry)} onClick={event => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault(); onOpen(entry);
        }}>{entry.title}</a>
        {entry.openCards.length > 0 && (
          <span className="ltree-folder__need-pill" title={needsLabel}>
            <span className="ltree-folder__need-dot" aria-hidden="true" />
            {needsLabel}
          </span>
        )}
        {inlineTag && <span className="ltree-folder__tag">{inlineTag}</span>}
        <NoteOutboxRowCount data={outboxData} store={entry.store} id={entry.id} />

        <span className="ltree-folder__right">
          <span className="ltree-folder__row-actions" onClick={e => e.stopPropagation()}>
            {canEditFs && (
              <button
                type="button"
                className={`ltree__mini-btn${isPinned ? ' is-pinned' : ''}`}
                aria-pressed={isPinned}
                title={isPinned ? 'Unpin' : 'Pin'}
                aria-label={isPinned ? 'Unpin' : 'Pin'}
                onClick={onTogglePin}
              >
                {isPinned ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />}
              </button>
            )}
            <TalkToAgentButton
              compact
              className="ltree__mini-btn"
              attachment={{
                id: `artifact:${entry.key}`,
                kind: 'artifact',
                label: entry.title || entry.id,
                path: catalogueOpenUrl(entry),
                summary: entry.summary,
              }}
            />
            {onCreateSubpage && (
              <button type="button" className="ltree__mini-btn" title="+ Sub-page" aria-label="+ Sub-page" onClick={onCreateSubpage}>
                <FilePlus2 size={13} aria-hidden="true" />
              </button>
            )}
            {deleteButton}
          </span>
          <time className="ltree-folder__time" dateTime={entry.at}>{whenText}</time>
        </span>
      </div>
      {sub && <p className="ltree-folder__sub">{sub}</p>}
      {children}
    </li>
  );
}
