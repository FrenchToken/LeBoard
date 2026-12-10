import '../../styles/whatsapp-groups.css';
import { memo, useCallback, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type ReactNode } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Compass,
  Copy,
  ExternalLink,
  Filter,
  Folder,
  FolderOpen,
  GitBranch,
  Link2,
  ListTree,
  PanelRightOpen,
  LoaderCircle,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Square,
  Users,
  X,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { paths } from '../../router';
import { ProviderGlyph } from '../Glyphs';
import { ContextMenu, useContextMenu } from '../ContextMenu';
import type { MenuEntry } from '../ChatControls';
import {
  collectT3AncestorIds,
  formatShortModel,
  type T3ProjectGroup,
  type T3ThreadNode,
  type T3ThreadTreeResult,
} from '../../lib/t3ThreadTree';
import type { Provider } from '../../../shared/contracts';
import type { T3SyncStatusView, T3ThreadPrefPatch } from '../../../shared/t3-chat';
import type { RoomSummary } from '../../../shared/rooms';
import {
  groupActiveCount,
  groupMemberListSubtitle,
  memberInitials,
  memberTone,
} from '../../lib/groupCharter';
import { roomListRows } from '../../lib/rooms';

const PROJECT_DEFAULT_LIMIT = 8;

type RailMenuTarget =
  | { kind: 'thread'; node: T3ThreadNode }
  | { kind: 'project'; group: T3ProjectGroup }
  | { kind: 'group'; room: RoomSummary };

function toProviderGlyph(raw: string | null | undefined): Provider {
  if (raw === 'claude' || raw === 'codex' || raw === 'gemini') return raw;
  return 'other';
}

function providerLabel(raw: string | null | undefined): string {
  if (raw === 'claude') return 'Claude';
  if (raw === 'codex') return 'Codex';
  if (raw === 'gemini') return 'Gemini';
  return raw ?? 'Agent';
}

export interface UnifiedAgentsRailProps {
  connected: boolean;
  loading: boolean;
  canOperate: boolean;
  observer: boolean;
  hasProjects: boolean;
  tree: T3ThreadTreeResult;
  totalRawThreads: number;
  activeId: string | null;
  now: number;
  routeBase: 'agents' | 't3';
  query: string;
  onQueryChange: (value: string) => void;
  projectFilter: string;
  activeProjectFilterName: string | null;
  onProjectFilterChange: (value: string) => void;
  providerFilter: string;
  onProviderFilterChange: (value: string) => void;
  availableProviders: readonly string[];
  statusFilter: 'all' | 'active' | 'waiting';
  onStatusFilterChange: (value: 'all' | 'active' | 'waiting') => void;
  nested: boolean;
  onNestedChange: (value: boolean) => void;
  onSelectThread: (id: string) => void;
  onRefresh: () => void;
  onOpenNewThread: (opts?: { projectId?: string | null; projectMode?: boolean; parentThreadId?: string | null }) => void;
  onPatchPref: (patch: T3ThreadPrefPatch) => Promise<void>;
  onStopThread: (threadId: string) => Promise<void>;
  onRenameThread: (node: T3ThreadNode) => void;
  onOpenSideChannel?: (threadId: string) => void;
  rooms?: readonly RoomSummary[];
  activeRoomId?: string | null;
  onSelectRoom?: (roomId: string) => void;
  onOpenNewGroup?: (initialThreadId?: string | null) => void;
  onOpenGroupSideChannel?: (roomId: string) => void;
  onCloseMobileDrawer?: () => void;
  onOpenProviders?: () => void;
  syncStatus?: T3SyncStatusView | null;
}

type OpenRailMenuFn = (event: ReactMouseEvent<HTMLElement>, target: RailMenuTarget) => void;

const DEFAULT_OPEN_PROJECT_COUNT = 6;

const RailContextMenuHost = memo(function RailContextMenuHost({
  registerOpen,
  buildThreadMenuEntries,
  buildProjectMenuEntries,
  buildGroupMenuEntries,
  projectMenuLabel,
  threadMenuLabel,
}: {
  registerOpen: MutableRefObject<OpenRailMenuFn | null>;
  buildThreadMenuEntries: (node: T3ThreadNode) => MenuEntry[];
  buildProjectMenuEntries: (group: T3ProjectGroup) => MenuEntry[];
  buildGroupMenuEntries: (room: RoomSummary) => MenuEntry[];
  projectMenuLabel: string;
  threadMenuLabel: string;
}) {
  const menu = useContextMenu<RailMenuTarget>();
  registerOpen.current = menu.openFromEvent;

  const entries = useMemo(() => {
    if (!menu.state) return [];
    if (menu.state.data.kind === 'thread') return buildThreadMenuEntries(menu.state.data.node);
    if (menu.state.data.kind === 'group') return buildGroupMenuEntries(menu.state.data.room);
    return buildProjectMenuEntries(menu.state.data.group);
  }, [menu.state, buildThreadMenuEntries, buildProjectMenuEntries, buildGroupMenuEntries]);

  return (
    <ContextMenu
      anchor={menu.state?.anchor ?? null}
      label={menu.state?.data.kind === 'project' ? projectMenuLabel : threadMenuLabel}
      entries={entries}
      onClose={menu.close}
    />
  );
});

