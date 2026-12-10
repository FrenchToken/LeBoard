import { DecisionLog } from './DecisionLog';
import { FeedbackLog } from './FeedbackLog';
import { DeletedLibrary } from './DeletedLibrary';
import { catalogueDeleteTarget, subscribeLibraryDeletion, useLibraryItemDelete, type LibraryDeleteTarget } from '../components/LibraryDelete';
import { displayPreferences } from '../lib/displayPreferences';
import { PrivateRows } from '../components/PrivateRows';
import { useI18n } from '../i18n';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  Layers,
  Lock,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Smile,
  Tag,
  Trash2,
} from 'lucide-react';
import { WORKSPACE_TEMPLATES, type WorkspaceTemplateId } from '../../shared/workspace-templates';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from '../components/ChatControls';
import { WorkspaceIconPicker } from '../components/WorkspaceIconPicker';
import { useWorkspaceSidebar, workspaceSidebar } from '../lib/workspaceSidebar';
import { columnStore } from '../lib/columns';
import { projectChip, projectHomePath } from '../lib/projectHome';
import '../styles/project-home.css';
import { catalogueKey, type CatalogueEntry, type CatalogueSearchResult } from '../../shared/catalogue';
import { DOMAINS, LENSES, NO_DOMAIN, NO_TOPIC, TOPICS, domainLabel, matchesLibrary, projectLabel, topicLabel, type LibraryFilters, type Lens } from '../../shared/artifact-library';
import { AUTHORITY_WORD, type SourceSummary } from '../../shared/sources';
import type { LocalProject } from '../../shared/work-projects';
import { folderSegments, fsFolderKey } from '../../shared/library-fs';
import { useUi } from '../state/ui';
import { usePrivacy, useReveal, usePrivacyRevision } from '../lib/privacy';
import '../styles/sources.css';
import { api } from '../api';
import { Link, Redirect, navigate, paths, readingQuery, type Route } from '../router';
import { useResource, isTypingTarget } from '../lib/hooks';
import { tabOf, useAttention } from '../lib/attention';
import { isExternalSource, isSynthesis, readingParams, synthesisHome } from '../lib/knowledge';
import { refreshCatalogue, useCatalogue } from '../lib/catalogue';
import { catalogueOpenUrl, shelfPageRef } from '../lib/catalogueList';
import { DEFAULT_LIBRARY_VIEW, forgetSavedLibraryView, libraryEntries, libraryRows, peekLibraryTopic, switchLens, takeLibraryTopic, type LibraryView } from '../lib/artifactLibrary';
import { usePublishPage } from '../lib/pageContext';
import { privateName } from '../lib/privateName';
import { AuthorButton } from '../components/AuthorButton';
import { TicketLink, useCreatorName } from '../components/CatalogueRow';
import { PersonalLoading } from '../components/Personal';
import { ArtifactReader, type PageChrome } from './ArtifactReader';
import { NoteOutboxControl, NoteOutboxDialog } from '../components/NoteOutbox';
import { useNoteOutbox } from '../lib/useNoteOutbox';
import { TalkToAgentButton } from '../components/TalkToAgent';
import { ColumnLayout } from '../components/ColumnLayout';
import { Toolbar, morph } from '../components/System';
import { LibraryDisplayControls, LibraryTable } from '../components/LibraryTable';
import { LIBRARY_DISPLAY_KEY, parseLibraryDisplay, type LibraryDisplay } from '../lib/libraryDisplay';
import '../styles/artifacts-library.css';
import '../styles/library-table.css';
import { observerLock, unlessObserver } from '../lib/observerLock';
import { useViewportWidth } from '../lib/dockLayout';
import { configProjectName, findTreeTrail, inPrivateProject, libraryTreeModel, type TreeViewMode } from '../lib/libraryFolders';
import { privateRow } from '../lib/todayPage';
import { LibraryFolderList, LibraryTreePane, openInLibrary, useTreeFolds } from './LibraryTree';
import { LibraryMap } from './LibraryMap';

type ShellRoute = Extract<Route, { view: 'artifacts' | 'library' }>;
const LENS_LABEL = { all: 'All', work: 'Work', learning: 'Learning', resources: 'Resources' };
const TYPES = [['pr', 'PR explainer'], ['decision', 'Decision'], ['course', 'Course or concept'], ['notes', 'Work notes'], ['resource', 'Resource'], ['explanation', 'Explanation'], ['record', 'Record']] as const;

/** Every load starts on All with no filter. An old saved filter is deleted, never restored. */
function readView(): LibraryView {
  try { forgetSavedLibraryView(localStorage); } catch { /* No storage: nothing to restore. */ }
  return { ...DEFAULT_LIBRARY_VIEW };
}

/** Full text stays on the server. A pending search keeps its last result. */
function useSearch(query: string) {
  const [asked, setAsked] = useState(query.trim());
  useEffect(() => { const timer = window.setTimeout(() => setAsked(query.trim()), 120); return () => clearTimeout(timer); }, [query]);
  const search = useResource(asked ? `catalogue-search::${asked}` : null, (_, signal) => api.catalogueSearch(asked, null, signal));
  const held = useRef<{ asked: string; results: CatalogueSearchResult[] } | null>(null);
  if (!query.trim()) held.current = null;
  else if (search.data && asked) held.current = { asked, results: search.data.results };
  return { held: held.current, waiting: Boolean(query.trim()) && !held.current, failed: Boolean(search.error) };
}

export function ArtifactsShell({ route }: { route: ShellRoute }) {
  const libraryView = route.view === 'library' ? new URLSearchParams(route.query).get('view') : null;
  return libraryView === 'decisions' ? <DecisionLog /> : libraryView === 'feedback' ? <FeedbackLog /> : libraryView === 'deleted' ? <DeletedLibrary /> : <ArtifactsShellMain route={route} />;
}

