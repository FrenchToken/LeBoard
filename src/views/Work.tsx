import { PrivateRows } from '../components/PrivateRows';
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { AlertCircle, ArrowUpRight, BookOpen, Bot, Check, ChevronDown, ChevronRight, Clock, Copy, ExternalLink, FileText, Folder, Link2, Lock, LockKeyhole, Maximize2, MessageSquarePlus, Minimize2, MoreHorizontal, Play, Plus, Search, Trash2, X } from 'lucide-react';
import type { Ticket } from '../../shared/contracts';
import type { BoardRequest, WorkBoardFilters, WorkBoardSnapshot } from '../../shared/work-board';
import { inBacklog, isLate, todoDateGroup } from '../../shared/work-board';
import { LOCAL_STATUSES, workColumn, type LocalProjectCounts } from '../../shared/work-projects';
import { findLocalProject, overviewColumns, projectAncestry, projectHomePath, projectTree, scopeState } from '../lib/projectHome';
import { ProjectHomeView } from './ProjectHome';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { useMoves } from '../state/moves';
import { navigate, paths } from '../router';
import { isTypingTarget, useNow, useResource, useStoredChoice, useVisibleInterval, type Resource } from '../lib/hooks';
import { useShape } from '../lib/display';
import { privateRow } from '../lib/todayPage';
import { PrivateGuard, usePrivacy } from '../lib/privacy';
import { isPrivatePlaceholder, ownProjectShown, privateName, projectName as shownProjectName } from '../lib/privateName';
import { useWork, retryWork } from '../lib/work';
import type { WorkTicketValidation } from '../../shared/work';
import { agentOptions, sortTickets, workByTicket, type BoardEntry, type TicketSort } from '../lib/ticketBoard';
import { ALL_PROJECTS, NO_PROJECT, moveKey } from '../lib/tickets';
import { ticketByRef } from '../lib/ticketRef';
import { matches } from '../lib/text';
import { listScope, usePublishPage } from '../lib/pageContext';
import { OutputVote } from '../components/OutputVote';
import { earlierWorkEdition, parisDay, useWorkBrief, workEditionFor } from '../lib/workBrief';
import {
  agentMark,
  dueMark,
  filterCount,
  itemParam,
  laneMove,
  matchesFilters,
  parseWorkCapture,
  quickAddStatus,
  statusColumns,
  ticketIsClosed,
  toggleFilter,
  withItem,
  withoutFilter,
  workEntries,
  UNREAD_PROJECT_STATUS,
  WORK_COLUMNS,
  WORK_VIEWS,
  boardItems,
  todoMove,
  type AgentMark,
  type DueMark,
  type WorkBoardItem,
  type WorkFilterKey,
  type WorkFilters,
  type WorkGroup,
  type WorkViewName,
} from '../lib/workPage';
import { requestId } from '../lib/uuid';
import { workDueWords } from '../lib/workDue';
import { isObserver } from '../lib/uiTelemetry';
import { ActionMenu, Floating, anchorOf, type Anchor, type MenuEntry } from '../components/ChatControls';
import { PostponedLine, TodoLabel, TodoMenuHost, deletableTask, menuTarget, useDeleteTaskAction, type TaskDeleteTarget } from '../components/TodoMenu';
import { Card, Segmented, morph } from '../components/System';
import { ColumnLayout } from '../components/ColumnLayout';
import { MoveMenu, MoveNotice } from '../components/MoveMenu';
import { DateControl } from '../components/WorkBoard';
import { TicketSheet } from './TicketSheet';
import { WorkItemPeek } from './WorkItemPage';
import { AgentsStrip } from '../components/WorkTop';
import { WorkList, type WorkItemView, type WorkListGroup } from '../components/WorkList';
import { requestOwner, splitPrivate } from '../lib/workAreas';
import { agentLabel } from '../../shared/work-areas';
import { ownerName } from '../../shared/board-settings';
import { NO_WORK_PROJECT, areaSources, configProjectTitle, entryArea, entryPrivacyFields, requestArea, withoutTicketTwins, workProjectOf } from '../lib/workAreas';
import { AREA_IDS, CONFIG_PROJECT, inArea, projectArea, type AreaFilter, type AreaId } from '../../shared/work-areas';
import { splitJobs, stripAgents, stripSummary } from '../lib/workStrip';
import { isBackground, rawAgentName } from '../lib/agents';
import { jobTag } from '../../shared/work-areas';
import type { BoardProject } from '../../shared/board-settings';
import type { CatalogueEntry } from '../../shared/catalogue';
import { parisDayOf } from '../../shared/work-board';
import { useCatalogue } from '../lib/catalogue';
import { catalogueOpenUrl } from '../lib/catalogueList';
import { inTree, newestFirst } from '../lib/libraryFolders';
import { boardSettings } from '../../shared/board-settings';
import { useMainAgents } from '../lib/mainAgents';
import { GithubMark, NewPopover, type NewKind, type NewTaskInput } from '../components/WorkSquare';
import {
  CARD_PROPS,
  FilterChips,
  FilterPanel,
  GroupPanel,
  ProjectDot,
  QuickAdd,
  StatusRing,
  appearanceOf,
  teamState,
  type CardProp,
  type FilterOption,
  type FilterOptions,
} from '../components/WorkPro';
import { AgentCharacter } from '../components/agents/AgentCharacter';
import { CardAgentStack, type CardAgentNames } from '../components/WorkCardAgents';
import { cardAgents, modelLabel } from '../lib/workCardAgents';
import { copyText } from '../components/Copy';
import { workItemCopyId } from '../lib/contextMenuHelpers';
import { defaultAppearance } from '../../shared/agents-team';
import { MorningKickoffStrip } from '../components/MorningKickoffStrip';
import { RunTicketSheet, useTicketLauncher } from '../components/RunTicketSheet';
import { talkToAgentWithContext } from '../lib/t3SideChannelActions';
import {
  areAllSwimlanesExpanded,
  buildAgentFilterCatalog,
  buildTicketQuoteDispatch,
  classifyAgentActivity,
  detectItemProviders,
  formatAgentFilterLabel,
  formatElapsedCompact,
  isSwimlaneExpanded,
  matchesWorkAgentFilter,
  readSwimlaneExpandMap,
  setAllSwimlanesExpanded,
  SWIMLANE_OVERFLOW_CARD_THRESHOLD,
  toggleStatusQuickFilter,
  toggleSwimlaneExpanded,
  writeSwimlaneExpandMap,
  type AgentFilterCatalog,
  type WorkAgentActivityBucket,
  type WorkAgentFilter,
  type WorkAgentFilterableItem,
} from '../lib/workBoardFilters';
import '../styles/work-page.css';
import '../styles/work-209.css';
import '../styles/work-square.css';
import '../styles/work-pro.css';
import '../styles/work-board.css';
import { AskedList } from '../components/WorkAsked';
import type { AskedRow, AskedState } from '../../shared/work-board';

/** Filters stay in this browser (display preferences carry presentation only). */
function readLocal<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try { const value = localStorage.getItem(key); return allowed.find(item => item === value) ?? fallback; } catch { return fallback; }
}
function readList(key: string): string[] {
  try { const value = JSON.parse(localStorage.getItem(key) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 50) : []; } catch { return []; }
}
function writeLocal(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* In-memory only. */ }
}
const transitionStyle = (key: string): CSSProperties => ({
  viewTransitionName: `work-${Array.from(key)
    .map((char) => char.codePointAt(0)!.toString(16))
    .join('-')}`,
});
type Panel = { kind: 'filter' | 'group' | 'display' | 'scope' | 'agent'; anchor: Anchor; start?: WorkFilterKey | null };
/** A column of the Board: its id, its name, how it shows, and its items. */
interface BoardColumn { id: string; name: string; ring?: string; dot?: string; items: WorkItemView[] }
const ALL_PROPS: Record<CardProp, boolean> = { project: true, source: true, due: true, agent: true };

