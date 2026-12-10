import { useUiSound } from './lib/uiSound';
import { SourceNotice } from './components/SourceNotice';
import { DisplayMenu, ShortcutSheet } from './components/DisplayMenu';
import { useHeaderHeight } from './lib/headerHeight';
import { PrivateWordsDialog } from './components/PrivateWordsSettings';
import { observeBuild } from './lib/clientReliability';
import { BuildNotice } from './components/BuildNotice';
import { observerLock, unlessObserver } from './lib/observerLock';
import { isObserver } from './lib/uiTelemetry';
import { PrivacyBootstrap, usePrivacy } from './lib/privacy';
import { privateName, privateTitle, setPrivateNameLabels } from './lib/privateName';
import { privateRow } from './lib/todayPage';
import { ASSISTANT_FLOAT, ASSISTANT_PANEL } from './lib/features';
import { systemText } from './i18n/system';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode, lazy, Suspense } from 'react';
import {
  AppWindow, ChartColumn, ChevronDown, ChevronRight, CloudOff, FlaskConical, GraduationCap, History, House, Inbox, LayoutGrid, Library, LoaderCircle, MessageSquare, MessageSquareText,
  Newspaper, Plus, RefreshCw, Search, SquareKanban, TriangleAlert, Waypoints, Workflow, CalendarDays, NotebookPen, ArrowUp, ArrowDown, Ellipsis, EyeOff, GripVertical, type LucideIcon, Eye,
  Volume2, VolumeX, Mic, FileText, Link2, Table2,
} from 'lucide-react';
import { Link, Redirect, navigate, paths, routineRedirect, useRoute, type Route } from './router';
import { UiProvider, useUi } from './state/ui';
import { WorkspaceProvider, useWorkspace } from './state/workspace';
import { MovesProvider } from './state/moves';
import { I18nProvider, failureText, useI18n, type Messages } from './i18n';
import { LOCALES } from './i18n/locale';
import { useTheme, type ThemePreference } from './lib/theme';
import { isTypingTarget, useNow, useStoredChoice } from './lib/hooks';
import { useChatKeys } from './lib/chatKeys';
import { answerRoutes, askerOf, fetchAttentionRequests, newBlockers, openQuickAnswer, owedRows, requestHeadline, useAttention, type AttentionCounts } from './lib/attention';
import { ensureCatalogue } from './lib/catalogue';
import { agentName, agentNamesRaw } from './lib/agents';
import { refreshWork } from './lib/work';
import { BrandMark } from './components/Glyphs';
import { AuthGate, AuthUserMenu } from './components/AuthGate';
import { CommandPalette } from './components/CommandPalette';
import { Dialogs } from './components/Dialogs';
import { Toasts } from './components/Toasts';
import { HeldNavigation } from './components/HeldNavigation';
import { isSmallRequest, requestStrings, SmallQuestionPopup } from './components/SmallCard';
import { QuickAnswerHost } from './components/QuickAnswer';
import { TodayView } from './views/Today';
import { CompanionDock, CompanionLauncher } from './components/Companion';
import { GlobalTalkToAgentSelection } from './components/TalkToAgent';
import { captureBrowserScreenContext, talkToAgentWithContext } from './lib/t3SideChannelActions';
const MasterBoardGuide = lazy(() => import('./components/MasterBoardGuide').then(m => ({ default: m.MasterBoardGuide })));
import { clickySpotlightStore, useClickySpotlight } from './lib/clickySpotlightStore';
import { companionStore, useCompanion } from './state/companion';
import { dockLayout, useViewportWidth } from './lib/dockLayout';
import { columnBounds, columnStore, toggleFolded, useColumnWidth, useFolded } from './lib/columns';
import { FoldButton } from './components/FoldButton';
import { ColumnResize, toggleActiveColumn } from './components/ColumnLayout';
import { useMorningWake } from './lib/briefing';
import { useWorkBriefWake } from './lib/workBrief';
import { api } from './api';
import { preloadWork } from './lib/work';
import { prefetchResource } from './lib/hooks';
import { lazyRoute, type Preloadable } from './lib/lazyRoute';
import { PersonalLoading } from './components/Personal';
import { RouteFrame, WorkspacePending } from './components/RouteFrame';
import { mainAgentName, refreshMainAgents, useMainAgents } from './lib/mainAgents';
import { isCorePage, sidebarPagesIn, sidebarPreferences, useSidebarPreferences, type SidebarPage } from './lib/sidebarPreferences';
import { useWorkspaceSidebar, type WorkspaceSectionConfig } from './lib/workspaceSidebar';
import { SidebarActions } from './components/SidebarActions';
import { SidebarFavoritesSection, SidebarWorkspaceSection } from './components/SidebarWorkspaceTree';
import { SidebarCustomizeDialog } from './components/SidebarCustomizeDialog';
import './styles/workspace-sidebar.css';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './components/ChatControls';
import { subscribeStream } from './lib/sharedStream';
import { NouveauBell } from './components/Nouveau';
import { NOUVEAU_EVENT } from '../shared/nouveau';
import { isClickySummonHotkey, summarizeConnectorHealth } from './lib/clickySummon';
import { playSound } from './lib/uiSound';

/*
 * Today, the usual first page, ships with the shell; every other page is
 * fetched the first time it is needed (`…Page`, never the bare name: `Inbox`
 * is also an icon). Order of fetching, see usePageCode: the page you opened at
 * once, a page you point at or focus in the navigation, then the rest one at
 * a time when the browser is idle, well after the board is interactive.
 */
const TicketsPage = lazyRoute(() => import('./views/Tickets').then(module => module.TicketsView));
const WorkBoardPage = lazyRoute(() => import('./views/WorkBoard').then(module => module.WorkBoardView));
/* A Work item as a full page (15/11): the same document as the peek on Work. */
const WorkItemPage = lazyRoute(() => import('./views/WorkItemPage').then(module => module.WorkItemFullPage));
const AgentsPage = lazyRoute(() => import('./views/Agents').then(module => module.AgentsView));
const InboxPage = lazyRoute(() => import('./views/Inbox').then(module => module.InboxView));
const ExchangesPage = lazyRoute(() => import('./views/Exchanges').then(module => module.ExchangesView));
const UsagePage = lazyRoute(() => import('./views/Usage').then(module => module.UsageView));
const ThreadsPage = lazyRoute(() => import('./views/Threads').then(module => module.ThreadsView));
const BriefingPage = lazyRoute(() => import('./views/Briefing').then(module => module.BriefingView));
const WorkBriefPage = lazyRoute(() => import('./views/WorkBrief').then(module => module.WorkBriefView));
/* Read-only pages of their own. */
const LearningPage = lazyRoute(() => import('./views/Learning').then(module => module.LearningView));
const WorkflowsPage = lazyRoute(() => import('./views/WorkflowPage').then(module => module.WorkflowPageView));
const WorkflowGraphPage = lazyRoute(() => import('./views/WorkflowGraph').then(module => module.WorkflowGraphView));
/* Artifacts: one shell for `/artifacts` and `/bibliotheque`, so its list stays mounted when a page opens. */
const ArtifactsPage = lazyRoute(() => import('./views/ArtifactsShell').then(module => module.ArtifactsShell));
const CalendarPage = lazyRoute(() => import('./views/Calendar').then(module => module.CalendarView));
const NotesPage = lazyRoute(() => import('./views/Notes').then(module => module.NotesView));
const MorePage = lazyRoute(() => import('./views/More').then(module => module.MoreView));
const CollectionsPage = lazyRoute(() => import('./views/Collections').then(module => module.CollectionsView));
/* A raw source in its reader (#157). */
const SourcePage = lazyRoute(() => import('./views/SourceReader').then(module => module.SourceReader));
/* Apprendre: Sources, Savoir and Progrès in one space with one tree. */
const ApprendrePage = lazyRoute(() => import('./views/Apprendre').then(module => module.ApprendreView));
/* The Coach's and the Tutor's own conversations, at addresses that outlive their native IDs. */
const RolePage = lazyRoute(() => import('./views/Role').then(module => module.RoleView));
/* #530, slice 2b: one T3 Code thread, read only, at a direct address. */
const T3StudioPage = lazyRoute(() => import('./views/T3Studio').then(module => module.T3StudioView));
const T3ThreadPage = lazyRoute(() => import('./views/T3Thread').then(module => module.T3ThreadView));