function ArtifactsShellMain({ route }: { route: ShellRoute }) {
  const { t } = useI18n();
  const catalogue = useCatalogue();
  const entries = useMemo(() => catalogue.data?.entries ?? [], [catalogue.data]);
  const byKey = useMemo(() => new Map(entries.map(entry => [entry.key, entry])), [entries]);
  const opened = route.id ? catalogueKey(route.view === 'artifacts' ? 'page' : 'artifact', route.id) : null;
  const routeParams = useMemo(() => new URLSearchParams(route.view === 'library' ? route.query : ''), [route]);
  const graphView = route.view === 'library' && routeParams.get('view') === 'graph';
  const spaceParam = route.view === 'library' ? routeParams.get('space') : null;
  const entry = opened ? byKey.get(opened) ?? null : null;

  const libraryQuery = route.view === 'library' ? route.query : '';
  // Entering Library list/space view always reveals the Library rail (manual folds while staying on the view remain intact).
  useEffect(() => {
    if (route.view === 'library' && !route.id) columnStore.setFolded('library', false);
  }, [route.view, route.id, libraryQuery]);

  const [view, setView] = useState<LibraryView>(() => {
    const saved = readView(), topic = peekLibraryTopic();
    const query = new URLSearchParams(route.view === 'library' ? route.query : '').get('q');
    return { ...saved, ...(topic ? { topic } : {}), ...(query === null ? {} : { query }) };
  });
  useEffect(() => { takeLibraryTopic(); }, []);
  const [sheet, setSheet] = useState<'scope' | 'filter' | null>(null);
  const [outboxOpen, setOutboxOpen] = useState(false);
  const [display, setDisplay] = useState(() => { try { return parseLibraryDisplay(displayPreferences.getItem(LIBRARY_DISPLAY_KEY)); } catch { return parseLibraryDisplay(null); } });
  const changeDisplay = useCallback((next: Partial<LibraryDisplay>) => morph(() => {
    if (next.mode === 'tree') setView(old => old.lens === 'all' ? old : { ...old, lens: 'all', domain: undefined });
    setDisplay(old => ({ ...old, ...next }));
  }), []);
  useEffect(() => { try { displayPreferences.setItem(LIBRARY_DISPLAY_KEY, JSON.stringify(display)); } catch { /* This visit still works. */ } }, [display]);
  const nameOf = useCreatorName();
  const folds = useTreeFolds();
  const [folder, setFolder] = useState(() => spaceParam || 'recent');
  const [phoneList, setPhoneList] = useState(false);
  const phone = useViewportWidth() <= 860;
  const leadName = useCallback((item: CatalogueEntry) => item.lead?.label ? privateName(item.lead.label, 'agent') : nameOf(item.lead ?? item.creator) ?? 'Unknown creator', [nameOf]);
  const search = useSearch(view.query);
  const publicRows = useMemo(() => libraryEntries(entries), [entries]);
  const searchable = useMemo(() => {
    if (!view.query.trim()) return publicRows;
    const keys = new Set(search.held?.results.map(result => result.key) ?? []);
    return publicRows.filter(item => keys.has(item.key));
  }, [publicRows, view.query, search.held]);
  const rows = useMemo(() => libraryRows(searchable, view, true), [searchable, view]);
  const searching = Boolean(view.query.trim());

  const treeRows = useMemo(() => {
    if (display.treeView !== 'courses') {
      return libraryRows(searchable, { ...view, lens: 'all' }, true);
    }
    const eligible = entries.filter(item => !item.private && item.space !== 'private');
    const afterSearch = !view.query.trim()
      ? eligible
      : (() => {
          const keys = new Set(search.held?.results.map(result => result.key) ?? []);
          return eligible.filter(item => keys.has(item.key));
        })();
    return afterSearch
      .filter(item => matchesLibrary(item, { ...view, lens: 'all' }))
      .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || a.key.localeCompare(b.key));
  }, [display.treeView, searchable, entries, view, search.held]);

  const treeReveal = useReveal();
  const treePrivacyRev = usePrivacyRevision();
  const workProjects = useResource('work-projects', (_, signal) => api.workProjects(signal));
  const localProjects = useMemo(() => (workProjects.data?.projects ?? []).filter(project => !(workProjects.data?.hiddenIds ?? []).includes(project.id)), [workProjects.data]);
  const foldersRes = useResource('library-folders', (_, signal) => api.libraryFolders(signal));
  const customFolders = useMemo(() => foldersRes.data?.folders ?? [], [foldersRes.data]);
  const sourcesRes = useResource('sources-list', (_, signal) => api.sources(signal));
  const sourcesCount = sourcesRes.data?.sources?.length ?? 0;
  const outbox = useNoteOutbox();
  const outboxCount = outbox.data?.count ?? 0;
  const onFsMutated = useCallback(() => { foldersRes.reload(); refreshCatalogue(); }, [foldersRes]);

  const treeModel = useMemo(
    () =>
      libraryTreeModel(treeRows, Date.now(), display.treeView, {
        reveal: treeReveal,
        isEntryPrivate: (item) => Boolean(item.private || (!treeReveal && (inPrivateProject(item) || privateRow([item])))),
        redactLabel: (raw, kind) => {
          if (treeReveal) return raw;
          if (privateRow([raw])) return null;
          return kind === 'agent' ? privateName(raw, 'agent') : raw;
        },
        customFolders,
        localProjects,
      }),
    [treeRows, display.treeView, treeReveal, treePrivacyRev, customFolders, localProjects],
  );

  // Support `?space=<folderKey>` query param (e.g. `/bibliotheque?space=local:<id>` or `/bibliotheque?space=project:<id>`).
  useEffect(() => {
    if (!spaceParam) return;
    setFolder(spaceParam);
    if (display.mode !== 'tree') changeDisplay({ mode: 'tree' });
    if (display.treeView !== 'project') changeDisplay({ treeView: 'project' });
    if (phone) setPhoneList(true);
  }, [spaceParam]); // eslint-disable-line react-hooks/exhaustive-deps

  // Once the tree model loads, reveal & expand the requested `?space=` trail in the rail.
  useEffect(() => {
    if (!spaceParam) return;
    const trail = findTreeTrail(treeModel.roots, spaceParam);
    if (trail.length > 0) {
      folds.reveal(trail.map(n => n.key));
    }
  }, [spaceParam, treeModel.roots, folds.reveal]); // eslint-disable-line react-hooks/exhaustive-deps

  const count = useCallback((filters: LibraryFilters) => libraryRows(searchable, filters, true).length, [searchable]);
  const patch = (next: Partial<LibraryView>) => {
    const update = () => setView(old => ({ ...old, ...next }));
    if (next.query !== undefined) update(); else morph(update);
  };
  const clear = () => setView({ ...DEFAULT_LIBRARY_VIEW, lens: view.lens });
  const showAll = () => setView({ ...DEFAULT_LIBRARY_VIEW });
  const chooseLens = (lens: Lens | 'all') => { setView(old => switchLens(old, lens, entries)); if (opened) navigate(paths.library()); };
  const chooseTopic = (topic: string) => {
    setView(old => {
      const next = { ...old, topic: old.topic === topic ? undefined : topic };
      return old.lens === 'learning' && next.topic ? { ...next, domain: TOPICS.find(item => item.id === next.topic)?.domain ?? NO_DOMAIN } : next;
    });
  };
  const chooseScope = (id: string) => setView(old => old.lens === 'learning'
    ? { ...old, domain: old.domain === id ? undefined : id, topic: undefined }
    : { ...old, project: old.project === id ? undefined : id });
  const needFacets = display.mode !== 'tree' || sheet !== null;
  const projects = useMemo(() => [...new Set(publicRows.flatMap(item => item.project ?? []))].sort(), [publicRows]);
  const localChoices = useMemo(
    () => needFacets ? localProjects.map(project => ({ id: project.id, label: project.title, count: count({ ...view, localProject: project.id }) })) : [],
    [needFacets, localProjects, view, count],
  );
  const scope = view.lens === 'learning' ? view.domain : view.lens === 'work' ? view.project : undefined;
  const scopes = useMemo(
    () => !needFacets ? [] : view.lens === 'learning'
      ? [...DOMAINS.map(domain => ({ id: domain.id, label: domainLabel(domain.id), count: count({ ...view, domain: domain.id }) })),
        { id: NO_DOMAIN, label: 'No domain yet', count: count({ ...view, domain: NO_DOMAIN }) }]
      : projects.map(project => ({ id: project, label: projectLabel(project), count: count({ ...view, project }) })),
    [needFacets, view, projects, count],
  );
  const topicOptions = useMemo(() => {
    if (!needFacets) return [];
    const topicChoices = TOPICS.filter(topic => view.lens !== 'learning' || !view.domain || topic.domain === view.domain)
      .map(topic => ({ ...topic, count: count({ ...view, topic: topic.id }) }));
    return [...topicChoices, { id: NO_TOPIC, label: 'No topic yet', domain: null, count: count({ ...view, topic: NO_TOPIC }) }];
  }, [needFacets, view, count]);

  const teams = useMemo(() => {
    const groups = new Map<string, { id: string; label: string; sessions: Map<string, CatalogueEntry>; count: number }>();
    for (const item of libraryRows(searchable, { ...view, lead: undefined, creator: undefined }, true)) {
      const lead = item.lead ?? item.creator;
      if (!lead) continue;
      const team = groups.get(lead.sessionId) ?? { id: lead.sessionId, label: leadName(item), sessions: new Map(), count: 0 };
      team.count++;
      if (item.creator) team.sessions.set(item.creator.sessionId, item);
      groups.set(team.id, team);
    }
    for (const item of publicRows) {
      const id = (item.lead ?? item.creator)?.sessionId;
      const group = id ? groups.get(id) : null;
      if (group && item.creator) group.sessions.set(item.creator.sessionId, item);
    }
    return [...groups.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [searchable, publicRows, view, leadName]);
  const selectedTeam = teams.find(team => team.id === view.lead);
  const teamSize = view.lead ? new Set(publicRows.filter(item => (item.lead ?? item.creator)?.sessionId === view.lead).flatMap(item => item.creator?.sessionId ?? [])).size : 0;
  const by = view.lead ? selectedTeam?.label ?? (() => { const item = publicRows.find(item => (item.lead ?? item.creator)?.sessionId === view.lead); return item ? leadName(item) : 'Selected creator'; })() : '';
  const tokens: { key: keyof LibraryView; label: string }[] = [
    ...(view.project ? [{ key: 'project' as const, label: `Project: ${projectLabel(view.project)}` }] : []),
    ...(view.domain ? [{ key: 'domain' as const, label: `Domain: ${domainLabel(view.domain)}` }] : []),
    ...(view.topic ? [{ key: 'topic' as const, label: `Topic: ${topicLabel(view.topic)}` }] : []),
    ...(view.lead ? [{ key: 'lead' as const, label: `Created by: ${by} and its team (${teamSize} ${teamSize === 1 ? 'session' : 'sessions'})` }] : []),
    ...(view.creator ? [{ key: 'creator' as const, label: `Session: ${nameOf(publicRows.find(item => item.creator?.sessionId === view.creator)?.creator ?? null) ?? 'Selected session'}` }] : []),
    ...(view.localProject ? [{ key: 'localProject' as const, label: `${t.workPage.project}: ${localProjects.find(project => project.id === view.localProject)?.title ?? t.common.loading}` }] : []),
    ...(view.type ? [{ key: 'type' as const, label: `Type: ${TYPES.find(type => type[0] === view.type)?.[1] ?? 'Selected type'}` }] : []),
    ...(view.query ? [{ key: 'query' as const, label: `Search: ${view.query}` }] : []),
  ];

  const deletedList = useResource('library-deleted', (_, signal) => api.deletedLibrary(signal));
  useEffect(() => subscribeLibraryDeletion(() => { deletedList.refresh(); }), [deletedList.refresh]);
  const deletedCount = deletedList.data?.items.length ?? 0;
  const deletedTabLabel = deletedCount > 0 ? `${t.catalogue.deletion.deletedTab} (${deletedCount})` : t.catalogue.deletion.deletedTab;
  const { requests } = useAttention();
  const activeCards = requests.filter(request => tabOf(request) === 'owe').length;
  useEffect(() => { refreshCatalogue(); }, [activeCards]);
  usePublishPage((route.view === 'library' && route.id) || entry?.private ? null : shelfPageRef(entries, null, '', view.query, rows), entry && !entry.private ? entry.line : null);
  const counted = useRef<string | null>(null);
  useEffect(() => {
    if (!opened) { counted.current = null; return; }
    if (counted.current === opened || !entry || entry.private || entry.store === 'course') return;
    counted.current = opened;
    void api.catalogueOpened(opened).then(refreshCatalogue).catch(() => {});
  }, [opened, entry]);
  const close = useCallback(() => navigate(paths.library()), []);

  useEffect(() => {
    if (opened) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target) || document.querySelector('dialog[open]')) return;
      const k = event.key.toLowerCase();
      if (k === '/') { event.preventDefault(); document.querySelector<HTMLInputElement>('[data-guide-id="library-search"], .alibrary__top input')?.focus(); }
      if (k === 'v') { event.preventDefault(); changeDisplay({ mode: display.mode === 'tree' ? 'map' : display.mode === 'map' ? 'table' : display.mode === 'table' ? 'groups' : 'tree' }); }
      if (k === 'f') { event.preventDefault(); setSheet('filter'); }
      if (k === 'd') { event.preventDefault(); document.querySelector<HTMLButtonElement>('[data-library-display]')?.click(); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [opened, display.mode, changeDisplay]);

  useEffect(() => {
    if (!opened || sheet) return;
    const key = (event: KeyboardEvent) => {
      if (document.querySelector('.thread-panel, .oc-hud-menu.is-open, .oc-hud-drawer.is-open, .ndoc-side-popover') || (event.target as HTMLElement | null)?.closest?.('.thread-panel, [data-thread-card]')) return;
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [opened, sheet, close]);

  // Preserve addresses mistakenly linked through the other store.
  if (route.id && catalogue.data && !entry) {
    if (route.view === 'artifacts' && byKey.has(catalogueKey('artifact', route.id))) return <Redirect to={`${paths.library(route.id, '?read=1')}${window.location.hash}`} />;
    if (route.view === 'library' && byKey.has(catalogueKey('page', route.id))) return <Redirect to={`${paths.artifacts(route.id)}${window.location.hash}`} />;
  }

  const scopeLabel = [scope ? view.lens === 'learning' ? domainLabel(scope) : projectLabel(scope) : view.lens === 'work' ? 'All projects' : 'All domains', view.topic ? topicLabel(view.topic) : ''].filter(Boolean).join(' › ');
  const renderList = () => <section className="alibrary__list" aria-label="Artifact library">
    <div className="alibrary__top"><h1>{t.catalogue.library.title}</h1><NoteOutboxControl variant="quiet" /><Toolbar><input type="search" data-guide-id="library-search" aria-label="Search pages" placeholder={t.catalogue.searchPlaceholder} value={view.query} onChange={event => patch({ query: event.target.value })} />
      <Link to={paths.library(null, '?view=decisions')}>Decision log</Link><Link to={paths.library(null, '?view=feedback')}>Feedback</Link><Link to={paths.library(null, '?view=deleted')} data-library-deleted-link>{deletedTabLabel}</Link><LibraryDisplayControls value={display} onChange={changeDisplay} />
      <button type="button" data-guide-id="library-filter" className={`btn btn--ghost${tokens.length ? ' alibrary__filter-on' : ''}`} aria-expanded={sheet === 'filter'} onClick={() => setSheet('filter')}>{t.catalogue.library.filter}{tokens.length > 0 && <span className="alibrary__filter-count"> {tokens.length}</span>}</button></Toolbar></div>
    <div className="alibrary__tabs">
      <div role="tablist" aria-label="Library lenses">{(['all', ...LENSES] as const).map(lens => <button type="button" role="tab" key={lens} data-lens={lens} aria-selected={view.lens === lens} onClick={() => chooseLens(lens)}>
        {LENS_LABEL[lens]} <span>{count({ ...view, lens, domain: undefined, project: undefined })}</span>
      </button>)}</div>
    </div>
    {(view.lens === 'work' || view.lens === 'learning') && <>
      <button type="button" className="alibrary__crumb" aria-expanded={sheet === 'scope'} onClick={() => setSheet('scope')}>{scopeLabel} ▾</button>
      <div className="alibrary__scopes" aria-label={view.lens === 'learning' ? 'Domains' : 'Projects'}>{scopes.map(item => <FacetChip key={item.id} kind={view.lens === 'learning' ? 'domain' : 'project'} {...item} selected={scope === item.id} onClick={() => chooseScope(item.id)} />)}</div>
      {scope && <div className="alibrary__topics" aria-label="Topics">{topicOptions.filter(topic => topic.count || topic.id === view.topic).map(topic => <FacetChip key={topic.id} kind="topic" {...topic} selected={view.topic === topic.id} onClick={() => chooseTopic(topic.id)} />)}</div>}
    </>}
    {tokens.length > 0 && <div className="alibrary__tokens" aria-label="Active filters">{tokens.map(token => <span key={token.key} className="alibrary__token">{token.label}<button type="button" aria-label={t.catalogue.library.removeFilter(token.label)} onClick={() => patch({ [token.key]: token.key === 'query' ? '' : undefined })}>×</button></span>)}<button type="button" className="alibrary__clear" onClick={clear}>{t.catalogue.library.clearFilter(tokens.length)}</button></div>}
    {catalogue.failure && <p role="alert">The library could not load. <button type="button" onClick={refreshCatalogue}>Try again</button></p>}
    {!catalogue.data && !catalogue.failure && <p role="status">Loading pages…</p>}
    {search.waiting && <p role="status">Searching pages…</p>}
    {search.failed && <p role="alert">Search could not finish. Try again.</p>}
    {view.lens !== 'work' && !view.project && !view.lead && !view.creator && <SourcesShelf topic={view.topic} query={view.query} onTopic={chooseTopic} />}
    <LibraryTable rows={rows} total={publicRows.length} onShowAll={showAll} display={display} onDisplay={changeDisplay} query={view.query} opened={opened} leadName={leadName} />
    {catalogue.data && !rows.length && !search.waiting && <p className="alibrary__empty">{t.catalogue.emptyStep} {tokens.length > 0 && <button type="button" onClick={clear}>Clear filters</button>}</p>}
    {sheet && <FilterSheet mode={sheet} view={view} localProjects={localChoices} scopes={scopes} topics={topicOptions} teams={teams} count={count} nameOf={nameOf} onScope={chooseScope} onTopic={chooseTopic} onPatch={patch} onClose={() => setSheet(null)} />}
  </section>;

  const replacement = entry?.replacedBy ? byKey.get(entry.replacedBy) ?? null : null;
  const fallbackTarget: LibraryDeleteTarget | null = !entry && route.id ? { kind: route.view === 'artifacts' ? 'page' : 'document', id: route.id, title: route.id } : null;
  const parentEntry = entry?.parentKey ? byKey.get(entry.parentKey) ?? null : null;
  const childEntries = useMemo(
    () => (entry ? entries.filter(item => item.parentKey === entry.key && !item.archivedAt && !item.replacedBy) : []),
    [entries, entry],
  );

  const navigateToSpace = useCallback((spaceKey: string) => {
    setFolder(spaceKey);
    const trail = findTreeTrail(treeModel.roots, spaceKey);
    if (trail.length > 0) folds.reveal(trail.map(n => n.key));
    if (display.mode !== 'tree') changeDisplay({ mode: 'tree' });
    navigate(paths.library(null, spaceKey === 'recent' ? '' : `?space=${encodeURIComponent(spaceKey)}`));
  }, [treeModel.roots, folds, display.mode, changeDisplay]);

  const strip = (chrome: PageChrome | null) => (
    <ReaderHeader
      entry={entry}
      parentEntry={parentEntry}
      childEntries={childEntries}
      fallbackTarget={fallbackTarget}
      replacement={replacement?.private ? null : replacement}
      chrome={chrome}
      localProjects={localProjects}
      configProjects={projects}
      onBack={close}
      onSelectSpace={navigateToSpace}
      onFsMutated={onFsMutated}
    />
  );

  const sheetNode = sheet && <FilterSheet mode={sheet} view={view} localProjects={localChoices} scopes={scopes} topics={topicOptions} teams={teams} count={count} nameOf={nameOf} onScope={chooseScope} onTopic={chooseTopic} onPatch={patch} onClose={() => setSheet(null)} />;

  if ((graphView || display.mode === 'map') && !opened) {
    return (
      <div className="view alibrary alibrary--map">
        <div className="alibrary__map-head">
          <LibraryDisplayControls
            value={graphView ? { ...display, mode: 'map' } : display}
            onChange={next => {
              changeDisplay(next);
              if (graphView && next.mode && next.mode !== 'map') navigate(paths.library());
            }}
          />
        </div>
        <LibraryMap
          initialLayout={graphView ? 'graph' : 'structure'}
          onOpenUrl={url => { if (!graphView) changeDisplay({ mode: 'tree' }); navigate(url); }}
          onMutated={onFsMutated}
        />
      </div>
    );
  }

  if (display.mode === 'tree') {
    const folderExists = folder === 'recent' || folder === 'sources' || findTreeTrail(treeModel.roots, folder).length > 0;
    const shown = searching ? 'recent' : (!catalogue.data && spaceParam ? spaceParam : (folderExists ? folder : 'recent'));
    const chooseTreeView = (next: TreeViewMode) => { changeDisplay({ treeView: next }); setFolder('recent'); if (opened && !phone) navigate(paths.library()); };
    const screen = opened ? 'page' : phone && phoneList ? 'list' : 'tree';
    const chooseFolder = (key: string) => {
      setFolder(key);
      if (phone) setPhoneList(true);
      if (opened && !phone) navigate(paths.library());
    };
    const tokensNode = tokens.length > 0 ? (
      <div className="alibrary__tokens" aria-label="Active filters">
        {tokens.map(token => (
          <span key={token.key} className="alibrary__token">
            {token.label}
            <button type="button" aria-label={t.catalogue.library.removeFilter(token.label)} onClick={() => patch({ [token.key]: token.key === 'query' ? '' : undefined })}>×</button>
          </span>
        ))}
        <button type="button" className="alibrary__clear" onClick={clear}>{t.catalogue.library.clearFilter(tokens.length)}</button>
      </div>
    ) : null;
    const alertsNode = (catalogue.failure || search.failed) ? (
      <>
        {catalogue.failure && <p role="alert" className="ltree__note">The library could not load. <button type="button" onClick={refreshCatalogue}>Try again</button></p>}
        {search.failed && <p role="alert" className="ltree__note">Search could not finish. Try again.</p>}
      </>
    ) : null;
    // Keep Sources strictly out of the Recent dump; show inline only when a specific topic filter is active, or in the dedicated Sources view.
    const topicSources = view.topic && shown === 'recent' && !searching ? <SourcesShelf topic={view.topic} query={view.query} onTopic={chooseTopic} /> : null;

    return <ColumnLayout column="library" className={`view alibrary alibrary--tree is-${screen}`}
      side={
        <LibraryTreePane
          model={treeModel}
          treeView={display.treeView}
          onTreeView={chooseTreeView}
          folder={shown}
          opened={opened}
          searching={searching}
          controls={{
            query: view.query,
            onQuery: q => patch({ query: q }),
            filterCount: tokens.filter(tk => tk.key !== 'query').length,
            filterOpen: sheet === 'filter',
            onOpenFilter: () => setSheet('filter'),
            tokensNode,
            alertsNode,
            deletedCount,
            outboxCount,
            onOpenOutbox: () => setOutboxOpen(true),
            sourcesCount,
            onOpenSources: () => chooseFolder('sources'),
            onDisplayMode: mode => changeDisplay({ mode }),
          }}
          folds={folds}
          onFolder={chooseFolder}
          onOpen={openInLibrary}
          fsHandlers={{ onMutated: onFsMutated, onCreatedPage: url => navigate(url) }}
        />
      }>
      {opened
        ? <section className="alibrary__reader"><Reader key={`${route.view}:${route.id}`} route={route} strip={strip} silent={!catalogue.data || entry?.private === true} /></section>
        : shown === 'sources'
          ? <SourcesSpaceView
              topic={view.topic}
              query={view.query}
              onTopic={chooseTopic}
              back={phone ? <button type="button" className="ltree-folder__back" onClick={() => setPhoneList(false)}><ChevronLeft size={18} aria-hidden="true" />{t.catalogue.library.title}</button> : undefined}
            />
          : !catalogue.data && !catalogue.failure
            ? <p className="ltree-folder__empty" role="status">Loading pages…</p>
            : <LibraryFolderList
                model={treeModel}
                folder={shown}
                searching={searching}
                waiting={search.waiting}
                opened={opened}
                before={topicSources}
                localProjects={localProjects}
                onFolder={chooseFolder}
                onOpen={openInLibrary}
                fsHandlers={{ onMutated: onFsMutated, onCreatedPage: url => navigate(url) }}
                back={phone ? <button type="button" className="ltree-folder__back" onClick={() => setPhoneList(false)}><ChevronLeft size={18} aria-hidden="true" />{t.catalogue.library.title}</button> : undefined}
              />}
      {sheetNode}
      <NoteOutboxDialog open={outboxOpen} onClose={() => setOutboxOpen(false)} />
    </ColumnLayout>;
  }
  if (!opened) return <div className="view alibrary">{renderList()}</div>;
  return <ColumnLayout column="artifacts" className="view alibrary alibrary--split" side={<aside className="alibrary__side">{renderList()}</aside>}>
    <section className="alibrary__reader"><Reader key={`${route.view}:${route.id}`} route={route} strip={strip} silent={!catalogue.data || entry?.private === true} /></section>
  </ColumnLayout>;
}

/** Dedicated calm Sources editorial view opened from the Library rail or `⋯` menu. */
function SourcesSpaceView({ topic, query, onTopic, back }: { topic?: string; query: string; onTopic: (id: string) => void; back?: ReactNode }) {
  const { t } = useI18n(), L = t.catalogue.library;
  const sources = useResource('sources-list', (_, signal) => api.sources(signal));
  const { openDialog } = useUi();
  const reveal = useReveal();
  usePrivacyRevision();
  const q = query.trim().toLowerCase();
  const all = (sources.data?.sources ?? [])
    .map(item => item.private && !reveal ? { ...item, title: 'Private source', author: null } : item)
    .filter(item => !q || `${item.title} ${item.author ?? ''}`.toLowerCase().includes(q));
  const visible = topic && topic !== NO_TOPIC ? all.filter(item => item.topics.includes(topic)) : all;
  const unfiled = all.filter(item => !item.topics.length);
  const counts = TOPICS.map(item => ({ ...item, count: all.filter(source => source.topics.includes(item.id)).length })).filter(item => item.count);

  const row = (item: SourceSummary) => (
    <li key={item.id}>
      <Link to={paths.source(item.id)} data-source-row={item.id}>
        <span className="alib-sources__kind">{item.kind === 'video' ? 'Video' : 'Source'}</span>
        <span>{item.title}</span>
        <span className="alib-sources__meta">{[item.authority ? AUTHORITY_WORD[item.authority] : null, item.published, item.citedBy ? `cited by ${item.citedBy}` : null].filter(Boolean).join(' · ')}</span>
      </Link>
    </li>
  );

  return (
    <section className="ltree-folder alib-sources-space" aria-label={L.sources}>
      <header className="ltree-folder__head">
        {back}
        <div className="ltree-folder__bar">
          <div className="ltree-folder__titles">
            <h2 className="ltree-folder__title">{L.sources}</h2>
            <p className="ltree-folder__subtitle">
              {all.length} {L.sources.toLowerCase()}
              {unfiled.length > 0 ? ` · ${L.toFile(unfiled.length)}` : ''}
            </p>
          </div>
          <div className="ltree-folder__actions">
            <button
              type="button"
              data-guide-id="library-add-source"
              className="ltree-action-btn ltree-action-btn--primary"
              {...observerLock(t.workPage.readOnly)}
              onClick={unlessObserver(() => openDialog({ kind: 'source' }))}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{L.addSource}</span>
            </button>
          </div>
        </div>
        {counts.length > 0 && (
          <div className="ltree-kind-pills alib-sources__topics" role="group" aria-label="Source topics">
            <button type="button" className="ltree-kind-pill" aria-pressed={!topic} onClick={() => { if (topic) onTopic(topic); }}>
              All<span>{all.length}</span>
            </button>
            {counts.map(item => (
              <button key={item.id} type="button" className="ltree-kind-pill" data-source-topic={item.id} aria-pressed={topic === item.id} onClick={() => onTopic(item.id)}>
                {item.label}<span>{item.count}</span>
              </button>
            ))}
          </div>
        )}
      </header>
      <div className="alib-sources alib-sources--full">
        {!sources.data ? (
          <p className="ltree-folder__empty" role="status">Loading sources…</p>
        ) : visible.length === 0 ? (
          <p className="ltree-folder__empty">{L.noneYet}</p>
        ) : (
          <ul>
            <PrivateRows items={visible} fields={item => [item]} masked={item => item.private && !reveal} as="li">{row}</PrivateRows>
          </ul>
        )}
      </div>
    </section>
  );
}

/**
 * Raw sources (#157), the bottom layer of the wiki: quiet hairline collapsible row when shown under Table view or an active topic filter.
 */
const SOURCES_FOLD_KEY = 'master-board:library:sources-open';
function SourcesShelf({ topic, query, onTopic }: { topic?: string; query: string; onTopic: (id: string) => void }) {
  const { t } = useI18n(), L = t.catalogue.library;
  const sources = useResource('sources-list', (_, signal) => api.sources(signal));
  const { openDialog } = useUi();
  const reveal = useReveal();
  usePrivacyRevision();
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(SOURCES_FOLD_KEY) === '1'; } catch { return false; } });
  const fold = () => setOpen(old => { try { localStorage.setItem(SOURCES_FOLD_KEY, old ? '0' : '1'); } catch { /* This visit still works. */ } return !old; });
  const q = query.trim().toLowerCase();
  const all = (sources.data?.sources ?? []).map(item => item.private && !reveal ? { ...item, title: 'Private source', author: null } : item)
    .filter(item => !q || `${item.title} ${item.author ?? ''}`.toLowerCase().includes(q));
  if (!sources.data || (!all.length && !topic)) return null;
  const row = (item: SourceSummary) => <li key={item.id}><Link to={paths.source(item.id)} data-source-row={item.id}>
    <span className="alib-sources__kind">{item.kind === 'video' ? 'Video' : 'Source'}</span><span>{item.title}</span>
    <span className="alib-sources__meta">{[item.authority ? AUTHORITY_WORD[item.authority] : null, item.published, item.citedBy ? `cited by ${item.citedBy}` : null].filter(Boolean).join(' · ')}</span>
  </Link></li>;
  const unfiled = all.filter(item => !item.topics.length);
  const add = <button type="button" data-guide-id="library-add-source" className="alib-sources__add" {...observerLock(t.workPage.readOnly)} onClick={unlessObserver(() => openDialog({ kind: 'source' }))}>{L.addSource}</button>;
  const toggle = (label: string, n: number | null) => <button type="button" className="alib-sources__fold" aria-expanded={open} onClick={fold}>
    <ChevronRight size={14} aria-hidden="true" style={{ transform: open ? 'rotate(90deg)' : undefined }} /><b>{label}</b>{n !== null && <span>{n}</span>}</button>;
  if (topic && topic !== NO_TOPIC) {
    const here = all.filter(item => item.topics.includes(topic));
    return <section className="alib-sources" aria-label={L.sources} data-sources-topic={topic}>
      <div className="alib-sources__line">{here.length ? toggle(L.sourcesHere, here.length) : <><b>{L.sourcesHere}</b><span className="alib-sources__quiet">{L.noneYet}</span></>}{add}</div>
      {open && here.length > 0 && <ul><PrivateRows items={here} fields={item => [item]} masked={item => item.private && !reveal} as="li">{row}</PrivateRows></ul>}
    </section>;
  }
  const counts = TOPICS.map(item => ({ ...item, count: all.filter(source => source.topics.includes(item.id)).length })).filter(item => item.count);
  return <section className="alib-sources" aria-label={L.sources}>
    <div className="alib-sources__line">{toggle(L.sources, all.length)}
      {unfiled.length > 0 && <span className="alib-sources__quiet">· {L.toFile(unfiled.length)}</span>}
      {topic !== NO_TOPIC && counts.length > 0 && <><span className="alib-sources__quiet" aria-hidden="true">·</span><span className="alib-sources__topics">{counts.map(item => <span key={item.id}>
        <button type="button" className="alib-sources__topic-btn" data-source-topic={item.id} onClick={() => onTopic(item.id)}>{item.label} <span>{item.count}</span></button></span>)}</span></>}
      {add}</div>
    {(open || topic === NO_TOPIC) && unfiled.length > 0 && <ul data-to-file><PrivateRows items={unfiled} fields={item => [item]} masked={item => item.private && !reveal} as="li">{row}</PrivateRows></ul>}
  </section>;
}