export function WorkView({
  selectedId = null,
  scopeParam = null,
  initialView = 'board',
  home = false,
}: {
  selectedId?: string | null;
  scopeParam?: string | null;
  initialView?: WorkViewName;
  /** `/projects/<slug>`: the local project's Home view (#193). */
  home?: boolean;
}) {
  const { snapshot, index, error: workspaceError, afterMutation } = useWorkspace();
  const { t, f } = useI18n(),
    w = t.workPage,
    p = w.pro;
  const privacy = usePrivacy();
  const now = useNow(),
    observer = isObserver();
  const work = useWork(),
    works = useMemo(() => workByTicket(work.snapshot), [work.snapshot]);
  const projects = useResource('work-projects', (_, signal) => api.workProjects(signal));
  const requests = useResource('work-page-requests', (_, signal) => api.workBoard({}, signal));
  const ticketRunsRes = useResource(observer ? null : 'work-page-ticket-runs', (_, signal) => api.ticketRuns({ activeOnly: true }, signal));
  useVisibleInterval(ticketRunsRes.refresh, 30_000);
  const { draft: runDraft, setDraft: setRunDraft, launch: launchTicket } = useTicketLauncher(() => ticketRunsRes.reload());
  const latestRunByTicket = useMemo(() => {
    const map = new Map<string, (typeof ticketRunsRes.data extends { runs: infer R } | null ? R extends (infer Item)[] ? Item : never : never)>();
    for (const run of ticketRunsRes.data?.runs ?? []) {
      if (!map.has(run.ticketId)) map.set(run.ticketId, run);
    }
    return map;
  }, [ticketRunsRes.data]);
  const kickoff = useResource('kickoff:queue', (_, signal) => (observer ? Promise.resolve(null) : api.kickoff(signal)));
  useVisibleInterval(projects.refresh, 30_000);
  useVisibleInterval(requests.refresh, 30_000);
  const kickoffCount = observer ? 0 : (kickoff.data?.proposals ?? []).length;
  const [savedView, saveView] = useStoredChoice('master-board.work.view.v2', 'list', WORK_VIEWS);
  const query = new URLSearchParams(window.location.search),
    queryView = query.get('vue');
  const [transientView, setTransientView] = useState<'suggestions' | null>(() =>
    queryView === 'suggestions' ? 'suggestions' : null,
  );
  useEffect(() => {
    const sync = () => {
      const q = new URLSearchParams(window.location.search).get('vue');
      setTransientView(q === 'suggestions' ? 'suggestions' : null);
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const listView: WorkViewName =
    transientView ??
    (WORK_VIEWS.includes(queryView as WorkViewName)
      ? (queryView as WorkViewName)
      : initialView === 'todos'
        ? 'todos'
        : savedView);
  // Display choices that were already saved stay saved: Done folded or open, and swimlanes by project.
  const [done, setDone] = useStoredChoice('master-board.work.done', 'hidden', ['hidden', 'shown'] as const);
  // #291: All projects shows one foldable lane per project by default. The choice (Group → Sub-group) stays in this browser.
  const [rows, setRowsState] = useState<'flat' | 'project'>(() => readLocal('master-board.work.lanes.v1', ['flat', 'project'] as const, 'project'));
  const setRows = (next: 'flat' | 'project') => { writeLocal('master-board.work.lanes.v1', next); setRowsState(next); };
  const [density, setDensity] = useStoredChoice('master-board.work.density', 'comfortable', ['comfortable', 'compact'] as const);
  // The corner style is the app-wide display setting (the sidebar Display menu writes the same one).
  const [shape, setShape] = useShape();
  const [todoLayout, setTodoLayout] = useStoredChoice('master-board.work.todos-layout', 'list', ['list', 'board'] as const);
  // Filters, grouping and the new display choices hold for this visit only: a reload shows everything (no hidden filter).
  const [filters, setFilters] = useState<WorkFilters>({});
  const [agentFilter, setAgentFilter] = useState<WorkAgentFilter>(null);
  const [group, setGroup] = useState<WorkGroup>('status');
  const [todoGroup, setTodoGroup] = useState<'date' | 'state'>('date');
  const [emptyColumns, setEmptyColumns] = useState<'show' | 'hide'>('show');
  const [cardProps, setCardProps] = useState<Record<CardProp, boolean>>(ALL_PROPS);
  const [foldedColumns, setFoldedColumns] = useState<Set<string>>(() => new Set());
  // A lane he folded or opened stays so in this browser. Without his choice, a private project's lane starts folded.
  const [laneFolds, setLaneFolds] = useState<Record<string, boolean>>(() => {
    try { const value = JSON.parse(localStorage.getItem('master-board.work.lane-folds.v1') ?? '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; }
  });
  function foldLane(lane: string, folded: boolean) {
    setLaneFolds((old) => {
      const next = { ...old, [lane]: folded };
      writeLocal('master-board.work.lane-folds.v1', JSON.stringify(Object.fromEntries(Object.entries(next).slice(-60))));
      return next;
    });
  }
  // Per-project swimlane compact (~6 visible scrollable cards) vs expanded state, persisted in localStorage.
  const [laneExpands, setLaneExpands] = useState<Record<string, boolean>>(() => readSwimlaneExpandMap());
  function toggleLaneExpand(lane: string) {
    setLaneExpands((old) => {
      const next = toggleSwimlaneExpanded(old, lane);
      writeSwimlaneExpandMap(next);
      return next;
    });
  }
  function setAllLanesExpand(laneIds: readonly string[], expanded: boolean) {
    setLaneExpands((old) => {
      const next = setAllSwimlanesExpanded(old, laneIds, expanded);
      writeSwimlaneExpandMap(next);
      return next;
    });
  }
  const [quick, setQuick] = useState<{ lane: string; column: string } | null>(null);
  const [phoneSearch, setPhoneSearch] = useState(false);
  // #291: the areas (Work, Business, …) live in Filter → Area. Like every filter, they hold for this visit only and every
  // load starts on All (owner, 15 Nov 2026). Several areas combine with "or"; one area also sets the capture's default.
  const areaPick = filters.area ?? [];
  const area: AreaFilter = areaPick.length === 1 ? (areaPick[0] as AreaFilter) : 'all';
  const areaOk = (id: AreaId | null) => !areaPick.length || areaPick.includes(id ?? 'to-sort');
  // An area saved by an older build is removed, so it can never come back.
  useEffect(() => { try { localStorage.removeItem('master-board.work.area'); } catch { /* Nothing stored. */ } }, []);
  const [favourites, setFavourites] = useState<string[]>(() => readList('master-board.work.favourites'));
  const sources = useMemo(() => areaSources(projects.data?.areas), [projects.data]);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [columnMenu, setColumnMenu] = useState<{ id: string; anchor: Anchor } | null>(null);
  // #291: the card menu (right-click, or "…" on hover, focus and touch): Close, Reopen, Move to…, Open on GitHub, Copy link.
  const [cardMenu, setCardMenu] = useState<{ key: string; anchor: Anchor } | null>(null);
  const [projectCardMenu, setProjectCardMenu] = useState<{ title: string; href: string; anchor: Anchor } | null>(null);
  const deleteWorkTask = useDeleteTaskAction(() => { requests.reload(); void afterMutation(); }, () => setFailure(true));
  const [text, setText] = useState(''),
    [sort, setSort] = useState<TicketSort>('board');
  const [newKind, setNewKind] = useState<NewKind | null>(null);
  const [newArea, setNewArea] = useState<string>(''),
    [failure, setFailure] = useState(false);
  const [projectLibOpen, setProjectLibOpen] = useState(false);
  const [projectLibQuery, setProjectLibQuery] = useState('');
  const [agentsOpen, setAgentsOpen] = useState(() => readLocal('master-board.work.agents-fold', ['open', 'closed'] as const, 'closed') === 'open');
  const catalogue = useCatalogue();
  const libraryFoldersRes = useResource('library-folders', (_, signal) => api.libraryFolders(signal));
  // Characters come from the main agents list (appearance, family), already read app-wide.
  const crew = useMainAgents();
  const crewEntries = crew.entries ?? [], family = crew.family ?? 'tiles';
  const [optimistic, setOptimistic] = useState<Map<string, Ticket>>(() => new Map());
  const optimisticTokens = useRef(new Map<string, object>());
  const [todoStates, setTodoStates] = useState<Map<string, { state: BoardRequest['state']; revision: number }>>(() => new Map());
  const [limit, setLimit] = useState(40);
  const [draggedKey, setDraggedKey] = useState<string | null>(null);
  const [overLane, setOverLane] = useState<string | null>(null);
  const suppressClickUntil = useRef(0);
  const moves = useMoves();
  const { notify } = useUi();
  const root = useRef<HTMLDivElement>(null);
  const localProjects = projects.data?.projects ?? [];
  const configProjects = (boardSettings().projects ?? []).map((p) => ({ id: CONFIG_PROJECT + p.id, title: p.label ?? p.id }));
  const knownProjects = [...(snapshot?.projects ?? []).map((p) => ({ id: p.id, title: p.title })), ...localProjects, ...configProjects];
  const hidden = new Set(projects.data?.hiddenIds ?? []);
  const numbered = (snapshot?.projects ?? []).filter((p) => String(p.number) === scopeParam);
  const selectedProject =
    knownProjects.find((p) => p.id === scopeParam) ??
    findLocalProject(localProjects, scopeParam) ??
    (numbered.length === 1 ? numbered[0] : undefined);
  const localSelected = selectedProject ? localProjects.find((p) => p.id === selectedProject.id) : undefined;
  // 15/11: his own local projects show their real titles in his view; GitHub and configured projects keep the gate.
  const localIds = new Set(localProjects.map((p) => p.id));
  const titleOf = (id: string, title: string) => shownProjectName(title, localIds.has(id));
  const scopeId = selectedProject?.id ?? scopeParam;
  // `/projects/<slug>` opens Home; the other tabs keep their `/tickets?projet=…&vue=…` addresses.
  const view: WorkViewName | 'home' = home && (localSelected || !selectedProject) ? 'home' : listView;
  // #337: read only while the Asked view is open.
  const asked = useResource(view === 'asked' ? 'work-asked' : null, (_, signal) => api.workAsked(signal));
  useVisibleInterval(asked.refresh, 30_000, view === 'asked');
  const scope =
    scopeParam === null || scopeParam === ALL_PROJECTS
      ? 'all'
      : scopeParam === NO_PROJECT
        ? 'unsorted'
        : (selectedProject?.id ?? scopeParam);
  const scopeStatus = scopeState({
    scope,
    known: !!selectedProject,
    projectsLoaded: !!projects.data,
    projectsFailed: !!projects.error,
  });
  const unknownScope = scopeStatus === 'missing';
  // Before the local projects arrive, a project scope is loading: never "not found", never its raw id.
  const scopeLoading = scopeStatus === 'loading';
  const scopeName =
    scope === 'all'
      ? p.all
      : scope === 'unsorted'
        ? w.noProject
        : selectedProject
          ? titleOf(selectedProject.id, selectedProject.title)
          : scopeLoading
            ? t.common.loading
            : scope;
  // #339: a local project's scope holds its sub-projects too (children, their children…).
  const scopeTree = useMemo(() => projectTree(localProjects, scope), [localProjects, scope]);
  const allEntries = useMemo(() => (snapshot ? workEntries(snapshot) : []), [snapshot]);
  // #209: a ticket's Work project is its GitHub or local project, else its repository's configured project.
  const inScope = (entry: BoardEntry) => {
    const id = workProjectOf(entry);
    return !hidden.has(entry.projectId ?? 'unsorted') && !(id && hidden.has(id)) &&
      (scope === 'all' || (scope === 'unsorted' && !id) || (!!id && scopeTree.has(id)));
  };
  const scoped = allEntries.filter(inScope);
  const systemLibraryProjectId = useMemo(
    () =>
      localSelected || view === 'home'
        ? null
        : resolveSystemLibraryProjectId(
            scope,
            selectedProject?.title ?? null,
            scoped,
            boardSettings().projects ?? [],
            catalogue.data?.entries ?? [],
          ),
    [localSelected, view, scope, selectedProject?.title, scoped, catalogue.data],
  );
  useEffect(() => {
    setProjectLibOpen(false);
    setProjectLibQuery('');
  }, [systemLibraryProjectId]);
  const systemLibrary = useMemo(() => {
    if (!systemLibraryProjectId) return null;
    const scopeKey = `project:${systemLibraryProjectId}`;
    const visible = (catalogue.data?.entries ?? []).filter(
      (entry) =>
        inTree(entry) &&
        !(entry.localProjects?.length) &&
        (entry.shelfProject ?? entry.project) === systemLibraryProjectId &&
        (!observer || !entry.private),
    );
    const bySection = new Map<string, CatalogueEntry[]>();
    for (const folder of libraryFoldersRes.data?.folders ?? []) {
      if (folder.project === scopeKey && folder.path && !bySection.has(folder.path)) bySection.set(folder.path, []);
    }
    const unsectioned: CatalogueEntry[] = [];
    for (const entry of visible) {
      const path = entry.folderPath?.trim();
      if (path) {
        const list = bySection.get(path) ?? [];
        list.push(entry);
        bySection.set(path, list);
      } else {
        unsectioned.push(entry);
      }
    }
    const sections = [...bySection.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, items]) => ({ path, entries: items.sort(newestFirst) }));
    return {
      projectId: systemLibraryProjectId,
      spaceHref: `/bibliotheque?space=${encodeURIComponent(scopeKey)}${observer ? '&observer=1' : ''}`,
      sections,
      unsectioned: unsectioned.sort(newestFirst),
      total: visible.length,
    };
  }, [systemLibraryProjectId, catalogue.data, libraryFoldersRes.data, observer]);
  const readable = work.snapshot !== null;
  const noAgentFilter = { sessionId: null, status: null };
  const projectTitle = (id: string) =>
    id === NO_WORK_PROJECT ? w.noProject : knownProjects.find((p) => p.id === id)?.title ?? configProjectTitle(id) ?? id;
  /** A project name as the owner sees it: a local project's own title, else through the name gate. */
  const shownProject = (id: string) => (id === NO_WORK_PROJECT ? w.noProject : titleOf(id, projectTitle(id)));
  const searchable = (e: BoardEntry) =>
    matches(
      text,
      e.ticket.title,
      e.ticket.repository,
      e.ticket.number?.toString(),
      e.ticket.labels.join(' '),
      e.ticket.assignees.join(' '),
      projectTitle(workProjectOf(e) ?? NO_WORK_PROJECT),
      e.status,
      [...(works.get(e.ticket.id)?.agents ?? []), ...(works.get(e.ticket.id)?.returned ?? [])].map((a) => a.name).join(' '),
    );
  const searched = sortTickets(scoped.filter(searchable), sort, (e) => e.ticket, works, noAgentFilter).map((e) => {
    const state = moves.moves.get(moveKey(e.ticket));
    const pending = optimistic.get(e.key) ?? (state?.phase === 'pending' ? { ...e.ticket, status: state.to } : null);
    return pending ? { ...e, ticket: pending, status: pending.status } : e;
  });
  // #209: the List and the header read one set of items. Own to-dos join tickets; a local task never shows twice.
  const isDoneEntry = (e: BoardEntry) => workColumn(e.status) === 'done' || ticketIsClosed(e.ticket);
  const ticketIds = new Set(allEntries.map((e) => e.ticket.id));
  const ownTodos = withoutTicketTwins((requests.data?.rows ?? []).filter((r) => r.kind === 'todo'), ticketIds).rows;
  const todoProject = (r: BoardRequest) => (typeof r.projectId === 'string' ? r.projectId : null);
  const todoVisible = (r: BoardRequest) => !hidden.has(todoProject(r) ?? 'unsorted');
  const todoInScope = (r: BoardRequest) =>
    todoVisible(r) &&
    (scope === 'all' || (scope === 'unsorted' && !todoProject(r)) || scopeTree.has(todoProject(r) ?? ''));
  const scopedTodos = ownTodos.filter(todoInScope);
  const searchedTodos = scopedTodos
    .filter((r) => matches(text, r.title, r.owner?.name, projectTitle(todoProject(r) ?? NO_WORK_PROJECT)))
    .map((r) => {
      // A dropped to-do stays in its new column until the reloaded row carries the new revision.
      const moved = todoStates.get(r.id);
      return moved && moved.revision === r.revision ? { ...r, state: moved.state } : r;
    });
  /** An agent request on a ticket follows the ticket's project area; any other row follows its own project or area. */
  const rowArea = (row: BoardRequest): AreaId | null => {
    const entry = row.ticket ? allEntries.find((e) => e.ticket.id === row.ticket!.id) : allEntries.find((e) => e.ticket.id === row.id);
    return entry ? entryArea(entry, sources) : requestArea(row, sources);
  };
  const uniqueOpen = (items: BoardEntry[]) => new Set(items.filter((e) => !isDoneEntry(e)).map((e) => e.ticket.id)).size;
  const visibleEntries = allEntries.filter((e) => !hidden.has(e.projectId ?? 'unsorted') && !hidden.has(workProjectOf(e) ?? ''));
  // The project switcher's counts: open items in the chosen areas, a ticket in two GitHub projects once.
  const allOpen = uniqueOpen(visibleEntries.filter((e) => areaOk(entryArea(e, sources)))) +
    ownTodos.filter((r) => todoVisible(r) && r.state !== 'done' && areaOk(requestArea(r, sources))).length;
  const chipCounts = new Map<string, number>();
  // #339: an open item also counts on each parent project above its own: the parent's scope shows it.
  const countOn = (id: string) => { for (const at of projectAncestry(localProjects, id)) chipCounts.set(at, (chipCounts.get(at) ?? 0) + 1); };
  for (const e of visibleEntries)
    if (!isDoneEntry(e) && areaOk(entryArea(e, sources))) countOn(workProjectOf(e) ?? NO_WORK_PROJECT);
  for (const r of ownTodos)
    if (todoVisible(r) && r.state !== 'done' && areaOk(requestArea(r, sources))) countOn(todoProject(r) ?? NO_WORK_PROJECT);
  for (const id of favourites)
    if (!chipCounts.has(id) && !hidden.has(id) && knownProjects.some((p) => p.id === id) && areaOk(projectArea(id, sources))) chipCounts.set(id, 0);
  // The selected project always has its menu line, even with no open item.
  if (selectedProject && !chipCounts.has(selectedProject.id)) chipCounts.set(selectedProject.id, 0);
  const chipOrder = (id: string) => (id === NO_WORK_PROJECT ? 2 : favourites.includes(id) ? 0 : 1);
  const chips = [...chipCounts.entries()]
    .map(([id, open]) => ({ id, title: projectTitle(id), open, none: id === NO_WORK_PROJECT }))
    .sort((a, b) => chipOrder(a.id) - chipOrder(b.id) || b.open - a.open || a.title.localeCompare(b.title));
  const rawNames = new Map((snapshot?.sessions ?? []).map((s) => [s.id, s.nativeName ?? s.nativeTitle ?? s.title ?? null]));
  // The workspace's own session names: the work snapshot may be built before the native sessions were read.
  const sessionNames = new Map(
    (snapshot?.sessions ?? []).flatMap((s) => {
      const name = rawAgentName(s);
      return [s.id, ...(s.identity?.aliases ?? [])].map((id) => [id, name] as const);
    }),
  );
  const agentName = (agent: { sessionId: string; name: string; provider: string }) => {
    const known = sessionNames.get(agent.sessionId);
    return known && !/ conversation$/.test(agentLabel(known, agent.provider)) ? agentLabel(known, agent.provider) : agentLabel(agent.name, agent.provider);
  };
  // Board jobs (background sessions, or a first line like "[MASTER_BOARD_NEWSROOM]") are counted, never shown as cards.
  const jobIds = new Set(
    (snapshot?.sessions ?? [])
      .filter((s) => isBackground(s) || [s.nativeName, s.nativeTitle, s.title].some((name) => !!jobTag(name)))
      .flatMap((s) => [s.id, ...(s.identity?.aliases ?? [])]),
  );
  const threadNames = new Map((requests.data?.filters.threads ?? []).map((thread) => [thread.id, thread.name]));

  /* ---------- One view per item: the Board, the List, the filters and the counts read it ---------- */
  const nowDate = new Date(now);
  const dueOf = (due: string | null | undefined, finished: boolean): WorkItemView['due'] => {
    if (!due) return null;
    const mark = dueMark(due, nowDate, finished);
    const words = workDueWords(due, nowDate, t, f).replace(/ · .*$/, '');
    return { words: mark === 'late' ? `${words} · ${w.late.toLowerCase()}` : words, late: mark === 'late', today: mark === 'today' };
  };
  const ticketView = (entry: BoardEntry): WorkItemView => {
    const tw = works.get(entry.ticket.id), lead = agentMark(tw);
    const projectId = workProjectOf(entry) ?? NO_WORK_PROJECT, finished = isDoneEntry(entry);
    const github = entry.ticket.source === 'github' && entry.ticket.number != null ? entry.ticket.number : null;
    const agents = [...(tw?.agents ?? []), ...(tw?.returned ?? [])];
    const names = [...new Set([...(lead.lead ? [agentName(lead.lead)] : []), ...agents.map(agentName)])];
    return {
      key: entry.key,
      item: { kind: 'ticket', key: entry.key, column: workColumn(entry.status), entry },
      title: entry.ticket.title,
      column: workColumn(entry.status),
      done: finished,
      waiting: !!tw?.requests.some((r) => r.status === 'open'),
      projectId,
      projectName: shownProject(projectId),
      agent: lead.lead ? { lead: lead.lead, helpers: lead.helpers, mark: lead.mark, name: agentName(lead.lead) } : null,
      due: dueOf(entry.ticket.due, finished),
      github,
      href: withItem(address(null), entry.key),
      fields: entryPrivacyFields(entry),
      facts: {
        project: projectId,
        area: entryArea(entry, sources) ?? 'to-sort',
        agents: names,
        state: lead.mark,
        source: entry.ticket.source === 'github' ? 'github' : 'local',
        due: dueMark(entry.ticket.due, nowDate, finished),
        threads: entry.ticket.threadIds ?? [],
      },
    };
  };
  const todoView = (row: BoardRequest): WorkItemView => {
    const [item] = boardItems([], [row]) as (WorkBoardItem & { kind: 'todo' })[];
    const projectId = todoProject(row) ?? NO_WORK_PROJECT, finished = row.state === 'done';
    return {
      key: item.key,
      item,
      title: row.title,
      column: item.column,
      done: finished,
      waiting: false,
      projectId,
      projectName: shownProject(projectId),
      agent: null,
      due: dueOf(row.due, finished),
      github: null,
      href: withItem(address(null), item.key),
      fields: [row],
      facts: {
        project: projectId,
        area: requestArea(row, sources) ?? 'to-sort',
        agents: [],
        state: 'none',
        source: 'local',
        due: dueMark(row.due, nowDate, finished),
        threads: [...new Set([...(row.thread ? [row.thread] : []), ...(row.threadIds ?? [])])],
      },
    };
  };
  const baseViews: WorkItemView[] = snapshot ? [...searched.map(ticketView), ...searchedTodos.map(todoView)] : [];
  type CardAgentMeta = WorkAgentFilterableItem & {
    model: string | null;
    elapsed: string | null;
    activeRunLabel: string | null;
    activeRunStatus: string | null;
  };
  const agentMetaByKey = new Map<string, CardAgentMeta>();
  for (const v of baseViews) {
    if (v.item.kind === 'ticket') {
      const entry = v.item.entry;
      const tw = works.get(entry.ticket.id);
      const activeRun = latestRunByTicket.get(entry.ticket.id) ?? null;
      const allTicketAgents = [...(tw?.agents ?? []), ...(tw?.returned ?? []), ...(tw?.endedAgents ?? [])];
      const activity = classifyAgentActivity({
        mark: v.facts.state,
        waiting: v.waiting,
        activeRunStatus: activeRun?.status ?? null,
      });
      const providers = detectItemProviders({
        agents: allTicketAgents,
        agentNames: v.facts.agents,
        activeRun: activeRun
          ? {
              provider: activeRun.modelSelection?.provider ?? null,
              model: activeRun.modelSelection?.model ?? null,
              targetLabel: activeRun.targetLabel,
            }
          : null,
      });
      const threadLabels = v.facts.threads.map((id) => threadNames.get(id) ?? id).filter(Boolean);
      const agentNamesList = activeRun?.targetLabel && !v.facts.agents.includes(activeRun.targetLabel)
        ? [...v.facts.agents, activeRun.targetLabel]
        : v.facts.agents;
      const hasAgent = agentNamesList.length > 0 || !!activeRun || v.facts.state !== 'none';
      const leadModel = modelLabel(v.agent?.lead.model ?? activeRun?.modelSelection?.model ?? null);
      const sinceIso = activeRun?.dispatchedAt ?? activeRun?.createdAt ?? v.agent?.lead.since ?? v.agent?.lead.assignment.updatedAt ?? null;
      agentMetaByKey.set(v.key, {
        key: v.key,
        done: v.done,
        activity,
        hasAgent,
        providers,
        agentNames: agentNamesList,
        threadLabels,
        model: leadModel,
        elapsed: activity === 'working' ? formatElapsedCompact(sinceIso, now) : null,
        activeRunLabel: activeRun?.targetLabel ?? null,
        activeRunStatus: activeRun?.status ?? null,
      });
    } else {
      const row = v.item.row;
      const activeRun = latestRunByTicket.get(row.id) ?? null;
      const activity = classifyAgentActivity({
        mark: 'none',
        waiting: false,
        activeRunStatus: activeRun?.status ?? null,
      });
      const agentNamesList = [
        ...(row.owner?.name ? [row.owner.name] : []),
        ...(activeRun?.targetLabel && activeRun.targetLabel !== row.owner?.name ? [activeRun.targetLabel] : []),
      ];
      const providers = detectItemProviders({
        agentNames: agentNamesList,
        activeRun: activeRun
          ? {
              provider: activeRun.modelSelection?.provider ?? null,
              model: activeRun.modelSelection?.model ?? null,
              targetLabel: activeRun.targetLabel,
            }
          : null,
      });
      const threadLabels = v.facts.threads.map((id) => threadNames.get(id) ?? id).filter(Boolean);
      const sinceIso = activeRun?.dispatchedAt ?? activeRun?.createdAt ?? null;
      agentMetaByKey.set(v.key, {
        key: v.key,
        done: v.done,
        activity,
        hasAgent: agentNamesList.length > 0 || !!activeRun,
        providers,
        agentNames: agentNamesList,
        threadLabels,
        model: modelLabel(activeRun?.modelSelection?.model ?? null),
        elapsed: activity === 'working' ? formatElapsedCompact(sinceIso, now) : null,
        activeRunLabel: activeRun?.targetLabel ?? null,
        activeRunStatus: activeRun?.status ?? null,
      });
    }
  }
  const filteredBeforeAgent = baseViews.filter((v) => matchesFilters(v.facts, filters));
  const agentCatalogPool = filteredBeforeAgent
    .filter((v) => !v.done || done === 'shown')
    .map((v) => agentMetaByKey.get(v.key)!);
  const agentCatalog = buildAgentFilterCatalog(agentCatalogPool);
  const activityCounts = agentCatalog.counts;
  const views = agentFilter
    ? filteredBeforeAgent.filter((v) => matchesWorkAgentFilter(agentMetaByKey.get(v.key)!, agentFilter))
    : filteredBeforeAgent;
  const entries = views.flatMap((v) => (v.item.kind === 'ticket' ? [v.item.entry] : []));
  const openViews = views.filter((v) => !v.done);
  const lateCount = openViews.filter((v) => v.facts.due === 'late').length;
  const todayCount = openViews.filter((v) => v.facts.due === 'today').length;
  const agentsAll = work.snapshot
    ? stripAgents(work.snapshot, now, {
        scopeTicketIds: new Set(entries.filter((e) => done === 'shown' || workColumn(e.status) !== 'done').map((e) => e.ticket.id)),
        rawName: (id) => rawNames.get(id) ?? null,
        isJob: (id) => jobIds.has(id),
        nameOf: (id) => sessionNames.get(id) ?? null,
      })
    : [];
  const { agents: threadAgents, jobs: jobCount } = splitJobs(agentsAll);
  const strip = stripSummary(threadAgents, privacy.reveal);
  const working = strip.counts.working;
  const selected = selectedId
    ? (index.tickets.get(selectedId) ?? ticketByRef(index.tickets.values(), selectedId))
    : null;
  const selectedEntry = selected
    ? (allEntries.find(
        (e) =>
          e.ticket.id === selected.id &&
          (query.get('membership')
            ? e.projectId === query.get('membership')
            : scope === 'all' || e.projectId === scope),
      ) ?? allEntries.find((e) => e.ticket.id === selected.id))
    : null;
  const openItemKey = itemParam(window.location.search);
  const activeFilters = filterCount(filters);
  const extraFilters = !!(text || activeFilters || agentFilter);
  const fr = t.locale.startsWith('fr');
  const agentFilterDisplayLabel = formatAgentFilterLabel(agentFilter, t.locale, (name) => privateName(name, 'agent'));
  usePublishPage({
    kind: 'tickets',
    project: scopeParam,
    ticketId: selectedId,
    list: listScope([...new Set(entries.map((e) => e.ticket.id))], new Set(entries.map((e) => e.ticket.id)).size, {
      view,
      project: scope,
      search: text,
      group,
      filters: [
        ...Object.entries(filters).map(([key, values]) => `${key}:${values!.join('|')}`),
        ...(agentFilter ? [`work-agent:${agentFilter.kind}:${agentFilter.value}`] : []),
      ].join(' ') || null,
    }),
  });
  function address(id: string | null, project: string | null = scopeId, nextView: WorkViewName | 'home' = view) {
    const local = !id && nextView === 'home' ? findLocalProject(localProjects, project) : undefined;
    if (local) return projectHomePath(local) + (observer ? '?observer=1' : '');
    const url = new URL(paths.tickets(id, project), window.location.origin);
    if (nextView === 'home') nextView = listView;
    url.searchParams.set('vue', nextView);
    if (observer) url.searchParams.set('observer', '1');
    return url.pathname + url.search;
  }
  /**
   * A card or a row opens the item's page in the side peek: `?item=<entry key>` on this same view (15/11). The old
   * ticket sheet keeps its `/tickets/<id>` address for links from elsewhere.
   */
  function openItem(item: WorkItemView) {
    if (Date.now() < suppressClickUntil.current) return;
    navigate(item.href);
  }
  function switchView(next: WorkViewName | 'home') {
    setTransientView(next === 'suggestions' ? 'suggestions' : null);
    if (next !== 'home' && next !== 'suggestions') saveView(next);
    // #337: Asked's filters (label, its own states) mean nothing on the other views, and theirs nothing on Asked.
    if ((next === 'asked') !== (view === 'asked')) {
      setFilters({});
      setAgentFilter(null);
    }
    navigate(address(next === 'home' ? null : selectedId, scopeId, next));
  }
  function refresh() {
    projects.reload();
    requests.reload();
    void afterMutation();
  }
  function newTask() {
    setFailure(false);
    setNewKind('task');
  }
  function newProject(areaId = '') {
    setNewArea(areaId);
    setFailure(false);
    setNewKind('project');
  }
  function toggleAgents() {
    writeLocal('master-board.work.agents-fold', agentsOpen ? 'closed' : 'open');
    setAgentsOpen(!agentsOpen);
  }
  function clear() {
    setText('');
    setFilters({});
    setAgentFilter(null);
  }
  async function visibility(id: string, value: boolean) {
    if (observer) return;
    try {
      await api.workProjectVisibility(id, value);
      projects.reload();
      if (value && scope === id) navigate(address(null, null));
    } catch {
      setFailure(true);
    }
  }
  async function createProject(name: string, areaId: string) {
    if (observer) return;
    const p = await api.createWorkProject(name);
    if (areaId) await api.workProjectArea(p.id, areaId === 'to-sort' ? null : (areaId as AreaId));
    projects.reload();
    navigate(p.slug ? projectHomePath(p) : address(null, p.id, 'board'));
  }
  async function createTask(input: NewTaskInput) {
    if (observer) return;
    // A local task by default. Opening a GitHub issue from the Board is not available yet.
    const task = await api.createTask(input.title, input.body, { localProjectId: input.projectId || null, due: input.due || null });
    await afterMutation();
    requests.reload();
    if (input.run === 'pick') {
      const projTitle = (projects.data?.projects ?? []).find((pr) => pr.id === input.projectId)?.title ?? null;
      setRunDraft({
        ticketId: task.id,
        title: task.title,
        body: task.body,
        projectName: projTitle,
        due: input.due || null,
      });
      return;
    }
    navigate(address(task.id, input.projectId || null));

  }
  /** Quick add: a local task in this column's status, in the lane's or the scope's local project. It stays on the board. */
  async function quickAdd(title: string, column: string, projectId: string | null) {
    if (observer) return;
    const status = quickAddStatus(column) ?? 'To do';
    const task = await api.createTask(title, '', { localProjectId: projectId, due: null });
    if (task.status !== status) await api.updateTask(task.id, { status });
    await afterMutation();
    requests.reload();
  }
  async function createNote(text: string) {
    if (observer) return;
    await api.noteCreate({ requestId: requestId(), text });
  }
  async function move(entry: BoardEntry, to: string) {
    if (observer || moves.moves.get(moveKey(entry.ticket))?.phase === 'pending') return;
    const before = entry.ticket;
    // Start the move first: its "pending" note is set before the tile's transition, never after a fast reply.
    const saving = moves.move(before, to);
    // `morph` runs its update later, inside the view transition. A fast reply can settle before it: the token keeps
    // that late update from placing the card again, which would pin it in this column after Undo or a reload.
    const token = {};
    optimisticTokens.current.set(entry.key, token);
    morph(() => {
      if (optimisticTokens.current.get(entry.key) === token) setOptimistic((old) => new Map(old).set(entry.key, { ...before, status: to }));
    });
    const confirmed = await saving;
    const settle = () => {
      if (optimisticTokens.current.get(entry.key) === token) optimisticTokens.current.delete(entry.key);
      setOptimistic((old) => {
        const next = new Map(old);
        next.delete(entry.key);
        return next;
      });
    };
    // A confirmed move stays where it was dropped: no transition, so the next drag is not swallowed (#218).
    if (confirmed) settle(); else morph(settle);
    if (confirmed) requests.reload();
  }
  async function moveTodo(row: BoardRequest, next: BoardRequest['state']) {
    const pending = todoStates.get(row.id);
    if (observer || row.state === next || (pending && pending.revision === row.revision && pending.state !== row.state)) return;
    morph(() => setTodoStates((old) => new Map(old).set(row.id, { state: next, revision: row.revision })));
    try {
      await api.workBoardTodo({ action: 'update', requestId: requestId(), id: row.id, expectedRevision: row.revision, state: next });
      requests.reload();
      void afterMutation();
    } catch {
      morph(() => setTodoStates((old) => { const map = new Map(old); map.delete(row.id); return map; }));
      setFailure(true);
    }
  }
  function endDrag() {
    setDraggedKey(null);
    setOverLane(null);
    suppressClickUntil.current = Date.now() + 250;
  }
  useEffect(() => {
    setLimit(40);
  }, [scope, view, text, filters, agentFilter, group]);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isTypingTarget(event.target) ||
        document.querySelector('dialog[open],[role="menu"],[role="dialog"]')
      )
        return;
      if (event.key === 'Escape' && selectedId) {
        event.preventDefault();
        navigate(address(null));
        return;
      }
      const shortcuts: Record<string, WorkViewName> = { b: 'board', a: 'agents', L: 'list', t: 'todos', o: 'overview' };
      if (shortcuts[event.key]) {
        event.preventDefault();
        switchView(shortcuts[event.key]);
        return;
      }
      if (event.key === 'n' && !observer) {
        event.preventDefault();
        newTask();
        return;
      }
      if (event.key === '/') {
        event.preventDefault();
        root.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus();
        return;
      }
      if (['h', 'l', 'ArrowLeft', 'ArrowRight'].includes(event.key) && view === 'board') {
        const lanes = [...(root.current?.querySelectorAll<HTMLElement>('.work-lane') ?? [])],
          current = document.activeElement?.closest('.work-lane'),
          index = lanes.indexOf(current as HTMLElement);
        const next =
          lanes[
            Math.max(0, Math.min(lanes.length - 1, index + (event.key === 'l' || event.key === 'ArrowRight' ? 1 : -1)))
          ];
        const at = current ? [...current.querySelectorAll('[data-work-card]')].indexOf(document.activeElement!) : 0;
        const cards = [...(next?.querySelectorAll<HTMLAnchorElement>('[data-work-card]') ?? [])];
        const target = cards[Math.max(0, Math.min(at, cards.length - 1))];
        if (target) {
          event.preventDefault();
          target.focus();
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        return;
      }
      if (!['j', 'k', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      const cards = [...(root.current?.querySelectorAll<HTMLAnchorElement>('[data-work-card]') ?? [])];
      if (!cards.length) return;
      event.preventDefault();
      const at = cards.indexOf(document.activeElement as HTMLAnchorElement);
      const next = Math.max(
        0,
        Math.min(cards.length - 1, at + (event.key === 'j' || event.key === 'ArrowDown' ? 1 : -1)),
      );
      cards[next].focus();
      cards[next].scrollIntoView({ block: 'nearest' });
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const workBrief = useWorkBrief(null, 120_000);
  if (!snapshot) return null;
  const radio = (key: string, label: string, checked: boolean, onSelect: () => void, open?: number, icon?: ReactNode): MenuEntry => ({
    kind: 'radio',
    key,
    label,
    checked,
    onSelect,
    icon,
    ...(open ? { tag: String(open) } : {}),
  });
  // #291: the project switcher. All projects (lanes by default), then each project with its open count.
  const scopeEntries: MenuEntry[] = [
    radio('all', w.square.allProjects, scope === 'all', () => chooseProject('all'), allOpen, <i className="wp-pdot wp-pdot--all" />),
    // Projects with open work in this area first (favourites, then by count), then the other known projects.
    ...[
      ...chips.filter((c) => !c.none),
      ...knownProjects
        // A GitHub project mirrored by a configured project (#236) is already listed under that project's name.
        .filter((p) => !hidden.has(p.id) && !chips.some((c) => c.id === p.id || c.title === p.title) && !p.id.startsWith(CONFIG_PROJECT))
        .map((p) => ({ id: p.id, title: p.title, open: 0 })),
    ].map((p) => radio(p.id, titleOf(p.id, p.title), scope === p.id, () => chooseProject(p.id), p.open, <ProjectDot id={p.id} />)),
    radio('unsorted', w.noProject, scope === 'unsorted', () => chooseProject(NO_WORK_PROJECT), chipCounts.get(NO_WORK_PROJECT), <ProjectDot id={NO_WORK_PROJECT} />),
    ...(!observer
      ? [
          { kind: 'separator', key: 'sep' } as MenuEntry,
          { kind: 'item', key: 'new', label: w.newProject, onSelect: () => newProject() } as MenuEntry,
        ]
      : []),
    ...(scope !== 'all' && !observer
      ? [{ kind: 'item', key: 'hide', label: w.hide, onSelect: () => void visibility(scope, true) } as MenuEntry]
      : []),
    ...(hidden.size
      ? [
          {
            kind: 'submenu',
            key: 'hidden',
            label: `${w.hidden} (${hidden.size})`,
            entries: [...hidden].map((id) => ({
              kind: 'item',
              key: id,
              label: titleOf(id, knownProjects.find((p) => p.id === id)?.title ?? (id === 'unsorted' ? w.unsorted : id)),
              disabled: observer,
              onSelect: () => void visibility(id, false),
            })),
          } as MenuEntry,
        ]
      : []),
  ];

  /* ---------- Filter options: counted over the items in scope, before the filters ---------- */
  const count = (values: (v: WorkItemView) => string[]) => {
    const counts = new Map<string, number>();
    for (const v of baseViews) if (!v.done || done === 'shown') for (const value of new Set(values(v))) counts.set(value, (counts.get(value) ?? 0) + 1);
    return counts;
  };
  const agentSample = new Map<string, WorkItemView['agent']>();
  for (const v of baseViews) if (v.agent && !agentSample.has(v.agent.name)) agentSample.set(v.agent.name, v.agent);
  const optionList = (counts: Map<string, number>, label: (value: string) => string, order?: readonly string[], icon?: (value: string) => ReactNode): FilterOption[] =>
    [...counts.entries()]
      .sort((a, b) => (order ? order.indexOf(a[0]) - order.indexOf(b[0]) : (a[0] === 'none' ? 1 : 0) - (b[0] === 'none' ? 1 : 0) || b[1] - a[1] || label(a[0]).localeCompare(label(b[0]))))
      .map(([value, n]) => ({ value, label: label(value), count: n, icon: icon?.(value) }));
  const labelOf = (key: WorkFilterKey, value: string): string =>
    key === 'project' ? shownProject(value)
      : key === 'area' ? w.areas[(value === 'to-sort' ? 'to-sort' : value) as AreaId | 'to-sort']
        : key === 'agent' ? (value === 'none' ? p.noAgent : privateName(value, 'agent'))
          : key === 'state' ? p.states[value as AgentMark] ?? value
            : key === 'source' ? p.sources[value as 'github' | 'local'] ?? value
              : key === 'due' ? p.dues[value as DueMark] ?? value
                : value === 'none' ? p.noThread : privateName(threadNames.get(value) ?? value);
  const agentIcon = (value: string) => {
    const sample = agentSample.get(value);
    if (!sample) return <span className="wp-mi__icon" aria-hidden="true" />;
    const entry = crewEntries.find((e) => e.sessionId === sample.lead.sessionId || e.sessionId === sample.lead.root.sessionId);
    return <AgentCharacter appearance={entry?.appearance ?? defaultAppearance(entry)} family={family} size={18} />;
  };
  const threadCounts = count((v) => v.facts.threads.length ? v.facts.threads : []);
  const filterOptions: FilterOptions = {
    project: optionList(count((v) => [v.facts.project]), (value) => labelOf('project', value), undefined, (value) => <ProjectDot id={value} />),
    area: optionList(count((v) => [v.facts.area]), (value) => labelOf('area', value), [...AREA_IDS, 'to-sort']),
    agent: optionList(count((v) => v.facts.agents.length ? v.facts.agents : ['none']), (value) => labelOf('agent', value), undefined, agentIcon),
    state: optionList(count((v) => [v.facts.state]), (value) => labelOf('state', value), ['working', 'waiting', 'ready', 'paused', 'blocked', 'unknown', 'finished', 'none']),
    source: optionList(count((v) => [v.facts.source]), (value) => labelOf('source', value), ['github', 'local']),
    due: optionList(count((v) => [v.facts.due]), (value) => labelOf('due', value), ['late', 'today', 'week', 'later', 'none']),
    thread: threadCounts.size ? optionList(threadCounts, (value) => labelOf('thread', value)) : [],
  };
  // To-dos view: its own rows answer Agent, Thread and Due (the former Agents, Work threads and Date menus).
  const todoRows = (requests.data?.rows ?? []).filter((row) => todoVisible(row));
  const todoFacts = (row: BoardRequest) => ({
    area: [rowArea(row) ?? 'to-sort'],
    agent: row.owner ? [row.owner.name] : ['none'],
    thread: [...new Set([...(row.thread ? [row.thread] : []), ...(row.threadIds ?? [])])],
    due: [dueMark(row.due, nowDate, row.state === 'done')],
  });
  const todoCount = (key: 'area' | 'agent' | 'thread' | 'due') => {
    const counts = new Map<string, number>();
    for (const row of todoRows) for (const value of todoFacts(row)[key]) counts.set(value, (counts.get(value) ?? 0) + 1);
    return counts;
  };
  const todoOptions: FilterOptions = {
    area: optionList(todoCount('area'), (value) => labelOf('area', value), [...AREA_IDS, 'to-sort']),
    agent: optionList(todoCount('agent'), (value) => (value === 'none' ? ownerName(w.you) : privateName(value, 'agent'))),
    thread: optionList(todoCount('thread'), (value) => labelOf('thread', value)),
    due: optionList(todoCount('due'), (value) => labelOf('due', value), ['late', 'today', 'week', 'later', 'none']),
  };
  const todoMatches = (row: BoardRequest) => {
    const facts = todoFacts(row);
    return (['area', 'agent', 'thread', 'due'] as const).every((key) => !filters[key]?.length || facts[key].some((value) => filters[key]!.includes(value)));
  };
  // #337: Work › Asked: every task he gave an agent. Its filters are Agent, Label, Project and State; the header's search
  // and the project switcher narrow it too.
  const askedAll = asked.data?.rows ?? [];
  const askedProject = (row: AskedRow): string => {
    if (row.kind === 'todo') return row.projectId ?? NO_WORK_PROJECT;
    const entry = allEntries.find((e) => e.ticket.id === row.ticketId);
    return entry ? workProjectOf(entry) ?? NO_WORK_PROJECT : NO_WORK_PROJECT;
  };
  const askedFacts = (row: AskedRow) => ({ agent: [row.agent?.name ?? 'none'], label: [row.label ?? 'none'], project: [askedProject(row)], state: [row.state] });
  const askedScoped = askedAll.filter((row) => scope === 'all' || askedProject(row) === (scope === 'unsorted' ? NO_WORK_PROJECT : scope));
  const askedCount = (key: 'agent' | 'label' | 'project' | 'state') => {
    const counts = new Map<string, number>();
    for (const row of askedScoped) for (const value of askedFacts(row)[key]) counts.set(value, (counts.get(value) ?? 0) + 1);
    return counts;
  };
  const askedLabel = (key: WorkFilterKey, value: string): string =>
    key === 'label' ? (value === 'none' ? w.todoMenu.noLabel : value)
      : key === 'state' ? w.askedPage.states[value as AskedState] ?? value
        : key === 'project' ? (value === NO_WORK_PROJECT ? w.noProject : titleOf(value, projectTitle(value)))
          : key === 'agent' ? (value === 'none' ? p.noAgent : privateName(value, 'agent')) : labelOf(key, value);
  const askedOptions: FilterOptions = {
    agent: optionList(askedCount('agent'), (value) => askedLabel('agent', value)),
    label: optionList(askedCount('label'), (value) => askedLabel('label', value), [...(asked.data?.labels ?? []), 'none']),
    project: optionList(askedCount('project'), (value) => askedLabel('project', value), undefined, (value) => <ProjectDot id={value} />),
    state: optionList(askedCount('state'), (value) => askedLabel('state', value), ['open', 'in-progress', 'done', 'closed']),
  };
  const askedRows = askedScoped.filter((row) => {
    const facts = askedFacts(row);
    return (['agent', 'label', 'project', 'state'] as const).every((key) => !filters[key]?.length || facts[key].some((value) => filters[key]!.includes(value)))
      && matches(text, row.title, row.agent?.name, row.label, row.ticket?.number?.toString(), askedLabel('project', askedProject(row)));
  });
  const askedKey = (row: AskedRow) => row.kind === 'todo' ? `todo-row:${row.id}` : allEntries.find((e) => e.ticket.id === row.ticketId)?.key ?? row.id;
  const filterKeys: readonly WorkFilterKey[] = view === 'todos' ? ['area', 'agent', 'thread', 'due'] : view === 'asked' ? ['agent', 'label', 'project', 'state']
    : ['project', 'area', 'agent', 'state', 'source', 'due', 'thread'];
  const chipLabel = (key: WorkFilterKey, value: string) => view === 'asked' ? askedLabel(key, value)
    : view === 'todos' && key === 'agent' && value === 'none' ? ownerName(w.you) : labelOf(key, value);

  /* ---------- Board ---------- */
  const columnName = (id: string) =>
    id === `other:${UNREAD_PROJECT_STATUS}`
      ? w.unread
      : WORK_COLUMNS.includes(id as (typeof WORK_COLUMNS)[number])
        ? w[id as (typeof WORK_COLUMNS)[number]]
        : id.slice(6);
  const statusOrder = statusColumns(views.map((v) => v.column));
  const doneOpen = done === 'shown';
  const canDrag = !observer && group === 'status';
  // #291: All projects shows the project lanes by default; one project shows its own board, without lanes.
  const lanesOn = rows === 'project' && group === 'status' && scope === 'all';
  const scopeLocal = localProjects.some((l) => l.id === scope) ? scope : null;
  /** The local project a quick add writes to: the lane's project when it is local, else the scope's. */
  const quickProject = (lane: string) => (localProjects.some((l) => l.id === lane) ? lane : lane === NO_WORK_PROJECT ? null : scopeLocal);
  const groupKey = (v: WorkItemView): string =>
    group === 'project' ? v.projectId : group === 'agent' ? v.agent?.name ?? 'none' : group === 'area' ? v.facts.area : v.column;
  const keyName = (key: string) =>
    group === 'project' ? shownProject(key) : group === 'agent' ? labelOf('agent', key) : group === 'area' ? labelOf('area', key) : columnName(key);
  /** The open columns of the current grouping, in order. Done is separate: it folds into a strip. */
  function openColumns(items: WorkItemView[]): BoardColumn[] {
    if (group === 'status') return statusOrder.filter((c) => c !== 'done').map((id) => ({ id, name: columnName(id), ring: id, items: items.filter((v) => v.column === id) }));
    const open = items.filter((v) => !v.done);
    const keys = [...new Set(open.map(groupKey))];
    const rank = (key: string) => group === 'area' ? [...AREA_IDS, 'to-sort'].indexOf(key) : 0;
    keys.sort((a, b) => rank(a) - rank(b) || (a === 'none' || a === NO_WORK_PROJECT ? 1 : 0) - (b === 'none' || b === NO_WORK_PROJECT ? 1 : 0)
      || open.filter((v) => groupKey(v) === b).length - open.filter((v) => groupKey(v) === a).length || keyName(a).localeCompare(keyName(b)));
    return keys.map((id) => ({ id, name: keyName(id), dot: group === 'project' ? id : undefined, items: open.filter((v) => groupKey(v) === id) }));
  }
  const doneItems = (items: WorkItemView[]) => group === 'status' ? items.filter((v) => v.column === 'done') : items.filter((v) => v.done);
  const dragged = views.find((v) => v.key === draggedKey);
  const dropReason = (item: WorkBoardItem, column: string) =>
    item.kind === 'ticket' ? laneMove(item.entry, column).reason : todoMove(item.row, column).reason;

  // One project, or one lane per project: the project name on each card says nothing more (#291).
  const cardShowsProject = cardProps.project && !(view === 'board' && (lanesOn || scope !== 'all'));
  // #339: in a parent's scope, a sub-project's card keeps its project name.
  const cardShowsSub = (v: WorkItemView) => cardProps.project && !lanesOn && scope !== 'all' && scope !== 'unsorted' && v.projectId !== scope;
  const agentNames: CardAgentNames = { name: agentName, crew: crewEntries, family };
  function openCardMenu(v: WorkItemView, anchor: Anchor) {
    setCardMenu({ key: v.key, anchor });
  }
  /** #508 B: what he must look at (a delivery for him, in To validate), or who validated it (an agent). One quiet line. */
  function cardValidation(validation: WorkTicketValidation | undefined, column: string) {
    if (!validation) return null;
    if (validation.by === 'owner') return validation.look && column === 'review' ? <span className="wp-card__look" data-look="" title={validation.look}>{validation.look}</span> : null;
    const words = validation.state === 'validated' ? w.validatedByAgent : validation.state === 'returned' ? w.returnedByAgent : w.toValidateByAgent;
    return <span className="wp-card__look wp-card__look--agent" data-agent-validation={validation.state} title={validation.summary ?? words}>{words}</span>;
  }
  function taskTargetOf(v: WorkItemView): TaskDeleteTarget | null {
    if (v.item.kind === 'todo') return deletableTask(v.item.row.id, v.item.row.title, v.item.row.revision);
    return deletableTask(v.item.entry.ticket.id, v.item.entry.ticket.title);
  }
  function quoteItemInChat(v: WorkItemView) {
    if (observer) return;
    const detail =
      v.item.kind === 'ticket'
        ? buildTicketQuoteDispatch({
            ticketId: v.item.entry.ticket.id,
            number: v.item.entry.ticket.number ?? null,
            title: v.item.entry.ticket.title,
            projectName: v.projectName || v.item.entry.project?.title || null,
            status: v.item.entry.status,
            repository: v.item.entry.ticket.repository ?? null,
            summary: v.item.entry.ticket.body ?? null,
            body: v.item.entry.ticket.body ?? null,
            path: v.href,
            url: v.item.entry.ticket.url ?? null,
            workTicket: works.get(v.item.entry.ticket.id) ?? null,
          })
        : buildTicketQuoteDispatch({
            ticketId: v.item.row.id,
            number: v.item.row.ticket?.number ?? null,
            title: v.item.row.title,
            projectName: v.projectName || v.item.row.domain || null,
            status: v.item.row.state,
            summary: [v.item.row.why, v.item.row.doneWhen].filter(Boolean).join(' · ') || null,
            body: [v.item.row.why, v.item.row.doneWhen].filter(Boolean).join('\n') || null,
            path: v.href,
            url: null,
            workTicket: null,
            createdBy: v.item.row.createdBy ?? null,
          });
    // talkToAgentWithContext routes kind:'ticket' straight to openTicketDispatchInChat once,
    // matching creatorAgent / recommendedAgent against live T3 threads without forcing a raw sessionId.
    talkToAgentWithContext(detail.attachment);
  }
  function cardFor(v: WorkItemView) {
    const entry = v.item.kind === 'ticket' ? v.item.entry : null;
    const delTarget = observer ? null : taskTargetOf(v);
    const pending = entry ? moves.moves.get(moveKey(entry.ticket))?.phase === 'pending' : false;
    const draggable = canDrag && !pending;
    // #291: every active agent of the ticket, sub-agents first. A ticket whose agents all ended keeps its last agent line.
    const active = entry && cardProps.agent ? cardAgents(works.get(entry.ticket.id)) : [];
    const meta = agentMetaByKey.get(v.key);
    const activity: WorkAgentActivityBucket = meta?.activity ?? 'none';
    const needsYou = v.waiting || activity === 'needs_you';
    const props = [
      (cardShowsProject || cardShowsSub(v)) && <span key="p" className="wp-prop wp-prop--proj"><ProjectDot id={v.projectId} /><span>{v.projectName}</span></span>,
      cardProps.source && v.github !== null && <span key="s" className="wp-prop wp-src" title={w.square.githubIssue(v.github)}><GithubMark />#{v.github}</span>,
      cardProps.due && v.due && <span key="d" className={`wp-prop wp-due${v.due.late ? ' is-late' : v.due.today ? ' is-today' : ''}`}>{v.due.words}</span>,
    ].filter(Boolean);
    const cardStateClass =
      activity === 'working'
        ? ' wb-card--working'
        : activity === 'blocked'
          ? ' wb-card--blocked'
          : activity === 'finished'
            ? ' wb-card--finished'
            : '';
    return (
      <PrivateGuard key={v.key} fields={v.fields}>
        <Card
          className={`work-card wp-card${needsYou ? ' has-you' : ''}${cardStateClass}${v.done ? ' is-done' : ''}${draggedKey === v.key ? ' is-dragging' : ''}${openItemKey === v.key ? ' is-selected' : ''}`}
          style={transitionStyle(v.key)}
          data-entry={v.key}
          data-agent-activity={activity}
          {...(v.item.kind === 'todo' ? { 'data-todo': v.item.row.id } : {})}
          draggable={draggable}
          onDragStart={(event) => {
            if (!draggable || (event.target as HTMLElement).closest('button')) { event.preventDefault(); return; }
            event.dataTransfer.clearData();
            event.dataTransfer.setData('application/x-master-board-work', v.key);
            event.dataTransfer.effectAllowed = 'move';
            liftImage(event);
            setDraggedKey(v.key);
            suppressClickUntil.current = Infinity;
          }}
          onDragEnd={endDrag}
          {...(delTarget ? { 'data-deletable-card': '' } : {})}
          onContextMenu={(event) => {
            if ((event.target as HTMLElement).closest('input, textarea, [contenteditable]')) return;
            event.preventDefault();
            event.stopPropagation();
            const keyboard = event.clientX === 0 && event.clientY === 0;
            openCardMenu(v, keyboard ? anchorOf(event.currentTarget) : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY });
          }}
        >
          <a
            draggable={false}
            href={v.href}
            className="work-card__open wp-card__open"
            data-work-card
            {...(entry ? { 'data-ticket': entry.ticket.id } : {})}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.button !== 0) return;
              event.preventDefault();
              openItem(v);
            }}
          >
            <h2 className="work-card__title wp-card__t">{v.title}</h2>
            {cardValidation(entry ? works.get(entry.ticket.id)?.validation : undefined, v.column)}
            {(() => {
              const runTicketId = entry ? entry.ticket.id : v.item.kind === 'todo' ? v.item.row.id : null;
              const activeRun = runTicketId ? latestRunByTicket.get(runTicketId) : null;
              if (!activeRun || (activeRun.status !== 'scheduled' && activeRun.status !== 'dispatched' && activeRun.status !== 'running' && activeRun.status !== 'failed')) return null;
              const isSched = activeRun.status === 'scheduled';
              const isFailed = activeRun.status === 'failed';
              return (
                <span className={`wp-card__run-badge${isSched ? ' is-scheduled' : isFailed ? ' is-failed' : ' is-running'}`} data-card-run-status={activeRun.status}>
                  {isSched ? <Clock size={11} aria-hidden="true" /> : isFailed ? <AlertCircle size={11} aria-hidden="true" /> : <i className="wp-dot wp-dot--live" aria-hidden="true" />}
                  <span>
                    {isSched && activeRun.scheduledFor
                      ? `${new Date(activeRun.scheduledFor).toLocaleString(t.locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${activeRun.targetLabel}`
                      : isFailed
                        ? `${fr ? 'Erreur' : 'Error'} · ${activeRun.targetLabel}`
                        : `${fr ? 'En cours' : 'Working'} · ${activeRun.targetLabel}${meta?.elapsed ? ` · ${meta.elapsed}` : ''}`}
                  </span>
                </span>
              );
            })()}
            {props.length > 0 && <span className="wp-props">{props}</span>}
            {cardProps.agent && v.agent && !active.length && (
              <div className={`wb-card-agent wb-card-agent--${activity}`}>
                <span className="wp-chars">
                  <AgentCharacter appearance={appearanceOf(v.agent.lead, v.agent.lead, crewEntries)} family={family} state={teamState(v.agent.mark)} size={16} />
                </span>
                <span className={`wb-badge wb-badge--${activity}`}>
                  {activity === 'working' ? (
                    <i className="wp-dot wp-dot--live" aria-hidden="true" />
                  ) : activity === 'needs_you' ? (
                    <i className="wp-dot wp-dot--wait" aria-hidden="true" />
                  ) : activity === 'finished' ? (
                    <Check size={11} strokeWidth={2.5} aria-hidden="true" />
                  ) : activity === 'blocked' ? (
                    <AlertCircle size={11} aria-hidden="true" />
                  ) : (
                    <i className="wp-dot wp-dot--ready" aria-hidden="true" />
                  )}
                  <span className="wb-badge__state">
                    {activity === 'working'
                      ? (fr ? 'En cours' : 'Working')
                      : activity === 'needs_you'
                        ? p.states.waiting
                        : activity === 'finished'
                          ? p.states.finished
                          : activity === 'blocked'
                            ? p.states.blocked
                            : p.states[v.agent.mark]}
                  </span>
                  <span className="wb-badge__sep" aria-hidden="true">·</span>
                  <span className="wb-badge__who">{privateName(v.agent.name, 'agent')}</span>
                  {activity === 'working' && meta?.model && (
                    <span className="wb-badge__meta">{meta.model}</span>
                  )}
                  {activity === 'working' && meta?.elapsed && (
                    <span className="wb-badge__elapsed">{meta.elapsed}</span>
                  )}
                </span>
              </div>
            )}
          </a>
          {active.length > 0 && <CardAgentStack agents={active} ticketTitle={v.title} names={agentNames} mark={v.agent?.mark ?? 'none'} />}
          {!observer && <div className="work-card__move wp-card__move">
            <button
              type="button"
              className="icon-btn icon-btn--sm wb-card__quote"
              data-card-quote
              aria-label={fr ? `Citer ${v.title} dans le chat` : `Quote ${v.title} in chat`}
              title={fr ? 'Envoyer / Citer dans le chat' : 'Send to agent / Quote in chat'}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                quoteItemInChat(v);
              }}
            >
              <MessageSquarePlus size={13} aria-hidden="true" />
            </button>
            {entry && <button type="button" className="icon-btn icon-btn--sm" data-card-run
              aria-label={fr ? `Lancer ${v.title} avec un agent` : `Run ${v.title} with agent`}
              title={fr ? 'Lancer avec un agent' : 'Run with agent'}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void launchTicket({
                  ticketId: entry.ticket.id,
                  title: entry.ticket.title,
                  body: entry.ticket.body,
                  projectName: v.projectName || entry.project?.title || null,
                  due: entry.ticket.due ?? null,
                });
              }}>
              <Play size={13} aria-hidden="true" />
            </button>}
            {delTarget && <button type="button" className="item-delete-btn" data-delete-item="task" aria-label={w.todoMenu.deleteTask(delTarget.title)} title={w.todoMenu.delete}
              onClick={(event) => { event.preventDefault(); event.stopPropagation(); deleteWorkTask(delTarget); }}>
              <X size={14} aria-hidden="true" />
            </button>}
            {entry && <MoveMenu ticket={entry.ticket} order={entry.project?.statuses ?? LOCAL_STATUSES} />}
            {entry && <button type="button" className="icon-btn icon-btn--sm wp-card__more" aria-label={p.cardMenu(v.title)} aria-haspopup="menu"
              aria-expanded={cardMenu?.key === v.key} data-card-menu
              onClick={(event) => { event.preventDefault(); event.stopPropagation(); if (cardMenu?.key === v.key) setCardMenu(null); else openCardMenu(v, anchorOf(event.currentTarget)); }}>
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>}
          </div>}
          {entry && <MoveNotice ticket={entry.ticket} />}
          {entry?.ticket.sync?.state === 'failed' && !observer && (
            <p className="move-note work-card__sync" role="status" title={entry.ticket.sync.message ?? undefined}>{w.syncFailed}</p>
          )}
        </Card>
      </PrivateGuard>
    );
  }
  /** The card menu's lines. Close and Move use the same move path as a drag; observer mode keeps only the read lines. */
  function cardMenuEntries(v: WorkItemView, entry: BoardEntry): MenuEntry[] {
    const toDone = laneMove(entry, 'done'), reopen = laneMove(entry, 'todo').target ?? laneMove(entry, 'backlog').target;
    const finished = isDoneEntry(entry);
    const statuses = entry.project?.statuses ?? LOCAL_STATUSES;
    const movable = toDone.target !== null || toDone.reason === 'missingStatus' || toDone.reason === 'ambiguousStatus';
    const github = entry.ticket.source === 'github' && entry.ticket.url ? entry.ticket.url : null;
    const fr = t.locale.startsWith('fr');
    const write: MenuEntry[] = observer ? [] : [
      {
        kind: 'item',
        key: 'quote-chat',
        label: fr ? 'Envoyer / Citer dans le chat' : 'Quote in chat',
        icon: <MessageSquarePlus size={14} />,
        onSelect: () => quoteItemInChat(v),
      },
      {
        kind: 'item',
        key: 'run-agent',
        label: fr ? 'Lancer avec un agent…' : 'Run with agent…',
        icon: <Play size={14} />,
        onSelect: () =>
          void launchTicket({
            ticketId: entry.ticket.id,
            title: entry.ticket.title,
            body: entry.ticket.body,
            projectName: v.projectName || entry.project?.title || null,
            due: entry.ticket.due ?? null,
          }),
      },
      { kind: 'separator', key: 'sep-run' },
      finished
        ? { kind: 'item', key: 'reopen', label: p.reopen, disabled: !reopen, hint: reopen ? undefined : w.dropRefusal.missingStatus, onSelect: () => { if (reopen) void move(entry, reopen); } }
        : { kind: 'item', key: 'close', label: p.closeTicket, disabled: !toDone.target, hint: toDone.reason ? w.dropRefusal[toDone.reason] : undefined,
          onSelect: () => { if (toDone.target) void move(entry, toDone.target); } },
      { kind: 'submenu', key: 'move', label: p.moveTo, disabled: !movable,
        entries: (statuses.includes(entry.ticket.status) ? statuses : [...statuses, entry.ticket.status]).map((status) => ({
          kind: 'radio', key: status, label: status, checked: status === entry.ticket.status,
          icon: <StatusRing column={workColumn(status)} />,
          onSelect: () => { if (status !== entry.ticket.status) void move(entry, status); },
        })) },
      { kind: 'separator', key: 'sep' },
    ];
    const copyId = workItemCopyId(v);
    return [
      ...write,
      ...(github ? [{ kind: 'item', key: 'github', label: p.openGithub, icon: <ExternalLink size={14} />, onSelect: () => { window.open(github, '_blank', 'noopener,noreferrer'); } } as MenuEntry] : []),
      { kind: 'item', key: 'copy', label: p.copyLink, icon: <Link2 size={14} />, onSelect: () => {
        void copyText(new URL(v.href, window.location.origin).href).then((ok) => notify({ tone: ok ? 'success' : 'danger', title: (m) => (ok ? m.workPage.pro.linkCopied : m.workPage.pro.copyFailed) }));
      } },
      { kind: 'item', key: 'copy-id', label: fr ? 'Copier l’ID' : 'Copy ID', icon: <Copy size={14} />, tag: copyId, tagMono: true, onSelect: () => {
        void copyText(copyId).then((ok) => notify({ tone: ok ? 'success' : 'danger', title: ok ? (fr ? 'ID copié' : 'ID copied') : ((m) => m.workPage.pro.copyFailed) }));
      } },
      ...(!observer && entry.ticket.id.startsWith('local:') ? [
        { kind: 'separator', key: 'sep-delete' } as MenuEntry,
        { kind: 'item', key: 'delete', label: w.todoMenu.delete, icon: <Trash2 size={14} />, danger: true, onSelect: () => deleteWorkTask({ id: entry.ticket.id, title: entry.ticket.title }) } as MenuEntry,
      ] : []),
    ];
  }
  /** The lifted tile under the pointer: a copy of the card, tilted and raised. The original keeps an outline. */
  function liftImage(event: React.DragEvent<HTMLElement>) {
    const source = event.currentTarget;
    if (!event.dataTransfer.setDragImage) return;
    const ghost = source.cloneNode(true) as HTMLElement;
    const box = source.getBoundingClientRect();
    ghost.classList.add('wsq-ghost', 'wp-ghost');
    ghost.style.width = `${box.width}px`;
    ghost.style.height = `${box.height}px`;
    document.body.appendChild(ghost);
    event.dataTransfer.setDragImage(ghost, Math.min(event.clientX - box.left, box.width), Math.min(event.clientY - box.top, box.height));
    setTimeout(() => ghost.remove(), 0);
  }
  /** One column of cards. `lane` names the swimlane (or "all"); drops move the status, never the project. */
  function column(col: BoardColumn, lane: string, header: boolean, compactLane = false) {
    const id = col.id, isStatus = group === 'status';
    const laneKey = `${lane}:${id}`;
    const target = !!dragged && canDrag;
    const reasonId = target ? dropReason(dragged!.item, id) : null;
    const reason = reasonId ? w.dropRefusal[reasonId] : null;
    const over = target && overLane === laneKey;
    const preview = !!(over && !reasonId && dragged && dragged.column !== id && (lane === 'all' || dragged.projectId === lane));
    // Keep the selected sort order: this is a status move, not a manual reorder.
    const shown = preview ? views.filter((v) => v.key === draggedKey || col.items.includes(v)) : col.items;
    const dropWords = id === 'done' && dragged?.item.kind === 'ticket' ? p.dropToClose : w.square.moveHere;
    const publicCount = col.items.filter((v) => privacy.reveal || !privateRow(v.fields)).length;
    const addable = !observer && (isStatus ? !!quickAddStatus(id) : group === 'project' && (id === NO_WORK_PROJECT || localProjects.some((l) => l.id === id)));
    const quickHere = quick && quick.lane === lane && quick.column === id;
    const quickProjectId = isStatus ? quickProject(lane) : id === NO_WORK_PROJECT ? null : id;
    const projectChip = <span className="wp-prop wp-prop--proj"><ProjectDot id={quickProjectId ?? NO_WORK_PROJECT} /><span>{shownProject(quickProjectId ?? NO_WORK_PROJECT)}</span></span>;
    const hasScrollOverflow = compactLane && col.items.length > SWIMLANE_OVERFLOW_CARD_THRESHOLD;
    return (
      <section
        key={laneKey}
        className={`work-lane wp-col${id === 'done' ? ' wp-col--done' : ''}${compactLane ? ' wb-col--compact' : ''}${hasScrollOverflow ? ' wb-col--overflow' : ''}${target ? reason ? ' is-refusing' : ' is-accepting' : ''}${over ? ' is-over' : ''}`}
        data-work-column={id}
        data-lane={lane}
        aria-label={lane === 'all' ? col.name : `${col.name} · ${shownProject(lane)}`}
        title={reason ?? undefined}
        onDragOver={(event) => {
          if (target && event.dataTransfer.types.includes('application/x-master-board-work')) {
            event.preventDefault();
            event.dataTransfer.dropEffect = reason ? 'none' : 'move';
            setOverLane(laneKey);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOverLane((current) => (current === laneKey ? null : current));
        }}
        onDrop={(event) => {
          event.preventDefault();
          if (!canDrag) return;
          const item = views.find((v) => v.key === draggedKey && v.key === event.dataTransfer.getData('application/x-master-board-work'))?.item;
          endDrag();
          if (!item) return;
          if (item.kind === 'todo') {
            const result = todoMove(item.row, id);
            if (result.state) void moveTodo(item.row, result.state);
            return;
          }
          const result = laneMove(item.entry, id);
          if (result.target && result.target !== item.entry.status) void move(item.entry, result.target);
        }}
      >
        <div className={`wp-col__h${header ? '' : ' wp-col__h--lane'}`}>
          {col.ring && <StatusRing column={col.ring} />}{col.dot && <ProjectDot id={col.dot} />}
          <h2 className="wp-col__name">{col.name}</h2>
          <span className="wp-n">{col.items.length}</span>
          <span className="wp-col__act">
            {addable && <button type="button" className="wp-ib" aria-label={p.addTo(col.name)} onClick={() => setQuick({ lane, column: id })}><Plus size={15} aria-hidden="true" /></button>}
            {id === 'done'
              ? <button type="button" className="wp-ib" aria-label={p.foldDone} onClick={() => morph(() => setDone('hidden'))}><ChevronRight size={15} aria-hidden="true" /></button>
              : <button type="button" className="wp-ib" aria-label={p.columnMenu(col.name)} aria-haspopup="menu" onClick={(event) => setColumnMenu({ id: laneKey, anchor: anchorOf(event.currentTarget) })}><MoreHorizontal size={15} aria-hidden="true" /></button>}
          </span>
        </div>
        <div className="wb-col__scroll-wrap">
          <div className="work-lane__body wp-cards">
            {over && reason && <p className="work-lane__reason" role="status">{reason}</p>}
            {quickHere && <QuickAdd column={col.name} project={projectChip} onAdd={(title) => quickAdd(title, isStatus ? id : 'todo', quickProjectId)} onClose={() => setQuick(null)} />}
            <PrivateRows items={shown} limit={preview ? limit + 1 : limit} fields={(v) => v.fields} atEnd beforeEnd={publicCount > limit && (
              <button type="button" className="wp-more" onClick={() => setLimit(limit + 40)}>{p.showMore(publicCount - limit)}</button>
            )}>{(v) => preview && v.key === draggedKey
              // #291: over Done, the place a ticket would take says what the drop does.
              ? <div key={v.key} className="work-lane__placeholder wp-slot" role="status" aria-label={`${dropWords}: ${v.title}`}><span>{dropWords}</span></div>
              : cardFor(v)}</PrivateRows>
            {!col.items.length && !preview && !quickHere && <div className="work-lane__empty wp-empty">{observer ? p.emptyLaneObserver : header ? p.emptyLane : p.emptyCell}</div>}
          </div>
          {hasScrollOverflow && <div className="wb-col__fade" aria-hidden="true" />}
        </div>
      </section>
    );
  }
  /** A narrow folded column: Done by default, or a column folded from its menu. A click opens it. */
  function foldStrip(id: string, name: string, n: number, onOpen: () => void, ring?: string) {
    return (
      <button key={`fold:${id}`} type="button" className="wp-fold" data-fold={id} aria-label={p.openColumn(name, n)} onClick={onOpen}
        onDragOver={(event) => { if (id === 'done' && dragged && canDrag) { event.preventDefault(); morph(() => setDone('shown')); } }}>
        {ring && <StatusRing column={ring} />}
        <span className="wp-fold__t">{name} <span className="wp-n">{n}</span></span>
      </button>
    );
  }
  const template = (cols: { folded: boolean }[]) => cols.map((c) => (c.folded ? '48px' : 'minmax(200px, 1fr)')).join(' ');
  const visibleLaneIds = [...new Set(views.map((v) => v.projectId))].sort((a, b) =>
    chipOrder(a) - chipOrder(b) || views.filter((v) => v.projectId === b && !v.done).length - views.filter((v) => v.projectId === a && !v.done).length || projectTitle(a).localeCompare(projectTitle(b)));
  function board() {
    const cols = openColumns(views).filter((c) => emptyColumns === 'show' || c.items.length || foldedColumns.has(c.id));
    const doneList = doneItems(views);
    const layout = [...cols.map((c) => ({ c, folded: foldedColumns.has(c.id) })), { c: null, folded: !doneOpen }];
    return (
      <div className="work-kanban wp-board" data-board="all" data-group={group} style={{ '--wp-cols': template(layout) } as CSSProperties}>
        {layout.map(({ c, folded }) => c
          ? folded ? foldStrip(c.id, c.name, c.items.length, () => setFoldedColumns((old) => { const next = new Set(old); next.delete(c.id); return next; }), c.ring) : column(c, 'all', true)
          : folded ? foldStrip('done', w.done, doneList.length, () => morph(() => setDone('shown')), 'done')
            : column({ id: 'done', name: w.done, ring: 'done', items: doneList }, 'all', true))}
      </div>
    );
  }
  /** Sub-group by project: one sticky header of status columns, then one collapsible lane per project (~6 cards scrollable by default, 1-click Expand). */
  function swimlanes() {
    const cols = openColumns(views).filter((c) => emptyColumns === 'show' || c.items.length);
    const layout = [...cols.map(() => ({ folded: false })), { folded: !doneOpen }];
    const style = { '--wp-cols': doneOpen ? template(layout) : `${template(layout.slice(0, -1))} 76px` } as CSSProperties;
    return (
      <div className="wp-swim" data-board="lanes">
        <div className="wp-swim__head" style={style}>
          {cols.map((c) => <div key={c.id} className="wp-swim__col"><StatusRing column={c.id} /><span className="wp-col__name">{c.name}</span><span className="wp-n">{c.items.length}</span></div>)}
          <div className="wp-swim__col"><StatusRing column="done" /><span className="wp-col__name">{w.done}</span>{doneOpen && <span className="wp-n">{doneItems(views).length}</span>}</div>
        </div>
        {visibleLaneIds.map((lane) => {
          const items = views.filter((v) => v.projectId === lane), open = items.filter((v) => !v.done);
          // A private project (its flag, a masked name, or only private items) starts folded.
          const isPrivate = !!localProjects.find((l) => l.id === lane)?.private || isPrivatePlaceholder(shownProject(lane))
            || (items.length > 0 && items.every((v) => privateRow(v.fields)));
          const closed = laneFolds[lane] ?? isPrivate;
          const expanded = isSwimlaneExpanded(laneExpands, lane);
          const maxColCards = Math.max(
            0,
            ...cols.map((c) => items.filter((v) => v.column === c.id).length),
            doneOpen ? items.filter((v) => v.column === 'done').length : 0,
          );
          const hasOverflow = maxColCards > SWIMLANE_OVERFLOW_CARD_THRESHOLD;
          const workingHere = open.filter((v) => agentMetaByKey.get(v.key)?.activity === 'working').length;
          const waitingHere = open.filter((v) => v.waiting || agentMetaByKey.get(v.key)?.activity === 'needs_you').length;
          const name = shownProject(lane);
          const allPrivate = items.every((v) => !privacy.reveal && privateRow(v.fields));
          return (
            <section
              key={lane}
              className={`wp-lane${closed ? ' is-closed' : ''}${expanded ? ' wb-lane--expanded' : ' wb-lane--compact'}`}
              data-lane={lane}
              data-lane-expanded={expanded ? 'true' : 'false'}
              aria-label={p.lane(allPrivate ? t.privacy.group(items.length) : name)}
            >
              <div className="wb-lane__bar">
                <button type="button" className="wp-lane__h" aria-expanded={!closed} onClick={() => foldLane(lane, !closed)}>
                  {closed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                  {allPrivate ? <><LockKeyhole size={13} aria-hidden="true" /><span>{t.privacy.group(items.length)}</span></>
                    : <><ProjectDot id={lane} /><span className="wp-lane__name">{name}</span><span className="wp-n">{open.length}</span>
                      {(workingHere > 0 || waitingHere > 0) && <span className="wp-lane__sub">{[workingHere ? p.working(workingHere) : '', waitingHere ? p.waiting(waitingHere) : ''].filter(Boolean).join(' · ')}</span>}</>}
                </button>
                {!closed && (
                  <button
                    type="button"
                    className={`wb-lane__expand${expanded ? ' is-expanded' : ''}${hasOverflow ? ' has-overflow' : ''}`}
                    data-lane-expand={lane}
                    aria-pressed={expanded}
                    title={expanded
                      ? (fr ? 'Vue compacte (défilement ~6 tickets)' : 'Compact (scroll ~6 tickets)')
                      : (fr ? 'Déplier tous les tickets de ce projet' : 'Expand all tickets in this project')}
                    onClick={() => toggleLaneExpand(lane)}
                  >
                    {expanded ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
                    <span>{expanded ? (fr ? 'Compact' : 'Compact') : (fr ? 'Déplier' : 'Expand')}</span>
                  </button>
                )}
              </div>
              {!closed && <div className="wp-lane__row" style={style}>
                {cols.map((c) => column({ ...c, items: items.filter((v) => v.column === c.id) }, lane, false, !expanded))}
                {doneOpen ? column({ id: 'done', name: w.done, ring: 'done', items: items.filter((v) => v.column === 'done') }, lane, false, !expanded)
                  : <button type="button" className="wp-lane__done" data-fold="done" onClick={() => morph(() => setDone('shown'))}
                      onDragOver={(event) => { if (dragged && canDrag) { event.preventDefault(); morph(() => setDone('shown')); } }}>{p.doneCount(items.filter((v) => v.column === 'done').length)}</button>}
              </div>}
            </section>
          );
        })}
      </div>
    );
  }

  /* ---------- List ---------- */
  function listGroups(): WorkListGroup[] {
    const cols = openColumns(views).filter((c) => emptyColumns === 'show' || c.items.length);
    const groups: WorkListGroup[] = cols.map((c) => {
      const addable = !observer && (group === 'status' ? !!quickAddStatus(c.id) : group === 'project' && (c.id === NO_WORK_PROJECT || localProjects.some((l) => l.id === c.id)));
      const projectId = group === 'status' ? scopeLocal : c.id === NO_WORK_PROJECT ? null : c.id;
      const quickHere = quick && quick.lane === 'list' && quick.column === c.id;
      return {
        id: c.id,
        title: c.name,
        ring: c.ring,
        dot: c.dot,
        items: c.items,
        onAdd: addable ? () => setQuick({ lane: 'list', column: c.id }) : undefined,
        quick: quickHere ? <QuickAdd column={c.name} project={<span className="wp-prop wp-prop--proj"><ProjectDot id={projectId ?? NO_WORK_PROJECT} /><span>{shownProject(projectId ?? NO_WORK_PROJECT)}</span></span>}
          onAdd={(title) => quickAdd(title, group === 'status' ? c.id : 'todo', projectId)} onClose={() => setQuick(null)} /> : undefined,
        project: group === 'project' && c.id !== NO_WORK_PROJECT
          ? { area: projectArea(c.id, sources), areaEditable: true, favourite: favourites.includes(c.id) }
          : undefined,
      };
    });
    const doneList = doneItems(views);
    if (doneList.length || doneOpen)
      groups.push({ id: 'done', title: w.done, ring: 'done', items: doneList, folded: !doneOpen, onFold: () => morph(() => setDone(doneOpen ? 'hidden' : 'shown')) });
    return groups;
  }
  function chooseProject(id: string) {
    // From a local project's Home, another local project opens its own Home (15/11), never a ticket-only board.
    if (view === 'home' && localIds.has(id)) return navigate(address(null, id, 'home'));
    navigate(address(null, id === 'all' ? null : id === NO_WORK_PROJECT ? NO_PROJECT : id, view === 'home' ? 'list' : view));
  }
  function toggleFavourite(id: string) {
    const next = favourites.includes(id) ? favourites.filter((f) => f !== id) : [...favourites, id];
    writeLocal('master-board.work.favourites', JSON.stringify(next));
    setFavourites(next);
  }
  async function saveArea(id: string, next: AreaId | null) {
    if (observer) return;
    try {
      await api.workProjectArea(id, next);
      projects.reload();
    } catch {
      setFailure(true);
    }
  }
  async function toggleTodo(row: BoardRequest) {
    if (observer) return;
    try {
      await api.workBoardTodo({ action: 'update', requestId: requestId(), id: row.id, expectedRevision: row.revision, state: row.state === 'done' ? 'todo' : 'done' });
      requests.reload();
      void afterMutation();
    } catch {
      setFailure(true);
    }
  }
  // A vote rates today's brief only: no vote when today's edition does not exist yet.
  const briefEdition = workBrief.data ? workEditionFor(workBrief.data, workBrief.data.today) : null;
  const briefReady = !workBrief.loading || !!workBrief.data || !!workBrief.error;
  const workVoteId = briefEdition?.date ?? workBrief.data?.today ?? parisDay(new Date().toISOString()) ?? 'today';
  const workVoteVersion = briefEdition?.startedAt ?? '1';
  const options = agentOptions(scoped.map((e) => e.ticket.id), works);
  const shownViews = views.length;
  const list = (
    <div className="work-page__surface">
      {view === 'suggestions' ? (
        <MorningKickoffStrip
          surface="work"
          mode="full"
          scopeProjectName={scope !== 'all' && scope !== 'unsorted' ? scopeName : null}
          searchQuery={text}
          onMutated={refresh}
        />
      ) : view === 'asked' ? (
        <AskedList rows={askedRows} total={askedAll.length} loading={!asked.data && !asked.error} failed={!!asked.error && !asked.data} onRetry={asked.reload}
          onClear={extraFilters ? () => { setFilters({}); setText(''); } : null}
          projectOf={(row) => { const id = askedProject(row); return id === NO_WORK_PROJECT ? null : titleOf(id, projectTitle(id)); }}
          itemKey={askedKey} onChanged={() => { asked.reload(); requests.reload(); void afterMutation(); }} />
      ) : view === 'todos' ? (
        <WorkTodos
          resource={requests}
          projectId={scope === 'all' ? undefined : scope === 'unsorted' ? null : scope}
          area={area}
          areaOf={rowArea}
          hiddenProject={(row: BoardRequest) => !todoVisible(row)}
          projectOf={(row: BoardRequest) => {
            const id = typeof row.projectId === 'string' ? row.projectId : row.ticket ? (allEntries.find((e) => e.ticket.id === row.ticket!.id) ? workProjectOf(allEntries.find((e) => e.ticket.id === row.ticket!.id)!) : null) : allEntries.find((e) => e.ticket.id === row.id) ? workProjectOf(allEntries.find((e) => e.ticket.id === row.id)!) : null;
            return id ? titleOf(id, projectTitle(id)) : w.noProject;
          }}
          text={text}
          scopeTicketIds={scope === 'all' ? null : new Set(scoped.map((e) => e.ticket.id))}
          onChange={() => void afterMutation()}
          captureAgents={projects.data?.captureAgents ?? []}
          group={todoGroup}
          sticky={todoLayout === 'board'}
          matchesFilters={todoMatches}
          serverFilters={{
            ...(filters.agent?.length === 1 && filters.agent[0] !== 'none' ? { agent: requests.data?.filters.agents.find((a) => a.name === filters.agent![0])?.id } : {}),
            ...(filters.thread?.length === 1 && filters.thread[0] !== 'none' ? { thread: filters.thread[0] } : {}),
          }}
        />
      ) : view === 'overview' ? (
        <div className="work-overview">
          <PrivateRows items={[
            ...knownProjects.filter(
              (p) =>
                !hidden.has(p.id) &&
                areaOk(projectArea(p.id, sources)) &&
                (!p.id.startsWith(CONFIG_PROJECT) || allEntries.some((e) => workProjectOf(e) === p.id)),
            ),
            ...(!hidden.has('unsorted') && areaOk(null) && allEntries.some((e) => !workProjectOf(e))
              ? [{ id: 'unsorted', title: w.unsorted }]
              : []),
          ]} fields={p => (ownProjectShown(localIds.has(p.id)) ? [] : [p.title])}>{p => {
            const items = allEntries.filter((e) => (workProjectOf(e) ?? 'unsorted') === p.id),
              local = localProjects.find((l) => l.id === p.id),
              localColumns = WORK_COLUMNS.map((c) => items.filter((e) => workColumn(e.status) === c).length);
            // A local project counts both task stores: its local tasks and its To-dos rows (#193).
            const card = local?.counts
              ? overviewColumns({
                  localColumns,
                  todos: (requests.data?.rows ?? []).filter((r) => r.kind === 'todo' && r.projectId === p.id),
                  counts: local.counts,
                })
              : { total: items.length, columns: localColumns };
            const counts = card.columns;
            const agents = [
              ...new Map(
                items
                  .flatMap((e) => [
                    ...(works.get(e.ticket.id)?.agents ?? []),
                    ...(works.get(e.ticket.id)?.returned ?? []),
                  ])
                  .map((a) => [a.sessionId, a]),
              ).values(),
            ];
            const last = items
              .map((e) => e.ticket.updatedAt)
              .filter((s): s is string => !!s)
              .sort()
              .at(-1);
            return (
              <PrivateGuard key={p.id} fields={ownProjectShown(!!local) ? [] : [p.title]}>
                <button
                  className="work-project system-card"
                  type="button"
                  onClick={() =>
                    navigate(local ? address(null, p.id, 'home') : address(null, p.id === 'unsorted' ? NO_PROJECT : p.id, 'board'))
                  }
                  onContextMenu={(event) => {
                    if ((event.target as HTMLElement).closest('input, textarea, [contenteditable]')) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const href = local ? address(null, p.id, 'home') : address(null, p.id === 'unsorted' ? NO_PROJECT : p.id, 'board');
                    const keyboard = event.clientX === 0 && event.clientY === 0;
                    setProjectCardMenu({
                      title: p.title,
                      href,
                      anchor: keyboard ? anchorOf(event.currentTarget) : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY },
                    });
                  }}
                >
                  <h2>{p.title}</h2>
                  <div className="work-project__total">
                    {card.total}
                    <small>{local ? w.projectHome.tasksTotal(card.total) : t.common.tickets(items.length)}</small>
                  </div>
                  <div className="work-project__bar" aria-hidden="true">
                    {counts.map((n, i) => (
                      <span key={i} style={{ flex: n, opacity: 0.2 + i * 0.2 }} />
                    ))}
                  </div>
                  <div className="work-project__counts">
                    {WORK_COLUMNS.map((c, i) => (
                      <span key={c}>
                        <b>{counts[i]}</b> {w[c]}
                      </span>
                    ))}
                  </div>
                  {local?.counts && <OverviewExtra counts={local.counts} />}
                  <div>{agents.length ? agents.map((a) => privateName(a.name, 'agent')).join(' · ') : w.noAgent}</div>
                  {last && <time>{f.relativeTime(last, now)}</time>}
                </button>
              </PrivateGuard>
            );
          }}</PrivateRows>
          {!observer && (
            <button className="work-project work-project--add" type="button" onClick={() => newProject()}>
              <Plus size={20} />
              {w.newProject}
            </button>
          )}
        </div>
      ) : view === 'agents' ? (
        <div className="work-agent-list">
          {options.length ? (
            <PrivateRows items={options} fields={option => [option.name]}>{option => {
              const items = views.filter((v) => v.item.kind === 'ticket' &&
                [...(works.get(v.item.entry.ticket.id)?.agents ?? []), ...(works.get(v.item.entry.ticket.id)?.returned ?? [])].some((a) => a.sessionId === option.sessionId));
              const active = [...new Set(scoped.map((e) => e.ticket.id))].flatMap((id) => (works.get(id) ? [works.get(id)!] : []))
                .flatMap((tw) => [...tw.agents, ...(tw.returned ?? [])])
                .find((a) => a.sessionId === option.sessionId);
              return (
                <section key={option.sessionId} className="work-agent">
                  <div>
                    <a
                      href={paths.agents(option.sessionId)}
                      onClick={(event) => {
                        event.preventDefault();
                        navigate(paths.agents(option.sessionId));
                      }}
                    >
                      {option.name}
                    </a>
                    <span>{active ? t.ticketWork.line[active.status] : w.unread}</span>
                  </div>
                  <div className="wp-agent-cards"><PrivateRows items={items} fields={(v) => v.fields}>{(v) => <Fragment key={`${option.sessionId}:${v.key}`}>{cardFor(v)}</Fragment>}</PrivateRows></div>
                </section>
              );
            }}</PrivateRows>
          ) : (
            <div className="work-empty">
              {w.noAgents}
              <button className="btn btn--ghost" onClick={() => switchView('board')}>
                {w.board}
              </button>
            </div>
          )}
        </div>
      ) : view === 'list' ? (
        <WorkList
          groups={listGroups()}
          crew={crewEntries}
          family={family}
          observer={observer}
          show={cardProps}
          selected={openItemKey}
          onOpen={openItem}
          onToggle={(row) => void toggleTodo(row)}
          onArea={(id, next) => void saveArea(id, next)}
          onFavourite={toggleFavourite}
          onDelete={deleteWorkTask}
          onRun={(item) => {
            if (item.item.kind === 'ticket') {
              const e = item.item.entry;
              void launchTicket({
                ticketId: e.ticket.id,
                title: e.ticket.title,
                body: e.ticket.body,
                projectName: item.projectName || e.project?.title || null,
                due: e.ticket.due ?? null,
              });
            } else {
              const row = item.item.row;
              void launchTicket({
                ticketId: row.id,
                title: row.title,
                body: [row.why, row.doneWhen].filter(Boolean).join('\n\n'),
                projectName: item.projectName || row.domain || null,
                due: row.due,
              });
            }
          }}
        />
      ) : lanesOn ? (
        swimlanes()
      ) : (
        board()
      )}
      {(view === 'board' || view === 'list') && !shownViews && (
        <div className="work-empty">
          <h2>{extraFilters ? w.noMatch : w.noWork}</h2>
          {extraFilters ? (
            <button className="btn btn--secondary" onClick={clear}>
              {w.clear}
            </button>
          ) : (
            !observer && (
              <button className="btn btn--primary" onClick={newTask}>
                <Plus size={16} />
                {w.newTask}
              </button>
            )
          )}
        </div>
      )}
      {briefReady && briefEdition && (
        <div className="ovote-bar wp-vote">
          <OutputVote kind="work-brief" id={workVoteId} version={workVoteVersion} />
        </div>
      )}
    </div>
  );
  const controls = view === 'board' || view === 'list' || view === 'todos' || view === 'agents' || view === 'asked';
  const grouping = view === 'board' || view === 'list' || view === 'todos';
  const groupLabel = view === 'todos' ? p.groups[todoGroup] : p.groups[group];
  const open = (kind: Panel['kind']) => (event: React.MouseEvent<HTMLElement>) => setPanel(panel?.kind === kind ? null : { kind, anchor: anchorOf(event.currentTarget) });
  const filterButton = (className: string) => (
    <button type="button" className={`${className}${panel?.kind === 'filter' ? ' is-open' : ''}`} aria-haspopup="dialog" aria-expanded={panel?.kind === 'filter'} data-control="filter" onClick={open('filter')}>
      <FilterIcon />{p.filter}{activeFilters > 0 && <b className="wp-tb__n">{activeFilters}</b>}
    </button>
  );
  const groupButton = (className: string, short = false) => (
    <button type="button" className={`${className}${panel?.kind === 'group' ? ' is-open' : ''}`} aria-haspopup="dialog" aria-expanded={panel?.kind === 'group'} data-control="group" onClick={open('group')}
      aria-label={`${p.group}: ${groupLabel}`}>
      <GroupIcon />{!short && <span className="wp-tb__k">{p.group}:</span>}<b>{groupLabel}</b>{!short && view === 'board' && lanesOn && <> · <b>{p.groups.project}</b></>}
    </button>
  );
  const displayButton = (className: string, short = false) => (
    <button type="button" className={`${className}${panel?.kind === 'display' ? ' is-open' : ''}`} aria-haspopup="dialog" aria-expanded={panel?.kind === 'display'} data-control="display" onClick={open('display')}
      aria-label={p.display}>
      <DisplayIcon />{!short && p.display}
    </button>
  );
  return (
    <div ref={root} className={`view work-page wp-page work-page--${density}${localSelected ? ' work-page--home-tab' : ''}`} data-work-view={view}>
      <header className="wh wp-head" data-guide-id="work-header">
        <div className="wp-top">
          {/* #312: on a project page the project (or its audit page) owns the H1; "Work" stays the view's label. */}
          {view === 'home' && localSelected ? <p className="wp-title">{w.title}</p> : <h1 className="wp-title">{w.title}</h1>}
          <div className="wp-tabs">
            <Segmented
              label={w.view}
              value={view}
              options={[
                ...(localSelected ? [{ value: 'home' as const, label: w.home }] : []),
                ...(['list', 'board', 'todos', 'asked', 'agents', 'overview'] as const).map((value) => ({ value, label: value === 'asked' ? w.askedView : w[value] })),
                ...(!observer && (kickoffCount > 0 || view === 'suggestions')
                  ? [{ value: 'suggestions' as const, label: w.suggestions, badge: kickoffCount }]
                  : []),
              ]}
              onChange={switchView}
            />
          </div>
          <span className="wp-sp" />
          {view !== 'home' && (
            <label className={`wh-search wp-search${phoneSearch ? ' is-open' : ''}`}>
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                data-guide-id="work-search"
                aria-label={w.search}
                placeholder={p.searchOpen}
                title={w.searchHint}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
          )}
          {view !== 'home' && <button type="button" className="wp-ib wp-m" aria-label={p.searchOpen} aria-expanded={phoneSearch} onClick={() => setPhoneSearch(!phoneSearch)}><Search size={17} aria-hidden="true" /></button>}
          {!observer && view !== 'home' && (
            <div className="wsq-new">
              <button className="wh-new wp-new" type="button" data-guide-id="new-task" aria-haspopup="dialog" aria-expanded={!!newKind} onClick={() => (newKind ? setNewKind(null) : newTask())}>
                <Plus size={16} aria-hidden="true" />
                {w.square.newMenu}
              </button>
              <NewPopover
                kind={newKind}
                onKind={setNewKind}
                onClose={() => setNewKind(null)}
                projects={localProjects.map((p) => ({ id: p.id, label: titleOf(p.id, p.title) }))}
                defaultProject={localProjects.some((p) => p.id === scope) ? scope : ''}
                defaultArea={newArea || (area === 'all' || area === 'to-sort' ? '' : area)}
                onTask={createTask}
                onProject={createProject}
                onNote={createNote}
              />
            </div>
          )}
        </div>
        <div className="wh-bar wp-fbar" data-guide-id="work-filter-bar">
          {/* #291: the project switcher leads the toolbar. All projects shows lanes; one project shows its own board. */}
          <button
            type="button"
            data-guide-id="work-project-picker"
            className={`wsq-projects wp-chip wp-chip--pick wp-switch${scope !== 'all' ? ' is-on' : ''}`}
            aria-haspopup="menu"
            aria-expanded={panel?.kind === 'scope'}
            aria-label={`${p.projectPicker}: ${scope === 'all' ? w.square.allProjects : scopeName}`}
            data-scope={scope}
            onClick={(event) => setPanel({ kind: 'scope', anchor: anchorOf(event.currentTarget) })}
          >
            {scope === 'all' ? <i className="wp-pdot wp-pdot--all" aria-hidden="true" /> : <ProjectDot id={scope === 'unsorted' ? NO_WORK_PROJECT : scope} />}
            <b className="wp-switch__name">{scope === 'all' ? w.square.allProjects : scopeName}</b>
            {view !== 'home' && <span className="wp-n">{scope === 'all' ? allOpen : chipCounts.get(scope === 'unsorted' ? NO_WORK_PROJECT : scope) ?? 0}</span>}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          {(view === 'board' || view === 'list' || view === 'agents') && (
            <button
              type="button"
              data-guide-id="work-agent-picker"
              className={`wp-chip wp-chip--pick wb-agent-pick${agentFilter ? ' is-on' : ''}`}
              aria-haspopup="dialog"
              aria-expanded={panel?.kind === 'agent'}
              aria-label={`Agent: ${agentFilterDisplayLabel}`}
              data-agent-filter={agentFilter ? `${agentFilter.kind}:${agentFilter.value}` : 'all'}
              onClick={(event) => setPanel(panel?.kind === 'agent' ? null : { kind: 'agent', anchor: anchorOf(event.currentTarget) })}
            >
              {agentFilter?.kind === 'status' && agentFilter.value === 'working' ? (
                <i className="wp-dot wp-dot--live" aria-hidden="true" />
              ) : agentFilter?.kind === 'status' && agentFilter.value === 'needs_you' ? (
                <i className="wp-dot wp-dot--wait" aria-hidden="true" />
              ) : agentFilter?.kind === 'status' && agentFilter.value === 'finished' ? (
                <Check size={13} className="wb-ic--finished" aria-hidden="true" />
              ) : agentFilter?.kind === 'status' && agentFilter.value === 'blocked' ? (
                <AlertCircle size={13} className="wb-ic--blocked" aria-hidden="true" />
              ) : agentFilter?.kind === 'provider' ? (
                <i className={`wb-prov-dot wb-prov-dot--${agentFilter.value}`} aria-hidden="true" />
              ) : (
                <Bot size={14} aria-hidden="true" />
              )}
              <span className="wb-agent-pick__label">{agentFilterDisplayLabel}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          )}
          {systemLibrary && view !== 'home' && (
            <button
              type="button"
              data-guide-id="work-project-library-toggle"
              className={`wp-chip wp-chip--pick wp-lib-pill${projectLibOpen ? ' is-on' : ''}`}
              aria-expanded={projectLibOpen}
              onClick={() => setProjectLibOpen((open) => !open)}
            >
              <BookOpen size={14} aria-hidden="true" />
              <span>{t.locale.startsWith('fr') ? 'Bibliothèque' : 'Library'}</span>
              <span className="wp-n ph-num">{systemLibrary.total}</span>
            </button>
          )}
          {controls && <span className="wp-vsep wp-d" aria-hidden="true" />}
          {controls && filterButton('wp-tb wp-d')}
          {grouping && groupButton('wp-tb wp-d')}
          {grouping && displayButton('wp-tb wp-d')}
          {controls && filterButton('wp-chip wp-chip--pick wp-m')}
          {grouping && groupButton('wp-chip wp-chip--pick wp-m', true)}
          {grouping && displayButton('wp-chip wp-chip--pick wp-m', true)}
          {controls && <FilterChips filters={Object.fromEntries(Object.entries(filters).filter(([key]) => filterKeys.includes(key as WorkFilterKey)))} labelOf={chipLabel} onRemove={(key) => setFilters((old) => withoutFilter(old, key))} />}
          {agentFilter && (view === 'board' || view === 'list' || view === 'agents') && (
            <span className="wp-chip wp-chip--active wb-agent-chip" data-filter-chip="work-agent">
              <span className="wp-chip__k">{fr ? 'Agent :' : 'Agent:'}</span>
              <span className="wp-chip__v">{agentFilterDisplayLabel}</span>
              <button
                type="button"
                className="wp-chip__x"
                aria-label={fr ? 'Retirer le filtre agent' : 'Remove agent filter'}
                onClick={() => setAgentFilter(null)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </span>
          )}
          {controls && (activeFilters > 0 || agentFilter !== null) && (
            <button type="button" className="wp-chip wh-clear" onClick={() => { setFilters({}); setAgentFilter(null); }}>
              {p.clearAll}<X size={13} aria-hidden="true" />
            </button>
          )}
          <span className="wp-sp" />
          {view !== 'home' && <span className="wp-meta wsq-summary wb-status-strip">
            {observer && <span className="wb-readonly">{w.readOnly}</span>}
            {lateCount > 0 && <span className="wp-meta__late">{p.late(lateCount)}</span>}
            {(view === 'board' || view === 'list' || view === 'agents') ? (
              <span className="wb-stat-group" role="group" aria-label={fr ? 'Activité des agents' : 'Live agent activity'}>
                <button
                  type="button"
                  data-status-pill="working"
                  aria-pressed={agentFilter?.kind === 'status' && agentFilter.value === 'working'}
                  className={`wb-stat-pill wb-stat-pill--working${activityCounts.working > 0 ? ' has-count' : ''}${agentFilter?.kind === 'status' && agentFilter.value === 'working' ? ' is-active' : ''}`}
                  onClick={() => setAgentFilter((cur) => toggleStatusQuickFilter(cur, 'working'))}
                >
                  <i className={`wp-dot ${activityCounts.working > 0 ? 'wp-dot--live' : 'wb-dot--muted'}`} aria-hidden="true" />
                  <span>{fr ? 'En cours' : 'Working'}</span>
                  <span className="wb-stat-pill__n">{activityCounts.working}</span>
                </button>
                <button
                  type="button"
                  data-status-pill="needs_you"
                  aria-pressed={agentFilter?.kind === 'status' && agentFilter.value === 'needs_you'}
                  className={`wb-stat-pill wb-stat-pill--needs${activityCounts.needs_you > 0 ? ' has-count' : ''}${agentFilter?.kind === 'status' && agentFilter.value === 'needs_you' ? ' is-active' : ''}`}
                  onClick={() => setAgentFilter((cur) => toggleStatusQuickFilter(cur, 'needs_you'))}
                >
                  <i className={`wp-dot ${activityCounts.needs_you > 0 ? 'wp-dot--wait' : 'wb-dot--muted'}`} aria-hidden="true" />
                  <span>{fr ? 'Vous attend' : 'Needs you'}</span>
                  <span className="wb-stat-pill__n">{activityCounts.needs_you}</span>
                </button>
                <button
                  type="button"
                  data-status-pill="finished"
                  aria-pressed={agentFilter?.kind === 'status' && agentFilter.value === 'finished'}
                  className={`wb-stat-pill wb-stat-pill--finished${activityCounts.finished > 0 ? ' has-count' : ''}${agentFilter?.kind === 'status' && agentFilter.value === 'finished' ? ' is-active' : ''}`}
                  onClick={() => setAgentFilter((cur) => toggleStatusQuickFilter(cur, 'finished'))}
                >
                  <Check size={12} strokeWidth={2.4} aria-hidden="true" />
                  <span>{fr ? 'Terminé' : 'Finished'}</span>
                  <span className="wb-stat-pill__n">{activityCounts.finished}</span>
                </button>
              </span>
            ) : (
              <span>{p.dueToday(todayCount)}</span>
            )}
            <button type="button" data-guide-id="work-agents-toggle" className={`wb-strip-toggle ${working ? 'wh-working is-live' : 'wh-working'}`} aria-expanded={agentsOpen} aria-label={w.square.showAgents} onClick={toggleAgents}>
              {working > 0 && <i className="wp-dot wp-dot--live" aria-hidden="true" />}
              {readable ? (view === 'board' || view === 'list' || view === 'agents' ? (fr ? `Sessions (${threadAgents.length})` : `Agents (${threadAgents.length})`) : w.square.agentsWorking(working)) : work.failure ? w.unread : t.common.loading}
            </button>
          </span>}
        </div>
        {view !== 'home' && agentsOpen && <AgentsStrip summary={strip} jobs={jobCount} loading={work.loading} failed={!!work.failure} />}
      </header>
      {projectLibOpen && systemLibrary && view !== 'home' && (
        <section
          className="work-lib-panel"
          data-work-library-panel={systemLibrary.projectId}
          aria-label={t.locale.startsWith('fr') ? `Bibliothèque · ${scopeName}` : `Library · ${scopeName}`}
        >
          <div className="work-lib-panel__head">
            <div className="work-lib-panel__title">
              <BookOpen size={15} aria-hidden="true" />
              <strong>{scopeName}</strong>
              <span className="work-lib-panel__meta ph-num">
                {systemLibrary.total} {t.locale.startsWith('fr') ? 'pages' : 'pages'}
                {systemLibrary.sections.length > 0 && ` · ${systemLibrary.sections.length} ${t.locale.startsWith('fr') ? 'sections' : 'sections'}`}
              </span>
            </div>
            <div className="work-lib-panel__acts">
              {systemLibrary.total > 8 && (
                <label className="work-lib-panel__search">
                  <Search size={13} aria-hidden="true" />
                  <input
                    type="search"
                    value={projectLibQuery}
                    placeholder={t.locale.startsWith('fr') ? 'Filtrer…' : 'Filter…'}
                    aria-label={t.locale.startsWith('fr') ? 'Filtrer la bibliothèque' : 'Filter library'}
                    onChange={(e) => setProjectLibQuery(e.target.value)}
                  />
                </label>
              )}
              <a
                className="ph-sec__link"
                href={systemLibrary.spaceHref}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  navigate(systemLibrary.spaceHref);
                }}
              >
                {t.locale.startsWith('fr') ? 'Ouvrir dans Bibliothèque' : 'Open in Library'}
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
              <button
                type="button"
                className="ph-more"
                aria-label={t.locale.startsWith('fr') ? 'Fermer la bibliothèque' : 'Close library'}
                onClick={() => setProjectLibOpen(false)}
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
          {(() => {
            const q = projectLibQuery.trim().toLowerCase();
            const matchesEntry = (entry: CatalogueEntry) =>
              !q ||
              entry.title.toLowerCase().includes(q) ||
              (entry.folderPath || '').toLowerCase().includes(q);
            const secs = systemLibrary.sections
              .map((sec) => ({ ...sec, entries: sec.entries.filter(matchesEntry) }))
              .filter((sec) => sec.entries.length > 0 || (!q && sec.entries.length === 0));
            const unsec = systemLibrary.unsectioned.filter(matchesEntry);
            if (!secs.length && !unsec.length) {
              return <p className="work-lib-panel__empty">{t.locale.startsWith('fr') ? 'Aucune page correspondante.' : 'No matching pages.'}</p>;
            }
            return (
              <div className="work-lib-panel__grid">
                {secs.map((sec) => (
                  <div key={sec.path} className="work-lib-panel__group">
                    <div className="work-lib-panel__ghead">
                      <Folder size={13} aria-hidden="true" />
                      <span>{sec.path}</span>
                      <span className="ph-num">{sec.entries.length}</span>
                    </div>
                    <ul className="work-lib-panel__list">
                      {sec.entries.map((entry) => {
                        const rawHref = catalogueOpenUrl(entry);
                        const href = observer && !rawHref.includes('observer=1')
                          ? `${rawHref}${rawHref.includes('?') ? '&' : '?'}observer=1`
                          : rawHref;
                        return (
                          <li key={entry.key}>
                            <a
                              href={href}
                              className="work-lib-panel__row"
                              onClick={(event) => {
                                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                                event.preventDefault();
                                navigate(href);
                              }}
                            >
                              <span className="work-lib-panel__icon" aria-hidden="true">{entry.icon || <FileText size={13} />}</span>
                              <span className="work-lib-panel__name">{entry.title}</span>
                              {entry.private && <Lock size={11} aria-hidden="true" />}
                              <span className="work-lib-panel__date ph-num">{f.shortDay(parisDayOf(entry.at))}</span>
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
                {unsec.length > 0 && (
                  <div className="work-lib-panel__group">
                    <div className="work-lib-panel__ghead">
                      <BookOpen size={13} aria-hidden="true" />
                      <span>{t.locale.startsWith('fr') ? 'Pages' : 'Pages'}</span>
                      <span className="ph-num">{unsec.length}</span>
                    </div>
                    <ul className="work-lib-panel__list">
                      {unsec.map((entry) => {
                        const rawHref = catalogueOpenUrl(entry);
                        const href = observer && !rawHref.includes('observer=1')
                          ? `${rawHref}${rawHref.includes('?') ? '&' : '?'}observer=1`
                          : rawHref;
                        return (
                          <li key={entry.key}>
                            <a
                              href={href}
                              className="work-lib-panel__row"
                              onClick={(event) => {
                                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                                event.preventDefault();
                                navigate(href);
                              }}
                            >
                              <span className="work-lib-panel__icon" aria-hidden="true">{entry.icon || <FileText size={13} />}</span>
                              <span className="work-lib-panel__name">{entry.title}</span>
                              <span className="work-lib-panel__date ph-num">{f.shortDay(parisDayOf(entry.at))}</span>
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            );
          })()}
        </section>
      )}
      {(workspaceError ||
        work.failure ||
        projects.error ||
        snapshot.stale ||
        snapshot.repositoryCoverage?.complete === false ||
        snapshot.repositoryCoverage?.projectsComplete === false ||
        snapshot.repositories?.some((r) => r.stale || !r.complete || !r.projectsComplete)) && (
        <div className="work-page__warning" role="status">
          {snapshot.stale ? w.stale : w.unread}
          <button
            className="btn btn--ghost"
            onClick={() => {
              refresh();
              void retryWork();
            }}
          >
            {w.retry}
          </button>
        </div>
      )}
      {failure && !newKind && (
        <div role="alert">
          {w.unread}
          <button
            onClick={() => {
              setFailure(false);
              refresh();
            }}
          >
            {w.retry}
          </button>
        </div>
      )}
      {view !== 'home' && view !== 'suggestions' && (
        <MorningKickoffStrip
          surface="work"
          mode="ribbon"
          scopeProjectName={scope !== 'all' && scope !== 'unsorted' ? scopeName : null}
          onOpenFull={() => switchView('suggestions')}
          onMutated={refresh}
        />
      )}
      <ColumnLayout
        column="tickets"
        className="work-page__body"
        enabled={!!selectedId}
        side={
          scopeLoading ? (
            <div className="work-empty">
              <p role="status">{t.common.loading}</p>
            </div>
          ) : view === 'home' && localSelected ? (
            <ProjectHomeView
              key={localSelected.id}
              project={localSelected}
              requests={requests}
              captureAgents={projects.data?.captureAgents ?? []}
              onChange={refresh}
              onHide={() => void visibility(localSelected.id, true)}
            />
          ) : unknownScope ? (
            <div className="work-empty">
              <h2>{t.tickets.projectNotFound(scope)}</h2>
              <button className="btn btn--secondary" onClick={() => navigate(address(null, null))}>
                {w.all}
              </button>
            </div>
          ) : (
            list
          )
        }
      >
        {selectedId && (
          <TicketSheet
            key={selectedId}
            id={selectedId}
            ticket={selectedEntry?.ticket ?? selected ?? null}
            project={selectedEntry?.project ?? null}
            viewedProject={selectedEntry?.project ?? null}
            scopeParam={scopeParam}
            onClose={() => navigate(address(null))}
          />
        )}
      </ColumnLayout>
      {/* 15/11: `?item=<key>` opens the item's page in a side peek. Previous and next follow the columns or groups on screen. */}
      {openItemKey && <WorkItemPeek key={openItemKey} itemKey={openItemKey}
        order={view === 'asked' ? askedRows.map(askedKey) : [...openColumns(views).flatMap((c) => c.items.map((v) => v.key)), ...(doneOpen ? doneItems(views).map((v) => v.key) : [])]} />}
      {panel?.kind === 'scope' && (
        <ActionMenu anchor={panel.anchor} label={w.project} entries={scopeEntries} onClose={() => setPanel(null)} align="start" />
      )}
      {panel?.kind === 'agent' && (
        <AgentFilterPanel
          anchor={panel.anchor}
          catalog={agentCatalog}
          value={agentFilter}
          locale={t.locale}
          onChange={(next) => {
            setAgentFilter(next);
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel?.kind === 'filter' && (
        <FilterPanel anchor={panel.anchor} filters={filters} options={view === 'todos' ? todoOptions : view === 'asked' ? askedOptions : filterOptions} keys={filterKeys} start={panel.start ?? null}
          onToggle={(key, value) => setFilters((old) => toggleFilter(old, key, value))} onClose={() => setPanel(null)} />
      )}
      {panel?.kind === 'group' && (view === 'todos'
        ? <GroupPanel anchor={panel.anchor} groups={['date', 'state'] as const} group={todoGroup} onGroup={setTodoGroup} sub={null} onSub={() => undefined} onClose={() => setPanel(null)} />
        : <GroupPanel anchor={panel.anchor} groups={['status', 'project', 'agent', 'area'] as const} group={group} onGroup={(next) => morph(() => setGroup(next))}
            sub={view === 'board' ? { value: rows === 'project' ? 'project' : 'none', enabled: group === 'status' && scope === 'all', ...(group === 'status' && scope !== 'all' ? { note: p.subGroupNeedsAll } : {}) } : null}
            onSub={(next) => morph(() => setRows(next === 'project' ? 'project' : 'flat'))} onClose={() => setPanel(null)} />)}
      {panel?.kind === 'display' && (
        <WorkDisplayPanel
          anchor={panel.anchor}
          layout={view === 'todos' ? todoLayout : view === 'list' ? 'list' : 'board'}
          onLayout={(next) => { if (view === 'todos') morph(() => setTodoLayout(next)); else if (next !== view) switchView(next); }}
          done={view === 'todos' ? null : doneOpen ? 'open' : 'folded'}
          onDone={(next) => morph(() => setDone(next === 'open' ? 'shown' : 'hidden'))}
          empty={view === 'todos' ? null : emptyColumns}
          onEmpty={(next) => morph(() => setEmptyColumns(next))}
          density={view === 'todos' ? null : density}
          onDensity={(next) => morph(() => setDensity(next))}
          swimlanes={view === 'board' && lanesOn && visibleLaneIds.length > 0 ? {
            expanded: areAllSwimlanesExpanded(laneExpands, visibleLaneIds),
            onChange: (expanded) => setAllLanesExpand(visibleLaneIds, expanded),
          } : null}
          shape={{ value: shape, onChange: setShape }}
          order={view === 'todos' ? null : {
            value: sort,
            options: [
              { value: 'board', label: w.boardOrder },
              { value: 'updated', label: w.updated },
              { value: 'agent', label: w.agentSort },
              { value: 'urgency', label: w.urgency },
            ],
            onChange: (next) => setSort(next as TicketSort),
          }}
          props={view === 'todos' ? null : cardProps}
          onProp={(prop) => setCardProps((old) => ({ ...old, [prop]: !old[prop] }))}
          onClose={() => setPanel(null)}
        />
      )}
      {cardMenu && (() => {
        const v = views.find((item) => item.key === cardMenu.key);
        if (!v) return null;
        const entry = v.item.kind === 'ticket' ? v.item.entry : null;
        if (entry) return <ActionMenu anchor={cardMenu.anchor} label={p.cardMenu(v.title)} align="start" onClose={() => setCardMenu(null)} entries={cardMenuEntries(v, entry)} />;
        const delTarget = observer ? null : taskTargetOf(v);
        const fr = t.locale.startsWith('fr');
        const copyId = workItemCopyId(v);
        const entries: MenuEntry[] = [
          ...(!observer && v.item.kind === 'todo'
            ? [
                {
                  kind: 'item' as const,
                  key: 'quote-chat',
                  label: fr ? 'Envoyer / Citer dans le chat' : 'Quote in chat',
                  icon: <MessageSquarePlus size={14} />,
                  onSelect: () => quoteItemInChat(v),
                },
                {
                  kind: 'item' as const,
                  key: 'run-agent',
                  label: fr ? 'Lancer avec un agent…' : 'Run with agent…',
                  icon: <Play size={14} />,
                  onSelect: () => {
                    const row = v.item.kind === 'todo' ? v.item.row : null;
                    if (!row) return;
                    void launchTicket({
                      ticketId: row.id,
                      title: row.title,
                      body: [row.why, row.doneWhen].filter(Boolean).join('\n\n'),
                      projectName: v.projectName || row.domain || null,
                      due: row.due,
                    });
                  },
                },
              ]
            : []),
          { kind: 'item', key: 'open', label: fr ? 'Ouvrir' : 'Open', icon: <ExternalLink size={14} />, onSelect: () => openItem(v) },
          { kind: 'item', key: 'copy-link', label: p.copyLink, icon: <Link2 size={14} />, onSelect: () => {
            void copyText(new URL(v.href, window.location.origin).href).then((ok) => notify({ tone: ok ? 'success' : 'danger', title: (m) => (ok ? m.workPage.pro.linkCopied : m.workPage.pro.copyFailed) }));
          } },
          { kind: 'item', key: 'copy-id', label: fr ? 'Copier l’ID' : 'Copy ID', icon: <Copy size={14} />, tag: copyId, tagMono: true, onSelect: () => {
            void copyText(copyId).then((ok) => notify({ tone: ok ? 'success' : 'danger', title: ok ? (fr ? 'ID copié' : 'ID copied') : ((m) => m.workPage.pro.copyFailed) }));
          } },
          ...(delTarget ? [
            { kind: 'separator' as const, key: 'sep-delete' },
            { kind: 'item' as const, key: 'delete', label: w.todoMenu.delete, icon: <Trash2 size={14} />, danger: true, onSelect: () => deleteWorkTask(delTarget) },
          ] : []),
        ];
        return <ActionMenu anchor={cardMenu.anchor} label={w.todoMenu.taskMenu(v.title)} align="start" className="todo-menu" onClose={() => setCardMenu(null)} entries={entries} />;
      })()}
      {projectCardMenu && (() => {
        const fr = t.locale.startsWith('fr');
        const fullUrl = new URL(projectCardMenu.href, window.location.origin).href;
        return (
          <ActionMenu
            anchor={projectCardMenu.anchor}
            align="start"
            label={projectCardMenu.title}
            className="todo-menu"
            onClose={() => setProjectCardMenu(null)}
            entries={[
              { kind: 'item', key: 'open', label: fr ? 'Ouvrir' : 'Open', icon: <ExternalLink size={14} />, onSelect: () => navigate(projectCardMenu.href) },
              { kind: 'item', key: 'open-tab', label: fr ? 'Ouvrir dans un nouvel onglet' : 'Open in new tab', icon: <ExternalLink size={14} />, onSelect: () => { window.open(projectCardMenu.href, '_blank', 'noopener,noreferrer'); } },
              { kind: 'separator', key: 'sep-copy' },
              { kind: 'item', key: 'copy-link', label: p.copyLink, icon: <Link2 size={14} />, onSelect: () => {
                void copyText(fullUrl).then((ok) => notify({ tone: ok ? 'success' : 'danger', title: (m) => (ok ? m.workPage.pro.linkCopied : m.workPage.pro.copyFailed) }));
              } },
            ]}
          />
        );
      })()}
      {columnMenu && (
        <ActionMenu
          anchor={columnMenu.anchor}
          label={p.columnMenu(keyName(columnMenu.id.split(':').slice(1).join(':')))}
          onClose={() => setColumnMenu(null)}
          entries={[
            ...(!observer && (group === 'status' ? !!quickAddStatus(columnMenu.id.split(':').slice(1).join(':')) : group === 'project')
              ? [{ kind: 'item', key: 'add', label: p.addTask, onSelect: () => setQuick({ lane: columnMenu.id.split(':')[0], column: columnMenu.id.split(':').slice(1).join(':') }) } as MenuEntry]
              : []),
            ...(columnMenu.id.startsWith('all:')
              ? [{ kind: 'item', key: 'fold', label: p.foldColumn, onSelect: () => setFoldedColumns((old) => new Set(old).add(columnMenu.id.slice(4))) } as MenuEntry]
              : []),
          ]}
        />
      )}
      <RunTicketSheet
        draft={runDraft}
        onClose={() => setRunDraft(null)}
        onDispatched={() => {
          ticketRunsRes.reload();
          void afterMutation();
          requests.reload();
        }}
      />
    </div>
  );
}

function FilterIcon() {
  return <svg className="wp-i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M4.5 8h7M6.5 12h3" /></svg>;
}
function GroupIcon() {
  return <svg className="wp-i" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="4" height="11" rx="1" /><rect x="10" y="2.5" width="4" height="7" rx="1" /></svg>;
}
function DisplayIcon() {
  return <svg className="wp-i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6" /><circle cx="10" cy="5" r="1.5" /><circle cx="6" cy="11" r="1.5" /></svg>;
}

/** First-class Agent filter popover: quick status buckets, Claude/Codex/Gemini providers, and named agents/threads (searchable if > 8). */
function AgentFilterPanel({
  anchor,
  catalog,
  value,
  locale,
  onChange,
  onClose,
}: {
  anchor: Anchor;
  catalog: AgentFilterCatalog;
  value: WorkAgentFilter;
  locale: string;
  onChange: (next: WorkAgentFilter) => void;
  onClose: () => void;
}) {
  const fr = locale.toLowerCase().startsWith('fr');
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const filteredNamed = useMemo(
    () =>
      catalog.namedAgents.filter((item) => {
        if (!q) return true;
        const shown = privateName(item.label, 'agent').toLowerCase();
        return shown.includes(q) || item.label.toLowerCase().includes(q);
      }),
    [catalog.namedAgents, q],
  );
  const statusLabel = (status: AgentFilterCatalog['statuses'][number]['value']) =>
    formatAgentFilterLabel({ kind: 'status', value: status }, locale);
  const isSelected = (candidate: WorkAgentFilter) => {
    if (!candidate && !value) return true;
    if (!candidate || !value) return false;
    return candidate.kind === value.kind && candidate.value.toLowerCase() === value.value.toLowerCase();
  };
  return (
    <Floating
      anchor={anchor}
      onClose={onClose}
      className="wp-pop wb-agent-pop"
      role="dialog"
      label={fr ? 'Filtrer par agent' : 'Filter by agent'}
      align="start"
    >
      <div className="wb-agent-pop__section">
        <button
          type="button"
          role="menuitemradio"
          aria-checked={isSelected(null)}
          className={`wp-mi${isSelected(null) ? ' is-on' : ''}`}
          data-agent-option="all"
          onClick={() => onChange(null)}
        >
          <span className="wp-mi__icon" aria-hidden="true">{isSelected(null) ? <Check size={14} /> : <Bot size={14} />}</span>
          <span className="wp-mi__label">{fr ? 'Tous les agents' : 'All agents'}</span>
          <span className="wp-mi__n">{catalog.counts.total}</span>
        </button>
      </div>

      <div className="wp-pop__sep" role="separator" />
      <h4 className="wp-pop__h">{fr ? 'Statut' : 'Status'}</h4>
      <div className="wb-agent-pop__section" role="group" aria-label={fr ? 'Statut des agents' : 'Agent status'}>
        {catalog.statuses.map((opt) => {
          const picked = isSelected({ kind: 'status', value: opt.value });
          return (
            <button
              key={opt.value}
              type="button"
              role="menuitemradio"
              aria-checked={picked}
              className={`wp-mi${picked ? ' is-on' : ''}${opt.count === 0 && !picked ? ' is-zero' : ''}`}
              data-agent-option={`status:${opt.value}`}
              onClick={() => onChange(picked ? null : { kind: 'status', value: opt.value })}
            >
              <span className="wp-mi__icon" aria-hidden="true">
                {opt.value === 'working' ? (
                  <i className="wp-dot wp-dot--live" />
                ) : opt.value === 'needs_you' ? (
                  <i className="wp-dot wp-dot--wait" />
                ) : opt.value === 'finished' ? (
                  <Check size={13} className="wb-ic--finished" />
                ) : opt.value === 'blocked' ? (
                  <AlertCircle size={13} className="wb-ic--blocked" />
                ) : (
                  <i className="wp-dot wp-dot--ready" />
                )}
              </span>
              <span className="wp-mi__label">{statusLabel(opt.value)}</span>
              <span className="wp-mi__n">{opt.count}</span>
            </button>
          );
        })}
      </div>

      <div className="wp-pop__sep" role="separator" />
      <h4 className="wp-pop__h">{fr ? 'Fournisseur' : 'Provider'}</h4>
      <div className="wb-agent-pop__section" role="group" aria-label={fr ? 'Fournisseurs' : 'Providers'}>
        {catalog.providers.map((opt) => {
          const picked = isSelected({ kind: 'provider', value: opt.value });
          return (
            <button
              key={opt.value}
              type="button"
              role="menuitemradio"
              aria-checked={picked}
              className={`wp-mi${picked ? ' is-on' : ''}${opt.count === 0 && !picked ? ' is-zero' : ''}`}
              data-agent-option={`provider:${opt.value}`}
              onClick={() => onChange(picked ? null : { kind: 'provider', value: opt.value })}
            >
              <span className="wp-mi__icon" aria-hidden="true">
                <i className={`wb-prov-dot wb-prov-dot--${opt.value}`} />
              </span>
              <span className="wp-mi__label">{opt.label}</span>
              <span className="wp-mi__n">{opt.count}</span>
            </button>
          );
        })}
      </div>

      {catalog.namedAgents.length > 0 && (
        <>
          <div className="wp-pop__sep" role="separator" />
          <h4 className="wp-pop__h">{fr ? 'Agents & fils' : 'Agents & threads'}</h4>
          {catalog.searchable && (
            <label className="wp-search wp-search--pop wb-agent-pop__search">
              <Search size={14} aria-hidden="true" />
              <input
                autoFocus
                type="search"
                value={query}
                aria-label={fr ? 'Rechercher un agent' : 'Search agents'}
                placeholder={fr ? 'Filtrer les agents…' : 'Filter agents…'}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          )}
          <div className="wb-agent-pop__list" role="group" aria-label={fr ? 'Agents nommés' : 'Named agents'}>
            {filteredNamed.map((opt) => {
              const picked = isSelected({ kind: 'agent', value: opt.value });
              const displayLabel = privateName(opt.label, 'agent');
              return (
                <button
                  key={`${opt.kind}:${opt.value}`}
                  type="button"
                  role="menuitemradio"
                  aria-checked={picked}
                  className={`wp-mi${picked ? ' is-on' : ''}`}
                  data-agent-option={`agent:${opt.value}`}
                  onClick={() => onChange(picked ? null : { kind: 'agent', value: opt.value })}
                >
                  <span className="wp-mi__icon" aria-hidden="true">
                    {picked ? (
                      <Check size={14} />
                    ) : opt.provider ? (
                      <i className={`wb-prov-dot wb-prov-dot--${opt.provider}`} />
                    ) : (
                      <Bot size={13} />
                    )}
                  </span>
                  <span className="wp-mi__label" title={displayLabel}>{displayLabel}</span>
                  <span className="wp-mi__n">{opt.count}</span>
                </button>
              );
            })}
            {!filteredNamed.length && (
              <p className="wp-pop__note">{fr ? 'Aucun agent correspondant.' : 'No matching agents.'}</p>
            )}
          </div>
        </>
      )}
    </Floating>
  );
}

/** Display popover extending WorkPro DisplayPanel with global Swimlanes Expand all / Compact all toggle. */
function WorkDisplayPanel({
  anchor,
  layout,
  onLayout,
  done,
  onDone,
  empty,
  onEmpty,
  density,
  onDensity,
  swimlanes,
  shape,
  order,
  props,
  onProp,
  onClose,
}: {
  anchor: Anchor;
  layout: 'list' | 'board';
  onLayout: (layout: 'list' | 'board') => void;
  done: 'folded' | 'open' | null;
  onDone: (done: 'folded' | 'open') => void;
  empty: 'show' | 'hide' | null;
  onEmpty: (empty: 'show' | 'hide') => void;
  density: 'comfortable' | 'compact' | null;
  onDensity: (density: 'comfortable' | 'compact') => void;
  swimlanes: { expanded: boolean; onChange: (expanded: boolean) => void } | null;
  shape: { value: 'square' | 'sharp' | 'soft'; onChange: (shape: 'square' | 'sharp' | 'soft') => void } | null;
  order: { value: string; options: { value: string; label: string }[]; onChange: (value: string) => void } | null;
  props: Record<CardProp, boolean> | null;
  onProp: (prop: CardProp) => void;
  onClose: () => void;
}) {
  const { t } = useI18n(),
    w = t.workPage,
    p = w.pro,
    fr = t.locale.startsWith('fr');
  const row = (label: string, control: ReactNode) => (
    <div className="wp-field">
      <span className="wp-field__k">{label}</span>
      {control}
    </div>
  );
  return (
    <Floating anchor={anchor} onClose={onClose} className="wp-pop wp-display" role="dialog" label={p.display} align="end">
      {row(p.layout, <Segmented label={p.layout} value={layout} options={[{ value: 'list' as const, label: w.list }, { value: 'board' as const, label: w.board }]} onChange={onLayout} />)}
      {done && row(p.doneColumn, <Segmented label={p.doneColumn} value={done} options={[{ value: 'folded' as const, label: p.folded }, { value: 'open' as const, label: p.opened }]} onChange={onDone} />)}
      {empty && row(p.emptyColumns, <Segmented label={p.emptyColumns} value={empty} options={[{ value: 'show' as const, label: p.show }, { value: 'hide' as const, label: p.hide }]} onChange={onEmpty} />)}
      {swimlanes && row(
        fr ? 'Lignes projet' : 'Project lanes',
        <Segmented
          label={fr ? 'Lignes projet' : 'Project lanes'}
          value={swimlanes.expanded ? 'expanded' : 'compact'}
          options={[
            { value: 'compact' as const, label: fr ? 'Tout réduire' : 'Compact all' },
            { value: 'expanded' as const, label: fr ? 'Tout déplier' : 'Expand all' },
          ]}
          onChange={(next) => swimlanes.onChange(next === 'expanded')}
        />,
      )}
      {density && row(p.cards, <Segmented label={p.cards} value={density} options={[{ value: 'comfortable' as const, label: p.comfortable }, { value: 'compact' as const, label: p.compact }]} onChange={onDensity} />)}
      {shape && row(t.display.style, <Segmented label={t.display.style} value={shape.value} onChange={shape.onChange}
        options={[{ value: 'square' as const, label: t.display.gentle }, { value: 'sharp' as const, label: t.display.sharp }, { value: 'soft' as const, label: t.display.soft }]} />)}
      {order && <>
        <div className="wp-pop__sep" role="separator" />
        <h4 className="wp-pop__h">{p.order}</h4>
        <div className="wp-order" role="radiogroup" aria-label={p.order}>
          {order.options.map((option) => (
            <button key={option.value} type="button" role="radio" aria-checked={order.value === option.value} className="wp-mi"
              onClick={() => order.onChange(option.value)}>
              <span className="wp-mi__icon" aria-hidden="true">{order.value === option.value && <Check size={14} />}</span>
              <span className="wp-mi__label">{option.label}</span>
            </button>
          ))}
        </div>
      </>}
      {props && <>
        <div className="wp-pop__sep" role="separator" />
        <h4 className="wp-pop__h">{p.cardProperties}</h4>
        <div className="wp-toggles" role="group" aria-label={p.cardProperties}>
          {CARD_PROPS.map((prop) => (
            <button key={prop} type="button" className={`wp-tg${props[prop] ? ' is-on' : ''}`} aria-pressed={props[prop]} onClick={() => onProp(prop)}>{p.props[prop]}</button>
          ))}
        </div>
      </>}
    </Floating>
  );
}

type Choice = { id: string; label: string };
function ChoiceButton({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: string;
  choices: Choice[];
  onChange: (id: string) => void;
}) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  return (
    <>
      <button
        type="button"
        className="work-choice"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(event) => setAnchor(anchorOf(event.currentTarget))}
      >
        {choices.find((c) => c.id === value)?.label ?? label}
        <ChevronDown size={14} />
      </button>
      {anchor && (
        <ActionMenu
          anchor={anchor}
          label={label}
          entries={choices.map((c) => ({
            kind: 'radio',
            key: c.id,
            label: c.label,
            checked: c.id === value,
            onSelect: () => onChange(c.id),
          }))}
          onClose={() => setAnchor(null)}
        />
      )}
    </>
  );
}

/** The quiet line of a local project's Overview card: "3 today · 1 late · 2 pages · 2 files" (zeros left out). */
function OverviewExtra({ counts }: { counts: LocalProjectCounts }) {
  const h = useI18n().t.workPage.projectHome;
  const parts = [
    counts.dueToday ? <span key="today">{counts.dueToday} {h.todayCount}</span> : null,
    counts.late ? <span key="late" className="is-late">{counts.late} {h.lateCount}</span> : null,
    counts.pages ? <span key="pages">{counts.pages} {h.pageCount(counts.pages)}</span> : null,
    counts.files ? <span key="files">{counts.files} {h.fileCount(counts.files)}</span> : null,
  ].filter(Boolean);
  return parts.length ? <div className="wp-overview-extra">{parts}</div> : null;
}

function WorkTodos({
  resource: baseResource,
  projectId,
  scopeTicketIds,
  onChange,
  captureAgents,
  area,
  areaOf,
  hiddenProject,
  text: search,
  projectOf,
  group,
  sticky,
  matchesFilters: keep,
  serverFilters,
}: {
  resource: Resource<WorkBoardSnapshot>;
  projectId: string | null | undefined;
  scopeTicketIds: Set<string> | null;
  onChange: () => void;
  captureAgents: string[];
  /** #209: the header's area filter replaces "All domains". */
  area: AreaFilter;
  areaOf: (row: BoardRequest) => AreaId | null;
  hiddenProject: (row: BoardRequest) => boolean;
  text: string;
  /** The project a row belongs to, for its chip, already through the name gate; null for none. */
  projectOf: (row: BoardRequest) => string | null;
  /** The header's Group (Date or State), Display layout and Filter (Agent, Thread, Due). */
  group: 'date' | 'state';
  sticky: boolean;
  matchesFilters: (row: BoardRequest) => boolean;
  /** One agent or one thread: the server also narrows the agent notes. */
  serverFilters: WorkBoardFilters;
}) {
  const privacy = usePrivacy();
  const { t, f } = useI18n(),
    w = t.workPage,
    { notify } = useUi();
  const [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState(false);
  const filters: WorkBoardFilters = { ...serverFilters, group };
  const [editingTodo, setEditingTodo] = useState<string | null>(null);
  const [pending, setPending] = useState<Map<string, BoardRequest>>(() => new Map());
  const hasFilters = !!(filters.agent || filters.thread);
  const filteredResource = useResource(hasFilters ? `work-todos:${JSON.stringify(filters)}` : null, (_, signal) =>
    api.workBoard(filters, signal),
  );
  useVisibleInterval(filteredResource.refresh, 30_000, hasFilters);
  const resource = hasFilters ? filteredResource : baseResource;
  const data = resource.data,
    now = new Date().toISOString(),
    observer = isObserver();
  useEffect(() => {
    if (!data) return;
    setPending((old) => {
      if (!old.size) return old;
      const next = new Map(old);
      for (const row of data.rows) if ((next.get(row.id)?.revision ?? Infinity) <= row.revision) next.delete(row.id);
      return next.size === old.size ? old : next;
    });
  }, [data]);
  const parsed = parseWorkCapture(text, now, captureAgents);
  const scopedRows =
    data?.rows.filter(
      (row) =>
        !hiddenProject(row) &&
        inArea(areaOf(row), area) &&
        matches(search, row.title, row.owner?.name, row.ticket?.title, row.ticket?.number?.toString()) &&
        (!scopeTicketIds ||
          (row.projectId !== undefined ? row.projectId === projectId : scopeTicketIds.has(row.id) || (!!row.ticket && scopeTicketIds.has(row.ticket.id)))),
    ) ?? [];
  // #209: several agent requests on one ticket show once, on that ticket.
  const { rows: all, requests: requestCounts } = withoutTicketTwins(scopedRows, new Set());
  const rows = all.filter(keep).map((row) => pending.get(row.id) ?? row);
  // #336: his to-dos closed as not needed, in the same scope, area and search as the open ones.
  const [closedFold, setClosedFold] = useStoredChoice('master-board.work.todos-closed', 'hidden', ['hidden', 'shown'] as const);
  const showClosed = closedFold === 'shown';
  const [backlogFold, setBacklogFold] = useStoredChoice('master-board.work.todos-backlog', 'hidden', ['hidden', 'shown'] as const);
  const showBacklog = backlogFold === 'shown';
  const closedRows = (data?.closed ?? []).filter(
    (row) => !hiddenProject(row) && inArea(areaOf(row), area) && matches(search, row.title) &&
      (!scopeTicketIds || (row.projectId !== undefined ? row.projectId === projectId : !!row.ticket && scopeTicketIds.has(row.ticket.id))),
  );
  async function reopen(row: BoardRequest) {
    if (observer || busy) return;
    setBusy(true);
    try {
      await api.workBoardTodo({ action: 'restore', requestId: requestId(), id: row.id, expectedRevision: row.revision });
      resource.reload();
      onChange();
      notify({ tone: 'success', title: (m) => m.workPage.todoMenu.restored });
    } catch {
      setFailure(true);
    } finally {
      setBusy(false);
    }
  }
  async function update(
    row: BoardRequest,
    fields: { state?: BoardRequest['state']; title?: string; due?: string | null },
  ) {
    if (observer || busy) return;
    setBusy(true);
    setFailure(false);
    morph(() => setPending((old) => new Map(old).set(row.id, { ...row, ...fields, revision: row.revision + 1 })));
    try {
      const saved = await api.workBoardTodo({
        action: 'update',
        requestId: requestId(),
        id: row.id,
        expectedRevision: row.revision,
        ...fields,
      });
      setPending((old) => new Map(old).set(row.id, saved));
      resource.reload();
      onChange();
      notify({
        tone: 'success',
        title: (m) => m.workPage.saved,
        action: {
          label: (m) => m.workPage.undo,
          run: () => {
            void api
              .workBoardTodo({
                action: 'update',
                requestId: requestId(),
                id: row.id,
                expectedRevision: saved.revision,
                ...(fields.state !== undefined
                  ? { state: row.state, ...(row.taskStatus ? { taskStatus: row.taskStatus } : {}) }
                  : {}),
                ...(fields.title !== undefined ? { title: row.title } : {}),
                ...(fields.due !== undefined ? { due: row.due } : {}),
              })
              .then(
                () => {
                  resource.reload();
                  onChange();
                },
                () => setFailure(true),
              );
          },
        },
      });
    } catch {
      setPending((old) => {
        const next = new Map(old);
        next.delete(row.id);
        return next;
      });
      setFailure(true);
    } finally {
      setBusy(false);
    }
  }

  async function capture() {
    if (observer || busy || !parsed.title || parsed.invalid) return;
    setBusy(true);
    setFailure(false);
    try {
      await api.workBoardTodo({
        action: 'create',
        requestId: requestId(),
        title: parsed.title,
        due: parsed.due,
        ...(area !== 'all' && !projectId ? { area: area === 'to-sort' ? null : area } : {}),
        projectId,
        ...(parsed.owner ? { assignee: parsed.owner as 'coach' | 'tutor' } : {}),
      });
      setText('');
      resource.reload();
    } catch {
      setFailure(true);
    } finally {
      setBusy(false);
    }
  }
  /** #209: one line per to-do, as in the List: box or status, #ticket and title, owner, project, date. */
  function compactRow(row: BoardRequest) {
    const own = row.kind === 'todo',
      checked = row.state === 'done',
      late = !checked && !inBacklog(row) && isLate(row.due, now),
      count = requestCounts.get(row.id) ?? 0,
      project = projectOf(row);
    return (
      <TodoMenuHost key={row.id} item={observer ? null : menuTarget(row)} deletable={observer ? null : deletableTask(row.id, row.title, row.revision)} now={now} onChanged={() => { resource.reload(); onChange(); }}
        onFailure={() => setFailure(true)} onDone={() => void update(row, { state: checked ? 'todo' : 'done' })} onEdit={() => editTitle(row.id)}>
        {(menu) => (
      <div className={`wt-row${checked ? ' is-done' : ''}${editingTodo === row.id ? ' is-editing' : ''}`} data-request-id={row.id} data-kind={row.kind} {...menu.rowProps}>
        {own ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            aria-label={`${w.done}: ${row.title}`}
            disabled={observer || busy}
            className={`wl-box${checked ? ' is-on' : ''}`}
            onClick={() => void update(row, { state: checked ? 'todo' : 'done' })}
          >
            {checked && <Check size={12} />}
          </button>
        ) : (
          <span
            className={`wl-ic wl-ic--${checked ? 'done' : row.state === 'in-progress' ? 'prog' : 'open'}`}
            role="img"
            aria-label={t.workPage[row.state === 'in-progress' ? 'active' : checked ? 'done' : 'todo']}
          />
        )}
        <span className="wt-title">
          {row.ticket && row.ticket.number !== null && <span className="wt-tk">#{row.ticket.number}</span>}
          {own && !observer ? (
            <input
              className="work-todo__title"
              aria-label={w.taskTitle}
              defaultValue={row.title}
              key={`${row.id}:${row.revision}`}
              onBlur={(event) => {
                setEditingTodo((id) => (id === row.id ? null : id));
                const title = event.target.value.trim();
                if (title && title !== row.title) void update(row, { title });
                else event.target.value = row.title;
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') {
                  event.currentTarget.value = row.title;
                  event.currentTarget.blur();
                }
              }}
            />
          ) : null}
          <span className={own && !observer ? 'wt-text wt-text--m' : 'wt-text'}>{row.title}</span>
          <TodoLabel label={row.label} />
        </span>
        <span className="wt-own">
          {own && !row.owner ? ownerName(w.you) : privateName(requestOwner(row.owner, ownerName(w.you)), 'agent')}
          {count > 1 && <span className="wt-once">{w.requests(count)}</span>}
        </span>
        <span className="wt-pj">{project && <span className="wt-pchip">{project}</span>}</span>
        <span className={`wt-due${late ? ' is-late' : ''}`}>
          {row.doneAt ? (
            `${w.done} · ${f.clockTime(row.doneAt)}`
          ) : observer || (!own && !row.due) ? (
            !own && row.eta ? workDueWords(row.eta, now, t, f) : !own && row.kind === 'agent' ? w.noEta : !own ? t.workPage[row.state === 'in-progress' ? 'active' : 'todo'] : workDueWords(row.due, now, t, f)
          ) : (
            <DateControl due={row.due} now={now} disabled={busy} onChange={(due) => void update(row, { due })} />
          )}
        </span>
        <span className="todo-row-acts">{menu.deleteButton}{menu.button ?? <span className="todo-more-slot" aria-hidden="true" />}</span>
        <PostponedLine row={row} />
      </div>
        )}
      </TodoMenuHost>
    );
  }
  /** #336: Edit from the row menu focuses the title in place (on a phone the field shows only then). */
  function editTitle(id: string) {
    if (sticky) { setEditingTodo(id); return; }
    flushSync(() => setEditingTodo(id));
    const input = document.querySelector<HTMLInputElement>(`[data-request-id="${CSS.escape(id)}"] input.work-todo__title`);
    input?.focus({ preventScroll: true });
    input?.select();
  }
  function rowView(row: BoardRequest) {
    return (
      <PrivateGuard key={row.id} fields={[row]}>
        <TodoMenuHost item={observer ? null : menuTarget(row)} deletable={observer ? null : deletableTask(row.id, row.title, row.revision)} now={now} onChanged={() => { resource.reload(); onChange(); }}
          onFailure={() => setFailure(true)} onDone={() => void update(row, { state: row.state === 'done' ? 'todo' : 'done' })} onEdit={() => editTitle(row.id)}>
        {(menu) => (
        <article
          className={`work-todo${row.state === 'done' ? ' is-done' : ''}`}
          data-request-id={row.id}
          data-kind={row.kind}
          {...menu.rowProps}
          style={transitionStyle(row.id)}
          draggable={sticky && editingTodo !== row.id && row.kind === 'todo' && !observer && !busy}
          onDragStart={(event) => event.dataTransfer.setData('application/x-master-board-todo', row.id)}
        >
          {row.kind === 'todo' ? (
            <input
              type="checkbox"
              aria-label={`${w.done}: ${row.title}`}
              checked={row.state === 'done'}
              disabled={observer || busy}
              onChange={() => void update(row, { state: row.state === 'done' ? 'todo' : 'done' })}
            />
          ) : (
            <span
              className="work-todo__agent"
              aria-label={t.workPage[row.state === 'in-progress' ? 'active' : row.state === 'done' ? 'done' : 'todo']}
            >
              →
            </span>
          )}
          <div className="work-todo__text">
            {!observer && row.kind === 'todo' && (!sticky || editingTodo === row.id) ? (
              <input
                className="work-todo__title"
                aria-label={w.taskTitle}
                defaultValue={row.title}
                key={`${row.id}:${row.revision}`}
                autoFocus={sticky}
                onBlur={(event) => {
                  setEditingTodo(null);
                  const title = event.target.value.trim();
                  if (title && title !== row.title) void update(row, { title });
                  else event.target.value = row.title;
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                  if (event.key === 'Escape') {
                    event.currentTarget.value = row.title;
                    event.currentTarget.blur();
                  }
                }}
              />
            ) : (
              <span>{row.title}</span>
            )}
            {sticky && !observer && row.kind === 'todo' && editingTodo !== row.id && (
              <button className="work-todo__edit" type="button" onClick={() => setEditingTodo(row.id)}>
                {t.common.edit}
              </button>
            )}
            <PostponedLine row={row} />
            <TodoLabel label={row.label} />
            <span className="work-todo__meta">
              {row.ticket && `${row.ticket.number !== null ? `#${row.ticket.number} ` : ''}${row.ticket.title}`}
              {row.owner && ` · ${privateName(row.owner.name, 'agent')}`}
              {(requestCounts.get(row.id) ?? 0) > 1 && <span className="wl-once"> · {w.requests(requestCounts.get(row.id)!)}</span>}
              {row.noteLine && <a href={paths.notes(row.noteLine.noteId)}> · {t.nav.notes}</a>}
              {row.kind === 'agent' && ` · ${row.eta ? workDueWords(row.eta, now, t, f) : w.noEta}`}
              {row.proof.map((url) => (
                <a key={url} href={url} target="_blank" rel="noreferrer">
                  {' '}
                  · {t.common.open}
                </a>
              ))}
            </span>
          </div>
          <div className={isLate(row.due, now) && row.state !== 'done' ? 'work-todo__due is-late' : 'work-todo__due'}>
            {row.doneAt ? (
              <span>
                {w.done} · {f.clockTime(row.doneAt)}
              </span>
            ) : observer ? (
              <span>{workDueWords(row.due, now, t, f)}</span>
            ) : (
              <DateControl due={row.due} now={now} disabled={busy} onChange={(due) => void update(row, { due })} />
            )}
          </div>
          {sticky && row.kind === 'todo' && !observer && (
            <ChoiceButton
              label={t.moves.menu}
              value={row.state}
              choices={[
                { id: 'todo', label: w.todo },
                { id: 'in-progress', label: w.active },
                { id: 'done', label: w.done },
              ]}
              onChange={(state) => void update(row, { state: state as BoardRequest['state'] })}
            />
          )}
          {(menu.deleteButton || menu.button) && <span className="todo-row-acts">{menu.deleteButton}{menu.button}</span>}
        </article>
        )}
        </TodoMenuHost>
      </PrivateGuard>
    );
  }
  const mine = rows.filter((r) => r.kind === 'todo'),
    agents = rows.filter((r) => r.kind === 'agent');
  // #337: someday to-dos, in their own fold under the date groups.
  const backlogRows = mine.filter((r) => todoDateGroup(r, now) === 'backlog');
  const dateGroups = [
    { id: 'today', name: w.today, rows: mine.filter((r) => todoDateGroup(r, now) === 'today') },
    { id: 'upcoming', name: w.upcoming, rows: mine.filter((r) => todoDateGroup(r, now) === 'upcoming') },
    { id: 'anytime', name: w.anytime, rows: mine.filter((r) => todoDateGroup(r, now) === 'anytime') },
    { id: 'asked', name: w.asked, rows: agents },
    { id: 'done', name: w.done, rows: mine.filter((r) => todoDateGroup(r, now) === 'done') },
  ];
  const groups =
    filters.group === 'state'
      ? (['todo', 'in-progress', 'done'] as const).map((state) => ({
          id: state,
          name: state === 'todo' ? w.todo : state === 'done' ? w.done : w.active,
          rows: rows.filter((row) => row.state === state),
        }))
      : dateGroups;
  return (
    <div className="work-todos">
      {!observer && (
        <form
          className="work-capture"
          onSubmit={(event) => {
            event.preventDefault();
            void capture();
          }}
        >
          <Plus size={19} />
          <input
            aria-label={w.addTodo}
            placeholder={w.addTodo}
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={600}
            title={w.captureHelp}
          />
          {parsed.due && <span>{workDueWords(parsed.due, now, t, f)}</span>}
          {parsed.owner && <span>→ {parsed.owner}</span>}
          <button type="submit" disabled={busy || !parsed.title || parsed.invalid}>
            {w.add}
          </button>
        </form>
      )}
      {(failure || resource.error) && (
        <p role="alert">
          {failure ? w.writeFailed : w.unread}
          <button onClick={resource.reload}>{w.retry}</button>
        </p>
      )}
      {parsed.invalid && <p role="alert">{w.dateError}</p>}
      {!data && !resource.error && <p role="status">{t.common.loading}</p>}
      {data &&
        (sticky ? (
          <div className="work-todo-board">
            {(['todo', 'in-progress', 'done'] as const).map((state) => (
              <section
                key={state}
                data-todo-column={state}
                onDragOver={(event) => {
                  if (!observer && event.dataTransfer.types.includes('application/x-master-board-todo'))
                    event.preventDefault();
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const row = rows.find((r) => r.id === event.dataTransfer.getData('application/x-master-board-todo'));
                  if (row && row.kind === 'todo') void update(row, { state });
                }}
              >
                <h2>{state === 'todo' ? w.todo : state === 'done' ? w.done : w.active}</h2>
                <PrivateRows items={rows.filter(r => r.state === state)} fields={r => [r]} atEnd>{rowView}</PrivateRows>
              </section>
            ))}
          </div>
        ) : (
          groups
            .filter((g) => g.id === 'today' || g.rows.length)
            .map((group) => {
              // #209: the List's row anatomy; private rows collapse into one bounded row per group.
              const { shown, hidden } = splitPrivate(group.rows, (r) => !privacy.reveal && privateRow([r]));
              const late = group.rows.filter((r) => r.state !== 'done' && isLate(r.due, now)).length;
              return (
                <section key={group.id} className="wt-group" data-todo-group={group.id}>
                  <h2 className="wt-h">
                    {group.name}
                    <span className="wt-c">{group.rows.length}</span>
                    {group.id === 'today' && late > 0 && <span className="wt-note">{w.lateTotal(late)}</span>}
                    {group.id === 'asked' && <span className="wt-note">{w.askedOnce}</span>}
                  </h2>
                  <div className="wl-rows">
                    {shown.map(compactRow)}
                    {!shown.length && !hidden && <div className="wt-empty">{w.nothingHere}</div>}
                    {hidden > 0 && (
                      <div className="wl-private" role="note">
                        <LockKeyhole size={14} aria-hidden="true" />
                        <span>
                          <b>{w.privateItems(hidden)}</b>
                          <span className="wl-private__hint"> · {w.privateHint}</span>
                        </span>
                        {!privacy.observer && (
                          <button type="button" className="wl-show" onClick={privacy.toggle}>
                            {w.show}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              );
            })
        ))}
      {data && !sticky && filters.group !== 'state' && backlogRows.length > 0 && (
        <section className="wt-group wt-backlog" data-todo-group="backlog">
          <button type="button" className="wt-h wt-fold" aria-expanded={showBacklog} onClick={() => setBacklogFold(showBacklog ? 'hidden' : 'shown')}>
            <ChevronRight size={15} aria-hidden="true" style={{ transform: showBacklog ? 'rotate(90deg)' : undefined }} />
            {w.backlogFold}
            <span className="wt-c">{backlogRows.length}</span>
          </button>
          {showBacklog && (
            <div className="wl-rows">
              <PrivateRows items={backlogRows} fields={(r) => [r]} atEnd>{compactRow}</PrivateRows>
            </div>
          )}
        </section>
      )}
      {data && !sticky && filters.group !== 'state' && closedRows.length > 0 && (
        <section className="wt-group wt-closed" data-todo-group="closed">
          <button type="button" className="wt-h wt-fold" aria-expanded={showClosed} onClick={() => setClosedFold(showClosed ? 'hidden' : 'shown')}>
            <ChevronRight size={15} aria-hidden="true" style={{ transform: showClosed ? 'rotate(90deg)' : undefined }} />
            {w.todoMenu.closed}
            <span className="wt-c">{closedRows.length}</span>
          </button>
          {showClosed && (
            <div className="wl-rows">
              <PrivateRows items={closedRows} fields={(r) => [r]} atEnd>
                {(row) => (
                  <div key={row.id} className="wt-closedrow" data-request-id={row.id} data-kind="todo">
                    <span aria-hidden="true" />
                    <span className="wt-closed__text">
                      <span className="wt-text">{row.title}</span>
                      <span className="wt-closed__reason">{row.closed?.reason ?? w.todoMenu.noReason}</span>
                      <span className="wt-closed__meta">{w.todoMenu.closedOn(f.axisDay.format(new Date(row.closed!.at)))}{projectOf(row) ? ` · ${projectOf(row)}` : ''}</span>
                    </span>
                    {!observer && (
                      <button type="button" className="wt-restore" disabled={busy} aria-label={w.todoMenu.restoreTitle(row.title)} onClick={() => void reopen(row)}>
                        {w.restore}
                      </button>
                    )}
                  </div>
                )}
              </PrivateRows>
            </div>
          )}
        </section>
      )}
      {!!data?.notes.length && (
        <section className="work-todo-group">
          <h2>{w.notes}</h2>
          {data.notes.map((note) => (
            <PrivateGuard key={note.id} fields={[note]}>
              <article className="work-agent-note">
                <strong>{privateName(note.owner, 'agent')}</strong>
                <p>{note.text}</p>
                {note.ticket?.title}
                {!observer && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      void api.workBoardReadNote(note.id).then(resource.reload, () => setFailure(true));
                    }}
                  >
                    {w.markRead}
                  </button>
                )}
              </article>
            </PrivateGuard>
          ))}
        </section>
      )}
    </div>
  );
}

/** Maps a non-local Work project scope (`config:atlas`, `master-board`, or a GitHub repo project) to its Library system project id. */
function resolveSystemLibraryProjectId(
  scope: string,
  selectedTitle: string | null,
  scopedEntries: BoardEntry[],
  configuredProjects: readonly BoardProject[],
  catalogueEntries: readonly CatalogueEntry[],
): string | null {
  if (scope === 'all' || scope === 'unsorted') return null;
  const raw = scope.startsWith(CONFIG_PROJECT) ? scope.slice(CONFIG_PROJECT.length) : scope;
  const available = new Set(
    catalogueEntries
      .filter((entry) => !(entry.localProjects?.length) && (entry.shelfProject || entry.project))
      .map((entry) => (entry.shelfProject ?? entry.project)!),
  );
  if (available.has(raw)) return raw;
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const titleNorm = selectedTitle ? norm(selectedTitle) : '';
  const repos = new Set(scopedEntries.map((entry) => entry.ticket.repository?.toLowerCase()).filter((r): r is string => Boolean(r)));
  for (const proj of configuredProjects) {
    if (proj.id === raw) return proj.id;
    if (titleNorm && (norm(proj.id) === titleNorm || (proj.label && norm(proj.label) === titleNorm))) return proj.id;
    if (proj.repositories?.some((repo) => repos.has(repo.toLowerCase()))) return proj.id;
  }
  if (titleNorm) {
    for (const id of available) {
      if (norm(id) === titleNorm) return id;
    }
  }
  return null;
}
