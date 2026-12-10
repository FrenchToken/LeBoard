// Unified T3-Backed Agents Workspace: Claude Code Desktop–inspired calm rail with pinning,
// Project Mode (Dispatcher), recursive sub-agent branches, right-click context menus, and live T3 multi-provider threads.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUpLeft,
  Check,
  Compass,
  Copy,
  ExternalLink,
  GitBranch,
  LoaderCircle,
  Menu,
  PanelRight,
  Pin,
  PlugZap,
  Plus,
  RefreshCw,
  ShieldAlert,
  Square,
  TriangleAlert,
} from 'lucide-react';
import { api, ApiFailure, isAbort } from '../api';
import { failureText, useI18n } from '../i18n';
import { Link, navigate, paths } from '../router';
import { ColumnLayout } from '../components/ColumnLayout';
import { Dialog } from '../components/Dialog';
import { ProviderGlyph } from '../components/Glyphs';
import { T3Timeline } from '../components/T3Timeline';
import { appendT3Draft, focusT3Composer, T3ChatComposer } from '../components/T3ChatComposer';
import { applyLocalT3Pref, patchT3Pref, refreshT3Prefs, useT3Prefs } from '../lib/t3Prefs';
import { formatQuotedSnippet, pickSideChannelForQuote } from '../lib/t3SideChannel';
import { openGroupInSideChannel, openT3InSideChannel } from '../lib/t3SideChannelActions';
import { useRoomsList } from '../lib/roomsStore';
import { GroupCreateDialog } from '../components/agents/GroupCreateDialog';
import { WhatsAppGroupView } from '../components/agents/WhatsAppGroupView';
import { getRecipient } from '../lib/personalAgents';
import { UnifiedAgentsRail } from '../components/agents/UnifiedAgentsRail';
import { T3ProvidersDialog } from '../components/agents/T3ProvidersDialog';
import { T3_OPERATE_TOKEN_CMD, useT3Overview, useT3SyncStatus, useT3Thread } from '../lib/t3Timeline';
import {
  buildProjectDispatcherPrompt,
  buildT3ThreadTree,
  formatShortModel,
  type T3ThreadNode,
} from '../lib/t3ThreadTree';
import { isObserver } from '../lib/uiTelemetry';
import { useNow } from '../lib/hooks';
import type { Provider } from '../../shared/contracts';
import {
  formatT3Tokens,
  type T3DispatchMode,
  type T3InteractionMode,
  type T3ModelSelection,
  type T3OverviewView,
  type T3PlanRow,
  type T3ProjectSummary,
  type T3ProviderCatalog,
  type T3RuntimeMode,
  type T3ThreadPref,
  type T3ThreadPrefPatch,
} from '../../shared/t3-chat';

const FOLLOW_SLACK_PX = 48;
const MOBILE_DRAWER_QUERY = '(max-width: 860px)';
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

const observerSafe = () => {
  try {
    return isObserver();
  } catch {
    return false;
  }
};

function toProviderGlyph(raw: string | null | undefined): Provider {
  if (raw === 'claude' || raw === 'codex' || raw === 'gemini') return raw;
  return 'other';
}