const ROUTE_CODE: Partial<Record<Route['view'], Preloadable>> = {
  workBoard: WorkBoardPage, workItem: WorkItemPage, tickets: TicketsPage, agents: AgentsPage, inbox: InboxPage, exchanges: ExchangesPage, usage: UsagePage, threads: ThreadsPage,
  briefing: BriefingPage, workBrief: WorkBriefPage, learning: LearningPage, workflows: WorkflowsPage, workflowGraph: WorkflowGraphPage, library: ArtifactsPage, artifacts: ArtifactsPage, source: SourcePage, calendar: CalendarPage, notes: NotesPage, more: MorePage, collections: CollectionsPage, apprendre: ApprendrePage,
  role: RolePage, mainAgent: AgentsPage, t3Studio: T3StudioPage, t3Thread: T3ThreadPage,
};
/** Core navigation chunks loaded in parallel right after initial paint so switching tabs never flashes RouteLoading. */
const CORE_CHUNKS: Route['view'][] = ['inbox', 'workBoard', 'tickets', 'library', 'calendar', 'apprendre', 'agents', 'workflows', 'notes'];
/** Remaining secondary pages, loaded one at a time when idle. */
const IDLE_ORDER: Route['view'][] = ['role', 'briefing', 'workBrief', 'threads', 'exchanges', 'usage', 'learning', 'artifacts', 'workflowGraph'];

/**
 * Pages that can open before the board's workspace arrives. A chat reads its
 * own history and identity at once (the agent page holds its own honest
 * loading and failure states for the list beside it). The reading pages
 * (documents, Apprendre and its old addresses, routines, calendar, news) read
 * their own data with their own loading and failure states, and use the
 * workspace only to name a chat when it is known. Every other page waits
 * behind its loader.
 */
const EARLY = new Set<Route['view']>([
  'agents', 'role', 'mainAgent', 'legacy-session', 'legacy-routine', 'missing', 't3Studio', 't3Thread',
  'library', 'artifacts', 'source', 'apprendre', 'learning', 'workflows', 'workflowGraph', 'calendar', 'notes', 'briefing', 'collections',
]);

const preloadPage = (view: Route['view']) => {
  void ROUTE_CODE[view]?.preload();
  switch (view) {
    case 'today':
      void prefetchResource('today:zones', signal => api.today(signal));
      void prefetchResource('today:left', signal => api.todayLeft(signal));
      break;
    case 'workBoard':
    case 'tickets':
    case 'workItem':
      void preloadWork();
      void prefetchResource('work-projects', signal => api.workProjects(signal));
      void prefetchResource('work-page-requests', signal => api.workBoard({}, signal));
      break;
    case 'inbox':
      void fetchAttentionRequests();
      break;
    case 'library':
    case 'artifacts':
      ensureCatalogue();
      void prefetchResource('library-deleted', signal => api.deletedLibrary(signal));
      void prefetchResource('sources-list', signal => api.sources(signal));
      void prefetchResource('artifacts-index', signal => api.artifacts(signal));
      void prefetchResource('work-projects', signal => api.workProjects(signal));
      break;
    case 'apprendre':
      void prefetchResource('apprendre:courses', signal => api.courses(signal));
      void prefetchResource('apprendre:artifacts', signal => api.artifacts(signal));
      void prefetchResource('apprendre:library-tree', signal => api.libraryTree(signal));
      void prefetchResource('apprendre:library-paths', signal => api.libraryPaths(signal));
      void prefetchResource('apprendre:pages', signal => api.pages(signal));
      break;
    case 'workflows':
    case 'workflowGraph':
      void prefetchResource('team-jobs', signal => api.workflows(signal));
      break;
    case 'notes':
      void prefetchResource('notes', signal => api.notes(signal));
      break;
    case 'collections':
      void prefetchResource('collections:list', signal => api.collections(signal));
      break;
    case 'usage':
      void prefetchResource('usage', signal => api.usage(30, signal));
      break;
    case 'learning':
      void prefetchResource('learning', signal => api.learning(signal));
      break;
    case 'agents':
      void prefetchResource('agent-rooms', signal => api.rooms(signal));
      break;
    default:
      break;
  }
};

/* The language provider sits outside every state provider: switching never remounts them. */
export function App() {
  return (
    <I18nProvider>
      <AuthGate>
        <PrivacyBootstrap>
        <UiProvider>
          <WorkspaceProvider>
            <MovesProvider>
              <Shell />
            </MovesProvider>
          </WorkspaceProvider>
        </UiProvider>
        </PrivacyBootstrap>
      </AuthGate>
    </I18nProvider>
  );
}

function Shell() {
  const route = useRoute();
  const workspace = useWorkspace();
  const { t } = useI18n();
  // The name gate (lib/privateName) reads the Board's privacy choice: the whole shell renders again when it changes.
  usePrivacy();
  setPrivateNameLabels({ conversation: t.privacy.conversation, agent: t.privacy.agent, untitled: t.privacy.label });
  const [theme, setTheme] = useTheme();
  // Explicit questions you owe; practice checks and reported decisions are shown apart, never in this count.
  const attentionState = useAttention();
  // The badge counts decisions: cards of one kind are one.
  const counts = { ...attentionState.counts, owe: owedRows(attentionState.requests).length };
  const attention = counts.owe;
  const companion = useCompanion();
  const viewport = useViewportWidth();
  const preferredSidebar = useColumnWidth('sidebar');
  const [sidebarPreview, setSidebarPreview] = useState<number | null>(null);
  const sidebarBounds = columnBounds('sidebar', sidebarPreview ?? preferredSidebar, viewport);
  // Your choice to fold the sidebar to its icons; at 860px and below it is already a bar of icons.
  const sidebarFolded = useFolded('sidebar') && viewport > 860;
  // Closed, no column is kept for it: the page takes the whole width.
  const layout = dockLayout(viewport, ASSISTANT_PANEL && companion.open, companion.panelWidth, sidebarFolded, sidebarBounds.width);
  // An Agents page has its own chat: the side chat leaves before that page paints, and comes back after.
  const onChatPage = route.view === 'agents' || route.view === 'role' || route.view === 'mainAgent';
  useLayoutEffect(() => { companionStore.syncChatPage(onChatPage); }, [onChatPage]);
  const compactNav = layout.compactNav || sidebarFolded;

  useDocumentSignals(attention, workspace.snapshot?.demo ?? false, t);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useShortcuts(() => setShortcutsOpen(open => !open));
  useHeaderHeight();
  useMorningWake();
  useBlockerNotices(workspace.snapshot !== null);
  useLiveStatus(workspace.reload);
  useWorkBriefWake();
  const ready = workspace.snapshot !== null;
  usePageCode(route.view, ready);

  const sideColumn = ASSISTANT_PANEL && layout.mode === 'dock';
  useEffect(() => {
    if (sideColumn) {
      document.documentElement.style.setProperty('--companion-col', `${layout.column}px`);
      return () => {
        document.documentElement.style.removeProperty('--companion-col');
      };
    }
    document.documentElement.style.removeProperty('--companion-col');
    return undefined;
  }, [sideColumn, layout.column]);

  const classes = [
    'app',
    workspace.snapshot?.demo && 'is-demo',
    !ready && 'is-booting',
    sideColumn && 'has-companion-col',
    compactNav && 'is-compact-nav',
    ASSISTANT_PANEL && layout.mode === 'narrow' && 'has-companion-sheet',
  ].filter(Boolean).join(' ');

  /*
   * One tree from the first paint: the sidebar, the page and the assistant are
   * mounted at once and stay mounted when the workspace arrives, so a chat
   * being read, a draft being typed and the focus are never torn down. What
   * needs the workspace says so where it is (its page, its list, the
   * assistant's Send) until it is read; nothing claims data the board has not read.
   */
  return (
    <div className={classes} style={{ '--sidebar-w': `${compactNav ? 64 : sidebarBounds.width}px`, ...(sideColumn ? { '--companion-col': `${layout.column}px` } : {}) } as CSSProperties}>
      {/* On phones, labelled places scroll beside the More menu. */}
      <Sidebar route={route} attention={counts} theme={theme} setTheme={setTheme} compact={compactNav} flat={false} onShortcuts={() => setShortcutsOpen(true)}
        resize={viewport > 860 && !compactNav && <ColumnResize column="sidebar" {...sidebarBounds}
          max={Math.min(sidebarBounds.max, sideColumn ? viewport - 480 - 320 : Infinity)}
          onPreview={value => setSidebarPreview(value === null ? null : Math.min(value, sideColumn ? viewport - 480 - 320 : Infinity))}
          onCommit={(value, drag) => {
            const next = Math.min(value, sideColumn ? viewport - 480 - 320 : sidebarBounds.max);
            if (drag) columnStore.dragWidth('sidebar', next); else columnStore.setWidth('sidebar', next);
          }} />} />
      <main className="main" id="main" tabIndex={-1}>
        <BuildNotice />
        {/* #443: the bell of « Nouveau », top right of every page: one quiet number, a short list on click. */}
        <NouveauBell />
        <Banners early={EARLY.has(route.view)} />
        <RouteView route={route} ready={ready} />
      </main>
      {/* Closed, a round button. Open, beside the page on a wide screen, never over it; a sheet on a narrow one. */}
      {ASSISTANT_PANEL && <CompanionDock layout={layout} />}
      {ASSISTANT_PANEL && <GlobalTalkToAgentSelection />}
      <Suspense fallback={null}><MasterBoardGuide route={route} /></Suspense>
      {/* Navigation search works during startup. Data actions wait for the workspace. */}
      <CommandPalette setTheme={setTheme} />
      {ready && <Dialogs />}
      {ready && <QuickAnswerHost />}
      <ShortcutSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <Toasts />
      <HeldNavigation />
      <SmallQuestionPopup ready={ready} />
    </div>
  );
}