function FacetChip({ id, label, count, selected, onClick, kind }: { id: string; label: string; count: number; selected: boolean; onClick: () => void; kind: string }) {
  return <button type="button" className="alibrary__chip" {...{ [`data-${kind}`]: id }} aria-pressed={selected} onClick={onClick}>{label} <span>{count}</span></button>;
}

function FilterSheet({ mode, view, localProjects, scopes, topics, teams, count, nameOf, onScope, onTopic, onPatch, onClose }: {
  mode: 'scope' | 'filter'; view: LibraryView; localProjects: { id: string; label: string; count: number }[]; scopes: { id: string; label: string; count: number }[]; topics: { id: string; label: string; count: number }[];
  teams: { id: string; label: string; sessions: Map<string, CatalogueEntry>; count: number }[]; count: (filters: LibraryFilters) => number; nameOf: ReturnType<typeof useCreatorName>;
  onScope: (id: string) => void; onTopic: (id: string) => void; onPatch: (next: Partial<LibraryView>) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  useEffect(() => { const element = dialog.current!; element.showModal(); return () => element.close(); }, []);
  const option = (label: string, n: number, selected: boolean, click: () => void, key: string) => <button type="button" key={key} className="alibrary__option" aria-pressed={selected} onClick={click}><span>{selected ? '✓ ' : ''}{label}</span><span>{n}</span></button>;
  return <dialog ref={dialog} className="alibrary__sheet" aria-label={mode === 'filter' ? 'Filter' : 'Project or domain and topic'} onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <header><strong>{mode === 'filter' ? 'Filter' : view.lens === 'work' ? 'Project and topic' : 'Domain and topic'}</strong><button type="button" onClick={onClose}>Done</button></header>
    {mode === 'filter' && localProjects.length > 0 && <div data-filter-section="local-project"><h2>{t.workPage.project}</h2>
      {option(t.workPage.projectHome.anyProject, count({ ...view, localProject: undefined }), !view.localProject, () => onPatch({ localProject: undefined }), 'any-project')}
      {localProjects.map(project => option(project.label, project.count, view.localProject === project.id, () => onPatch({ localProject: view.localProject === project.id ? undefined : project.id }), `local:${project.id}`))}</div>}
    {mode === 'scope' && <><h2>{view.lens === 'work' ? 'Project' : 'Domain'}</h2>{scopes.map(item => option(item.label, item.count, (view.lens === 'learning' ? view.domain : view.project) === item.id, () => onScope(item.id), item.id))}</>}
    <h2>Topic</h2><input type="search" aria-label="Find a topic" placeholder="Find a topic" value={query} onChange={event => setQuery(event.target.value)} />
    {topics.filter(topic => topic.label.toLowerCase().includes(query.toLowerCase()) && (topic.count || topic.id === NO_TOPIC || view.topic === topic.id)).map(topic => option(topic.label, topic.count, view.topic === topic.id, () => onTopic(topic.id), topic.id))}
    {mode === 'filter' && <><h2>Created by</h2>{teams.map(team => <div key={team.id}>
      {option(team.label, team.count, view.lead === team.id, () => onPatch({ lead: view.lead === team.id ? undefined : team.id, creator: undefined }), team.id)}
      {team.sessions.size > 1 && <details className="alibrary__team"><summary>team {team.sessions.size}</summary>{[...team.sessions].map(([id, item]) => option(nameOf(item.creator) ?? 'Unknown session', count({ ...view, lead: team.id, creator: id }), view.creator === id, () => onPatch({ lead: team.id, creator: view.creator === id ? undefined : id }), id))}</details>}
    </div>)}<h2>Type</h2>{TYPES.map(([id, label]) => option(label, count({ ...view, type: id }), view.type === id, () => onPatch({ type: view.type === id ? undefined : id }), id))}</>}
  </dialog>;
}

/**
 * Single-Bar 44px Editorial Document Reader Header:
 * Replaces the 4 stacked reader toolbars (~180px) with ONE sticky 44px breadcrumb bar:
 * Left: `←` back + clickable breadcrumb (`Space › Subsection › Parent › Current Page`).
 * Right: subtle version/page controls, `Pin`, `Talk to Agent`, `+ Sub-page`, and `⋯` overflow menu
 * (`Icon`, `Rename`, `Move to project`, `Topics`, `Open in Project Hub`, `Open raw`, `Delete`).
 */
function ReaderHeader({
  entry,
  parentEntry,
  childEntries,
  fallbackTarget,
  replacement,
  chrome,
  localProjects,
  configProjects,
  onBack,
  onSelectSpace,
  onFsMutated,
}: {
  entry: CatalogueEntry | null;
  parentEntry: CatalogueEntry | null;
  childEntries: CatalogueEntry[];
  fallbackTarget: LibraryDeleteTarget | null;
  replacement: CatalogueEntry | null;
  chrome: PageChrome | null;
  localProjects: readonly LocalProject[];
  configProjects: readonly string[];
  onBack: () => void;
  onSelectSpace: (spaceKey: string) => void;
  onFsMutated: () => void;
}) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const nameOf = useCreatorName();
  const wsPrefs = useWorkspaceSidebar();
  const author = chrome?.author ?? entry?.creator;
  const deleteTarget = catalogueDeleteTarget(entry) ?? (chrome ? { ...(fallbackTarget ?? { kind: 'page' as const, id: '' }), title: chrome.title } : fallbackTarget);
  const { contextMenuProps, deleteButton, menuElement, busy: deleteBusy, remove: removePage } = useLibraryItemDelete(deleteTarget && deleteTarget.id ? deleteTarget : null, { onDeleted: onBack });
  const canDelete = Boolean(deleteButton);

  const privacy = usePrivacy();
  const isPinned = entry ? wsPrefs.pinnedPages.includes(entry.key) : false;
  const canOrganize = Boolean(entry && !entry.private && entry.store !== 'course');
  const canWrite = canOrganize && !privacy.observer;

  const [moreAnchor, setMoreAnchor] = useState<Anchor | null>(null);
  const [subMenuAnchor, setSubMenuAnchor] = useState<Anchor | null>(null);
  const [iconAnchor, setIconAnchor] = useState<Anchor | null>(null);
  const [addingSub, setAddingSub] = useState(false);
  const [subTitle, setSubTitle] = useState('');
  const [subTemplate, setSubTemplate] = useState<WorkspaceTemplateId>('blank');
  const [subBusy, setSubBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameTitle, setRenameTitle] = useState(entry?.title ?? '');
  const [editingTopics, setEditingTopics] = useState(false);
  const [selectedTopics, setSelectedTopics] = useState<string[]>(entry?.topics ?? []);
  const [savingTopics, setSavingTopics] = useState(false);
  const [topicsFailed, setTopicsFailed] = useState(false);
  const moreBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setRenaming(false);
    setAddingSub(false);
    setEditingTopics(false);
    setRenameTitle(entry?.title ?? '');
    setSelectedTopics(entry?.topics ?? []);
  }, [entry?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Resolve primary Space breadcrumb (local project or system/config project)
  const spaceCrumb = useMemo(() => {
    if (!entry || entry.private) return null;
    const lp = entry.localProjects?.[0];
    if (lp) {
      const chip = projectChip(lp, t.workPage.projectHome.privateProject);
      return { key: `local:${lp.id}`, label: chip.label, private: chip.private, localProject: lp };
    }
    const cfg = entry.shelfProject ?? entry.project;
    if (cfg && cfg !== 'none') {
      return { key: `project:${cfg}`, label: configProjectName(cfg, t.locale), private: false, localProject: null };
    }
    return null;
  }, [entry, t.locale, t.workPage.projectHome.privateProject]);

  const folderCrumbs = useMemo(() => {
    if (!entry?.folderPath || entry.private) return [];
    const scopeKey = spaceCrumb?.key ?? 'none';
    const segs = folderSegments(entry.folderPath);
    const out: { key: string; label: string }[] = [];
    let acc = '';
    for (const seg of segs) {
      acc = acc ? `${acc}/${seg}` : seg;
      out.push({ key: fsFolderKey(scopeKey, acc), label: seg });
    }
    return out;
  }, [entry, spaceCrumb]);

  const createSub = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!entry) return;
    const clean = subTitle.trim();
    if (!clean || subBusy) return;
    setSubBusy(true);
    try {
      const created = await api.createLibraryPage({
        title: clean,
        parentKey: entry.key,
        folderPath: entry.folderPath ?? null,
        project: entry.project && entry.project !== 'none' ? entry.project : null,
        localProject: entry.localProjects?.[0]?.id ?? null,
        lang: fr ? 'fr' : 'en',
        template: subTemplate,
      });
      setSubTitle('');
      setSubTemplate('blank');
      setAddingSub(false);
      onFsMutated();
      navigate(created.url);
    } finally {
      setSubBusy(false);
    }
  };

  const submitRename = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!entry) return;
    const clean = renameTitle.trim();
    setRenaming(false);
    if (!clean || clean === entry.title) return;
    await api.organizeCatalogueItem({ key: entry.key, customTitle: clean });
    onFsMutated();
  };

  const applyIcon = async (icon: string | null) => {
    if (!entry) return;
    await api.organizeCatalogueItem({ key: entry.key, icon });
    onFsMutated();
  };

  const movePageTo = async (patchArgs: { localProject?: string | null; project?: string | null; folderPath?: string | null }) => {
    if (!entry) return;
    await api.organizeCatalogueItem({ key: entry.key, ...patchArgs });
    onFsMutated();
  };

  const overflowEntries: MenuEntry[] = useMemo(() => {
    const list: MenuEntry[] = [];
    if (canOrganize && entry) {
      list.push({
        kind: 'item',
        key: 'icon',
        label: entry.icon ? (fr ? 'Changer l’icône…' : 'Change icon…') : (fr ? 'Ajouter une icône…' : 'Add icon…'),
        icon: <Smile size={14} />,
        disabled: !canWrite,
        onSelect: () => {
          const anchor = moreBtnRef.current ? anchorOf(moreBtnRef.current) : moreAnchor;
          if (anchor) setIconAnchor(anchor);
        },
      });
      list.push({
        kind: 'item',
        key: 'rename',
        label: fr ? 'Renommer…' : 'Rename…',
        icon: <Pencil size={14} />,
        disabled: !canWrite,
        onSelect: () => { setRenameTitle(entry.title); setRenaming(true); },
      });
      const moveTargets: MenuEntry[] = [
        ...localProjects.map(lp => ({
          kind: 'radio' as const,
          key: `move-local:${lp.id}`,
          label: lp.title,
          checked: Boolean(entry.localProjects?.some(p => p.id === lp.id)),
          onSelect: () => void movePageTo({ localProject: lp.id, folderPath: null }),
        })),
        ...(localProjects.length > 0 && configProjects.length > 0 ? [{ kind: 'separator' as const, key: 'sep-move-cfg' }] : []),
        ...configProjects.map(cfg => ({
          kind: 'radio' as const,
          key: `move-cfg:${cfg}`,
          label: configProjectName(cfg, t.locale),
          checked: !entry.localProjects?.length && (entry.shelfProject ?? entry.project) === cfg,
          onSelect: () => void movePageTo({ project: cfg, localProject: null, folderPath: null }),
        })),
      ];
      if (moveTargets.length > 0) {
        list.push({
          kind: 'submenu',
          key: 'move-project',
          label: fr ? 'Déplacer vers un espace' : 'Move to project',
          icon: <FolderInput size={14} />,
          disabled: !canWrite,
          entries: moveTargets,
        });
      }
      list.push({
        kind: 'item',
        key: 'topics',
        label: fr ? 'Thèmes…' : 'Edit topics…',
        icon: <Tag size={14} />,
        tag: entry.topics.length > 0 ? String(entry.topics.length) : undefined,
        disabled: !canWrite,
        onSelect: () => { setSelectedTopics(entry.topics); setEditingTopics(true); },
      });
    }
    if (spaceCrumb?.localProject) {
      list.push({
        kind: 'item',
        key: 'open-hub',
        label: fr ? 'Ouvrir dans Travail' : 'Open in Project Hub',
        icon: <ArrowUpRight size={14} />,
        onSelect: () => navigate(projectHomePath(spaceCrumb.localProject!)),
      });
    }
    if (chrome?.href) {
      list.push({
        kind: 'item',
        key: 'open-raw',
        label: fr ? 'Ouvrir dans un onglet' : 'Open raw',
        icon: <ExternalLink size={14} />,
        onSelect: () => { window.open(chrome.href, '_blank', 'noopener,noreferrer'); },
      });
    }
    if (canDelete) {
      if (list.length > 0) list.push({ kind: 'separator', key: 'sep-danger' });
      list.push({
        kind: 'item',
        key: 'delete',
        label: t.catalogue.deletion.delete,
        icon: <Trash2 size={14} />,
        danger: true,
        disabled: deleteBusy,
        onSelect: () => void removePage(),
      });
    }
    return list;
  }, [canOrganize, entry, fr, localProjects, configProjects, t.locale, t.catalogue.deletion.delete, spaceCrumb, chrome?.href, canDelete, deleteBusy, moreAnchor]); // eslint-disable-line react-hooks/exhaustive-deps

  const displayTitle = entry?.title ?? chrome?.title ?? '';

  return <>
    <header className="alibrary__reader-bar" {...contextMenuProps}>
      <div className="alibrary__rb-left">
        <button
          type="button"
          className="alibrary__rb-icon"
          title={fr ? 'Retour à la bibliothèque' : 'Back to the list'}
          aria-label={fr ? 'Retour à la bibliothèque' : 'Back to the list'}
          onClick={onBack}
        >
          <ArrowLeft size={15} aria-hidden="true" />
        </button>

        <nav className="alibrary__rb-crumbs" aria-label={fr ? 'Fil d’Ariane' : 'Breadcrumb'}>
          {spaceCrumb && (
            <>
              <button type="button" className="alibrary__rb-crumb" onClick={() => onSelectSpace(spaceCrumb.key)}>
                {spaceCrumb.private ? <Lock size={12} aria-hidden="true" /> : <Folder size={12} aria-hidden="true" />}
                <span>{spaceCrumb.label}</span>
              </button>
              <ChevronRight size={12} className="alibrary__rb-sep" aria-hidden="true" />
            </>
          )}
          {folderCrumbs.map(crumb => (
            <span key={crumb.key} className="alibrary__rb-seg">
              <button type="button" className="alibrary__rb-crumb" onClick={() => onSelectSpace(crumb.key)}>
                <span>{crumb.label}</span>
              </button>
              <ChevronRight size={12} className="alibrary__rb-sep" aria-hidden="true" />
            </span>
          ))}
          {parentEntry && !entry?.private && (
            <>
              <Link className="alibrary__rb-crumb" to={catalogueOpenUrl(parentEntry)}>
                {parentEntry.icon && <span aria-hidden="true">{parentEntry.icon}</span>}
                <span>{parentEntry.title}</span>
              </Link>
              <ChevronRight size={12} className="alibrary__rb-sep" aria-hidden="true" />
            </>
          )}
          {renaming && entry ? (
            <form className="alibrary__rb-rename" onSubmit={e => void submitRename(e)}>
              <input
                type="text"
                autoFocus
                value={renameTitle}
                onChange={e => setRenameTitle(e.target.value)}
                onKeyDown={e => { if (e.key === 'Escape') setRenaming(false); }}
                aria-label={fr ? 'Renommer la page' : 'Rename page'}
              />
              <button type="submit" className="btn btn--sm btn--primary" disabled={!renameTitle.trim()}>{fr ? 'OK' : 'Save'}</button>
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => setRenaming(false)}>×</button>
            </form>
          ) : (
            <span className="alibrary__rb-current" title={displayTitle}>
              {entry?.icon && <span className="alibrary__rb-emoji" aria-hidden="true">{entry.icon}</span>}
              <span>{displayTitle}</span>
            </span>
          )}
          {entry?.ticket && <span className="alibrary__rb-ticket"><TicketLink ticket={entry.ticket} arrow /></span>}
        </nav>
      </div>

      <div className="alibrary__rb-right">
        {chrome?.controls && <span className="alibrary__rb-chrome">{chrome.controls}</span>}

        {childEntries.length > 0 && !entry?.private && (
          <button
            type="button"
            className="alibrary__rb-btn"
            aria-haspopup="menu"
            aria-expanded={Boolean(subMenuAnchor)}
            onClick={e => { const anchor = anchorOf(e.currentTarget); setSubMenuAnchor(old => old ? null : anchor); }}
          >
            <Layers size={13} aria-hidden="true" />
            <span>{childEntries.length}</span>
          </button>
        )}

        {canOrganize && entry && (
          <button
            type="button"
            className={`alibrary__rb-icon${isPinned ? ' is-pinned' : ''}`}
            aria-pressed={isPinned}
            title={isPinned ? (fr ? 'Retirer de la barre latérale' : 'Unpin') : (fr ? 'Épingler' : 'Pin')}
            aria-label={isPinned ? (fr ? 'Retirer de la barre latérale' : 'Unpin') : (fr ? 'Épingler' : 'Pin')}
            {...observerLock('Read-only')}
            onClick={unlessObserver(() => workspaceSidebar.togglePinPage(entry.key))}
          >
            {isPinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}
          </button>
        )}

        {entry && !entry.private && (
          <TalkToAgentButton
            compact
            className="alibrary__rb-icon"
            attachment={{
              id: `artifact:${entry.key}`,
              kind: 'artifact',
              label: entry.title || entry.id,
              path: catalogueOpenUrl(entry),
              summary: entry.summary,
            }}
          />
        )}

        {author && author.provider !== 'gemini' && (
          <span className="alibrary__rb-author" title={`Ask ${nameOf(author) ?? 'the creator'}`}>
            <AuthorButton provider={author.provider} sessionId={author.sessionId} text={fr ? 'Demander' : 'Ask'} />
          </span>
        )}

        {canOrganize && (
          <button
            type="button"
            className={`alibrary__rb-btn${addingSub ? ' is-on' : ''}`}
            title={fr ? 'Nouvelle sous-page' : 'New sub-page'}
            {...observerLock('Read-only')}
            onClick={unlessObserver(() => setAddingSub(old => !old))}
          >
            <FilePlus2 size={13} aria-hidden="true" />
            <span className="alibrary__rb-btn-label">{fr ? 'Sous-page' : 'Sub-page'}</span>
          </button>
        )}

        {overflowEntries.length > 0 && (
          <button
            ref={moreBtnRef}
            type="button"
            className={`alibrary__rb-icon${moreAnchor ? ' is-on' : ''}`}
            aria-haspopup="menu"
            aria-expanded={Boolean(moreAnchor)}
            title={fr ? 'Plus d’actions' : 'More actions'}
            aria-label={fr ? 'Plus d’actions' : 'More actions'}
            onClick={e => { const anchor = anchorOf(e.currentTarget); setMoreAnchor(old => old ? null : anchor); }}
          >
            <MoreHorizontal size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      {menuElement}
    </header>

    {addingSub && entry && (
      <form className="alibrary__rb-drawer" onSubmit={e => void createSub(e)}>
        <input
          type="text"
          autoFocus
          value={subTitle}
          disabled={subBusy}
          placeholder={fr ? 'Titre de la sous-page…' : 'Sub-page title…'}
          onChange={e => setSubTitle(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') setAddingSub(false); }}
        />
        <select
          aria-label={fr ? 'Modèle' : 'Template'}
          value={subTemplate}
          disabled={subBusy}
          onChange={e => setSubTemplate(e.target.value as WorkspaceTemplateId)}
        >
          {WORKSPACE_TEMPLATES.map(tpl => (
            <option key={tpl.id} value={tpl.id}>{tpl.icon} {fr ? tpl.label.fr : tpl.label.en}</option>
          ))}
        </select>
        <button type="submit" className="btn btn--sm btn--primary" disabled={subBusy || !subTitle.trim()}>{fr ? 'Créer' : 'Create'}</button>
        <button type="button" className="btn btn--sm btn--ghost" disabled={subBusy} onClick={() => setAddingSub(false)}>×</button>
      </form>
    )}

    {editingTopics && entry && (
      <div className="alibrary__rb-topics">
        <fieldset disabled={savingTopics}>
          <legend>{fr ? 'Choisir jusqu’à trois thèmes' : 'Choose up to three topics'}</legend>
          <div className="alibrary__rb-topics-grid">
            {TOPICS.map(topic => (
              <label key={topic.id}>
                <input
                  type="checkbox"
                  checked={selectedTopics.includes(topic.id)}
                  disabled={!selectedTopics.includes(topic.id) && selectedTopics.length >= 3}
                  onChange={() => setSelectedTopics(old => old.includes(topic.id) ? old.filter(id => id !== topic.id) : [...old, topic.id])}
                />
                <span>{topic.label}</span>
              </label>
            ))}
          </div>
          <div className="alibrary__rb-topics-foot">
            <button
              type="button"
              className="btn btn--sm btn--primary"
              onClick={() => {
                setSavingTopics(true); setTopicsFailed(false);
                void api.editPageTopics(entry.key, selectedTopics).then(() => { refreshCatalogue(); setEditingTopics(false); }, () => setTopicsFailed(true)).finally(() => setSavingTopics(false));
              }}
            >{fr ? 'Enregistrer' : 'Save topics'}</button>
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => setEditingTopics(false)}>{fr ? 'Annuler' : 'Cancel'}</button>
            {topicsFailed && <p role="alert">The topics could not be saved. Try again.</p>}
          </div>
        </fieldset>
      </div>
    )}

    {entry?.replacedBy && (
      <p className="alibrary__replacement" role="status">
        {replacement ? <Link to={replacement.url}>Open the newer page →</Link> : 'A newer page replaces this page.'}
      </p>
    )}

    {moreAnchor && (
      <ActionMenu
        anchor={moreAnchor}
        align="end"
        label={fr ? 'Actions de la page' : 'Page actions'}
        entries={overflowEntries}
        onClose={() => setMoreAnchor(null)}
      />
    )}

    {subMenuAnchor && (
      <ActionMenu
        anchor={subMenuAnchor}
        align="end"
        label={fr ? 'Sous-pages' : 'Sub-pages'}
        entries={childEntries.map(child => ({
          kind: 'item',
          key: child.key,
          label: child.title,
          icon: child.icon ? <span aria-hidden="true">{child.icon}</span> : <FileText size={14} />,
          onSelect: () => navigate(catalogueOpenUrl(child)),
        }))}
        onClose={() => setSubMenuAnchor(null)}
      />
    )}

    {iconAnchor && entry && (
      <WorkspaceIconPicker
        anchor={iconAnchor}
        currentIcon={entry.icon}
        onSelect={icon => void applyIcon(icon)}
        onClose={() => setIconAnchor(null)}
      />
    )}
  </>;
}

function LibraryDocument({ id, query, silent }: { id: string; query: string; silent: boolean }) {
  const index = useResource('artifacts-index', (_, signal) => api.artifacts(signal));
  if (!index.data && !index.error) return <PersonalLoading />;
  const summary = index.data?.artifacts.find(item => item.id === id) ?? null;
  const stay = new URLSearchParams(query).get('read') === '1';
  if (!stay && summary && isSynthesis(summary)) {
    const home = synthesisHome(summary, index.data?.artifacts ?? []);
    if (home) return <Redirect to={`${paths.savoir(home)}${readingQuery(readingParams(query))}${window.location.hash}`} />;
  } else if (!stay && summary && isExternalSource(summary)) {
    const kept = query && query !== '?' ? `${query.startsWith('?') ? query : `?${query}`}` : '';
    return <Redirect to={`${paths.sources(id)}${kept}${window.location.hash}`} />;
  }
  return <ArtifactReader target={{ store: 'artifact', id, query, step: null }} strip={() => null} silent={silent} />;
}

function Reader({ route, strip, silent }: { route: ShellRoute; strip: (chrome: PageChrome | null) => ReactNode; silent: boolean }) {
  if (route.view === 'artifacts') return <ArtifactReader target={{ store: 'page', id: route.id!, version: route.version, step: null }} strip={strip} silent={silent} />;
  return <>{strip(null)}<LibraryDocument id={route.id!} query={route.query} silent={silent} /></>;
}