function useIsMobileDrawer(): boolean {
  const [mobile, setMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(MOBILE_DRAWER_QUERY).matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(MOBILE_DRAWER_QUERY);
    const update = () => setMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return mobile;
}

function applyOptimisticPref(
  prev: Record<string, T3ThreadPref>,
  patch: T3ThreadPrefPatch,
): Record<string, T3ThreadPref> {
  const existing = prev[patch.threadId];
  const now = new Date().toISOString();
  let pinned = patch.pinned ?? existing?.pinned ?? false;
  let projectMode = patch.projectMode ?? existing?.projectMode ?? false;
  let pinnedAt = existing?.pinnedAt ?? null;
  if (patch.projectMode === true) {
    projectMode = true;
    pinned = true;
    pinnedAt = pinnedAt ?? now;
  } else if (patch.pinned === false) {
    pinned = false;
    projectMode = false;
    pinnedAt = null;
  } else if (patch.pinned === true) {
    pinned = true;
    pinnedAt = pinnedAt ?? now;
  } else if (!pinned) {
    pinnedAt = null;
  }
  const next: T3ThreadPref = {
    threadId: patch.threadId,
    pinned,
    pinnedAt,
    projectMode,
    customTitle: patch.customTitle !== undefined ? (patch.customTitle?.trim() || null) : (existing?.customTitle ?? null),
    archived: patch.archived ?? existing?.archived ?? false,
    parentOverride: patch.parentOverride !== undefined ? (patch.parentOverride?.trim() || null) : (existing?.parentOverride ?? null),
    updatedAt: now,
  };
  return { ...prev, [patch.threadId]: next };
}

type NewThreadModalState = {
  open: boolean;
  projectId: string | null;
  projectMode: boolean;
  parentThread: { id: string; title: string } | null;
};

export function T3StudioView({
  threadId,
  roomId = null,
  roomsMode = false,
  routeBase = 'agents',
}: {
  threadId: string | null;
  roomId?: string | null;
  roomsMode?: boolean;
  routeBase?: 'agents' | 't3';
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const now = useNow();
  const isMobile = useIsMobileDrawer();
  const observer = observerSafe();
  const { read, reconnecting, refresh, reconnect } = useT3Overview();
  const { syncStatus, refreshSyncStatus } = useT3SyncStatus();
  const overview = read.status === 'ready' ? read.view : null;
  const connected = overview?.engine.state === 'connected';
  const canOperate = Boolean(connected && overview?.canOperate && !observer);

  const prefs = useT3Prefs();
  const { rooms, refresh: refreshRooms } = useRoomsList();
  const [groupModal, setGroupModal] = useState<{ open: boolean; initialThreadId: string | null; seq: number }>({
    open: false,
    initialThreadId: null,
    seq: 0,
  });
  const [query, setQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('all');
  const [providerFilter, setProviderFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'waiting'>('all');
  const [nested, setNested] = useState(true);
  const [pinnedThreadId, setPinnedThreadId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [resolvedApprovals, setResolvedApprovals] = useState<ReadonlySet<string>>(() => new Set());
  const [newModal, setNewModal] = useState<NewThreadModalState>({
    open: false,
    projectId: null,
    projectMode: false,
    parentThread: null,
  });
  const [renameTarget, setRenameTarget] = useState<T3ThreadNode | null>(null);
  const [providersOpen, setProvidersOpen] = useState(() => new URLSearchParams(location.search).get('connectProviders') === '1');
  const [copiedCmd, setCopiedCmd] = useState(false);

  const railRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const pendingFocusRestore = useRef(false);

  const loadPrefs = useCallback(() => {
    void refreshT3Prefs();
  }, []);

  const handlePatchPref = useCallback(async (patch: T3ThreadPrefPatch) => {
    if (observer) return;
    await patchT3Pref(patch);
  }, [observer]);

  const markApprovalResolved = useCallback((tid: string, requestId: string) => {
    setResolvedApprovals(prev => new Set(prev).add(`${tid}::${requestId}`));
  }, []);

  const availableProviders = useMemo(() => {
    const set = new Set<string>();
    for (const p of overview?.providers ?? []) if (p.enabled) set.add(p.provider);
    for (const item of overview?.threads ?? []) if (item.provider && !item.archived) set.add(item.provider);
    return ['claude', 'codex', 'gemini', ...[...set].filter(p => p !== 'claude' && p !== 'codex' && p !== 'gemini')].filter(p => set.has(p));
  }, [overview?.providers, overview?.threads]);

  const tree = useMemo(
    () =>
      buildT3ThreadTree(
        overview?.threads ?? [],
        prefs,
        {
          query,
          projectFilter,
          providerFilter,
          statusFilter,
          nested,
          unassignedLabel: c.unassignedProject,
        },
        overview?.projects ?? [],
      ),
    [overview?.threads, overview?.projects, prefs, query, projectFilter, providerFilter, statusFilter, nested, c.unassignedProject],
  );

  const activeProjectFilterName = useMemo(() => {
    if (projectFilter === 'all') return null;
    return overview?.projects.find(p => p.id === projectFilter)?.title ?? projectFilter;
  }, [projectFilter, overview?.projects]);

  const firstVisibleId = useMemo(() => {
    return (
      tree.pinnedProjects[0]?.thread.id ??
      tree.pinnedThreads[0]?.thread.id ??
      tree.projectGroups[0]?.nodes[0]?.thread.id ??
      null
    );
  }, [tree]);

  // Pin the initial thread once connected so background 15 s polling never switches the open thread.
  useEffect(() => {
    if (threadId) {
      setPinnedThreadId(threadId);
      return;
    }
    if (!connected) return;
    if (pinnedThreadId && tree.nodeById.has(pinnedThreadId)) return;
    const fallback = firstVisibleId ?? [...tree.nodeById.keys()][0] ?? null;
    if (fallback) setPinnedThreadId(fallback);
  }, [threadId, connected, tree.nodeById, pinnedThreadId, firstVisibleId]);

  const fullTree = useMemo(
    () =>
      buildT3ThreadTree(
        overview?.threads ?? [],
        prefs,
        {
          query: '',
          projectFilter: 'all',
          providerFilter: 'all',
          statusFilter: 'all',
          nested: true,
          unassignedLabel: c.unassignedProject,
        },
        overview?.projects ?? [],
      ),
    [overview?.threads, overview?.projects, prefs, c.unassignedProject],
  );

  const activeRoomId = roomId ?? (roomsMode ? (rooms.find(r => r.status === 'open')?.id ?? rooms[0]?.id ?? null) : null);
  const activeId = activeRoomId || roomsMode ? null : (threadId ?? pinnedThreadId);
  const activeNode = activeId ? (fullTree.nodeById.get(activeId) ?? null) : null;
  const activeParentNode = activeNode?.effectiveParentId
    ? (fullTree.nodeById.get(activeNode.effectiveParentId) ?? null)
    : null;
  const activeProjectId = activeNode?.thread.projectId ?? null;
  const handleCloseMobileDrawer = useCallback(() => setDrawerOpen(false), []);

  // Close mobile drawer if viewport expands back to desktop.
  useEffect(() => {
    if (!isMobile && drawerOpen) setDrawerOpen(false);
  }, [isMobile, drawerOpen]);

  // Keep closed mobile drawer strictly inert so offscreen controls are never tabbable.
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const hidden = isMobile && !drawerOpen;
    if (hidden) rail.setAttribute('inert', '');
    else rail.removeAttribute('inert');
  }, [isMobile, drawerOpen]);

  // Focus management, Escape close, and Tab containment when mobile drawer is open.
  useEffect(() => {
    if (!isMobile || !drawerOpen) return;
    const rail = railRef.current;
    if (!rail) return;
    const focusables = () => [...rail.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(el => el.offsetParent !== null);
    focusables()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setDrawerOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      pendingFocusRestore.current = true;
    };
  }, [isMobile, drawerOpen]);

  // Restore focus after the drawer closes AND after any newly selected StudioThreadStage has mounted.
  useEffect(() => {
    if (!isMobile || drawerOpen || !pendingFocusRestore.current) return;
    pendingFocusRestore.current = false;
    const focusToggle = () => {
      const target = triggerRef.current?.isConnected
        ? triggerRef.current
        : document.querySelector<HTMLElement>('[data-t3-mobile-toggle]');
      target?.focus();
    };
    focusToggle();
    const raf = requestAnimationFrame(() => {
      if (document.activeElement === document.body) focusToggle();
    });
    return () => cancelAnimationFrame(raf);
  }, [isMobile, drawerOpen, activeId]);

  const openDrawer = useCallback((trigger?: HTMLElement | null) => {
    triggerRef.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setDrawerOpen(true);
  }, []);

  const selectThread = useCallback(
    (id: string) => {
      if (id !== activeId) triggerRef.current = null;
      if (isMobile && drawerOpen) pendingFocusRestore.current = true;
      setPinnedThreadId(id);
      setDrawerOpen(false);
      navigate(routeBase === 'agents' ? paths.agents(id) : paths.t3Studio(id));
    },
    [activeId, isMobile, drawerOpen, routeBase],
  );

  const selectRoom = useCallback(
    (id: string) => {
      if (isMobile && drawerOpen) pendingFocusRestore.current = true;
      setDrawerOpen(false);
      navigate(paths.rooms(id));
    },
    [isMobile, drawerOpen],
  );

  const openNewGroupModal = useCallback((initialThreadId: string | null = null) => {
    setDrawerOpen(false);
    setGroupModal(prev => ({ open: true, initialThreadId, seq: prev.seq + 1 }));
  }, []);

  const openNewThreadModal = useCallback(
    (opts?: { projectId?: string | null; projectMode?: boolean; parentThreadId?: string | null }) => {
      setDrawerOpen(false);
      const parentId = opts?.parentThreadId ?? null;
      const parentNode = parentId ? tree.nodeById.get(parentId) : null;
      setNewModal({
        open: true,
        projectId:
          opts?.projectId ??
          parentNode?.thread.projectId ??
          (projectFilter !== 'all' ? projectFilter : null) ??
          activeNode?.thread.projectId ??
          overview?.projects[0]?.id ??
          null,
        projectMode: Boolean(opts?.projectMode && !parentId),
        parentThread: parentNode ? { id: parentNode.thread.id, title: parentNode.effectiveTitle } : null,
      });
    },
    [tree.nodeById, projectFilter, activeNode?.thread.projectId, overview?.projects],
  );

  const handleStopThread = useCallback(
    async (tid: string) => {
      await api.t3StopThread(tid);
      refresh(true);
    },
    [refresh],
  );

  const handleRefreshAll = useCallback(() => {
    refresh(true);
    refreshSyncStatus(true);
    loadPrefs();
    void refreshRooms();
  }, [refresh, refreshSyncStatus, loadPrefs, refreshRooms]);

  const copyCommand = () => {
    void navigator.clipboard?.writeText(T3_OPERATE_TOKEN_CMD).then(
      () => {
        setCopiedCmd(true);
        setTimeout(() => setCopiedCmd(false), 1800);
      },
      () => undefined,
    );
  };

  const handleDispatchFromActive = useCallback(() => {
    if (!activeId) return;
    openNewThreadModal({
      projectId: activeProjectId,
      parentThreadId: activeId,
      projectMode: false,
    });
  }, [activeId, activeProjectId, openNewThreadModal]);

  const railContent = (
    <aside
      ref={railRef}
      className={`t3studio__rail${drawerOpen ? ' is-open' : ''}`}
      aria-label={c.threadsToggle}
      aria-hidden={isMobile && !drawerOpen ? true : undefined}
      role={isMobile && drawerOpen ? 'dialog' : undefined}
      aria-modal={isMobile && drawerOpen ? true : undefined}
    >
      <UnifiedAgentsRail
        connected={connected}
        loading={read.status === 'loading'}
        canOperate={canOperate}
        observer={observer}
        hasProjects={Boolean(overview?.projects.length)}
        tree={tree}
        totalRawThreads={overview?.threads.length ?? 0}
        activeId={activeId}
        now={now}
        routeBase={routeBase}
        query={query}
        onQueryChange={setQuery}
        projectFilter={projectFilter}
        activeProjectFilterName={activeProjectFilterName}
        onProjectFilterChange={setProjectFilter}
        providerFilter={providerFilter}
        onProviderFilterChange={setProviderFilter}
        availableProviders={availableProviders}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        nested={nested}
        onNestedChange={setNested}
        onSelectThread={selectThread}
        onRefresh={handleRefreshAll}
        onOpenNewThread={openNewThreadModal}
        onPatchPref={handlePatchPref}
        onStopThread={handleStopThread}
        onRenameThread={setRenameTarget}
        onOpenSideChannel={openT3InSideChannel}
        rooms={rooms}
        activeRoomId={activeRoomId}
        onSelectRoom={selectRoom}
        onOpenNewGroup={openNewGroupModal}
        onOpenGroupSideChannel={openGroupInSideChannel}
        onCloseMobileDrawer={isMobile ? handleCloseMobileDrawer : undefined}
        onOpenProviders={() => setProvidersOpen(true)}
        syncStatus={syncStatus}
      />
    </aside>
  );

  const mainStage = (
    <div className="t3studio__main">
      {activeRoomId ? (
        <WhatsAppGroupView
          key={activeRoomId}
          roomId={activeRoomId}
          overview={overview}
          prefs={prefs}
          onOpenDrawer={openDrawer}
          onSelectThread={selectThread}
        />
      ) : roomsMode ? (
        <div className="t3studio__center">
          <div className="t3studio__empty-stage">
            <button
              type="button"
              className="btn btn--secondary btn--sm t3studio__mobile-toggle"
              onClick={event => openDrawer(event.currentTarget)}
              data-t3-mobile-toggle
            >
              <Menu size={14} aria-hidden="true" />
              {c.threadsToggle}
            </button>
            <p className="t3view__state-title">Groupes d’agents</p>
            <p className="t3view__state-text">
              Réunis plusieurs agents (Claude, Codex, Gemini) dans une même discussion avec une charte Altitude · Depth · Range.
            </p>
            {!observer ? (
              <div className="t3studio__offline-actions">
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  onClick={() => openNewGroupModal(null)}
                >
                  <Plus size={14} aria-hidden="true" />
                  Nouveau groupe
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : read.status === 'loading' ? (
        <div className="t3studio__center">
          <p className="t3view__wait" role="status">
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            {c.loadingStudio}
          </p>
        </div>
      ) : read.status === 'failed' ? (
        <div className="t3studio__center">
          <div className="t3view__state is-failed" role="alert">
            <p className="t3view__state-title">
              <TriangleAlert size={16} aria-hidden="true" />
              {c.readFailed}
            </p>
            {read.error instanceof ApiFailure ? (
              <p className="t3view__state-text">{failureText(read.error, t)}</p>
            ) : null}
            <button type="button" className="btn btn--secondary btn--sm" onClick={handleRefreshAll}>
              <RefreshCw size={13} aria-hidden="true" />
              {c.retry}
            </button>
          </div>
        </div>
      ) : overview && overview.engine.state === 'not-connected' ? (
        <div className="t3studio__center">
          <div className="t3studio__offline" role="status" data-t3-studio-offline={overview.engine.reason}>
            <p className="t3view__state-title">
              <PlugZap size={17} aria-hidden="true" />
              {c.notConnected}
            </p>
            <p className="t3view__state-text">{c.reason[overview.engine.reason]}</p>
            <p className="t3view__state-text">{c.connectHint}</p>
            <pre className="t3studio__cmd">{T3_OPERATE_TOKEN_CMD}</pre>
            <div className="t3studio__offline-actions">
              <button type="button" className="btn btn--secondary btn--sm" onClick={copyCommand}>
                {copiedCmd ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                {copiedCmd ? c.copied : c.copyCommand}
              </button>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={reconnecting || observer}
                onClick={() => void reconnect()}
                data-t3-reconnect
              >
                <RefreshCw size={13} className={reconnecting ? 'spin' : undefined} aria-hidden="true" />
                {reconnecting ? c.reconnecting : c.reconnect}
              </button>
            </div>
          </div>
        </div>
      ) : activeId && overview ? (
        <StudioThreadStage
          key={activeId}
          threadId={activeId}
          node={activeNode}
          parentNode={activeParentNode}
          overview={overview}
          prefs={prefs}
          canOperate={canOperate}
          observer={observer}
          reconnecting={reconnecting}
          resolvedApprovals={resolvedApprovals}
          onApprovalResolved={markApprovalResolved}
          onOpenDrawer={openDrawer}
          onRefreshOverview={handleRefreshAll}
          onReconnect={reconnect}
          onSelectThread={selectThread}
          onPatchPref={handlePatchPref}
          onDispatchSubagent={handleDispatchFromActive}
        />
      ) : (
        <div className="t3studio__center">
          <div className="t3studio__empty-stage">
            <button
              type="button"
              className="btn btn--secondary btn--sm t3studio__mobile-toggle"
              onClick={event => openDrawer(event.currentTarget)}
              data-t3-mobile-toggle
            >
              <Menu size={14} aria-hidden="true" />
              {c.threadsToggle}
            </button>
            <p className="t3view__state-title">{c.agentsTitle}</p>
            <p className="t3view__state-text">{c.pickThread}</p>
            {canOperate && (overview?.projects.length ?? 0) > 0 ? (
              <div className="t3studio__offline-actions">
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  onClick={() => openNewThreadModal({ projectMode: false })}
                >
                  <Plus size={14} aria-hidden="true" />
                  {c.newThread}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => openNewThreadModal({ projectMode: true })}
                >
                  <Compass size={14} aria-hidden="true" />
                  {c.newProjectTooltip}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => setProvidersOpen(true)}
                  data-t3-empty-providers-btn
                >
                  <PlugZap size={14} aria-hidden="true" />
                  {c.providersButton}
                </button>
              </div>
            ) : connected && !observer ? (
              <div className="t3studio__offline-actions">
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => setProvidersOpen(true)}
                  data-t3-empty-providers-btn
                >
                  <PlugZap size={14} aria-hidden="true" />
                  {c.providersButton}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <section className="view t3studio-shell" data-t3-studio={read.status} data-engine={overview?.engine.state}>
      <ColumnLayout column="agents" className="t3studio" side={railContent} enabled={!isMobile}>
        {mainStage}
      </ColumnLayout>

      {isMobile && drawerOpen ? (
        <button
          type="button"
          className="t3studio__scrim"
          aria-label={c.cancel}
          tabIndex={-1}
          onClick={() => setDrawerOpen(false)}
        />
      ) : null}

      <NewThreadDialog
        open={newModal.open}
        onClose={() => setNewModal(prev => ({ ...prev, open: false }))}
        projects={overview?.projects ?? []}
        providers={overview?.providers ?? []}
        defaultProjectId={newModal.projectId ?? overview?.projects[0]?.id ?? ''}
        defaultProjectMode={newModal.projectMode}
        parentThread={newModal.parentThread}
        onCreated={(createdId, meta) => {
          setNewModal(prev => ({ ...prev, open: false }));
          if (meta.projectMode || meta.parentThreadId) {
            applyLocalT3Pref({
              threadId: createdId,
              ...(meta.projectMode ? { pinned: true, projectMode: true } : {}),
              ...(meta.parentThreadId ? { parentOverride: meta.parentThreadId } : {}),
            });
          }
          selectThread(createdId);
          refresh(true);
          loadPrefs();
        }}
      />

      <GroupCreateDialog
        key={groupModal.seq}
        open={groupModal.open}
        threads={overview?.threads ?? []}
        prefs={prefs}
        initialThreadId={groupModal.initialThreadId}
        onClose={() => setGroupModal(prev => ({ ...prev, open: false }))}
        onCreated={created => {
          setGroupModal(prev => ({ ...prev, open: false }));
          selectRoom(created.id);
        }}
      />

      <RenameThreadDialog
        node={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSave={async (tid, customTitle) => {
          await handlePatchPref({ threadId: tid, customTitle });
          setRenameTarget(null);
        }}
      />

      <T3ProvidersDialog
        open={providersOpen}
        onClose={() => setProvidersOpen(false)}
        providers={overview?.providers ?? []}
        canManageProviders={Boolean(overview?.canManageProviders)}
        t3BaseUrl={overview?.t3BaseUrl}
        observer={observer}
        onRefreshOverview={() => refresh(true)}
      />
    </section>
  );
}

const StudioThreadStage = memo(function StudioThreadStage({
  threadId,
  node,
  parentNode,
  overview,
  prefs,
  canOperate,
  observer,
  reconnecting,
  resolvedApprovals,
  onApprovalResolved,
  onOpenDrawer,
  onRefreshOverview,
  onReconnect,
  onSelectThread,
  onPatchPref,
  onDispatchSubagent,
}: {
  threadId: string;
  node: T3ThreadNode | null;
  parentNode: T3ThreadNode | null;
  overview: T3OverviewView;
  prefs: Record<string, T3ThreadPref>;
  canOperate: boolean;
  observer: boolean;
  reconnecting: boolean;
  resolvedApprovals: ReadonlySet<string>;
  onApprovalResolved: (threadId: string, requestId: string) => void;
  onOpenDrawer: (trigger?: HTMLElement | null) => void;
  onRefreshOverview: () => void;
  onReconnect: () => Promise<void>;
  onSelectThread: (id: string) => void;
  onPatchPref: (patch: T3ThreadPrefPatch) => Promise<void>;
  onDispatchSubagent: () => void;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const { read, retry } = useT3Thread(threadId);
  const view = read.status === 'ready' ? read.view : null;
  const timeline = view?.timeline ?? null;
  const summary = node?.thread ?? null;
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const [busyApprovals, setBusyApprovals] = useState<ReadonlySet<string>>(() => new Set());
  const threadResolvedApprovals = useMemo(() => {
    const out = new Set<string>();
    const prefix = `${threadId}::`;
    for (const entry of resolvedApprovals) {
      if (entry.startsWith(prefix)) out.add(entry.slice(prefix.length));
    }
    return out;
  }, [resolvedApprovals, threadId]);
  const [stopping, setStopping] = useState(false);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [timeline]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK_PX;
    following.current = atBottom;
    setShowJump(!atBottom);
  };

  const jumpToBottom = () => {
    const el = scroller.current;
    if (!el) return;
    following.current = true;
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const handleSend = useCallback(
    async (
      text: string,
      options: {
        modelSelection?: T3ModelSelection;
        dispatchMode: T3DispatchMode;
        targetRunId?: string;
        runtimeMode?: T3RuntimeMode;
        interactionMode?: T3InteractionMode;
      },
    ) => {
      await api.t3SendMessage(threadId, {
        text,
        modelSelection: options.modelSelection,
        dispatchMode: options.dispatchMode,
        ...(options.targetRunId ? { targetRunId: options.targetRunId } : {}),
        ...(options.runtimeMode ? { runtimeMode: options.runtimeMode } : {}),
        ...(options.interactionMode ? { interactionMode: options.interactionMode } : {}),
      });
      following.current = true;
      setShowJump(false);
      onRefreshOverview();
    },
    [threadId, onRefreshOverview],
  );

  const handleStop = useCallback(async () => {
    setStopping(true);
    try {
      await api.t3StopThread(threadId);
      onRefreshOverview();
    } finally {
      setStopping(false);
    }
  }, [threadId, onRefreshOverview]);

  const handleApproval = useCallback(
    async (requestId: string, decision: 'accept' | 'decline', feedback?: string) => {
      setBusyApprovals(prev => new Set(prev).add(requestId));
      try {
        await api.t3RespondApproval(threadId, requestId, { decision, ...(feedback ? { feedback } : {}) });
        onApprovalResolved(threadId, requestId);
        onRefreshOverview();
      } finally {
        setBusyApprovals(prev => {
          const next = new Set(prev);
          next.delete(requestId);
          return next;
        });
      }
    },
    [threadId, onApprovalResolved, onRefreshOverview],
  );

  const handleApprovePlan = useCallback(
    async (plan: T3PlanRow) => {
      const prompt = plan.title
        ? `Approved. Proceed to implement the proposed plan: ${plan.title}.`
        : 'Approved. Proceed to implement the proposed plan.';
      await api.t3SendMessage(threadId, {
        text: prompt,
        dispatchMode: 'start_immediately',
        interactionMode: 'default',
      });
      following.current = true;
      onRefreshOverview();
    },
    [threadId, onRefreshOverview],
  );

  const handleRevisePlan = useCallback(
    (plan: T3PlanRow) => {
      appendT3Draft(threadId, formatQuotedSnippet(plan.title || plan.text.slice(0, 240), c.proposedPlan));
      focusT3Composer(threadId);
    },
    [threadId, c.proposedPlan],
  );

  const down = view && view.engine.state === 'not-connected' ? view.engine : null;
  const heading = node?.effectiveTitle ?? timeline?.title ?? summary?.title ?? c.untitled;
  const projectName = timeline?.projectName ?? summary?.projectName ?? null;
  const working = Boolean(timeline?.working ?? summary?.working);
  const activeRunId = timeline?.activeRunId ?? summary?.activeRunId ?? null;
  const waitingForApproval = Boolean(timeline?.waitingForApproval ?? summary?.waitingForApproval);
  const status = waitingForApproval ? c.waitingApproval : working ? c.working : null;
  const isPinned = Boolean(node?.isPinned);
  const isProjectMode = Boolean(node?.isProjectMode);
  const directChildren = node?.children ?? [];

  return (
    <div className="t3studio__stage" data-t3-stage={threadId}>
      <header className="t3studio__stage-head">
        <div className="t3studio__stage-row">
          <button
            type="button"
            className="t3studio__icon-btn t3studio__mobile-toggle"
            aria-label={c.threadsToggle}
            onClick={event => onOpenDrawer(event.currentTarget)}
            data-t3-mobile-toggle
          >
            <Menu size={16} aria-hidden="true" />
          </button>
          <div className="t3studio__stage-titles">
            <h2 className="t3studio__stage-title" title={c.threadTooltip(threadId)} data-t3-stage-title>
              {heading}
            </h2>
            <p className="t3studio__stage-sub">
              {parentNode ? (
                <button
                  type="button"
                  className="t3studio__chip t3studio__chip--link"
                  onClick={() => onSelectThread(parentNode.thread.id)}
                  data-parent-breadcrumb
                >
                  <ArrowUpLeft size={12} aria-hidden="true" />
                  <span>{c.parentBreadcrumb(parentNode.effectiveTitle)}</span>
                </button>
              ) : null}
              {projectName ? <span className="t3studio__chip">{projectName}</span> : null}
              {summary?.provider ? (
                <span className="t3studio__chip">
                  <ProviderGlyph provider={toProviderGlyph(summary.provider)} size={12} />
                  <span>{formatShortModel(summary.model, summary.provider)}</span>
                </span>
              ) : null}
              {timeline?.usage?.totalTokens ? (
                <span className="t3studio__chip" data-t3-stage-tokens>
                  {c.tokensShort(formatT3Tokens(timeline.usage.totalTokens))}
                </span>
              ) : null}
              {status ? (
                <span className={`t3studio__live-chip${waitingForApproval ? ' is-waiting' : ''}`} role="status">
                  {waitingForApproval ? <ShieldAlert size={12} aria-hidden="true" /> : <i aria-hidden="true" />}
                  {status}
                </span>
              ) : null}
            </p>
          </div>
          <div className="t3studio__stage-actions">
            <button
              type="button"
              className={`t3studio__icon-btn${isPinned ? ' is-active' : ''}`}
              title={isPinned ? c.unpin : c.pin}
              aria-label={isPinned ? c.unpin : c.pin}
              aria-pressed={isPinned}
              disabled={observer}
              onClick={() => void onPatchPref({ threadId, pinned: !isPinned })}
              data-stage-pin-btn
            >
              <Pin size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`t3studio__icon-btn${isProjectMode ? ' is-active' : ''}`}
              title={isProjectMode ? c.projectModeDisable : c.projectModeToggle}
              aria-label={isProjectMode ? c.projectModeDisable : c.projectModeToggle}
              aria-pressed={isProjectMode}
              disabled={observer}
              onClick={() =>
                void onPatchPref(
                  isProjectMode ? { threadId, projectMode: false } : { threadId, projectMode: true, pinned: true },
                )
              }
              data-stage-project-mode-btn
            >
              <Compass size={14} aria-hidden="true" />
            </button>
            {canOperate && isProjectMode ? (
              <button
                type="button"
                className="btn btn--ghost btn--sm uagents-stage-subbtn"
                title={c.dispatchSubagent}
                onClick={onDispatchSubagent}
                data-stage-subagent-btn
              >
                <GitBranch size={13} aria-hidden="true" />
                <span>{c.addSubagent}</span>
              </button>
            ) : null}
            {canOperate && working ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={stopping}
                onClick={() => void handleStop()}
              >
                <Square size={12} aria-hidden="true" />
                {stopping ? c.stopping : c.stop}
              </button>
            ) : null}
            <button
              type="button"
              className="t3studio__icon-btn"
              title={c.openSideChannel}
              aria-label={c.openSideChannel}
              data-stage-side-channel-btn
              onClick={() => openT3InSideChannel(threadId)}
            >
              <PanelRight size={14} aria-hidden="true" />
            </button>
            <Link
              className="t3studio__icon-btn"
              to={paths.t3Thread(threadId)}
              title={c.standaloneLink}
              aria-label={c.standaloneLink}
            >
              <ExternalLink size={14} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      {isProjectMode ? (
        <div className="uagents-dispatcher-bar" data-project-dispatcher-bar>
          <div className="uagents-dispatcher-bar__lead">
            <Compass size={14} aria-hidden="true" />
            <span className="uagents-dispatcher-bar__label">{c.projectModeOn}</span>
            <span className="uagents-dispatcher-bar__count">
              {directChildren.length > 0 ? c.subagentsCount(directChildren.length) : c.noSubagentsYet}
            </span>
          </div>

          {directChildren.length > 0 ? (
            <div className="uagents-dispatcher-bar__pills">
              {directChildren.map(child => (
                <button
                  key={child.thread.id}
                  type="button"
                  className="uagents-dispatcher-pill"
                  onClick={() => onSelectThread(child.thread.id)}
                >
                  <ProviderGlyph provider={toProviderGlyph(child.thread.provider)} size={12} />
                  <span>{child.effectiveTitle}</span>
                  {child.thread.waitingForApproval ? (
                    <span className="uagents-dot is-waiting" aria-hidden="true" />
                  ) : child.thread.working ? (
                    <span className="uagents-dot is-working" aria-hidden="true" />
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}

          {canOperate ? (
            <button
              type="button"
              className="btn btn--secondary btn--sm uagents-dispatcher-bar__cta"
              onClick={onDispatchSubagent}
              data-dispatch-subagent-btn
            >
              <Plus size={13} aria-hidden="true" />
              <span>{c.dispatchSubagentBtn}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="t3studio__scroll-wrap">
        <div className="t3studio__scroll" ref={scroller} onScroll={onScroll} data-t3-scroll>
          <div className="t3view__col">
            {read.status === 'loading' ? (
              <p className="t3view__wait" role="status">
                <LoaderCircle size={14} className="spin" aria-hidden="true" />
                {c.loading}
              </p>
            ) : null}
            {read.status === 'failed' ? (
              <div className="t3view__state is-failed" role="alert">
                <p className="t3view__state-title">
                  <TriangleAlert size={16} aria-hidden="true" />
                  {c.readFailed}
                </p>
                {read.error instanceof ApiFailure ? (
                  <p className="t3view__state-text">{failureText(read.error, t)}</p>
                ) : null}
                <button type="button" className="btn btn--secondary btn--sm" onClick={retry}>
                  <RefreshCw size={13} aria-hidden="true" />
                  {c.retry}
                </button>
              </div>
            ) : null}
            {down && timeline ? (
              <p className="t3view__stale" role="status" data-t3-stale>
                <PlugZap size={14} aria-hidden="true" />
                {c.lastKnown} {c.reason[down.reason]}
              </p>
            ) : null}
            {timeline ? (
              <T3Timeline
                timeline={timeline}
                provider={summary?.provider}
                model={summary?.model}
                canOperate={canOperate}
                onRespondApproval={handleApproval}
                onSelectThread={onSelectThread}
                onApprovePlan={canOperate ? handleApprovePlan : undefined}
                onRevisePlan={canOperate ? handleRevisePlan : undefined}
                busyApprovals={busyApprovals}
                resolvedApprovals={threadResolvedApprovals}
                onQuoteSelection={
                  canOperate
                    ? snippet => {
                        appendT3Draft(threadId, formatQuotedSnippet(snippet));
                        focusT3Composer(threadId);
                      }
                    : undefined
                }
                onAskSideChannel={
                  canOperate
                    ? snippet => {
                        const targetId = pickSideChannelForQuote({
                          sourceThreadId: threadId,
                          activeRecipient: getRecipient(),
                          threads: overview.threads,
                          prefs,
                        });
                        openT3InSideChannel(targetId);
                        appendT3Draft(targetId, formatQuotedSnippet(snippet, heading));
                        focusT3Composer(targetId);
                      }
                    : undefined
                }
              />
            ) : null}
          </div>
        </div>

        {showJump ? (
          <button type="button" className="t3studio__jump" onClick={jumpToBottom} data-t3-jump>
            <ArrowDown size={13} aria-hidden="true" />
            {c.jumpToLatest}
          </button>
        ) : null}
      </div>

      <div className="t3studio__composer-wrap">
        <div className="t3view__col">
          <T3ChatComposer
            threadId={threadId}
            canOperate={canOperate}
            working={working}
            activeRunId={activeRunId}
            providers={overview.providers}
            currentProvider={summary?.provider ?? timeline?.provider}
            currentModel={summary?.model ?? timeline?.model}
            currentModelOptions={summary?.modelOptions}
            currentRuntimeMode={summary?.runtimeMode ?? timeline?.runtimeMode ?? null}
            currentInteractionMode={summary?.interactionMode ?? timeline?.interactionMode ?? null}
            reconnecting={reconnecting}
            onSend={handleSend}
            onStop={handleStop}
            onReconnect={onReconnect}
          />
        </div>
      </div>
    </div>
  );
});

function NewThreadDialog({
  open,
  onClose,
  projects,
  providers,
  defaultProjectId,
  defaultProjectMode,
  parentThread,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  projects: readonly T3ProjectSummary[];
  providers: readonly T3ProviderCatalog[];
  defaultProjectId: string;
  defaultProjectMode: boolean;
  parentThread: { id: string; title: string } | null;
  onCreated: (threadId: string, meta: { projectMode: boolean; parentThreadId?: string }) => void;
}) {
  const { t, locale } = useI18n();
  const c = t.t3chat;
  const fr = locale === 'fr';
  const enabledProviders = useMemo(() => providers.filter(item => item.enabled && item.models.length > 0), [providers]);
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [modelKey, setModelKey] = useState('');
  const [runtimeMode, setRuntimeMode] = useState<T3RuntimeMode>('full-access');
  const [projectMode, setProjectMode] = useState(defaultProjectMode);
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasOpen = useRef(false);
  const modelTouched = useRef(false);

  const defaultModelKeyFor = useCallback(
    (pid: string) => {
      const proj = projects.find(item => item.id === pid);
      const projDef = proj?.defaultModelSelection;
      const matchedProv = projDef
        ? enabledProviders.find(
            p =>
              (projDef.instanceId ? p.id === projDef.instanceId : p.provider === projDef.provider) &&
              p.models.some(m => m.slug === projDef.model),
          )
        : undefined;
      if (matchedProv && projDef) return `${matchedProv.id}::${projDef.model}`;
      if (enabledProviders[0]?.models[0]) return `${enabledProviders[0].id}::${enabledProviders[0].models[0].slug}`;
      return '';
    },
    [projects, enabledProviders],
  );

  // Initialize fields ONLY on closed -> open so background overview refreshes preserve the user's picks.
  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (opening) {
      modelTouched.current = false;
      const nextProjectId = defaultProjectId || projects[0]?.id || '';
      setProjectId(nextProjectId);
      setModelKey(defaultModelKeyFor(nextProjectId));
      setProjectMode(Boolean(defaultProjectMode && !parentThread));
      setError(null);
      return;
    }
    if (!open) return;
    if (projectId && projects.length > 0 && !projects.some(project => project.id === projectId)) {
      setProjectId(projects[0]!.id);
    }
    if (!modelKey && enabledProviders[0]?.models[0]) {
      setModelKey(`${enabledProviders[0].id}::${enabledProviders[0].models[0].slug}`);
    }
  }, [open, defaultProjectId, defaultProjectMode, parentThread, projects, enabledProviders, projectId, modelKey, defaultModelKeyFor]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!projectId || !prompt.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    let modelSelection: T3ModelSelection | undefined;
    if (modelKey) {
      const sep = modelKey.indexOf('::');
      if (sep > 0) {
        const instanceId = modelKey.slice(0, sep);
        const model = modelKey.slice(sep + 2);
        const prov = enabledProviders.find(item => item.id === instanceId);
        if (prov && model) modelSelection = { provider: prov.provider, instanceId: prov.id, model };
      }
    }
    const isDispatcher = Boolean(projectMode && !parentThread);
    const finalPrompt = isDispatcher ? buildProjectDispatcherPrompt(prompt.trim(), fr) : prompt.trim();
    try {
      const result = await api.t3CreateThread({
        projectId,
        prompt: finalPrompt,
        title: title.trim() || undefined,
        modelSelection,
        runtimeMode,
        ...(parentThread ? { parentThreadId: parentThread.id } : {}),
        ...(isDispatcher ? { projectMode: true } : {}),
      });
      setTitle('');
      setPrompt('');
      onCreated(result.threadId, {
        projectMode: isDispatcher,
        ...(parentThread ? { parentThreadId: parentThread.id } : {}),
      });
    } catch {
      setError(c.createFailed);
    } finally {
      setSubmitting(false);
    }
  };

  const dialogTitle = parentThread
    ? c.dispatchSubagentBtn
    : projectMode
      ? c.newProjectTooltip
      : c.newThreadTitle;

  return (
    <Dialog open={open} onClose={onClose} title={dialogTitle} size="md">
      {projects.length === 0 ? (
        <p className="t3view__state-text">{c.noProjects}</p>
      ) : (
        <form className="t3studio__form" onSubmit={event => void submit(event)} data-t3-new-form>
          {parentThread ? (
            <div className="uagents-dialog-banner" data-subagent-banner>
              <GitBranch size={14} aria-hidden="true" />
              <span>{c.subagentOfBanner(parentThread.title)}</span>
            </div>
          ) : (
            <div className="uagents-mode-switch" role="radiogroup" aria-label={c.projectModeToggle}>
              <button
                type="button"
                role="radio"
                aria-checked={!projectMode}
                className={`uagents-mode-switch__btn${!projectMode ? ' is-active' : ''}`}
                onClick={() => setProjectMode(false)}
              >
                {c.modeStandard}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={projectMode}
                className={`uagents-mode-switch__btn${projectMode ? ' is-active' : ''}`}
                onClick={() => setProjectMode(true)}
                data-mode-project-radio
              >
                <Compass size={13} aria-hidden="true" />
                <span>{c.modeProject}</span>
              </button>
            </div>
          )}

          {projectMode && !parentThread ? (
            <p className="uagents-dialog-note">{c.projectModeExplain}</p>
          ) : null}

          <label className="t3studio__field">
            <span>{c.projectLabel}</span>
            <select
              value={projectId}
              onChange={event => {
                const nextId = event.target.value;
                setProjectId(nextId);
                if (!modelTouched.current) setModelKey(defaultModelKeyFor(nextId));
              }}
              required
              data-t3-new-project
            >
              {projects.map(project => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>

          {enabledProviders.length > 0 ? (
            <label className="t3studio__field">
              <span>{c.model}</span>
              <select
                value={modelKey}
                onChange={event => {
                  modelTouched.current = true;
                  setModelKey(event.target.value);
                }}
                data-t3-new-model
              >
                {enabledProviders.map(provider => (
                  <optgroup key={provider.id} label={provider.label}>
                    {provider.models.map(model => (
                      <option key={`${provider.id}::${model.slug}`} value={`${provider.id}::${model.slug}`}>
                        {model.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
          ) : null}

          <div className="t3studio__field-row">
            <label className="t3studio__field">
              <span>{c.titleOptional}</span>
              <input
                type="text"
                value={title}
                placeholder={c.titlePlaceholder}
                onChange={event => setTitle(event.target.value)}
                data-t3-new-title
              />
            </label>
            <label className="t3studio__field">
              <span>{c.runtimeMode}</span>
              <select
                value={runtimeMode}
                onChange={event => setRuntimeMode(event.target.value as T3RuntimeMode)}
                data-t3-new-runtime
              >
                <option value="full-access">{c.runtimeFull}</option>
                <option value="auto">{c.runtimeAuto}</option>
                <option value="approval-required">{c.runtimeApproval}</option>
              </select>
            </label>
          </div>

          <label className="t3studio__field">
            <span>{projectMode && !parentThread ? c.projectGoalLabel : c.promptLabel}</span>
            <textarea
              rows={4}
              value={prompt}
              placeholder={projectMode && !parentThread ? c.projectGoalPlaceholder : c.promptPlaceholder}
              required
              onChange={event => setPrompt(event.target.value)}
              data-t3-new-prompt
            />
          </label>

          {error ? (
            <p className="t3comp__error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="t3studio__form-actions">
            <button type="button" className="btn btn--secondary btn--sm" onClick={onClose}>
              {c.cancel}
            </button>
            <button
              type="submit"
              className="btn btn--primary btn--sm"
              disabled={submitting || !prompt.trim()}
              data-t3-new-submit
            >
              {submitting ? (
                <LoaderCircle size={13} className="spin" aria-hidden="true" />
              ) : (
                <Plus size={14} aria-hidden="true" />
              )}
              {submitting ? c.startingThread : c.startThread}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function RenameThreadDialog({
  node,
  onClose,
  onSave,
}: {
  node: T3ThreadNode | null;
  onClose: () => void;
  onSave: (threadId: string, customTitle: string | null) => Promise<void>;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (node) setValue(node.pref?.customTitle ?? node.thread.title);
  }, [node]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!node || saving) return;
    setSaving(true);
    try {
      const trimmed = value.trim();
      await onSave(node.thread.id, trimmed && trimmed !== node.thread.title ? trimmed : null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={node !== null} onClose={onClose} title={c.renameTitle} size="sm">
      <form className="t3studio__form" onSubmit={event => void submit(event)}>
        <label className="t3studio__field">
          <span>{c.titleOptional}</span>
          <input
            type="text"
            value={value}
            placeholder={c.renamePlaceholder}
            autoFocus
            onChange={event => setValue(event.target.value)}
          />
        </label>
        <div className="t3studio__form-actions">
          <button type="button" className="btn btn--secondary btn--sm" onClick={onClose}>
            {c.cancel}
          </button>
          <button type="submit" className="btn btn--primary btn--sm" disabled={saving}>
            {c.save}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