function RouteView({ route, ready }: { route: Route; ready: boolean }) {
  return (
    <RouteFrame resetKey={route.view === 'library' ? 'artifacts' : route.view} fallback={PERSONAL.has(route.view) ? <PersonalLoading /> : undefined}>
      {ready || EARLY.has(route.view) ? <RoutePage route={route} /> : <WorkspacePending />}
    </RouteFrame>
  );
}

/** Quiet native sidebar trigger replacing both floating bottom-right buttons at rest. */
function SidebarClickyButton() {
  const spot = useClickySpotlight();
  const companion = useCompanion();
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const voiceLive = spot.voiceState !== 'disconnected' && spot.voiceState !== 'error';
  const agentRunning = companion.snapshot?.conversations.some(c => c.activeTurnId) ?? false;
  const label = voiceLive
    ? spot.voiceState === 'listening'
      ? (fr ? 'Écoute…' : 'Listening…')
      : spot.voiceState === 'speaking'
        ? (fr ? 'Parle…' : 'Speaking…')
        : (fr ? 'Actif' : 'Live')
    : 'Clicky';
  return (
    <button
      type="button"
      className={`sidebar__search sidebar__clicky${voiceLive || spot.open ? ' is-live' : ''}`}
      data-guide-id="clicky-launcher"
      aria-expanded={spot.open || voiceLive}
      aria-keyshortcuts="Alt+Space Meta+J"
      title={fr ? 'Clicky voix (⌥Space) · Agents & chat (⌘J)' : 'Clicky voice (⌥Space) · Agents & chat (⌘J)'}
      {...observerLock(t.workPage.readOnly)}
      onClick={unlessObserver(() => {
        if (spot.open || voiceLive) {
          clickySpotlightStore.dismiss();
        } else {
          clickySpotlightStore.summon({ startVoice: false });
        }
      })}
    >
      <Mic size={14} aria-hidden="true" />
      <span>{label}</span>
      {(voiceLive || agentRunning) && <span className="sidebar__clicky-dot" aria-hidden="true" />}
      <kbd className="kbd">⌥␣</kbd>
    </button>
  );
}

/** Keeps the reader's `?question=…`, `?revision=…`, `?view=…` across a redirect. */
const withQuery = (to: string, query: string) => (query && query !== '?' ? `${to}${to.includes('?') ? '&' : '?'}${query.replace(/^\?/, '')}` : to);

/**
 * `/main-agents/:entryId`: the Agents page itself, opened on the conversation the server reports for this entry now.
 * When that conversation advances (a new native ID for the same Desktop chat), the page follows the entry. A list not
 * read, an entry not listed, or an entry the server says is unavailable is said, with Retry, and nothing is opened.
 */
function MainAgentPage({ id, query }: { id: string; query: string }) {
  const { t } = useI18n();
  const D = t.mainAgents.directory;
  const { entries, failure } = useMainAgents();
  const entry = entries?.find(item => item.id === id) ?? null;
  if (entry && !entry.unavailableReason) return <AgentsPage.Component selectedId={entry.sessionId} query={query} mainAgentId={entry.id} />;
  if (!entries && !failure) {
    return <div className="view view--center"><p className="inline-icon muted" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.common.loading}</p></div>;
  }
  const text = entry ? D.unavailable(systemText(entry.unavailableReason, t.locale) ?? entry.unavailableReason ?? '')
    : !entries && failure ? `${D.unreadable} ${failureText(failure, t)}` : D.notListed;
  return (
    <div className="view view--center">
      <div className="empty" role="alert">
        <p className="empty__title">{entry ? mainAgentName(entry, t) : t.mainAgents.title}</p>
        <p className="empty__text">{text}</p>
        <div className="empty__actions">
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => void refreshMainAgents()}><RefreshCw size={13} aria-hidden="true" />{t.common.retry}</button>
          <Link className="btn btn--ghost btn--sm" to={paths.agents()}>{t.nav.agents}</Link>
        </div>
      </div>
    </div>
  );
}

/** Pages that keep their own loading state. */
const PERSONAL = new Set<Route['view']>(['learning', 'workflows', 'workflowGraph', 'library', 'artifacts', 'source', 'courses', 'calendar', 'apprendre', 'collections']);

function RoutePage({ route }: { route: Route }) {
  const { t } = useI18n();
  switch (route.view) {
    case 'today': return <TodayView />;
    case 'workBoard': return <WorkBoardPage.Component />;
    case 'briefing': return <BriefingPage.Component date={route.date} panel={route.panel} targetId={route.targetId} />;
    case 'workBrief': return <WorkBriefPage.Component date={route.date} panel={route.panel} />;
    case 'tickets': return <TicketsPage.Component selectedId={route.id} scopeParam={route.project} home={route.home === true} />;
    case 'workItem': return <WorkItemPage.Component key={route.key} itemKey={route.key} />;
    case 'agents': return <AgentsPage.Component selectedId={route.id} query={route.query} />;
    case 'inbox': return <InboxPage.Component id={route.id} query={route.query} />;
    case 'exchanges': return <ExchangesPage.Component agent={route.agent} ticket={route.ticket} chain={route.chain} />;
    case 'legacy-session': return <Redirect to={paths.agents(route.id)} />;
    case 'usage': return <UsagePage.Component flowParam={route.flow} />;
    case 'threads': return <ThreadsPage.Component selectedId={route.id} />;
    // Old addresses of the learning pages: one space now (agora 2026-10-25, tour 13).
    case 'learning': return <Redirect to={paths.progres(route.skillId)} />;
    case 'workflows': return <WorkflowsPage.Component id={route.id} document={route.document} />;
    case 'workflowGraph': return <WorkflowGraphPage.Component tab={route.tab} focus={route.focus} only={route.only} />;
    case 'legacy-routine': return <Redirect to={routineRedirect(route.id, route.query)} />;
    case 'calendar': return <CalendarPage.Component mode={route.mode} date={route.date} />;
    case 'notes': return <NotesPage.Component id={route.id} />;
    case 'more':
      if (route.tab === 'brief') return <Redirect to={paths.briefing()} />;
      return <MorePage.Component tab={route.tab} />;
    case 'collections': return <CollectionsPage.Component id={route.id} />;
    case 'artifacts': case 'library': return <ArtifactsPage.Component route={route} />;
    case 'source': return <SourcePage.Component key={route.id} id={route.id} />;
    case 'courses': {
      // `/cours/-/:doc` named a lesson no course listed: it is an isolated source now.
      const id = route.id === '-' ? route.lesson ?? null : route.id;
      const doc = route.id === '-' ? null : route.lesson ?? null;
      return <Redirect to={withQuery(paths.sources(id, doc), route.query ?? '')} />;
    }
    case 'apprendre': return <ApprendrePage.Component tab={route.tab} id={route.id} sub={route.sub} query={route.query} />;
    case 'role': return <RolePage.Component key={route.role} role={route.role} segment={route.segment} />;
    case 'mainAgent': return <MainAgentPage id={route.id} query={route.query} />;
    case 't3Studio': return <T3StudioPage.Component threadId={route.threadId} routeBase="t3" />;
    case 't3Thread': return <T3ThreadPage.Component key={route.id} threadId={route.id} />;
    default:
      return (
        <div className="view view--center">
          <div className="empty">
            <p className="empty__title">{t.shell.notFound}</p>
            <Link className="btn btn--secondary" to={paths.today()}>{t.shell.backToday}</Link>
          </div>
        </div>
      );
  }
}

