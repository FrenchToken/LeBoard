import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  ChevronDown, ChevronRight, CornerLeftUp, Ellipsis, FilePlus2, FileText, Folder,
  FolderGit2, FolderInput, FolderOpen, FolderPlus, Layers, Link2, Network, Pencil,
  Pin, PinOff, Plus, Smile, Star,
} from 'lucide-react';
import { catalogueKey, type CatalogueEntry } from '../../shared/catalogue';
import {
  WORKSPACE_TEMPLATES,
  buildSidebarProjectGroups,
  canReparentPage,
  computeSiblingOrder,
  type SidebarLocalProjectInput,
  type SidebarProjectNode,
  type SidebarSystemProjectGroup,
  type WorkspaceTemplateId,
  type WorkspaceTreeNode,
} from '../../shared/workspace-templates';
import { api } from '../api';
import { useI18n } from '../i18n';
import { navigate, paths, type Route } from '../router';
import { ensureCatalogue, refreshCatalogue, useCatalogue } from '../lib/catalogue';
import { catalogueOpenUrl } from '../lib/catalogueList';
import { useResource } from '../lib/hooks';
import { configProjectName, inPrivateProject } from '../lib/libraryFolders';
import { observerLock, unlessObserver } from '../lib/observerLock';
import { usePrivacy } from '../lib/privacy';
import { projectHomePath } from '../lib/projectHome';
import { privateRow } from '../lib/todayPage';
import { useWorkspaceSidebar, workspaceSidebar } from '../lib/workspaceSidebar';
import { useUi } from '../state/ui';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { copyText } from './Copy';
import { WorkspaceIconPicker } from './WorkspaceIconPicker';

const MAX_UNFILED_PREVIEW = 16;
const MAX_REPO_PAGE_PREVIEW = 12;

function openedKeyFromRoute(route: Route): string | null {
  if (route.view === 'artifacts' && route.id) return catalogueKey('page', route.id);
  if (route.view === 'library' && route.id) return catalogueKey('artifact', route.id);
  return null;
}

interface DropIndicator {
  targetKey: string;
  mode: 'before' | 'inside' | 'after';
}

type CreatePageState = {
  kind: 'page';
  parentKey: string | null;
  parentTitle?: string;
  localProjectId?: string | null;
  localProjectTitle?: string;
  systemProjectId?: string | null;
};

type CreateProjectState = {
  kind: 'project';
};

type CreateState = CreatePageState | CreateProjectState | null;

function useVisibleCatalogue() {
  const catalogue = useCatalogue();
  const privacy = usePrivacy();

  useEffect(() => {
    ensureCatalogue();
  }, []);

  const isMasked = useCallback(
    (entry: CatalogueEntry) =>
      Boolean(
        entry.private
        || entry.space === 'private'
        || entry.title === '[Private content]'
        || (!privacy.reveal && (inPrivateProject(entry) || privateRow([entry]))),
      ),
    [privacy.reveal],
  );

  const isProjectMasked = useCallback(
    (project: SidebarLocalProjectInput) =>
      Boolean(
        project.slug?.startsWith('private:')
        || project.title === '[Private content]'
        || (!privacy.reveal && project.private),
      ),
    [privacy.reveal],
  );

  const entries = useMemo(() => catalogue.data?.entries ?? [], [catalogue.data]);
  const byKey = useMemo(() => new Map(entries.map(e => [e.key, e])), [entries]);

  return { entries, byKey, isMasked, isProjectMasked, observer: privacy.observer, ready: catalogue.data !== null };
}

/* ───────────── Pinned Favorites Section ───────────── */