export function UnifiedAgentsRail({
  connected,
  loading,
  canOperate,
  observer,
  hasProjects,
  tree,
  totalRawThreads,
  activeId,
  now,
  routeBase,
  query,
  onQueryChange,
  projectFilter,
  activeProjectFilterName,
  onProjectFilterChange,
  providerFilter,
  onProviderFilterChange,
  availableProviders,
  statusFilter,
  onStatusFilterChange,
  nested,
  onNestedChange,
  onSelectThread,
  onRefresh,
  onOpenNewThread,
  onPatchPref,
  onStopThread,
  onRenameThread,
  onOpenSideChannel,
  rooms = [],
  activeRoomId = null,
  onSelectRoom,
  onOpenNewGroup,
  onOpenGroupSideChannel,
  onCloseMobileDrawer,
  onOpenProviders,
  syncStatus = null,
}: UnifiedAgentsRailProps) {
  const { t, f, locale } = useI18n();
  const fr = locale === 'fr';
  const c = t.t3chat;

  const [groupsOpen, setGroupsOpen] = useState(true);
  const [showClosedGroups, setShowClosedGroups] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(true);
  const [projectOverrides, setProjectOverrides] = useState<Record<string, boolean>>({});
  const [expandedLimits, setExpandedLimits] = useState<ReadonlySet<string>>(() => new Set());
  const [branchOverrides, setBranchOverrides] = useState<Record<string, boolean>>({});
  const [allExpandedHint, setAllExpandedHint] = useState(false);

  const openMenuRef = useRef<OpenRailMenuFn | null>(null);
  const openMenu = useCallback<OpenRailMenuFn>((event, target) => {
    openMenuRef.current?.(event, target);
  }, []);
  const activeProjectKey = useMemo(() => {
    if (!activeId) return null;
    const node = tree.nodeById.get(activeId);
    return node ? (node.thread.projectId ?? '__none__') : null;
  }, [activeId, tree.nodeById]);
  const ancestorsOfActive = useMemo(() => collectT3AncestorIds(tree.parentById, activeId), [tree.parentById, activeId]);
  const hasSearch = query.trim().length > 0;

  const threadUrl = useCallback(
    (id: string) => (routeBase === 'agents' ? paths.agents(id) : paths.t3Studio(id)),
    [routeBase],
  );

  const isBranchOpen = useCallback(
    (node: T3ThreadNode): boolean => {
      const override = branchOverrides[node.thread.id];
      if (override !== undefined) return override;
      return (
        node.isProjectMode ||
        hasSearch ||
        ancestorsOfActive.has(node.thread.id) ||
        node.hasActiveDescendant ||
        node.hasWaitingDescendant
      );
    },
    [branchOverrides, hasSearch, ancestorsOfActive],
  );

  const toggleBranch = useCallback((node: T3ThreadNode) => {
    setBranchOverrides(prev => {
      const current = prev[node.thread.id];
      const wasOpen =
        current !== undefined
          ? current
          : node.isProjectMode ||
            hasSearch ||
            ancestorsOfActive.has(node.thread.id) ||
            node.hasActiveDescendant ||
            node.hasWaitingDescendant;
      return { ...prev, [node.thread.id]: !wasOpen };
    });
  }, [hasSearch, ancestorsOfActive]);

  const toggleProjectDir = useCallback((projectKey: string, currentlyOpen: boolean) => {
    setProjectOverrides(prev => ({ ...prev, [projectKey]: !currentlyOpen }));
  }, []);

  const toggleProjectLimit = useCallback((projectKey: string) => {
    setExpandedLimits(prev => {
      const next = new Set(prev);
      if (next.has(projectKey)) next.delete(projectKey);
      else next.add(projectKey);
      return next;
    });
  }, []);

  const setSubtreeExpanded = useCallback((nodes: readonly T3ThreadNode[], open: boolean) => {
    const ids: string[] = [];
    const walk = (list: readonly T3ThreadNode[]) => {
      for (const n of list) {
        if (n.children.length > 0) {
          ids.push(n.thread.id);
          walk(n.children);
        }
      }
    };
    walk(nodes);
    setBranchOverrides(prev => {
      const next = { ...prev };
      for (const id of ids) next[id] = open;
      return next;
    });
  }, []);

  const handleExpandCollapseAll = useCallback(() => {
    const nextOpen = !allExpandedHint;
    setAllExpandedHint(nextOpen);
    setPinnedOpen(true);
    const nextProjects: Record<string, boolean> = {};
    for (const g of tree.projectGroups) nextProjects[g.projectId ?? '__none__'] = nextOpen;
    setProjectOverrides(nextProjects);
    const allRoots = [
      ...tree.pinnedProjects,
      ...tree.pinnedThreads,
      ...tree.projectGroups.flatMap(g => g.nodes),
    ];
    setSubtreeExpanded(allRoots, nextOpen);
  }, [allExpandedHint, tree, setSubtreeExpanded]);

  const buildThreadMenuEntries = useCallback(
    (node: T3ThreadNode): MenuEntry[] => {
      const { thread, isPinned, isProjectMode } = node;
      const prefDisabled = observer;
      const operateDisabled = observer || !canOperate;
      const obsNote = observer ? c.observerReadOnlyNote : undefined;

      const entries: MenuEntry[] = [
        {
          kind: 'item',
          key: 'pin',
          label: isPinned ? c.unpin : c.pin,
          icon: isPinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />,
          disabled: prefDisabled,
          note: obsNote,
          onSelect: () => void onPatchPref({ threadId: thread.id, pinned: !isPinned }),
        },
        {
          kind: 'item',
          key: 'project-mode',
          label: isProjectMode ? c.projectModeDisable : c.projectModeToggle,
          icon: <Compass size={14} aria-hidden="true" />,
          disabled: prefDisabled,
          note: obsNote,
          onSelect: () =>
            void onPatchPref(
              isProjectMode
                ? { threadId: thread.id, projectMode: false }
                : { threadId: thread.id, projectMode: true, pinned: true },
            ),
        },
        {
          kind: 'item',
          key: 'dispatch-subagent',
          label: c.dispatchSubagent,
          icon: <GitBranch size={14} aria-hidden="true" />,
          disabled: operateDisabled || !hasProjects,
          note: obsNote,
          onSelect: () => onOpenNewThread({ projectId: thread.projectId, parentThreadId: thread.id, projectMode: false }),
        },
        ...(onOpenNewGroup
          ? [
              {
                kind: 'item' as const,
                key: 'start-group',
                label: fr ? 'Créer un groupe avec cet agent' : 'Start group with this agent',
                icon: <Users size={14} aria-hidden="true" />,
                disabled: observer,
                note: obsNote,
                onSelect: () => onOpenNewGroup(thread.id),
              },
            ]
          : []),
        { kind: 'separator', key: 'sep-1' },
        {
          kind: 'item',
          key: 'rename',
          label: c.rename,
          icon: <Pencil size={14} aria-hidden="true" />,
          disabled: prefDisabled,
          note: obsNote,
          onSelect: () => onRenameThread(node),
        },
        ...(onOpenSideChannel
          ? [
              {
                kind: 'item' as const,
                key: 'open-side-channel',
                label: c.openSideChannel,
                icon: <PanelRightOpen size={14} aria-hidden="true" />,
                onSelect: () => onOpenSideChannel(thread.id),
              },
            ]
          : []),
        {
          kind: 'item',
          key: 'open-tab',
          label: c.openNewTab,
          icon: <ExternalLink size={14} aria-hidden="true" />,
          onSelect: () => {
            window.open(threadUrl(thread.id), '_blank', 'noopener,noreferrer');
          },
        },
        {
          kind: 'item',
          key: 'copy-link',
          label: c.copyLink,
          icon: <Link2 size={14} aria-hidden="true" />,
          onSelect: () => {
            const full = `${window.location.origin}${threadUrl(thread.id)}`;
            void navigator.clipboard?.writeText(full).catch(() => undefined);
          },
        },
        {
          kind: 'item',
          key: 'copy-id',
          label: c.copyId,
          icon: <Copy size={14} aria-hidden="true" />,
          onSelect: () => {
            void navigator.clipboard?.writeText(thread.id).catch(() => undefined);
          },
        },
        { kind: 'separator', key: 'sep-2' },
      ];

      if (thread.working) {
        entries.push({
          kind: 'item',
          key: 'stop',
          label: c.stopRun,
          icon: <Square size={14} aria-hidden="true" />,
          danger: true,
          disabled: operateDisabled,
          note: obsNote,
          onSelect: () => void onStopThread(thread.id),
        });
      }

      entries.push({
        kind: 'item',
        key: 'archive',
        label: c.archiveHide,
        icon: <Archive size={14} aria-hidden="true" />,
        danger: true,
        disabled: prefDisabled,
        note: obsNote,
        onSelect: () => void onPatchPref({ threadId: thread.id, archived: true }),
      });

      return entries;
    },
    [observer, canOperate, hasProjects, c, fr, onPatchPref, onOpenNewThread, onOpenNewGroup, onRenameThread, onOpenSideChannel, threadUrl, onStopThread],
  );

  const buildProjectMenuEntries = useCallback(
    (group: T3ProjectGroup): MenuEntry[] => {
      const operateDisabled = observer || !canOperate;
      const obsNote = observer ? c.observerReadOnlyNote : undefined;
      const projectKey = group.projectId ?? '__none__';
      const isFilteredHere = Boolean(group.projectId && projectFilter === group.projectId);

      const entries: MenuEntry[] = [
        {
          kind: 'item',
          key: 'new-in-project',
          label: c.newThreadInProject,
          icon: <Plus size={14} aria-hidden="true" />,
          disabled: operateDisabled || !hasProjects,
          note: obsNote,
          onSelect: () => onOpenNewThread({ projectId: group.projectId, projectMode: false }),
        },
        {
          kind: 'item',
          key: 'new-project-mode',
          label: c.newProjectTooltip,
          icon: <Compass size={14} aria-hidden="true" />,
          disabled: operateDisabled || !hasProjects,
          note: obsNote,
          onSelect: () => onOpenNewThread({ projectId: group.projectId, projectMode: true }),
        },
        { kind: 'separator', key: 'sep-p1' },
        {
          kind: 'item',
          key: 'expand-project',
          label: c.expandAll,
          icon: <ChevronsUpDown size={14} aria-hidden="true" />,
          onSelect: () => {
            setProjectOverrides(prev => ({ ...prev, [projectKey]: true }));
            setExpandedLimits(prev => new Set(prev).add(projectKey));
            setSubtreeExpanded(group.nodes, true);
          },
        },
        {
          kind: 'item',
          key: 'collapse-project',
          label: c.collapseAll,
          icon: <ChevronsDownUp size={14} aria-hidden="true" />,
          onSelect: () => {
            setSubtreeExpanded(group.nodes, false);
            setProjectOverrides(prev => ({ ...prev, [projectKey]: false }));
          },
        },
      ];

      if (group.projectId) {
        entries.push({
          kind: 'item',
          key: 'filter-project',
          label: isFilteredHere ? c.clearProjectFilter : c.filterThisProject,
          icon: <Filter size={14} aria-hidden="true" />,
          onSelect: () => onProjectFilterChange(isFilteredHere ? 'all' : group.projectId!),
        });
      }

      return entries;
    },
    [observer, canOperate, hasProjects, projectFilter, c, onOpenNewThread, setSubtreeExpanded, onProjectFilterChange],
  );

  const renderNode = (node: T3ThreadNode, variant: 'pinned-project' | 'pinned-thread' | 'tree'): ReactNode => {
    const { thread, effectiveTitle, isProjectMode, isPinned, children, totalDescendants } = node;
    const isActive = thread.id === activeId;
    const hasKids = nested && children.length > 0;
    const open = hasKids && isBranchOpen(node);
    const shortModel = formatShortModel(thread.model, thread.provider);

    return (
      <div key={`${variant}:${thread.id}`} className="uagents-node" data-uagents-node={thread.id}>
        <div
          className={`uagents-row${isActive ? ' is-active' : ''}${isProjectMode ? ' is-project-mode' : ''}`}
          onContextMenu={event => openMenu(event, { kind: 'thread', node })}
          data-t3-thread-item={thread.id}
        >
          {hasKids ? (
            <button
              type="button"
              className="uagents-row__chev"
              aria-expanded={open}
              aria-label={open ? c.close(effectiveTitle) : c.open(effectiveTitle)}
              onClick={event => {
                event.stopPropagation();
                toggleBranch(node);
              }}
            >
              {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            </button>
          ) : variant === 'pinned-project' ? (
            <span className="uagents-row__lead is-project" aria-hidden="true">
              <Compass size={13} />
            </span>
          ) : variant === 'pinned-thread' ? (
            <span className="uagents-row__lead" aria-hidden="true">
              <Pin size={12} />
            </span>
          ) : null}

          <button
            type="button"
            className="uagents-row__main"
            aria-current={isActive ? 'true' : undefined}
            onClick={() => onSelectThread(thread.id)}
          >
            <span className="uagents-row__top">
              {thread.waitingForApproval ? (
                <span className="uagents-dot is-waiting" title={c.waitingApproval} aria-label={c.waitingApproval} />
              ) : thread.working ? (
                <span className="uagents-dot is-working" title={c.working} aria-label={c.working} />
              ) : null}
              {variant === 'pinned-project' && hasKids ? (
                <Compass size={13} className="uagents-row__inline-icon is-project" aria-hidden="true" />
              ) : null}
              <span className="uagents-row__title">{effectiveTitle}</span>
              {isProjectMode ? <span className="uagents-badge is-project">{c.projectBadge}</span> : null}
              {hasKids ? (
                <span className={`uagents-badge${node.hasActiveDescendant ? ' is-live' : ''}`} title={c.subagentsCount(totalDescendants)}>
                  {totalDescendants}
                </span>
              ) : null}
            </span>
            <span className="uagents-row__meta">
              <span className="uagents-row__model">
                <ProviderGlyph provider={toProviderGlyph(thread.provider)} size={12} />
                <span>{shortModel}</span>
              </span>
              {thread.branch ? (
                <span className="uagents-row__branch" title={thread.branch}>
                  <GitBranch size={11} aria-hidden="true" />
                  <span>{thread.branch}</span>
                </span>
              ) : null}
              {thread.updatedAt ? (
                <time className="uagents-row__time" dateTime={thread.updatedAt}>
                  {f.shortTime(thread.updatedAt, now)}
                </time>
              ) : null}
            </span>
          </button>

          {!observer ? (
            <button
              type="button"
              className={`uagents-row__pin${isPinned ? ' is-pinned' : ''}`}
              title={isPinned ? c.unpin : c.pin}
              aria-label={isPinned ? c.unpin : c.pin}
              aria-pressed={isPinned}
              onClick={event => {
                event.stopPropagation();
                void onPatchPref({ threadId: thread.id, pinned: !isPinned });
              }}
            >
              <Pin size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {open ? (
          <div className="uagents-branch" role="group" aria-label={effectiveTitle}>
            {children.map(child => renderNode(child, 'tree'))}
          </div>
        ) : null}
      </div>
    );
  };

  const buildGroupMenuEntries = useCallback(
    (room: RoomSummary): MenuEntry[] => [
      ...(onOpenGroupSideChannel
        ? [
            {
              kind: 'item' as const,
              key: 'open-group-side',
              label: c.openSideChannel,
              icon: <PanelRightOpen size={14} aria-hidden="true" />,
              onSelect: () => onOpenGroupSideChannel(room.id),
            },
          ]
        : []),
      {
        kind: 'item',
        key: 'open-group-tab',
        label: c.openNewTab,
        icon: <ExternalLink size={14} aria-hidden="true" />,
        onSelect: () => {
          window.open(paths.rooms(room.id), '_blank', 'noopener,noreferrer');
        },
      },
      {
        kind: 'item',
        key: 'copy-group-link',
        label: c.copyLink,
        icon: <Link2 size={14} aria-hidden="true" />,
        onSelect: () => {
          const full = `${window.location.origin}${paths.rooms(room.id)}`;
          void navigator.clipboard?.writeText(full).catch(() => undefined);
        },
      },
    ],
    [onOpenGroupSideChannel, c],
  );

  const filteredRooms = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = q
      ? rooms.filter(
          r =>
            r.title.toLowerCase().includes(q) ||
            (r.goal ?? '').toLowerCase().includes(q) ||
            r.members.some(m => m.name.toLowerCase().includes(q) || m.handle.toLowerCase().includes(q)),
        )
      : rooms;
    return roomListRows(matched, activeRoomId, showClosedGroups);
  }, [rooms, query, activeRoomId, showClosedGroups]);

  const hasPinned = tree.pinnedProjects.length > 0 || tree.pinnedThreads.length > 0;
  const versionText = syncStatus?.currentVersion ?? null;
  const isUpdateAvailable = syncStatus?.status === 'update-available';
  const syncTooltip = versionText
    ? isUpdateAvailable && syncStatus?.baselineVersion
      ? c.syncUpdateAvailable(versionText, syncStatus.baselineVersion)
      : syncStatus?.status === 'synced'
        ? c.syncSynced(versionText)
        : c.syncUnknown(versionText)
    : null;
  const statusTooltip = [
    connected ? (canOperate ? c.operateScope : c.readOnly) : c.offlineStatus,
    syncTooltip,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="uagents-rail" data-unified-agents-rail data-t3-rail>
      <div className="uagents-rail__head" data-guide-id="agents-header">
        <div className="uagents-rail__brand">
          <h1 className="uagents-rail__title">{c.agentsTitle}</h1>
          <span
            className={`uagents-rail__status${connected ? ' is-live' : ''}${isUpdateAvailable ? ' is-update' : ''}`}
            title={statusTooltip}
            data-t3-sync-status={syncStatus?.status ?? 'loading'}
            data-t3-version={versionText ?? undefined}
          >
            <i aria-hidden="true" />
            <span>{connected ? c.liveStatus : c.offlineStatus}</span>
            {versionText ? (
              <span className="uagents-rail__version">v{versionText}</span>
            ) : null}
          </span>
        </div>
        <div className="uagents-rail__actions">
          {onOpenNewGroup ? (
            <button
              type="button"
              className="t3studio__icon-btn"
              title={fr ? 'Nouveau groupe d’agents' : 'New agent group'}
              aria-label={fr ? 'Nouveau groupe d’agents' : 'New agent group'}
              disabled={observer}
              onClick={() => onOpenNewGroup(null)}
              data-agents-new-group
              data-guide-id="agents-new-group"
            >
              <Users size={15} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="t3studio__icon-btn"
            title={c.newThread}
            aria-label={c.newThread}
            disabled={observer || !canOperate || !hasProjects}
            onClick={() => onOpenNewThread({ projectMode: false })}
            data-t3-new-thread
            data-guide-id="agents-new-thread"
          >
            <Plus size={15} aria-hidden="true" />
          </button>
          {onOpenProviders && connected && !observer ? (
            <button
              type="button"
              className="t3studio__icon-btn"
              title={c.providersTitle}
              aria-label={c.providersTitle}
              onClick={onOpenProviders}
              data-t3-providers-open
            >
              <Link2 size={14} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="t3studio__icon-btn"
            title={c.refresh}
            aria-label={c.refresh}
            onClick={onRefresh}
            data-t3-refresh
            data-guide-id="agents-refresh"
          >
            <RefreshCw size={14} className={loading ? 'spin' : undefined} aria-hidden="true" />
          </button>
          {onCloseMobileDrawer ? (
            <button
              type="button"
              className="t3studio__icon-btn t3studio__rail-close"
              aria-label={c.cancel}
              onClick={onCloseMobileDrawer}
            >
              <X size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="uagents-rail__filters">
        <label className="uagents-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder={c.searchPlaceholder}
            aria-label={c.searchPlaceholder}
            onChange={event => onQueryChange(event.target.value)}
            data-t3-search
            data-guide-id="agents-search"
          />
          {query ? (
            <button
              type="button"
              className="uagents-search__clear"
              aria-label={c.cancel}
              onClick={() => onQueryChange('')}
            >
              <X size={12} aria-hidden="true" />
            </button>
          ) : null}
        </label>

        {availableProviders.length > 0 ? (
          <div className="uagents-pills" role="group" aria-label={c.provider} data-t3-provider-filters>
            <button
              type="button"
              className={`uagents-pill${providerFilter === 'all' ? ' is-active' : ''}`}
              aria-pressed={providerFilter === 'all'}
              onClick={() => onProviderFilterChange('all')}
            >
              {c.allProviders}
            </button>
            {availableProviders.map(provider => (
              <button
                key={provider}
                type="button"
                className={`uagents-pill${providerFilter === provider ? ' is-active' : ''}`}
                aria-pressed={providerFilter === provider}
                onClick={() => onProviderFilterChange(providerFilter === provider ? 'all' : provider)}
                data-t3-filter-provider={provider}
              >
                <ProviderGlyph provider={toProviderGlyph(provider)} size={12} />
                <span>{providerLabel(provider)}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div className="uagents-controls" role="group" aria-label="Status" data-t3-status-filters>
          <button
            type="button"
            className={`uagents-pill${statusFilter === 'active' ? ' is-active' : ''}`}
            aria-pressed={statusFilter === 'active'}
            onClick={() => onStatusFilterChange(statusFilter === 'active' ? 'all' : 'active')}
            data-t3-filter-status="active"
          >
            <span>{c.statusActive}</span>
            {tree.activeCount > 0 ? <span className="uagents-pill__n">{tree.activeCount}</span> : null}
          </button>

          {tree.waitingCount > 0 || statusFilter === 'waiting' ? (
            <button
              type="button"
              className={`uagents-pill is-warn${statusFilter === 'waiting' ? ' is-active' : ''}`}
              aria-pressed={statusFilter === 'waiting'}
              onClick={() => onStatusFilterChange(statusFilter === 'waiting' ? 'all' : 'waiting')}
              data-t3-filter-status="waiting"
            >
              <span>{c.statusWaiting}</span>
              {tree.waitingCount > 0 ? <span className="uagents-pill__n">{tree.waitingCount}</span> : null}
            </button>
          ) : null}

          <button
            type="button"
            className={`uagents-pill${nested ? ' is-active' : ''}`}
            aria-pressed={nested}
            onClick={() => onNestedChange(!nested)}
            data-t3-nested-toggle
          >
            <ListTree size={12} aria-hidden="true" />
            <span>{c.nestedView}</span>
          </button>

          <button
            type="button"
            className="uagents-ctrl-icon"
            title={allExpandedHint ? c.collapseAll : c.expandAll}
            aria-label={allExpandedHint ? c.collapseAll : c.expandAll}
            onClick={handleExpandCollapseAll}
          >
            {allExpandedHint ? <ChevronsDownUp size={13} aria-hidden="true" /> : <ChevronsUpDown size={13} aria-hidden="true" />}
          </button>
        </div>

        {projectFilter !== 'all' && activeProjectFilterName ? (
          <div className="uagents-filter-chip">
            <Folder size={12} aria-hidden="true" />
            <span>{activeProjectFilterName}</span>
            <button
              type="button"
              aria-label={c.clearProjectFilter}
              onClick={() => onProjectFilterChange('all')}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      <div className="uagents-rail__scroll" data-t3-thread-list>
        {(onSelectRoom || onOpenNewGroup) ? (
          <section className="uagents-section" data-agents-groups-section>
            <div className="uagents-section__head">
              <button
                type="button"
                className="uagents-section__toggle"
                aria-expanded={groupsOpen}
                onClick={() => setGroupsOpen(open => !open)}
              >
                {groupsOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                <span>{fr ? 'Groupes' : 'Groups'}</span>
                {filteredRooms.open.length > 0 ? (
                  <span className="uagents-section__count">{filteredRooms.open.length}</span>
                ) : null}
              </button>
              {onOpenNewGroup ? (
                <button
                  type="button"
                  className="uagents-section__cta"
                  title={fr ? 'Créer un groupe d’agents (WhatsApp + Altitude · Depth · Range)' : 'Create an agent group (WhatsApp + Altitude · Depth · Range)'}
                  disabled={observer}
                  onClick={() => onOpenNewGroup(null)}
                  data-new-agent-group
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{fr ? 'Groupe' : 'Group'}</span>
                </button>
              ) : null}
            </div>

            {groupsOpen ? (
              filteredRooms.open.length > 0 || filteredRooms.closed.length > 0 ? (
                <div className="uagents-section__body">
                  {filteredRooms.open.map(room => {
                    const active = room.id === activeRoomId;
                    const live = groupActiveCount(room) > 0 || Boolean(room.needsYou);
                    return (
                      <button
                        key={room.id}
                        type="button"
                        className={`t3r-group-row${active ? ' is-active' : ''}`}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => onSelectRoom?.(room.id)}
                        onContextMenu={event => openMenu(event, { kind: 'group', room })}
                        data-rail-group={room.id}
                      >
                        <span className="wag-stack" aria-hidden="true">
                          {room.members.slice(0, 2).map((m, idx) => (
                            <span
                              key={m.sessionId}
                              className={`wag-avatar wag-avatar--sm wag-tone-${memberTone(m.sessionId, idx)}`}
                            >
                              {memberInitials(m.name)}
                            </span>
                          ))}
                          {room.members.length === 0 ? (
                            <span className="wag-avatar wag-avatar--sm wag-tone-blue">
                              <Users size={11} />
                            </span>
                          ) : null}
                        </span>
                        <span className="t3r-group-row__body">
                          <span className="t3r-group-row__title">{room.title}</span>
                          <span className="t3r-group-row__sub">{groupMemberListSubtitle(room, fr)}</span>
                        </span>
                        {live ? <span className="t3r-group-row__dot" aria-hidden="true" /> : null}
                      </button>
                    );
                  })}
                  {filteredRooms.closed.length > 0 ? (
                    <>
                      <button
                        type="button"
                        className="uagents-more"
                        onClick={() => setShowClosedGroups(v => !v)}
                      >
                        {showClosedGroups
                          ? (fr ? 'Masquer les groupes fermés' : 'Hide closed groups')
                          : (fr ? `Fermés (${filteredRooms.totalClosed})` : `Closed (${filteredRooms.totalClosed})`)}
                      </button>
                      {showClosedGroups
                        ? filteredRooms.closed.map(room => {
                            const active = room.id === activeRoomId;
                            return (
                              <button
                                key={room.id}
                                type="button"
                                className={`t3r-group-row${active ? ' is-active' : ''}`}
                                style={{ opacity: 0.72 }}
                                aria-current={active ? 'page' : undefined}
                                onClick={() => onSelectRoom?.(room.id)}
                                onContextMenu={event => openMenu(event, { kind: 'group', room })}
                                data-rail-group={room.id}
                              >
                                <span className="wag-avatar wag-avatar--sm wag-tone-blue" aria-hidden="true">
                                  <Users size={11} />
                                </span>
                                <span className="t3r-group-row__body">
                                  <span className="t3r-group-row__title">{room.title}</span>
                                  <span className="t3r-group-row__sub">{fr ? 'Fermé' : 'Closed'}</span>
                                </span>
                              </button>
                            );
                          })
                        : null}
                    </>
                  ) : null}
                </div>
              ) : (
                <p className="uagents-pinned-hint">
                  {fr ? 'Réunis plusieurs agents dans un groupe WhatsApp.' : 'Bring multiple agents together in a group chat.'}
                </p>
              )
            ) : null}
          </section>
        ) : null}
        {loading && !connected ? (
          <p className="uagents-rail__note">
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
            <span>{c.loadingStudio}</span>
          </p>
        ) : !connected ? (
          <p className="uagents-rail__note">{c.notConnected}</p>
        ) : (
          <>
            {/* Section 1: Pinned (Project Dispatchers + Pinned Threads) */}
            <section className="uagents-section" data-agents-pinned-section>
              <div className="uagents-section__head">
                <button
                  type="button"
                  className="uagents-section__toggle"
                  aria-expanded={pinnedOpen}
                  onClick={() => setPinnedOpen(open => !open)}
                >
                  {pinnedOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                  <span>{c.pinnedSection}</span>
                  {hasPinned ? (
                    <span className="uagents-section__count">
                      {tree.pinnedProjects.length + tree.pinnedThreads.length}
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className="uagents-section__cta"
                  title={c.newProjectTooltip}
                  disabled={observer || !canOperate || !hasProjects}
                  onClick={() => onOpenNewThread({ projectMode: true })}
                  data-new-project-dispatcher
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{c.newProjectBtn}</span>
                </button>
              </div>

              {pinnedOpen ? (
                hasPinned ? (
                  <div className="uagents-section__body">
                    {tree.pinnedProjects.map(node => renderNode(node, 'pinned-project'))}
                    {tree.pinnedThreads.map(node => renderNode(node, 'pinned-thread'))}
                  </div>
                ) : (
                  <p className="uagents-pinned-hint">{c.pinnedHint}</p>
                )
              ) : null}
            </section>

            {/* Section 2: Project Directories */}
            <section className="uagents-section uagents-section--projects" data-agents-projects-section>
              {tree.projectGroups.length === 0 ? (
                !hasPinned ? (
                  <p className="uagents-rail__note">{totalRawThreads > 0 ? c.noThreads : c.noThreadsYet}</p>
                ) : null
              ) : (
                tree.projectGroups.map((group, groupIndex) => {
                  const key = group.projectId ?? '__none__';
                  const defaultOpen =
                    groupIndex < DEFAULT_OPEN_PROJECT_COUNT ||
                    projectFilter !== 'all' ||
                    key === activeProjectKey ||
                    group.activeCount > 0 ||
                    group.waitingCount > 0;
                  const dirOpen = hasSearch || (projectOverrides[key] ?? defaultOpen);
                  const showAll = expandedLimits.has(key) || hasSearch;
                  const visibleNodes = showAll ? group.nodes : group.nodes.slice(0, PROJECT_DEFAULT_LIMIT);
                  const hiddenCount = group.nodes.length - visibleNodes.length;

                  return (
                    <div key={key} className="uagents-dir" data-uagents-project={group.projectId ?? 'none'}>
                      <button
                        type="button"
                        className="uagents-dir__head"
                        aria-expanded={dirOpen}
                        onClick={() => toggleProjectDir(key, dirOpen)}
                        onContextMenu={event => openMenu(event, { kind: 'project', group })}
                      >
                        <span className="uagents-dir__chev" aria-hidden="true">
                          {dirOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        </span>
                        <span className="uagents-dir__icon" aria-hidden="true">
                          {dirOpen ? <FolderOpen size={14} /> : <Folder size={14} />}
                        </span>
                        <span className="uagents-dir__name">{group.projectName}</span>
                        {group.waitingCount > 0 ? (
                          <span className="uagents-dot is-waiting" aria-hidden="true" />
                        ) : group.activeCount > 0 ? (
                          <span className="uagents-dot is-working" aria-hidden="true" />
                        ) : null}
                        <span className="uagents-dir__count">{group.totalThreads}</span>
                      </button>

                      {dirOpen ? (
                        <div className="uagents-dir__body">
                          {visibleNodes.map(node => renderNode(node, 'tree'))}
                          {hiddenCount > 0 ? (
                            <button
                              type="button"
                              className="uagents-more"
                              onClick={() => toggleProjectLimit(key)}
                            >
                              {c.showMore(hiddenCount)}
                            </button>
                          ) : showAll && group.nodes.length > PROJECT_DEFAULT_LIMIT && !hasSearch ? (
                            <button
                              type="button"
                              className="uagents-more"
                              onClick={() => toggleProjectLimit(key)}
                            >
                              {c.showLess}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </section>
          </>
        )}
      </div>

      <RailContextMenuHost
        registerOpen={openMenuRef}
        buildThreadMenuEntries={buildThreadMenuEntries}
        buildProjectMenuEntries={buildProjectMenuEntries}
        buildGroupMenuEntries={buildGroupMenuEntries}
        projectMenuLabel={c.projectActionsMenu}
        threadMenuLabel={c.threadActionsMenu}
      />
    </div>
  );
}