/** After the board is ready, before the idle queue may start: first interactions (scrolling, typing) come first. */
const IDLE_DELAY_MS = 500;

/**
 * Page code, by priority:
 * 1. the page you opened (and every page you navigate to): at once, in
 *    parallel with the workspace read and the chat's own history;
 * 2. a page you point at or focus in the navigation (see Sidebar);
 * 3. the rest, only once the workspace has arrived, IDLE_DELAY_MS after it,
 *    one module per idle period, each waiting for the previous to finish, and
 *    never on a data-saving connection or a hidden tab.
 */
function usePageCode(view: Route['view'], ready: boolean) {
  useEffect(() => { preloadPage(view); }, [view]);
  // Preload core navigation JS chunks immediately after mount (static bundles, zero API load) so first tab clicks never flash "Opening the page…".
  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;
    const coreTimer = window.setTimeout(() => {
      if (document.visibilityState === 'hidden') return;
      for (const page of CORE_CHUNKS) void ROUTE_CODE[page]?.preload();
    }, 40);
    return () => { window.clearTimeout(coreTimer); };
  }, []);
  useEffect(() => {
    if (!ready) return;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;
    const queue = IDLE_ORDER.slice();
    let cancelled = false;
    let timer = 0;
    let idle = 0;
    let wave2Idle = 0;
    const next = () => {
      if (cancelled) return;
      const page = queue.shift();
      if (!page) return;
      const run = () => {
        if (cancelled) return;
        if (document.visibilityState === 'hidden') { queue.unshift(page); timer = window.setTimeout(next, IDLE_DELAY_MS); return; }
        void (ROUTE_CODE[page]?.preload() ?? Promise.resolve()).then(next);
      };
      if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(run, { timeout: 10_000 });
      else timer = window.setTimeout(run, 500);
    };
    // Warm light metadata after the active view settles so background prefetches never contend with initial paint.
    const warmWave1 = window.setTimeout(() => {
      if (cancelled || document.visibilityState === 'hidden') return;
      if (view !== 'today') {
        void prefetchResource('today:zones', signal => api.today(signal));
        void prefetchResource('today:left', signal => api.todayLeft(signal));
      }
      void prefetchResource('focus', signal => api.focus(signal));
      void fetchAttentionRequests();
      void prefetchResource('work-projects', signal => api.workProjects(signal));
    }, 900);
    const runWave2 = () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      void prefetchResource('work-page-requests', signal => api.workBoard({}, signal));
      ensureCatalogue();
      void prefetchResource('library-deleted', signal => api.deletedLibrary(signal));
      void prefetchResource('sources-list', signal => api.sources(signal));
      void prefetchResource('artifacts-index', signal => api.artifacts(signal));
      void prefetchResource('apprendre:courses', signal => api.courses(signal));
      void prefetchResource('apprendre:library-tree', signal => api.libraryTree(signal));
      void prefetchResource('apprendre:library-paths', signal => api.libraryPaths(signal));
      void prefetchResource('apprendre:pages', signal => api.pages(signal));
      void prefetchResource('notes', signal => api.notes(signal));
      void prefetchResource('team-jobs', signal => api.workflows(signal));
    };
    const warmWave2 = window.setTimeout(() => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === 'function') wave2Idle = window.requestIdleCallback(runWave2, { timeout: 4000 });
      else runWave2();
    }, 2800);
    timer = window.setTimeout(next, IDLE_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(warmWave1);
      window.clearTimeout(warmWave2);
      window.clearTimeout(timer);
      if (idle && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idle);
      if (wave2Idle && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(wave2Idle);
    };
  }, [ready]);
}

interface NavItem { view: Route['view']; to: string; label: (t: Messages) => string; icon: LucideIcon; hint?: (t: Messages) => string; also?: Route['view'][] }

/*
 * Your day, what waits for you, your agents, your calendar (asked by Owner on
 * 26/10), Apprendre (sources, knowledge, progress in one space, agora D19),
 * your routines, and optional pages placed by the user. Old addresses redirect.
 */
const PRIMARY: (NavItem & { view: SidebarPage })[] = [
  { view: 'today', to: paths.today(), label: t => t.nav.today, icon: House },
  { view: 'workBoard', to: paths.workBoard(), label: t => t.display.workBoard, icon: SquareKanban },
  { view: 'inbox', to: paths.inbox(), label: t => t.attention.nav, icon: Inbox },
  { view: 'agents', to: paths.agents(), label: t => t.nav.agents, icon: MessageSquareText, also: ['mainAgent', 'role'] },
];
const OPTIONAL_NAV: (NavItem & { view: SidebarPage })[] = [
  { view: 'tickets', to: paths.tickets(), label: t => t.display.work, icon: SquareKanban, also: ['workItem'] },
  { view: 'calendar', to: paths.calendar(), label: t => t.nav.calendar, icon: CalendarDays },
  { view: 'notes', to: paths.notes(), label: t => t.nav.notes, icon: NotebookPen },
  { view: 'more', to: paths.more(), label: t => t.nav.more, icon: LayoutGrid },
  { view: 'apprendre', to: paths.learn(), label: t => t.nav.learn, icon: GraduationCap, also: ['courses', 'learning'] },
  { view: 'workflowGraph', to: paths.workflowGraph(), label: t => t.nav.workflowGraph, icon: Workflow, also: ['workflows'] },
  // Artifacts: documents and agents' HTML pages in one list; a page opens beside it.
  { view: 'library', to: paths.library(), label: t => t.display.library, icon: Library, also: ['artifacts', 'source'] },
  { view: 'briefing', to: paths.briefing(), label: t => t.nav.briefing, icon: Newspaper },
  { view: 'workBrief', to: paths.workBrief(), label: t => t.workBrief.nav, icon: History },
  { view: 'threads', to: paths.threads(), label: t => t.nav.threads, icon: Waypoints },
  { view: 'exchanges', to: paths.exchanges(), label: t => t.nav.exchanges, icon: MessageSquare },
  { view: 'usage', to: paths.usage(), label: t => t.nav.usage, icon: ChartColumn },
];
const NAV_GUIDE_IDS: Partial<Record<SidebarPage, string>> = {
  today: 'nav-today',
  inbox: 'nav-inbox',
  tickets: 'nav-work',
  workBoard: 'nav-work-board',
  library: 'nav-library',
  agents: 'nav-agents',
  calendar: 'nav-calendar',
  apprendre: 'nav-learn',
  workflowGraph: 'nav-workflows',
  notes: 'nav-notes',
  more: 'nav-more',
  briefing: 'nav-briefing',
  workBrief: 'nav-work-brief',
  threads: 'nav-threads',
  exchanges: 'nav-exchanges',
  usage: 'nav-usage',
};
const NAV_ITEMS = [...PRIMARY, ...OPTIONAL_NAV];
const NAV_BY_PAGE = new Map(NAV_ITEMS.map(item => [item.view, item] as const));