export function SidebarFavoritesSection({ route, collapsed }: { route: Route; collapsed: boolean }) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const wsPrefs = useWorkspaceSidebar();
  const { byKey, isMasked, observer } = useVisibleCatalogue();
  const openedKey = openedKeyFromRoute(route);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropState, setDropState] = useState<{ key: string; edge: 'before' | 'after' } | null>(null);

  const pinnedEntries = useMemo(
    () =>
      wsPrefs.pinnedPages.flatMap(key => {
        const entry = byKey.get(key);
        if (!entry || isMasked(entry) || entry.archivedAt || entry.replacedBy) return [];
        return [entry];
      }),
    [wsPrefs.pinnedPages, byKey, isMasked],
  );

  if (pinnedEntries.length === 0) return null;

  return (
    <section className="sidebar__section ws-sidebar-section" data-sidebar-section="favorites" aria-label={fr ? 'Favoris' : 'Favorites'}>
      <div className="ws-sidebar-section__head">
        <button
          type="button"
          className="ws-sidebar-section__toggle"
          aria-expanded={!collapsed}
          onClick={() => workspaceSidebar.toggleSectionCollapsed('favorites')}
        >
          {collapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          <Star size={12} aria-hidden="true" className="ws-sidebar-section__star" />
          <span>{fr ? 'Favoris' : 'Favorites'}</span>
          <span className="ws-sidebar-section__count">{pinnedEntries.length}</span>
        </button>
      </div>

      {!collapsed && (
        <ul className="ws-tree" role="list">
          {pinnedEntries.map(entry => {
            const current = entry.key === openedKey;
            const dropAttr = dropState?.key === entry.key ? dropState.edge : undefined;
            return (
              <li
                key={entry.key}
                className={`ws-tree__row ws-tree__row--flat${current ? ' is-current' : ''}${dragKey === entry.key ? ' is-dragging' : ''}`}
                data-pinned-page={entry.key}
                data-drop={dropAttr}
                draggable={!observer}
                onDragStart={observer ? undefined : event => {
                  setDragKey(entry.key);
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/x-mb-pinned-key', entry.key);
                }}
                onDragEnd={() => { setDragKey(null); setDropState(null); }}
                onDragOver={observer ? undefined : event => {
                  if (!dragKey || dragKey === entry.key) return;
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  const edge = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                  setDropState(prev => (prev?.key === entry.key && prev.edge === edge ? prev : { key: entry.key, edge }));
                }}
                onDrop={observer ? undefined : event => {
                  event.preventDefault();
                  const from = event.dataTransfer.getData('text/x-mb-pinned-key') || dragKey;
                  const rect = event.currentTarget.getBoundingClientRect();
                  const edge = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                  setDragKey(null);
                  setDropState(null);
                  if (from && from !== entry.key) {
                    workspaceSidebar.reorderPinnedPages(from, entry.key, edge);
                  }
                }}
              >
                <a
                  href={catalogueOpenUrl(entry)}
                  className="ws-tree__link"
                  aria-current={current ? 'page' : undefined}
                  title={entry.title}
                  onClick={event => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    navigate(catalogueOpenUrl(entry));
                  }}
                >
                  <span className="ws-tree__icon" aria-hidden="true">
                    {entry.icon ? <span className="ws-tree__emoji">{entry.icon}</span> : <FileText size={14} />}
                  </span>
                  <span className="ws-tree__title">{entry.title}</span>
                </a>
                {!observer && (
                  <span className="ws-tree__actions">
                    <button
                      type="button"
                      className="ws-tree__btn"
                      title={fr ? 'Retirer des favoris' : 'Unpin from sidebar'}
                      aria-label={fr ? `Retirer ${entry.title} des favoris` : `Unpin ${entry.title}`}
                      onClick={() => workspaceSidebar.unpinPage(entry.key)}
                    >
                      <PinOff size={12} aria-hidden="true" />
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ───────────── Project-Grouped Workspace Section ───────────── */

export function SidebarWorkspaceSection({ route, collapsed }: { route: Route; collapsed: boolean }) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const { notify } = useUi();
  const wsPrefs = useWorkspaceSidebar();
  const { entries, byKey, isMasked, isProjectMasked, observer } = useVisibleCatalogue();
  const workProjects = useResource('work-projects', (_, signal) => api.workProjects(signal));
  const openedKey = openedKeyFromRoute(route);
  const onLibrary = route.view === 'library' || route.view === 'artifacts';

  const [showAllUnfiled, setShowAllUnfiled] = useState(false);
  const [expandedRepoLimits, setExpandedRepoLimits] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState<CreateState>(null);
  const [newTitle, setNewTitle] = useState('');
  const [newTemplate, setNewTemplate] = useState<WorkspaceTemplateId>('blank');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [addMenuAnchor, setAddMenuAnchor] = useState<Anchor | null>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [iconPicker, setIconPicker] = useState<{ entry: CatalogueEntry; anchor: Anchor } | null>(null);
  const [menu, setMenu] = useState<{ entry: CatalogueEntry; anchor: Anchor } | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropState, setDropState] = useState<DropIndicator | null>(null);
  const [projectDropId, setProjectDropId] = useState<string | null>(null);

  const createInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const addBtnRef = useRef<HTMLButtonElement>(null);

  const groups = useMemo(
    () =>
      buildSidebarProjectGroups(entries, workProjects.data?.projects ?? [], {
        hiddenProjectIds: workProjects.data?.hiddenIds,
        isMasked,
        isProjectMasked,
        formatSystemProjectName: id => configProjectName(id, t.locale),
      }),
    [entries, workProjects.data, isMasked, isProjectMasked, t.locale],
  );

  const expandedPageSet = useMemo(() => new Set(wsPrefs.expandedPages), [wsPrefs.expandedPages]);
  const expandedProjectSet = useMemo(() => new Set(wsPrefs.expandedProjects), [wsPrefs.expandedProjects]);

  // Auto-expand page ancestors when navigating to a nested sub-page.
  useEffect(() => {
    if (!openedKey) return;
    const ancestors: string[] = [];
    const guard = new Set<string>([openedKey]);
    let cur = byKey.get(openedKey)?.parentKey ?? null;
    while (cur && !guard.has(cur)) {
      guard.add(cur);
      ancestors.push(cur);
      cur = byKey.get(cur)?.parentKey ?? null;
    }
    if (ancestors.length > 0) workspaceSidebar.expandPages(ancestors);
  }, [openedKey, byKey]);

  useEffect(() => {
    if (creating) {
      setNewTitle('');
      setNewTemplate('blank');
      window.setTimeout(() => createInputRef.current?.focus(), 0);
    }
  }, [creating]);

  useEffect(() => {
    if (renamingKey) {
      window.setTimeout(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      }, 0);
    }
  }, [renamingKey]);

  const startRename = (entry: CatalogueEntry) => {
    if (observer) return;
    setRenamingKey(entry.key);
    setRenameValue(entry.title);
  };

  const commitRename = async (entry: CatalogueEntry) => {
    const clean = renameValue.trim();
    setRenamingKey(null);
    if (!clean || clean === entry.title || renameBusy) return;
    setRenameBusy(true);
    try {
      await api.organizeCatalogueItem({ key: entry.key, customTitle: clean });
      refreshCatalogue();
    } catch {
      notify({ tone: 'danger', title: fr ? 'Impossible de renommer la page' : 'Could not rename page' });
    } finally {
      setRenameBusy(false);
    }
  };

  const changeIcon = async (entry: CatalogueEntry, icon: string | null) => {
    if (observer) return;
    try {
      await api.organizeCatalogueItem({ key: entry.key, icon });
      refreshCatalogue();
    } catch {
      notify({ tone: 'danger', title: fr ? 'Impossible de changer l’icône' : 'Could not update icon' });
    }
  };

  const moveToParent = async (entry: CatalogueEntry, parentKey: string | null) => {
    if (observer) return;
    if (!canReparentPage(entries, entry.key, parentKey)) return;
    try {
      await api.organizeCatalogueItem({ key: entry.key, parentKey });
      if (parentKey) workspaceSidebar.expandPages([parentKey]);
      refreshCatalogue();
    } catch {
      notify({ tone: 'danger', title: fr ? 'Déplacement impossible' : 'Could not move page' });
    }
  };

  const moveToProject = async (pageKey: string, project: Pick<SidebarLocalProjectInput, 'id' | 'title'>) => {
    if (observer) return;
    try {
      await api.organizeCatalogueItem({ key: pageKey, localProject: project.id });
      workspaceSidebar.expandProjects([`local:${project.id}`]);
      refreshCatalogue();
      notify({
        tone: 'success',
        title: fr ? `Déplacé dans « ${project.title} »` : `Moved to "${project.title}"`,
      });
    } catch {
      notify({ tone: 'danger', title: fr ? 'Déplacement vers le projet impossible' : 'Could not move page to project' });
    }
  };

  const handleDropOnNode = async (
    targetNode: WorkspaceTreeNode,
    siblings: WorkspaceTreeNode[],
    droppedKey: string,
    mode: 'before' | 'inside' | 'after',
  ) => {
    if (observer || !droppedKey || droppedKey === targetNode.entry.key) return;
    if (mode === 'inside') {
      if (!canReparentPage(entries, droppedKey, targetNode.entry.key)) return;
      try {
        await api.organizeCatalogueItem({ key: droppedKey, parentKey: targetNode.entry.key });
        workspaceSidebar.expandPages([targetNode.entry.key]);
        refreshCatalogue();
      } catch {
        notify({ tone: 'danger', title: fr ? 'Imbrication impossible' : 'Could not nest page' });
      }
      return;
    }
    const targetParentKey = targetNode.entry.parentKey ?? null;
    if (!canReparentPage(entries, droppedKey, targetParentKey)) return;
    const siblingKeys = siblings.map(s => s.entry.key);
    const orderedKeys = computeSiblingOrder(siblingKeys, droppedKey, targetNode.entry.key, mode);
    try {
      await api.reorderLibraryPages({ parentKey: targetParentKey, orderedKeys });
      if (targetParentKey) workspaceSidebar.expandPages([targetParentKey]);
      refreshCatalogue();
    } catch {
      notify({ tone: 'danger', title: fr ? 'Réorganisation impossible' : 'Could not reorder pages' });
    }
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (observer || !creating || creatingBusy) return;
    const clean = newTitle.trim();
    if (!clean) return;
    setCreatingBusy(true);
    try {
      if (creating.kind === 'project') {
        const created = await api.createWorkProject(clean);
        workProjects.reload();
        setCreating(null);
        setNewTitle('');
        notify({ tone: 'success', title: fr ? `Projet « ${created.title} » créé` : `Project "${created.title}" created` });
        navigate(projectHomePath(created));
        return;
      }
      const parentEntry = creating.parentKey ? byKey.get(creating.parentKey) ?? null : null;
      const localProject = creating.localProjectId ?? parentEntry?.localProjects?.[0]?.id ?? null;
      const project = creating.systemProjectId ?? (parentEntry?.project && parentEntry.project !== 'none' ? parentEntry.project : null);
      const created = await api.createLibraryPage({
        title: clean,
        parentKey: creating.parentKey,
        folderPath: parentEntry?.folderPath ?? null,
        project,
        localProject,
        lang: fr ? 'fr' : 'en',
        template: newTemplate,
      });
      if (creating.parentKey) workspaceSidebar.expandPages([creating.parentKey]);
      if (localProject) workspaceSidebar.expandProjects([`local:${localProject}`]);
      setCreating(null);
      setNewTitle('');
      refreshCatalogue();
      navigate(created.url);
    } catch {
      notify({
        tone: 'danger',
        title: creating.kind === 'project'
          ? (fr ? 'Impossible de créer le projet' : 'Could not create project')
          : (fr ? 'Impossible de créer la page' : 'Could not create page'),
      });
    } finally {
      setCreatingBusy(false);
    }
  };

  const openPageMenu = (entry: CatalogueEntry, target: HTMLElement) => {
    setMenu({ entry, anchor: anchorOf(target) });
  };

  const buildMenuEntries = (entry: CatalogueEntry): MenuEntry[] => {
    const pinned = wsPrefs.pinnedPages.includes(entry.key);
    const pageUrl = catalogueOpenUrl(entry);
    const currentProjectIds = new Set((entry.localProjects ?? []).map(p => p.id));

    const moveEntries: MenuEntry[] = [
      ...(entry.parentKey ? [{
        kind: 'item' as const,
        key: 'move-root',
        label: fr ? 'Déplacer à la racine' : 'Move to root',
        icon: <CornerLeftUp size={14} />,
        disabled: observer,
        onSelect: () => void moveToParent(entry, null),
      }] : []),
      ...groups.allLocalProjects
        .filter(p => !currentProjectIds.has(p.id))
        .slice(0, 10)
        .map(project => ({
          kind: 'item' as const,
          key: `move-project:${project.id}`,
          label: project.title,
          icon: <Folder size={14} />,
          disabled: observer,
          onSelect: () => void moveToProject(entry.key, project),
        })),
    ];

    return [
      {
        kind: 'item',
        key: 'new-subpage',
        label: fr ? 'Nouvelle sous-page' : 'New sub-page',
        icon: <FilePlus2 size={14} />,
        disabled: observer,
        onSelect: () => {
          workspaceSidebar.setSectionCollapsed('workspace', false);
          setCreating({
            kind: 'page',
            parentKey: entry.key,
            parentTitle: entry.title,
            localProjectId: entry.localProjects?.[0]?.id ?? null,
          });
        },
      },
      {
        kind: 'item',
        key: 'rename',
        label: fr ? 'Renommer' : 'Rename',
        icon: <Pencil size={14} />,
        disabled: observer,
        onSelect: () => startRename(entry),
      },
      {
        kind: 'item',
        key: 'icon',
        label: fr ? 'Changer l’icône…' : 'Change icon…',
        icon: <Smile size={14} />,
        disabled: observer,
        onSelect: () => {
          if (menu) setIconPicker({ entry, anchor: menu.anchor });
        },
      },
      {
        kind: 'item',
        key: 'pin',
        label: pinned ? (fr ? 'Retirer des favoris' : 'Unpin from favorites') : (fr ? 'Épingler dans les favoris' : 'Pin to favorites'),
        icon: pinned ? <PinOff size={14} /> : <Pin size={14} />,
        disabled: observer,
        onSelect: () => workspaceSidebar.togglePinPage(entry.key),
      },
      ...(moveEntries.length > 0 ? [{
        kind: 'submenu' as const,
        key: 'move',
        label: fr ? 'Déplacer vers…' : 'Move to…',
        icon: <FolderInput size={14} />,
        entries: moveEntries,
      }] : []),
      { kind: 'separator', key: 'sep' },
      {
        kind: 'item',
        key: 'copy-link',
        label: fr ? 'Copier le lien' : 'Copy link',
        icon: <Link2 size={14} />,
        onSelect: () => {
          const full = new URL(pageUrl, window.location.origin).href;
          void copyText(full).then(ok => {
            notify({ tone: ok ? 'success' : 'danger', title: ok ? (fr ? 'Lien copié' : 'Link copied') : (fr ? 'Copie impossible' : 'Copy failed') });
          });
        },
      },
    ];
  };

  const renderPageNodes = (nodes: WorkspaceTreeNode[], baseDepth = 0): React.ReactNode => {
    return nodes.map(node => {
      const { entry, children, depth } = node;
      const visualDepth = Math.min(baseDepth + depth, 6);
      const hasChildren = children.length > 0;
      const expanded = hasChildren && expandedPageSet.has(entry.key);
      const current = entry.key === openedKey;
      const isRenaming = renamingKey === entry.key;
      const dropAttr = dropState?.targetKey === entry.key ? dropState.mode : undefined;
      const depthStyle = { '--ws-depth': visualDepth } as CSSProperties;

      return (
        <li key={entry.key} className="ws-tree__item" role="treeitem" aria-expanded={hasChildren ? expanded : undefined} aria-selected={current}>
          <div
            className={`ws-tree__row${current ? ' is-current' : ''}${dragKey === entry.key ? ' is-dragging' : ''}`}
            style={depthStyle}
            data-ws-page={entry.key}
            data-drop={dropAttr}
            draggable={!observer && !isRenaming}
            onDragStart={observer || isRenaming ? undefined : event => {
              setDragKey(entry.key);
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/x-mb-page-key', entry.key);
            }}
            onDragEnd={() => { setDragKey(null); setDropState(null); setProjectDropId(null); }}
            onDragOver={observer ? undefined : event => {
              if (!dragKey || dragKey === entry.key) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              const relY = (event.clientY - rect.top) / Math.max(rect.height, 1);
              const mode: 'before' | 'inside' | 'after' = relY < 0.26 ? 'before' : relY > 0.74 ? 'after' : 'inside';
              setDropState(prev => (prev?.targetKey === entry.key && prev.mode === mode ? prev : { targetKey: entry.key, mode }));
            }}
            onDragLeave={() => {
              setDropState(prev => (prev?.targetKey === entry.key ? null : prev));
            }}
            onDrop={observer ? undefined : event => {
              event.preventDefault();
              event.stopPropagation();
              const dropped = event.dataTransfer.getData('text/x-mb-page-key') || dragKey;
              const mode = dropState?.targetKey === entry.key ? dropState.mode : 'inside';
              setDragKey(null);
              setDropState(null);
              setProjectDropId(null);
              if (dropped && dropped !== entry.key) {
                void handleDropOnNode(node, nodes, dropped, mode);
              }
            }}
            onContextMenu={event => {
              event.preventDefault();
              openPageMenu(entry, event.currentTarget);
            }}
          >
            {hasChildren ? (
              <button
                type="button"
                className="ws-tree__twist"
                aria-label={expanded ? (fr ? 'Replier' : 'Collapse') : (fr ? 'Déplier' : 'Expand')}
                onClick={e => { e.stopPropagation(); workspaceSidebar.togglePageExpanded(entry.key); }}
              >
                {expanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              </button>
            ) : (
              <span className="ws-tree__twist ws-tree__twist--empty" aria-hidden="true" />
            )}

            <button
              type="button"
              className="ws-tree__icon-btn"
              title={observer ? entry.title : (fr ? 'Changer l’icône' : 'Change icon')}
              aria-label={fr ? `Icône de ${entry.title}` : `Icon for ${entry.title}`}
              disabled={observer}
              onClick={e => {
                e.stopPropagation();
                if (!observer) setIconPicker({ entry, anchor: anchorOf(e.currentTarget) });
              }}
            >
              {entry.icon ? <span className="ws-tree__emoji">{entry.icon}</span> : <FileText size={14} aria-hidden="true" />}
            </button>

            {isRenaming ? (
              <form
                className="ws-tree__rename-form"
                onSubmit={e => { e.preventDefault(); void commitRename(entry); }}
              >
                <input
                  ref={renameInputRef}
                  type="text"
                  className="ws-tree__rename-input"
                  value={renameValue}
                  disabled={renameBusy}
                  aria-label={fr ? 'Nouveau titre' : 'New title'}
                  onChange={e => setRenameValue(e.target.value)}
                  onBlur={() => void commitRename(entry)}
                  onKeyDown={e => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setRenamingKey(null);
                    }
                  }}
                />
              </form>
            ) : (
              <a
                href={catalogueOpenUrl(entry)}
                className="ws-tree__link"
                aria-current={current ? 'page' : undefined}
                title={entry.title}
                onDoubleClick={e => {
                  if (observer) return;
                  e.preventDefault();
                  startRename(entry);
                }}
                onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  navigate(catalogueOpenUrl(entry));
                }}
              >
                <span className="ws-tree__title">{entry.title}</span>
              </a>
            )}

            {!isRenaming && !observer && (
              <span className="ws-tree__actions">
                <button
                  type="button"
                  className="ws-tree__btn"
                  title={fr ? 'Nouvelle sous-page' : 'Add sub-page'}
                  aria-label={fr ? `Sous-page dans ${entry.title}` : `Add sub-page under ${entry.title}`}
                  onClick={e => {
                    e.stopPropagation();
                    workspaceSidebar.expandPages([entry.key]);
                    setCreating({
                      kind: 'page',
                      parentKey: entry.key,
                      parentTitle: entry.title,
                      localProjectId: entry.localProjects?.[0]?.id ?? null,
                    });
                  }}
                >
                  <Plus size={12} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="ws-tree__btn"
                  title={fr ? 'Actions de la page' : 'Page actions'}
                  aria-label={fr ? `Actions pour ${entry.title}` : `Actions for ${entry.title}`}
                  aria-haspopup="menu"
                  onClick={e => { e.stopPropagation(); openPageMenu(entry, e.currentTarget); }}
                >
                  <Ellipsis size={12} aria-hidden="true" />
                </button>
              </span>
            )}
          </div>

          {expanded && (
            <ul className="ws-tree ws-tree--nested" role="group">
              {renderPageNodes(children, baseDepth)}
            </ul>
          )}
        </li>
      );
    });
  };

  const renderProjectNodes = (nodes: SidebarProjectNode[]): React.ReactNode => {
    return nodes.map(project => {
      const hasBody = project.pages.length > 0 || project.children.length > 0;
      const expanded = hasBody && expandedProjectSet.has(project.key);
      const isCurrentProject = route.view === 'tickets' && route.home === true && (route.project === project.slug || route.project === project.id);
      const depthStyle = { '--ws-depth': Math.min(project.depth, 4) } as CSSProperties;
      const href = projectHomePath(project);

      return (
        <li key={project.key} className="ws-tree__item" role="treeitem" aria-expanded={hasBody ? expanded : undefined} aria-selected={isCurrentProject}>
          <div
            className={`ws-tree__row ws-tree__row--project${isCurrentProject ? ' is-current' : ''}`}
            style={depthStyle}
            data-ws-project={project.id}
            data-ws-project-key={project.key}
            data-drop={projectDropId === project.id ? 'inside' : undefined}
            onDragOver={observer ? undefined : event => {
              if (!dragKey) return;
              event.preventDefault();
              event.stopPropagation();
              setProjectDropId(prev => (prev === project.id ? prev : project.id));
            }}
            onDragLeave={() => {
              setProjectDropId(prev => (prev === project.id ? null : prev));
            }}
            onDrop={observer ? undefined : event => {
              event.preventDefault();
              event.stopPropagation();
              const dropped = event.dataTransfer.getData('text/x-mb-page-key') || dragKey;
              setDragKey(null);
              setDropState(null);
              setProjectDropId(null);
              if (dropped) void moveToProject(dropped, project);
            }}
          >
            {hasBody ? (
              <button
                type="button"
                className="ws-tree__twist"
                aria-label={expanded ? (fr ? `Replier ${project.title}` : `Collapse ${project.title}`) : (fr ? `Déplier ${project.title}` : `Expand ${project.title}`)}
                onClick={e => { e.stopPropagation(); workspaceSidebar.toggleProjectExpanded(project.key); }}
              >
                {expanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              </button>
            ) : (
              <span className="ws-tree__twist ws-tree__twist--empty" aria-hidden="true" />
            )}

            <a
              href={href}
              className="ws-tree__link"
              aria-current={isCurrentProject ? 'page' : undefined}
              title={project.title}
              onClick={event => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigate(href);
              }}
            >
              <span className="ws-tree__icon ws-tree__icon--project" aria-hidden="true">
                {expanded ? <FolderOpen size={14} /> : <Folder size={14} />}
              </span>
              <span className="ws-tree__title">{project.title}</span>
              {project.totalPages > 0 && <span className="ws-tree__count">{project.totalPages}</span>}
            </a>

            {!observer && (
              <span className="ws-tree__actions">
                <button
                  type="button"
                  className="ws-tree__btn"
                  title={fr ? `Nouvelle page dans ${project.title}` : `New page in ${project.title}`}
                  aria-label={fr ? `Nouvelle page dans ${project.title}` : `New page in ${project.title}`}
                  onClick={e => {
                    e.stopPropagation();
                    workspaceSidebar.expandProjects([project.key]);
                    setCreating({
                      kind: 'page',
                      parentKey: null,
                      localProjectId: project.id,
                      localProjectTitle: project.title,
                    });
                  }}
                >
                  <Plus size={12} aria-hidden="true" />
                </button>
              </span>
            )}
          </div>

          {expanded && (
            <ul className="ws-tree ws-tree--nested" role="group">
              {project.children.length > 0 && renderProjectNodes(project.children)}
              {project.pages.length > 0 && renderPageNodes(project.pages, project.depth + 1)}
            </ul>
          )}
        </li>
      );
    });
  };

  const renderSystemProjects = (repos: SidebarSystemProjectGroup[]) => {
    const activeSpace = typeof window !== 'undefined' && route.view === 'artifacts'
      ? new URLSearchParams(window.location.search).get('space')
      : null;
    return (
    <ul className="ws-tree ws-tree--nested" role="group">
      {repos.map(repo => {
        const expanded = expandedProjectSet.has(repo.key);
        const showAll = Boolean(expandedRepoLimits[repo.key]);
        const visiblePages = showAll ? repo.pages : repo.pages.slice(0, MAX_REPO_PAGE_PREVIEW);
        const hiddenCount = Math.max(0, repo.pages.length - visiblePages.length);
        const spaceKey = `project:${repo.id}`;
        const repoHref = `/bibliotheque?space=${encodeURIComponent(spaceKey)}${observer ? '&observer=1' : ''}`;
        const isCurrentRepo = activeSpace === spaceKey;
        return (
          <li key={repo.key} className="ws-tree__item" role="treeitem" aria-expanded={expanded} aria-selected={isCurrentRepo}>
            <div className={`ws-tree__row ws-tree__row--repo${isCurrentRepo ? ' is-current' : ''}`} style={{ '--ws-depth': 0 } as CSSProperties} data-ws-repo={repo.id}>
              <button
                type="button"
                className="ws-tree__twist"
                aria-label={expanded ? (fr ? `Replier ${repo.label}` : `Collapse ${repo.label}`) : (fr ? `Déplier ${repo.label}` : `Expand ${repo.label}`)}
                onClick={e => { e.stopPropagation(); workspaceSidebar.toggleProjectExpanded(repo.key); }}
              >
                {expanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              </button>
              <a
                href={repoHref}
                className="ws-tree__link"
                aria-current={isCurrentRepo ? 'page' : undefined}
                title={repo.label}
                onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  navigate(repoHref);
                }}
              >
                <span className="ws-tree__icon" aria-hidden="true"><FolderGit2 size={14} /></span>
                <span className="ws-tree__title">{repo.label}</span>
                <span className="ws-tree__count">{repo.totalPages}</span>
              </a>
            </div>
            {expanded && (
              <ul className="ws-tree ws-tree--nested" role="group">
                {renderPageNodes(visiblePages, 1)}
                {hiddenCount > 0 && (
                  <li>
                    <button
                      type="button"
                      className="ws-tree__more"
                      onClick={() => setExpandedRepoLimits(prev => ({ ...prev, [repo.key]: true }))}
                    >
                      {fr ? `Afficher ${hiddenCount} de plus…` : `Show ${hiddenCount} more…`}
                    </button>
                  </li>
                )}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
    );
  };

  const visibleUnfiled = showAllUnfiled ? groups.unfiled : groups.unfiled.slice(0, MAX_UNFILED_PREVIEW);
  const hiddenUnfiledCount = Math.max(0, groups.unfiled.length - visibleUnfiled.length);

  const addMenuEntries: MenuEntry[] = [
    {
      kind: 'item',
      key: 'new-page',
      label: fr ? 'Nouvelle page' : 'New page',
      icon: <FilePlus2 size={14} />,
      onSelect: () => {
        workspaceSidebar.setSectionCollapsed('workspace', false);
        setCreating({ kind: 'page', parentKey: null });
      },
    },
    {
      kind: 'item',
      key: 'new-project',
      label: fr ? 'Nouveau projet' : 'New project',
      icon: <FolderPlus size={14} />,
      onSelect: () => {
        workspaceSidebar.setSectionCollapsed('workspace', false);
        setCreating({ kind: 'project' });
      },
    },
  ];

  return (
    <section
      className="sidebar__section ws-sidebar-section"
      data-sidebar-section="workspace"
      aria-label={fr ? 'Projets' : 'Projects'}
    >
      <div className="ws-sidebar-section__head">
        <button
          type="button"
          className="ws-sidebar-section__toggle"
          aria-expanded={!collapsed}
          onClick={() => workspaceSidebar.toggleSectionCollapsed('workspace')}
        >
          {collapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          <span>{fr ? 'Projets' : 'Projects'}</span>
          {groups.allLocalProjects.length > 0 && (
            <span className="ws-sidebar-section__count">{groups.allLocalProjects.length}</span>
          )}
        </button>
        <button
          type="button"
          className="ws-sidebar-section__add"
          data-ws-knowledge-graph
          data-guide-id="open-knowledge-graph"
          title={fr ? 'Graphe de connaissances' : 'Knowledge Graph'}
          aria-label={fr ? 'Ouvrir le graphe de connaissances' : 'Open Knowledge Graph'}
          onClick={() => navigate(paths.library(null, '?view=graph'))}
        >
          <Network size={13} aria-hidden="true" />
        </button>
        <button
          ref={addBtnRef}
          type="button"
          className="ws-sidebar-section__add"
          data-ws-new-page
          data-guide-id="new-page"
          title={fr ? 'Nouvelle page ou nouveau projet' : 'New page or project'}
          aria-label={fr ? 'Nouvelle page ou nouveau projet' : 'New page or project'}
          aria-haspopup="menu"
          aria-expanded={addMenuAnchor !== null}
          {...observerLock(t.workPage.readOnly)}
          onClick={unlessObserver(event => {
            setAddMenuAnchor(prev => (prev ? null : anchorOf(event.currentTarget)));
          })}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
      </div>

      {!collapsed && creating && !observer && (
        <form className="ws-create-form" data-ws-create-form onSubmit={e => void submitCreate(e)}>
          <div className="ws-create-form__label">
            {creating.kind === 'project'
              ? (fr ? 'Nouveau projet' : 'New project')
              : creating.parentTitle
                ? (fr ? `Sous-page de « ${creating.parentTitle} »` : `Sub-page under "${creating.parentTitle}"`)
                : creating.localProjectTitle
                  ? (fr ? `Page dans « ${creating.localProjectTitle} »` : `Page in "${creating.localProjectTitle}"`)
                  : (fr ? 'Nouvelle page' : 'New page')}
          </div>
          <div className="ws-create-form__row">
            <input
              ref={createInputRef}
              type="text"
              value={newTitle}
              disabled={creatingBusy}
              placeholder={creating.kind === 'project'
                ? (fr ? 'Nom du projet…' : 'Project name…')
                : (fr ? 'Titre de la page…' : 'Page title…')}
              onChange={e => setNewTitle(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setCreating(null); } }}
            />
            <button type="submit" className="btn btn--sm btn--primary" disabled={creatingBusy || !newTitle.trim()}>
              {fr ? 'Créer' : 'Create'}
            </button>
          </div>
          {creating.kind === 'page' && (
            <div className="ws-create-form__templates" role="group" aria-label={fr ? 'Modèle optionnel' : 'Optional template'}>
              {WORKSPACE_TEMPLATES.map(tpl => (
                <button
                  key={tpl.id}
                  type="button"
                  className={`ws-template-chip${newTemplate === tpl.id ? ' is-on' : ''}`}
                  aria-pressed={newTemplate === tpl.id}
                  title={fr ? tpl.description.fr : tpl.description.en}
                  onClick={() => setNewTemplate(tpl.id)}
                >
                  <span aria-hidden="true">{tpl.icon}</span>
                  <span>{fr ? tpl.label.fr : tpl.label.en}</span>
                </button>
              ))}
            </div>
          )}
        </form>
      )}

      {!collapsed && (
        <>
          {groups.localProjects.length > 0 ? (
            <ul className="ws-tree" role="tree" aria-label={fr ? 'Projets locaux' : 'Local projects'}>
              {renderProjectNodes(groups.localProjects)}
            </ul>
          ) : (
            <p className="ws-tree__empty">
              {fr ? 'Aucun projet. Clique + pour en créer un.' : 'No projects yet. Click + to create one.'}
            </p>
          )}

          {/* Repos / System sub-group: collapsed by default so 165 system/agent docs never flood active projects. */}
          {!onLibrary && groups.systemProjects.length > 0 && (
            <div className="ws-subgroup" data-ws-system-group>
              <div className="ws-subgroup__head">
                <button
                  type="button"
                  className="ws-subgroup__toggle"
                  aria-expanded={wsPrefs.showSystemProjects}
                  onClick={() => workspaceSidebar.toggleShowSystemProjects()}
                >
                  {wsPrefs.showSystemProjects ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                  <Layers size={12} aria-hidden="true" />
                  <span>{fr ? 'Dépôts & système' : 'Repos & System'}</span>
                  <span className="ws-sidebar-section__count">{groups.systemProjects.length}</span>
                </button>
              </div>
              {wsPrefs.showSystemProjects && renderSystemProjects(groups.systemProjects)}
            </div>
          )}

          {/* Unfiled / Standalone Pages drawer: collapsed by default, preserving parentKey nesting & Graph shortcut. */}
          {!onLibrary && groups.unfiledCount > 0 && (
            <div className="ws-subgroup" data-ws-unfiled-group>
              <div className="ws-subgroup__head">
                <button
                  type="button"
                  className="ws-subgroup__toggle"
                  aria-expanded={wsPrefs.showUnfiledPages}
                  onClick={() => workspaceSidebar.toggleShowUnfiledPages()}
                >
                  {wsPrefs.showUnfiledPages ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                  <FileText size={12} aria-hidden="true" />
                  <span>{fr ? 'Pages libres' : 'Pages'}</span>
                  <span className="ws-sidebar-section__count">{groups.unfiledCount}</span>
                </button>
              </div>
              {wsPrefs.showUnfiledPages && (
                <>
                  <ul className="ws-tree ws-tree--nested" role="tree" aria-label={fr ? 'Pages sans projet' : 'Unfiled pages'}>
                    {renderPageNodes(visibleUnfiled, 0)}
                  </ul>
                  {hiddenUnfiledCount > 0 && (
                    <button
                      type="button"
                      className="ws-tree__more"
                      onClick={() => setShowAllUnfiled(true)}
                    >
                      {fr ? `Afficher ${hiddenUnfiledCount} pages de plus…` : `Show ${hiddenUnfiledCount} more pages…`}
                    </button>
                  )}
                  {showAllUnfiled && groups.unfiled.length > MAX_UNFILED_PREVIEW && (
                    <button
                      type="button"
                      className="ws-tree__more"
                      onClick={() => setShowAllUnfiled(false)}
                    >
                      {fr ? 'Afficher moins' : 'Show fewer'}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}

      {addMenuAnchor && (
        <ActionMenu
          anchor={addMenuAnchor}
          align="start"
          label={fr ? 'Créer' : 'Create'}
          entries={addMenuEntries}
          onClose={focus => {
            setAddMenuAnchor(null);
            if (focus) addBtnRef.current?.focus({ preventScroll: true });
          }}
        />
      )}

      {iconPicker && (
        <WorkspaceIconPicker
          anchor={iconPicker.anchor}
          currentIcon={iconPicker.entry.icon}
          onSelect={icon => void changeIcon(iconPicker.entry, icon)}
          onClose={() => setIconPicker(null)}
        />
      )}

      {menu && (
        <ActionMenu
          anchor={menu.anchor}
          align="start"
          label={menu.entry.title}
          entries={buildMenuEntries(menu.entry)}
          onClose={() => setMenu(null)}
        />
      )}
    </section>
  );
}