/**
 * `compact`: icons only, to leave the page its room while the assistant is expanded; each item keeps its name as a tooltip and for assistive technology.
 * `flat`: every destination in one list, with no group to open (the icon column and the narrow top bar).
 */
function Sidebar({ route, attention, theme, setTheme, compact = false, flat = false, resize, onShortcuts }: {
  route: Route; attention: AttentionCounts; theme: ThemePreference; setTheme: (v: ThemePreference) => void; compact?: boolean; flat?: boolean; resize?: ReactNode; onShortcuts: () => void;
}) {
  const { snapshot } = useWorkspace();
  const { setPaletteOpen } = useUi();
  const { t, f } = useI18n();
  const fr = t.locale.startsWith('fr');
  const { observer } = usePrivacy();
  const now = useNow();
  const preferences = useSidebarPreferences();
  const wsSidebar = useWorkspaceSidebar();
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [privateWordsOpen, setPrivateWordsOpen] = useState(false);
  const toolsLabel = fr ? 'Outils' : 'Tools';
  const itemsIn = (place: 'main' | 'more' | 'hidden') => sidebarPagesIn(preferences, place).flatMap(page => NAV_BY_PAGE.get(page) ?? []);
  const primary = itemsIn('main'), more = itemsIn('more'), hidden = itemsIn('hidden');
  const draggedRef = useRef<SidebarPage | null>(null);
  const [dragged, setDragged] = useState<SidebarPage | null>(null);
  const [drop, setDrop] = useState<{page: SidebarPage | null; place: 'main' | 'more'; edge: 'before' | 'after'} | null>(null);
  const [menu, setMenu] = useState<{page: SidebarPage; anchor: Anchor; trigger: HTMLElement | null} | null>(null);
  const [moreChoice, setMoreChoice] = useStoredChoice<'open' | 'closed'>('master-board:nav:more', 'closed', ['open', 'closed']);
  const [moreSubOpen, setMoreSubOpen] = useStoredChoice<'open' | 'closed'>('master-board:nav:more-sub', 'closed', ['open', 'closed']);
  const [moreCustomPages, setMoreCustomPages] = useState<Array<{ id: string; title: string; kind: string }>>([]);
  useEffect(() => {
    let alive = true;
    const load = () => {
      void api.morePages().then(res => { if (alive) setMoreCustomPages(res.pages ?? []); }).catch(() => undefined);
    };
    load();
    window.addEventListener('master-board:more-pages-changed', load);
    return () => { alive = false; window.removeEventListener('master-board:more-pages-changed', load); };
  }, []);
  const moreListExpanded = !compact && (moreSubOpen === 'open' || route.view === 'more' || route.view === 'collections' || route.view === 'briefing');
  const isCurrent = (item: NavItem) => route.view === item.view || Boolean(item.also?.includes(route.view));
  // Keep the remembered More choice; its button always permits closing the group.
  const moreOpen = moreChoice === 'open';
  const activeThread = route.view === 'threads' ? route.id : null;

  /** `described`: a second line saying what the page is for, in the full sidebar only. */
  function renderItem(item: NavItem, described = false) {
    const Icon = item.icon;
    const current = isCurrent(item);
    const hint = item.hint?.(t);
    if (item.view === 'more' && !compact) {
      const activeMore = route.view === 'more' || route.view === 'collections' || route.view === 'briefing';
      return (
        <button
          key="more"
          type="button"
          data-guide-id="nav-more"
          className={`nav__item nav__item--more-toggle${activeMore ? ' is-current' : ''}`}
          aria-expanded={moreListExpanded}
          aria-controls="nav-more-sections"
          onClick={() => setMoreSubOpen(moreListExpanded ? 'closed' : 'open')}
          onPointerEnter={() => preloadPage('more')}
        >
          <Icon size={16} aria-hidden="true" />
          <span className="nav__label">{item.label(t)}</span>
          {moreListExpanded ? <ChevronDown size={13} className="nav__more-chev" aria-hidden="true" /> : <ChevronRight size={13} className="nav__more-chev" aria-hidden="true" />}
        </button>
      );
    }
    return (
      <Link key={item.view} to={item.to} draggable={false} data-guide-id={NAV_GUIDE_IDS[item.view as SidebarPage] ?? `nav-${item.view}`} className={`nav__item${current ? ' is-current' : ''}${described && hint ? ' nav__item--described' : ''}`}
        aria-current={current ? 'page' : undefined} title={compact ? item.label(t) : hint}
        onClick={item.view === 'library' ? () => columnStore.setFolded('library', false) : undefined}
        onPointerEnter={() => preloadPage(item.view)} onFocus={() => preloadPage(item.view)}>
        <Icon size={16} aria-hidden="true" />
        <span className="nav__label">
          {item.label(t)}
          {described && hint && <span className="nav__hint">{hint}</span>}
        </span>
        {snapshot && item.view === 'inbox' && attention.owe > 0 &&
          <span className="nav__badge" title={t.attention.navTitle(attention.owe, 0, 0)}>{attention.owe}</span>}
      </Link>
    );
  }

  const endDrag = () => { draggedRef.current = null; setDragged(null); setDrop(null); };
  function accept(event: DragEvent, place: 'main' | 'more') {
    const page = draggedRef.current;
    if (!page || isCorePage(page) && place !== 'main') return false;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; return true;
  }
  function move(page: SidebarPage, place: 'main' | 'more' | 'hidden', neighbour?: SidebarPage, edge: 'before' | 'after' = 'before') {
    sidebarPreferences.move(page, place, neighbour, edge);
  }
  function dropIn(event: DragEvent, place: 'main' | 'more', page?: SidebarPage, edge: 'before' | 'after' = 'before') {
    if (!accept(event, place)) return;
    move(draggedRef.current!, place, page, edge); endDrag();
  }
  function renderEntry(item: NavItem & {view: SidebarPage}) {
    const page = item.view, place = preferences[page] as 'main' | 'more';
    const openMenu = (element: HTMLElement) => setMenu({ page, anchor: anchorOf(element), trigger: element.querySelector<HTMLElement>('.nav__row-actions') ?? element });
    return <Fragment key={page}>
      <div className={`nav-entry${dragged === page ? ' is-dragging' : ''}`} data-nav-page={page} data-drop={drop?.page === page ? drop.edge : undefined}
        draggable title={t.nav.arrange.drag}
        onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-master-board-page', page); draggedRef.current = page; setDragged(page); }}
        onDragEnd={endDrag}
        onDragOver={event => {
          if (!accept(event, place)) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const edge = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
          setDrop(previous => previous?.page === page && previous.edge === edge ? previous : {page, place, edge});
        }}
        onDrop={event => { const rect = event.currentTarget.getBoundingClientRect(); dropIn(event, place, page, event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'); }}
        onContextMenu={event => { event.preventDefault(); openMenu(event.currentTarget); }}>
        <span className="nav__grip" aria-hidden="true"><GripVertical size={12} /></span>
        {renderItem(item)}
        <button type="button" className="icon-btn icon-btn--sm nav__row-actions" aria-label={t.nav.arrange.pageActions(item.label(t))}
          title={t.nav.arrange.pageActions(item.label(t))} aria-haspopup="menu" onClick={event => openMenu(event.currentTarget)}><Ellipsis size={14} aria-hidden="true" /></button>
      </div>
      {page === 'inbox' && snapshot && attention.practice > 0 && !compact && (
        <Link to={paths.inbox(null, '?group=practice')} className="nav__practice">
          <span>{t.attention.purpose.practice}</span><span className="nav__count">{attention.practice}</span>
        </Link>
      )}
      {page === 'more' && moreListExpanded && (
        <div id="nav-more-sections" className="nav__more-sublist" data-testid="sidebar-more-sublist">
          <Link
            to={paths.briefing()}
            className={`nav__subitem${route.view === 'briefing' ? ' is-current' : ''}`}
            onPointerEnter={() => preloadPage('briefing')}
          >
            <Newspaper size={14} aria-hidden="true" />
            <span>Morning Brief</span>
          </Link>
          <Link
            to={paths.collections()}
            className={`nav__subitem${route.view === 'collections' ? ' is-current' : ''}`}
            onPointerEnter={() => preloadPage('collections')}
          >
            <Table2 size={14} aria-hidden="true" />
            <span>{fr ? 'CRM & Collections' : 'CRM & Collections'}</span>
          </Link>
          {moreCustomPages.map(cp => (
            <Link
              key={cp.id}
              to={paths.more(cp.id)}
              className={`nav__subitem${route.view === 'more' && route.tab === cp.id ? ' is-current' : ''}`}
            >
              {cp.kind === 'link' ? <Link2 size={14} aria-hidden="true" /> : <FileText size={14} aria-hidden="true" />}
              <span>{cp.title}</span>
            </Link>
          ))}
          {!observer && (
            <button
              type="button"
              className="nav__subitem nav__subitem--add"
              data-testid="sidebar-more-add-page"
              onClick={() => {
                navigate(`${paths.more('custom')}?new=1`);
                window.dispatchEvent(new CustomEvent('master-board:more-open-composer'));
              }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{fr ? 'Ajouter une page' : 'Add page'}</span>
            </button>
          )}
        </div>
      )}

    </Fragment>;
  }
  const menuItem = menu ? NAV_BY_PAGE.get(menu.page) : null;
  const menuEntries: MenuEntry[] = [];
  if (menu && menuItem) {
    const place = preferences[menu.page], peers = sidebarPagesIn(preferences, place), position = peers.indexOf(menu.page);
    for (const [offset, label, Icon] of [[-1, t.nav.arrange.up, ArrowUp], [1, t.nav.arrange.down, ArrowDown]] as const) {
      const neighbour = peers[position + offset];
      menuEntries.push({kind:'item',key:String(offset),label,icon:<Icon size={14} />,disabled:!neighbour,onSelect:()=>move(menu.page,place,neighbour,offset<0?'before':'after')});
    }
    if (!isCorePage(menu.page)) menuEntries.push({kind:'separator',key:'sep'},
      {kind:'item',key:'section',label:place==='main'?t.nav.arrange.toMore:t.nav.arrange.toMain,onSelect:()=>move(menu.page,place==='main'?'more':'main')},
      {kind:'item',key:'hide',label:t.nav.arrange.hide,icon:<EyeOff size={14} />,onSelect:()=>sidebarPreferences.set(menu.page,'hidden')});
  }

  return (
    <aside className="sidebar" aria-label={t.nav.sidebar}>
      {resize}
      <div className="sidebar__top">
        <div className="sidebar__brand">
          <BrandMark size={22} lit={attention.owe > 0} />
          <div className="sidebar__brand-text">
            <span className="sidebar__name">LeBoard</span>
          </div>
          <SidebarActions
            hidden={hidden.map(item => ({id:item.view,label:item.label(t),icon:item.icon}))}
            onCustomize={() => setCustomizeOpen(true)}
            onPrivateWords={observer ? undefined : () => setPrivateWordsOpen(true)}
          />
          <FoldButton column="sidebar" shortcut="[ Control+B Meta+B" shortcutLabel="[, Cmd/Ctrl+B" className="sidebar__fold" />
        </div>

        {snapshot?.replay?.kind === 'real-data-snapshot' && <p className="canvas-replay-tag">Real data snapshot · read-only</p>}
        {snapshot?.demo && (
          <p className="demo-tag" title={t.nav.demoTagTitle}>
            <FlaskConical size={13} aria-hidden="true" />{t.nav.demoTag}
          </p>
        )}

        {/* Search and Clicky sit in one compact quick-action row, available before the first workspace read. */}
        <div className="sidebar__quick">
          <button type="button" className="sidebar__search" data-guide-id="search-trigger" onClick={() => setPaletteOpen(true)} aria-keyshortcuts="Meta+K Control+K Meta+P" title={t.nav.searchTitle}>
            <Search size={14} aria-hidden="true" />
            <span>{t.nav.search}</span>
            <kbd className="kbd">⌘K</kbd>
          </button>
          <SidebarClickyButton />
        </div>

        {/* #443: on a phone the bell sits in the top bar; on a wide screen it is at the top right of the page. */}
        <div className="sidebar__bell"><NouveauBell /></div>
        <div className="sidebar__mobile-display"><DisplayMenu theme={theme} setTheme={setTheme} onShortcuts={onShortcuts} /></div>
      </div>

      <div className="sidebar__scroll">
        {compact || flat ? (
          <nav className="nav" aria-label={t.nav.main}>
            <div className={`nav__main${drop?.page === null && drop.place === 'main' ? ' is-drop-zone' : ''}`} data-nav-zone="main"
              onDragOver={event => { if (accept(event,'main')) setDrop({page:null,place:'main',edge:'after'}); }} onDrop={event=>dropIn(event,'main')}>
              {primary.map(renderEntry)}
            </div>
            {flat ? more.map(renderEntry) : (more.length > 0 || dragged !== null) && (
              <div className="nav__group">
                <button type="button" aria-expanded={moreOpen} aria-controls="nav-more" title={t.nav.moreTitle}
                  data-nav-zone="more" className={`nav__item nav__more${drop?.page === null && drop.place === 'more' ? ' is-drop-zone' : ''}`}
                  onClick={() => setMoreChoice(moreOpen ? 'closed' : 'open')}
                  onDragOver={event => { if (accept(event,'more')) {setDrop({page:null,place:'more',edge:'after'});if(!moreOpen)setMoreChoice('open');} }}
                  onDrop={event=>dropIn(event,'more')}>
                  {moreOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                  <span className="nav__label">{toolsLabel}</span>
                </button>
                {moreOpen && <div id="nav-more" className="nav__more-list">{more.map(renderEntry)}</div>}
              </div>
            )}
          </nav>
        ) : (
          wsSidebar.sections.map((section: WorkspaceSectionConfig) => {
            if (!section.visible) return null;
            if (section.id === 'nav') {
              return (
                <nav key="nav" className="nav" aria-label={t.nav.main}>
                  <div className={`nav__main${drop?.page === null && drop.place === 'main' ? ' is-drop-zone' : ''}`} data-nav-zone="main"
                    onDragOver={event => { if (accept(event,'main')) setDrop({page:null,place:'main',edge:'after'}); }} onDrop={event=>dropIn(event,'main')}>
                    {primary.map(renderEntry)}
                  </div>
                </nav>
              );
            }
            if (section.id === 'favorites') {
              return <SidebarFavoritesSection key="favorites" route={route} collapsed={section.collapsed} />;
            }
            if (section.id === 'workspace') {
              return <SidebarWorkspaceSection key="workspace" route={route} collapsed={section.collapsed} />;
            }
            if (section.id === 'more') {
              if (!(more.length > 0 || dragged !== null)) return null;
              return (
                <div key="more" className="nav__group" data-sidebar-section="more">
                  <button type="button" aria-expanded={moreOpen} aria-controls="nav-more" title={t.nav.moreTitle}
                    data-nav-zone="more" className={`nav__item nav__more${drop?.page === null && drop.place === 'more' ? ' is-drop-zone' : ''}`}
                    onClick={() => setMoreChoice(moreOpen ? 'closed' : 'open')}
                    onDragOver={event => { if (accept(event,'more')) {setDrop({page:null,place:'more',edge:'after'});if(!moreOpen)setMoreChoice('open');} }}
                    onDrop={event=>dropIn(event,'more')}>
                    {moreOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                    <span className="nav__label">{toolsLabel}</span>
                    {!moreOpen && more.length > 0 && <span className="nav__count">{more.length}</span>}
                  </button>
                  {moreOpen && <div id="nav-more" className="nav__more-list">{more.map(renderEntry)}</div>}
                </div>
              );
            }
            if (section.id === 'threads') {
              if (preferences.threads === 'hidden' || !(preferences.threads === 'main' || moreOpen) || !snapshot || snapshot.threads.length === 0) return null;
              return (
                <section key="threads" className="sidebar__section" data-sidebar-section="threads" aria-labelledby="recent-threads">
                  <h2 id="recent-threads" className="eyebrow">{t.nav.recentThreads}</h2>
                  <ul className="sidebar__threads">
                    {snapshot.threads.slice(0, 6).map(thread => (
                      <li key={thread.id}>
                        <Link to={paths.threads(thread.id)} className={`sidebar__thread${activeThread === thread.id ? ' is-current' : ''}`} aria-current={activeThread === thread.id ? 'page' : undefined}>
                          <span className="sidebar__thread-title">{privateTitle(thread.title)}</span>
                          <span className="sidebar__thread-time">{f.shortTime(thread.updatedAt, now)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            }
            return null;
          })
        )}
      </div>

      {menu && menuItem && <ActionMenu anchor={menu.anchor} label={t.nav.arrange.pageActions(menuItem.label(t))} entries={menuEntries} align="start"
        onClose={focus => { const trigger=menu.trigger;setMenu(null);if(focus)window.requestAnimationFrame(()=>{(trigger?.isConnected?trigger:document.querySelector<HTMLElement>('[data-sidebar-actions]'))?.focus({preventScroll:true});}); }} />}

      <SidebarCustomizeDialog
        open={customizeOpen}
        onClose={() => setCustomizeOpen(false)}
        navItems={NAV_ITEMS.map(item => ({ id: item.view, label: item.label(t), icon: item.icon }))}
      />

      <PrivateWordsDialog open={privateWordsOpen} onClose={() => setPrivateWordsOpen(false)} />

      {ASSISTANT_PANEL && !ASSISTANT_FLOAT && <div className="sidebar__assistant"><CompanionLauncher /></div>}

      <div className="sidebar__foot">
        <AuthUserMenu compact={compact} />
        <Sources />
        <div className="sidebar__prefs">
          <DisplayMenu theme={theme} setTheme={setTheme} onShortcuts={onShortcuts} />
          <SoundSwitch />
          <LanguageSwitch />
          <PrivateSwitch />
        </div>
      </div>
    </aside>
  );
}

function Sources() {
  const { snapshot, refreshSources, refreshing, receivedAt, error } = useWorkspace();
  const { t, f } = useI18n();
  const now = useNow();
  const [open, setOpen] = useState(false);
  if (!snapshot) return null;
  const health = summarizeConnectorHealth(snapshot.connectors, snapshot.stale, Boolean(error));
  const summaryLabel = health.offline
    ? t.shell.offline
    : health.degraded > 0
      ? t.shell.connectorsDegraded(health.degraded)
      : health.stale
        ? t.shell.connectorsStale
        : health.total > 0
          ? t.shell.connectorsConnected(health.connected, health.total)
          : t.shell.sources;
  const refreshedTitle = receivedAt ? t.shell.refreshed(f.relativeTime(new Date(receivedAt).toISOString(), now)) : t.shell.sources;
  return (
    <div className="sources">
      {open && (
        <ul className="sources__list" id="sources-detail">
          {snapshot.connectors.map(connector => (
            <li key={connector.id} className="source">
              <span className={`source__dot source__dot--${connector.state}`} aria-hidden="true" />
              <div>
                <p className="source__name">{systemText(connector.name, t.locale)} <span className="source__state">{t.shell.connector[connector.state]}</span></p>
                <p className="source__detail">{systemText(connector.detail, t.locale)}</p>
                <p className="source__time" title={f.fullDateTime(connector.checkedAt)}>{t.common.checked(f.relativeTime(connector.checkedAt, now))}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className={`sources__bar sources__bar--${health.worst}`}>
        <button type="button" className="sources__toggle" aria-expanded={open} aria-controls="sources-detail" title={refreshedTitle} onClick={() => { playSound('tick'); setOpen(value => !value); }}>
          <span className={`source__dot source__dot--${health.worst === 'error' ? 'error' : health.worst === 'warn' ? 'unavailable' : 'connected'}`} aria-hidden="true" />
          <span className={`sources__label sources__label--${health.worst}`}>{summaryLabel}</span>
          <ChevronDown size={13} className={open ? 'is-flipped' : undefined} aria-hidden="true" />
        </button>
        <button type="button" className="icon-btn icon-btn--sm" onClick={() => void refreshSources()} disabled={refreshing}
          aria-label={t.shell.refreshSources} title={t.shell.refreshSourcesTitle}>
          <RefreshCw size={14} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}


function SoundSwitch() {
  const { t } = useI18n();
  const [sound, setSound] = useUiSound();
  const label = sound ? t.display.soundToggleOn : t.display.soundToggleOff;
  return (
    <button
      type="button"
      className={`icon-btn icon-btn--sm sidebar__sound${sound ? ' is-on' : ''}`}
      data-sound="none"
      aria-pressed={sound}
      aria-label={label}
      title={label}
      onClick={() => setSound(!sound)}
    >
      {sound ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
    </button>
  );
}

function PrivateSwitch() {
  const { t } = useI18n();
  const { any, clicked, observer, toggle } = usePrivacy();
  if (observer || !(any || clicked)) return null;
  const label = clicked ? t.privacy.mask : t.privacy.reveal;
  return (
    <button type="button" className={`icon-btn icon-btn--sm sidebar__private${clicked ? ' is-on' : ''}`} aria-pressed={clicked} aria-label={label} title={label} onClick={toggle}>
      {clicked ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
    </button>
  );
}

/** Each option is named in its own language, so it can be found whatever the current one. */
function LanguageSwitch() {
  const { t, locale, setLocale } = useI18n();
  return (
    <div className="segmented segmented--lang" role="radiogroup" aria-label={t.language.label}>
      {LOCALES.map(value => (
        <button key={value} type="button" role="radio" aria-checked={locale === value} lang={value} title={t.language.name[value]}
          className="segmented__item" onClick={() => setLocale(value)}>
          <span aria-hidden="true">{t.language.short[value]}</span>
          <span className="sr-only">{t.language.name[value]}</span>
        </button>
      ))}
    </div>
  );
}

/** `early`: the page opened without the workspace (a chat); if the workspace then fails, that is said above it, never by tearing it down. */
function Banners({ early }: { early: boolean }) {
  const { snapshot, error, reload, refreshing, receivedAt } = useWorkspace();
  const { t, f } = useI18n();
  const now = useNow();
  if (!snapshot) {
    if (!early || !error) return null;
    return (
      <div className="banners">
        <div className="banner banner--danger" role="alert">
          <CloudOff size={14} aria-hidden="true" />
          <span><strong>{t.shell.bootErrorTitle}.</strong> {failureText(error, t)} {t.shell.earlyFailed}</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void reload()} disabled={refreshing}>
            {refreshing && <LoaderCircle size={13} className="spin" aria-hidden="true" />}{t.common.retry}
          </button>
        </div>
      </div>
    );
  }
  const warningCount = snapshot.warnings.length || (snapshot.stale ? 1 : 0);
  return (
    <div className="banners">
      {snapshot.replay?.kind === 'real-data-snapshot' && <div className="canvas-replay-banner" role="note">Real data snapshot · read-only</div>}
      {snapshot.demo && (
        <div className="banner banner--demo" role="note">
          <FlaskConical size={14} aria-hidden="true" />
          <span><strong>{t.shell.demoStrong}</strong> {t.shell.demoText}</span>
        </div>
      )}
      {error && (
        <div className="banner banner--danger" role="alert">
          <CloudOff size={14} aria-hidden="true" />
          <span>
            <strong>{t.shell.lostStrong}</strong> {failureText(error, t)}
            {receivedAt && <> {t.shell.shownData(f.relativeTime(new Date(receivedAt).toISOString(), now))}</>}
          </span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void reload()} disabled={refreshing}>{t.common.retry}</button>
        </div>
      )}
      <SourceNotice count={warningCount} fetchedAt={snapshot.fetchedAt} />
    </div>
  );
}

function faviconHref(lit: boolean): string {
  const signal = lit ? '%23E8572A' : '%23B9B4AB';
  return `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><rect x='2' y='2' width='9' height='9' rx='2.6' fill='%231D1B18'/><rect x='2' y='13' width='9' height='9' rx='2.6' fill='%231D1B18' opacity='.55'/><rect x='13' y='13' width='9' height='9' rx='2.6' fill='%231D1B18' opacity='.8'/><circle cx='17.5' cy='6.5' r='4.3' fill='${signal}'/></svg>`;
}

/** Tab title and favicon carry the attention count, for a board kept open all day. */
function useDocumentSignals(attention: number, demo: boolean, t: Messages) {
  const demoPrefix = t.shell.docDemo;
  useEffect(() => {
    const base = `${demo ? demoPrefix : ''}LeBoard`;
    document.title = attention > 0 ? `(${attention}) ${base}` : base;
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.type = 'image/svg+xml';
    link.href = faviconHref(attention > 0);
  }, [attention, demo, demoPrefix]);
}

/* The seven places use the mock-up's keys; A opens Learn. Other non-conflicting keys remain available. */
const GO_TO: Record<string, string> = {
  t: paths.today(), w: paths.tickets(), i: paths.inbox(), n: paths.notes(), l: paths.library(), a: paths.learn(), c: paths.calendar(),
  m: paths.briefing(), r: paths.workBrief(), b: paths.inbox(), s: paths.agents(), f: paths.threads(), u: paths.usage(), e: paths.exchanges(), p: paths.learning(),
};

/** The server says when a conversation's real state changes: status follows at once instead of at the next poll. */
function useLiveStatus(reload: () => unknown) {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    let last = 0, timer: number | null = null;
    const update = () => { last = Date.now(); timer = null; void refreshWork(); void latest.current(); };
    // One `/api/live` stream per browser, shared by all Board tabs (lib/sharedStream): extra tabs no longer use up connections.
    const stop = subscribeStream('/api/live', event => {
      if (event.type === 'build') { observeBuild(event.data); return; }
      // #443: the « Nouveau » store reads its own event; it changes no conversation state.
      if (event.type === NOUVEAU_EVENT) return;
      if (timer !== null) return; timer = window.setTimeout(update, Math.max(0, 1000 - (Date.now() - last)));
    }, ['build']);
    return () => { stop(); if (timer !== null) window.clearTimeout(timer); };
  }, []);
}

/** A new card that blocks work rings once, at the top right, with its Answer button. Cards already there when the Board opens stay silent. */
function useBlockerNotices(ready: boolean) {
  const { requests } = useAttention();
  const { notify } = useUi();
  const { index } = useWorkspace();
  // A card that names the private topic rings without its words (lib/privacy): Answer opens it in the Inbox.
  const { reveal } = usePrivacy();
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (!known.current) { known.current = new Set(requests.map(request => request.id)); return; }
    for (const request of newBlockers(requests, known.current)) {
      if (isSmallRequest(request)) continue;
      const asker = askerOf(request, index.sessions);
      const name = asker ? agentName(asker) : null;
      // Decided on raw values: the asker's own names, not the shown name (already masked when private).
      if (!reveal && privateRow([...requestStrings(request), ...agentNamesRaw(asker), asker?.project?.name])) {
        notify({ tone: 'neutral', title: m => m.privacy.questionNeedsYou, action: { label: m => m.privacy.answer, run: () => navigate(paths.inbox(request.id)) } });
        continue;
      }
      notify({ tone: 'neutral', title: m => m.attention.inbox.needsYou(name ?? m.attention.card.untitled), detail: requestHeadline(request) || undefined,
        action: { label: m => m.attention.inbox.answer, run: () => openQuickAnswer(request.id) } });
    }
  }, [ready, requests, index, notify, reveal]);
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function useShortcuts(onHelp: () => void) {
  useChatKeys();
  const { setPaletteOpen, paletteOpen, openDialog, dialog } = useUi();
  const { refreshSources, index } = useWorkspace();
  const pendingG = useRef(0);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey &&
        (event.key.toLowerCase() === 'b' && !event.shiftKey || event.key.toLowerCase() === 'y' && event.shiftKey)) {
        if (paletteOpen || dialog || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        if (event.key.toLowerCase() === 'y') toggleActiveColumn(); else toggleFolded('sidebar');
        return;
      }
      // #556: ⌘K and ⌘P open the search from any screen, a text field included. ⌘P never reaches the browser's print dialog.
      // Ctrl+P is a text-field cursor key on a Mac and a plain key in a field elsewhere: there only ⌘P opens it.
      const lower = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && !event.altKey && (lower === 'k' || (lower === 'p' && (event.metaKey || (!IS_MAC && !isTypingTarget(event.target)))))) {
        event.preventDefault();
        setPaletteOpen(!paletteOpen);
        return;
      }
      // ⌘⇧L / Ctrl+Shift+L: Talk-to-Agent-Anywhere — attaches the current selection, ticket, artifact, or page as a live pill.
      if (ASSISTANT_PANEL && !isObserver() && (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && lower === 'l' && !paletteOpen && !dialog && !isTypingTarget(event.target) && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        const url = new URL(window.location.href);
        const itemParam = url.searchParams.get('item');
        const workMatch = /^\/work\/item\/([^/]+)/u.exec(url.pathname);
        const ticketMatch = /^\/tickets\/([^/]+)/u.exec(url.pathname);
        const ticketKey = itemParam ?? (workMatch ? decodeURIComponent(workMatch[1]!) : ticketMatch ? decodeURIComponent(ticketMatch[1]!) : null);
        const matchedTicket = ticketKey ? index.tickets.get(ticketKey) : undefined;
        const attachment = captureBrowserScreenContext(
          matchedTicket
            ? {
                id: matchedTicket.id,
                number: matchedTicket.number ?? null,
                title: matchedTicket.title,
                status: matchedTicket.status ?? null,
                repository: matchedTicket.repository ?? null,
                summary: matchedTicket.body?.slice(0, 600) ?? null,
              }
            : null,
        );
        talkToAgentWithContext(attachment);
        return;
      }
      // ⌘J / Ctrl+J toggles the Agents & Chat Companion panel cleanly from any screen.
      if (ASSISTANT_PANEL && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && lower === 'j' && !paletteOpen && !dialog && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        const nextOpen = !companionStore.getState().open;
        companionStore.setOpen(nextOpen);
        playSound(nextOpen ? 'open' : 'close');
        if (nextOpen) companionStore.focusComposer();
        return;
      }
      // Option+Space (Alt+Space) summons the Clicky Voice Spotlight directly from anywhere outside text fields.
      if (isClickySummonHotkey(event) && !isObserver() && !event.defaultPrevented && !paletteOpen && !dialog && !isTypingTarget(event.target) && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        playSound(clickySpotlightStore.getSnapshot().open ? 'close' : 'open');
        clickySpotlightStore.toggleVoiceShortcut();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (paletteOpen || dialog || isTypingTarget(event.target)) return;
      if (document.querySelector('dialog[open]')) return;
      const key = event.key.toLowerCase();
      if (key === '?') { pendingG.current = 0; event.preventDefault(); onHelp(); return; }
      if (Date.now() - pendingG.current < 900) {
        pendingG.current = 0;
        const target = GO_TO[key];
        if (target) { event.preventDefault(); navigate(target); }
        return;
      }
      if (key === 'g') { pendingG.current = Date.now(); return; }
      if (key === 'n') { event.preventDefault(); openDialog({ kind: 'task' }); return; }
      if (key === 'r') { event.preventDefault(); void refreshSources(); return; }
      if (event.key === '[') { event.preventDefault(); toggleFolded('sidebar'); return; }
      // The board assistant, from anywhere: the same chat, the same draft.
      if (event.key === '\\' && ASSISTANT_PANEL) { event.preventDefault(); companionStore.toggle(); if (companionStore.getState().open) companionStore.focusComposer(); return; }
      if (event.key === '/') {
        const search = document.querySelector<HTMLInputElement>('[data-view-search]');
        if (search) { event.preventDefault(); search.focus(); search.select(); }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPaletteOpen, paletteOpen, openDialog, dialog, refreshSources, index, onHelp]);
}
