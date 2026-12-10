import { privateRow } from '../lib/todayPage';
import { ASSISTANT_PANEL } from '../lib/features';
import { useReveal, usePrivacyRevision } from '../lib/privacy';
import { Fragment, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow, BookOpenCheck, FileText, ChartColumn, CornerDownLeft, GraduationCap, Library, History, House, Inbox, Languages, MessageSquareText, MessagesSquare, Moon, Plus, RefreshCw, Search, SquareKanban, Sun, SunMoon,
  CalendarDays, Columns3, Link2, NotebookPen, Waypoints, Workflow, ChevronDown, FolderKanban, Lightbulb, BookOpen,
} from 'lucide-react';
import { looksLikeLink } from './SourceCapture';
import { companionStore } from '../state/companion';
import { Dialog } from './Dialog';
import { ProviderGlyph, StateDot, StatusGlyph } from './Glyphs';
import { navigate, paths } from '../router';
import { useUi } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { ticketLabel } from '../../shared/ticket-repositories';
import { useI18n } from '../i18n';
import { LOCALES } from '../i18n/locale';
import { useNow } from '../lib/hooks';
import { byActivity, isWaiting, providerName } from '../lib/sessions';
import { agentName, isRenamed, nativeAgentName } from '../lib/agents';
import { highlightRanges, makeDoc, search, snippetAround, TIER } from '../lib/searchIndex';
import { readPlaces, useRecordPlaces } from '../lib/recentPlaces';
import { refreshSearchSources, useSearchSources } from '../lib/searchSources';
import { useAttention, requestHeadline, tabOf } from '../lib/attention';
import { api } from '../api';
import { usePrivacy } from '../lib/privacy';
import { useCatalogue } from '../lib/catalogue';
import { toggleFolded, useFolded } from '../lib/columns';
import { toggleActiveColumn } from './ColumnLayout';
import type { ThemePreference } from '../lib/theme';
import { privateTitle } from '../lib/privateName';

type Group = 'recent' | 'sections' | 'actions' | 'pages' | 'library' | 'projects' | 'learn' | 'inbox' | 'tickets' | 'threads' | 'sessions';
/** The order of the groups when two groups match equally well. */
const GROUP_ORDER: Group[] = ['recent', 'sections', 'actions', 'pages', 'library', 'projects', 'learn', 'inbox', 'tickets', 'threads', 'sessions'];
/** Results of one kind shown before « Show all N » (#556). */
const PER_GROUP = 5;
/** The pages of the empty box's « Sections » group. */
const SECTION_IDS = ['go-today', 'go-inbox', 'go-tickets', 'go-sessions', 'go-learning', 'go-library', 'go-artifacts', 'go-notes'];

interface Command {
  id: string;
  group: Group;
  title: string;
  meta?: string;
  icon: ReactNode;
  keywords?: string;
  run: () => void;
  /** Where it opens: ⌘Enter opens it in a new tab, and a recent place of this address takes its title. */
  url?: string;
  /** The kind the preview names, when it differs from the group (a recent place names what it is). */
  kind?: Group;
  /** When it last changed, for the preview. */
  at?: string | null;
  project?: string | null;
  /** The first lines of its text, for the preview. */
  lines?: string;
  /** The line of its text where the query was found. */
  snippet?: string;
  /** Open items (a card waiting for him, a session waiting) rank a little higher. */
  open?: boolean;
  /** « Show all N »: expands its group and keeps the palette open. */
  more?: Group;
}

export function CommandPalette({ setTheme }: { setTheme: (value: ThemePreference) => void }) {
  const { paletteOpen, setPaletteOpen } = useUi();
  const { t } = useI18n();
  const { observer } = usePrivacy();
  // #556: the places he opens, for « Recent » in the empty box. Always on, even while the palette is closed.
  useRecordPlaces(observer);
  return (
    <Dialog open={paletteOpen} onClose={() => setPaletteOpen(false)} title={t.palette.title} bare className="palette-dialog">
      {paletteOpen && <Palette close={() => setPaletteOpen(false)} setTheme={setTheme} />}
    </Dialog>
  );
}

function Palette({ close, setTheme }: { close: () => void; setTheme: (value: ThemePreference) => void }) {
  const reveal = useReveal(), privacyRevision = usePrivacyRevision();
  const { snapshot, refreshSources } = useWorkspace();
  const { openDialog } = useUi();
  const { t, f, setLocale } = useI18n();
  const now = useNow();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState<Set<Group>>(() => new Set());
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const order = snapshot?.statuses ?? [];
  // Artifacts pages, by the line they answer, their title and their ticket. Never a private one: the palette shows no tab.
  const catalogue = useCatalogue();
  const sidebarFolded = useFolded('sidebar');
  const sources = useSearchSources();
  const attention = useAttention();
  // #556: the local list answers each keystroke; the text of pages and documents answers from the server a moment later.
  const asked = useDeferredValue(query);
  const textQuery = asked.trim().length >= 3 && !looksLikeLink(asked.trim()) ? asked.trim() : '';
  const [textHits, setTextHits] = useState<{ query: string; keys: { key: string; snippet: string }[] }>({ query: '', keys: [] });
  // The places he opened last, read once when the palette opens.
  const [places] = useState(() => readPlaces());
  useEffect(() => { refreshSearchSources(); }, []);
  useEffect(() => {
    if (!textQuery) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api.catalogueSearch(textQuery, null, controller.signal).then(
        result => setTextHits({ query: textQuery, keys: result.results.map(hit => ({ key: hit.key, snippet: hit.snippet })) }),
        () => { /* The local results stay. */ },
      );
    }, 150);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [textQuery]);

  const commands = useMemo<Command[]>(() => {
    const go = (to: string) => () => { close(); navigate(to); };
    const goto = (to: string) => ({ url: to, run: go(to) });
    const p = t.palette;
    const actions: Command[] = [
      { id: 'fold-sidebar', group: 'actions', title: sidebarFolded ? t.nav.fold.showSidebar : t.nav.fold.hideSidebar, meta: '⌘/Ctrl B', icon: <Columns3 size={15} />, run: () => { close(); toggleFolded('sidebar'); } },
      { id: 'fold-column', group: 'actions', title: t.nav.fold.toggleColumn, meta: '⌘/Ctrl ⇧ Y', icon: <Columns3 size={15} />, run: () => { close(); toggleActiveColumn(); } },
      { id: 'new-task', group: 'actions', title: p.newTask, meta: 'N', icon: <Plus size={15} />, run: () => openDialog({ kind: 'task' }) },
      { id: 'new-thread', group: 'actions', title: p.newThread, icon: <Waypoints size={15} />, run: () => openDialog({ kind: 'thread' }) },
      // Raw sources (#157): paste a link here, or open the link box.
      { id: 'add-source', group: 'actions', title: 'Add source', icon: <Link2 size={15} />, keywords: 'source link url article paper capture save read ingest', run: () => openDialog({ kind: 'source' }) },
      { id: 'refresh', group: 'actions', title: p.refresh, meta: 'R', icon: <RefreshCw size={15} />, keywords: p.keywords.refresh, run: () => { close(); void refreshSources(); } },
      { id: 'go-today', group: 'actions', title: p.goToday, meta: 'G T', icon: <House size={15} />, ...goto(paths.today()) },
      { id: 'go-briefing', group: 'actions', title: t.nav.briefing, meta: 'G M', icon: <House size={15} />, keywords: 'morning brief matin news veille', ...goto(paths.briefing()) },
      { id: 'go-work-brief', group: 'actions', title: t.workBrief.nav, meta: 'G R', icon: <History size={15} />, keywords: t.workBrief.paletteKeywords, ...goto(paths.workBrief()) },
      { id: 'go-artifacts', group: 'actions', title: t.pages.nav, icon: <AppWindow size={15} />, keywords: t.pages.paletteKeywords, ...goto(paths.artifacts()) },
      { id: 'go-inbox', group: 'actions', title: t.attention.paletteGo, meta: 'G I', icon: <Inbox size={15} />, keywords: t.attention.paletteKeywords, ...goto(paths.inbox()) },
      { id: 'go-tickets', group: 'actions', title: t.display.work, meta: 'G W', icon: <SquareKanban size={15} />, ...goto(paths.tickets()) },
      { id: 'go-sessions', group: 'actions', title: p.goAgents, meta: 'G S', icon: <MessageSquareText size={15} />, ...goto(paths.agents()) },
      { id: 'go-t3', group: 'actions', title: t.t3chat.studioTitle, meta: 'T3', icon: <MessagesSquare size={15} />, keywords: t.t3chat.paletteKeywords, ...goto(paths.t3Studio()) },
      { id: 'go-exchanges', group: 'actions', title: p.goExchanges, meta: 'G E', icon: <MessageSquareText size={15} />, keywords: p.keywords.exchanges, ...goto(paths.exchanges()) },
      { id: 'go-usage', group: 'actions', title: p.goUsage, meta: 'G U', icon: <ChartColumn size={15} />, keywords: p.keywords.usage, ...goto(paths.usage()) },
      { id: 'go-threads', group: 'actions', title: p.goThreads, meta: 'G F', icon: <Waypoints size={15} />, ...goto(paths.threads()) },
      { id: 'go-calendar', group: 'actions', title: t.nav.calendar, meta: 'G C', icon: <CalendarDays size={15} />, ...goto(paths.calendar()) },
      { id: 'go-work-board', group: 'actions', title: t.display.workBoard, icon: <SquareKanban size={15} />, ...goto(paths.workBoard()) },
      { id: 'go-notes', group: 'actions', title: t.nav.notes, meta: 'G N', icon: <NotebookPen size={15} />, keywords: t.notes.paletteKeywords, ...goto(paths.notes()) },
      { id: 'go-learning', group: 'actions', title: t.nav.learn, meta: 'G A', icon: <GraduationCap size={15} />, keywords: p.learningKeywords, ...goto(paths.learn()) },
      { id: 'go-courses', group: 'actions', title: t.artifacts.palette.courses, icon: <BookOpenCheck size={15} />, keywords: t.artifacts.palette.coursesKeywords, ...goto(paths.courses()) },
      { id: 'go-workflows', group: 'actions', title: p.goWorkflows, icon: <Workflow size={15} />, keywords: p.workflowsKeywords, ...goto(paths.workflows()) },
      { id: 'go-library', group: 'actions', title: t.display.library, meta: 'G L', icon: <Library size={15} />, keywords: t.artifacts.palette.libraryKeywords, ...goto(paths.library()) },
      ...(!ASSISTANT_PANEL ? [] : [{ id: 'assistant', group: 'actions' as const, title: t.companion.palette, meta: '\\', icon: <MessagesSquare size={15} />, keywords: t.companion.paletteKeywords,
        run: () => { close(); companionStore.setOpen(true); companionStore.focusComposer(); } }]),
      { id: 'theme-light', group: 'actions', title: p.themeLight, icon: <Sun size={15} />, keywords: p.keywords.theme, run: () => { setTheme('light'); close(); } },
      { id: 'theme-dark', group: 'actions', title: p.themeDark, icon: <Moon size={15} />, keywords: p.keywords.theme, run: () => { setTheme('dark'); close(); } },
      { id: 'theme-system', group: 'actions', title: p.themeSystem, icon: <SunMoon size={15} />, keywords: p.keywords.theme, run: () => { setTheme('system'); close(); } },
      ...LOCALES.map(value => ({
        id: `lang-${value}`, group: 'actions' as const, title: p.language(t.language.name[value]),
        icon: <Languages size={15} />, keywords: `${p.keywords.language} ${value}`, run: () => { setLocale(value); close(); },
      })),
    ];
    const tickets: Command[] = (snapshot?.tickets ?? []).map(ticket => ({
      id: `t:${ticket.id}`,
      group: 'tickets',
      title: ticket.title,
      meta: `${ticket.source === 'local' ? t.common.local : ticket.number !== null ? ticketLabel(ticket, (snapshot?.repositories?.length ?? 0) > 1) : t.common.draft} · ${ticket.status}`,
      icon: <StatusGlyph status={ticket.status} order={order} />,
      keywords: `${ticketLabel(ticket, true)} ${ticket.repository ?? ''} ${ticket.labels.join(' ')} ${ticket.status}`,
      url: paths.tickets(ticket.id),
      at: ticket.updatedAt,
      lines: ticket.body,
      open: ticket.status === 'In progress' || ticket.status === 'To validate',
      run: go(paths.tickets(ticket.id)),
    }));
    const sessions: Command[] = [...(snapshot?.sessions ?? [])].sort((a, b) => Number(isWaiting(b)) - Number(isWaiting(a)) || byActivity(a, b)).map(session => ({
      id: `s:${session.id}`,
      group: 'sessions',
      // Your name for the chat when you gave one; the native name stays searchable.
      title: agentName(session),
      meta: `${providerName(session.provider, t)} · ${f.shortTime(session.lastActivityAt, now)}`,
      icon: <span className="palette__pair"><StateDot session={session} /><ProviderGlyph provider={session.provider} /></span>,
      keywords: `${isRenamed(session) ? nativeAgentName(session) : ''} ${session.project?.name ?? ''} ${session.branch ?? ''} ${session.nativeId ?? ''} ${session.bridgeId ?? ''} ${session.provider}`,
      url: paths.sessions(session.id),
      at: session.lastActivityAt,
      project: session.project?.name ?? null,
      open: isWaiting(session),
      run: go(paths.sessions(session.id)),
    }));
    const threads: Command[] = (snapshot?.threads ?? []).map(thread => ({
      id: `f:${thread.id}`,
      group: 'threads',
      title: privateTitle(thread.title),
      meta: f.shortTime(thread.updatedAt, now),
      icon: <Waypoints size={15} />,
      url: paths.threads(thread.id),
      at: thread.updatedAt,
      run: go(paths.threads(thread.id)),
    }));
    // Board pages and Library documents: two stores of the one catalogue. A course's lessons stay in their course.
    const entries = (catalogue.data?.entries ?? []).filter(entry => entry.space !== 'private' && entry.store !== 'course');
    const pages: Command[] = entries.map(entry => ({
      id: `p:${entry.key}`,
      group: entry.store === 'artifact' ? 'library' : 'pages',
      title: entry.line,
      meta: entry.ticket?.ref ?? f.shortTime(entry.at, now),
      icon: entry.store === 'artifact' ? <BookOpen size={15} /> : <FileText size={15} />,
      keywords: `${entry.title} ${entry.summary} ${entry.ticket?.title ?? ''} ${entry.subject.title}`,
      url: entry.url,
      at: entry.at,
      project: entry.project ?? entry.subject.title,
      lines: entry.summary,
      run: go(entry.url),
    }));
    const projects: Command[] = sources.projects.filter(project => reveal || !project.private).map(project => ({
      id: `j:${project.id}`,
      group: 'projects',
      title: project.title,
      meta: f.shortTime(project.updatedAt ?? project.createdAt, now),
      icon: <FolderKanban size={15} />,
      keywords: project.body.slice(0, 400),
      url: `/projects/${encodeURIComponent(project.slug || project.id)}`,
      at: project.updatedAt ?? project.createdAt,
      lines: project.body,
      run: go(`/projects/${encodeURIComponent(project.slug || project.id)}`),
    }));
    const learn: Command[] = [
      ...sources.courses.map(course => ({
        id: `c:${course.id}`, group: 'learn' as const, title: course.title, meta: t.palette.course, icon: <GraduationCap size={15} />,
        keywords: `${course.goal} ${course.summary}`, url: paths.sources(course.id), lines: `${course.goal}\n${course.summary}`, run: go(paths.sources(course.id)),
      })),
      ...sources.topics.map(topic => ({
        id: `k:${topic.id}`, group: 'learn' as const, title: topic.title, meta: topic.axis, icon: <Lightbulb size={15} />,
        keywords: `${topic.aliases.join(' ')} ${topic.axis}`, url: paths.savoir(topic.id), lines: topic.axis, run: go(paths.savoir(topic.id)),
      })),
    ];
    // Cards that wait for him: open questions and practice, never an answered or closed one.
    const inbox: Command[] = attention.requests.filter(request => tabOf(request) === 'owe').map(request => ({
      id: `i:${request.id}`,
      group: 'inbox',
      title: requestHeadline(request),
      meta: f.shortTime(request.askedAt, now),
      icon: <Inbox size={15} />,
      keywords: `${request.text} ${request.context ?? ''}`.slice(0, 600),
      url: paths.inbox(request.id),
      at: request.askedAt,
      lines: request.context || request.text,
      open: true,
      run: go(paths.inbox(request.id)),
    }));
    return [...actions, ...pages, ...projects, ...learn, ...inbox, ...threads, ...tickets, ...sessions].filter(command => reveal || !privateRow([command.title, command.meta, command.keywords]))
      // A private body never reaches the preview: the row stays, its lines go.
      .map(command => (!reveal && command.lines && privateRow([command.lines]) ? { ...command, lines: undefined } : command));
  }, [snapshot, catalogue.data, sources, attention.requests, order, now, close, openDialog, refreshSources, setTheme, setLocale, t, f, sidebarFolded, reveal, privacyRevision]);

  // The local index: one folded document per command, rebuilt only when the data changes (never per keystroke).
  const recentBoost = useMemo(() => new Map(places.map((place, index) => [place.path, Math.max(0, 100 - index * 10)])), [places]);
  const index = useMemo(() => commands.map(command => ({
    item: command,
    doc: makeDoc(command.id, command.title, `${command.meta ?? ''} ${command.keywords ?? ''}`, (command.url ? recentBoost.get(command.url) ?? 0 : 0) + (command.open ? 40 : 0)),
  })), [commands, recentBoost]);
  const byUrl = useMemo(() => {
    const map = new Map<string, Command>();
    for (const command of commands) if (command.url && (command.group !== 'actions' || !map.has(command.url))) map.set(command.url, command);
    return map;
  }, [commands]);
  const entryByKey = useMemo(() => new Map((catalogue.data?.entries ?? []).filter(entry => entry.space !== 'private' && entry.store !== 'course').map(entry => [entry.key, entry])), [catalogue.data]);

  const results = useMemo<{ command: Command; score: number }[]>(() => {
    const q = asked.trim();
    // A pasted link: adding it as a source comes first.
    if (looksLikeLink(q)) {
      let host = q;
      try { host = new URL(q).hostname.replace(/^www\./, ''); } catch { /* The dialog says what is wrong. */ }
      return [{ id: 'add-source-link', group: 'actions' as const, title: `Add source: ${host}`, meta: '↵', icon: <Link2 size={15} />, run: () => openDialog({ kind: 'source', url: q }) },
        ...commands.filter(command => command.id === 'add-source')].map((command, i) => ({ command, score: 1e6 - i }));
    }
    if (!q) {
      // Empty box: the last places he opened (not this one), then the main sections.
      const here = `${location.pathname}${location.search}`;
      const recent: Command[] = [];
      for (const place of places) {
        if (recent.length >= 8 || place.path === here) continue;
        // Only a place that resolves to a visible item shows, under that item's own (masked) title.
        const match = byUrl.get(place.path);
        if (!match) continue;
        const title = match.title;
        const kind: Group = match.group === 'actions' ? 'sections' : match.group;
        recent.push({ id: `r:${place.path}`, group: 'recent', kind, title, meta: t.palette.groups[kind], icon: match.icon, url: place.path, at: match.at ?? new Date(place.at).toISOString(), project: match.project, lines: match.lines, run: () => { close(); navigate(place.path); } });
      }
      const sections = SECTION_IDS.flatMap(id => commands.filter(command => command.id === id)).map(command => ({ ...command, id: `sec:${command.id}`, group: 'sections' as const }));
      const waiting = commands.filter(c => c.group === 'sessions').slice(0, 4);
      return [...recent, ...sections, ...commands.filter(c => c.group === 'threads').slice(0, 3), ...waiting].map((command, i) => ({ command, score: 1e5 - i }));
    }
    const found: { command: Command; score: number }[] = search(q, index).map(hit => ({ command: hit.item, score: hit.score }));
    // The words of pages and documents: lower than any title, with the line where they were found.
    if (textHits.query === textQuery && textQuery) {
      const have = new Set(found.map(hit => hit.command.id));
      textHits.keys.forEach((hit, rank) => {
        const entry = entryByKey.get(hit.key);
        if (!entry || have.has(`p:${hit.key}`)) return;
        const snippet = hit.snippet.replace(/\s+/g, ' ').trim();
        if (!snippet || (!reveal && privateRow([entry.line, snippet]))) return;
        found.push({ command: { id: `x:${hit.key}`, group: entry.store === 'artifact' ? 'library' : 'pages', title: entry.line, meta: entry.ticket?.ref ?? f.shortTime(entry.at, now),
          icon: entry.store === 'artifact' ? <BookOpen size={15} /> : <FileText size={15} />, url: entry.url, at: entry.at, project: entry.project ?? entry.subject.title,
          lines: snippet, snippet, run: () => { close(); navigate(entry.url); } }, score: TIER.text - 1 - rank });
      });
    }
    return found;
  }, [commands, index, asked, textHits, textQuery, entryByKey, places, byUrl, reveal, openDialog, privacyRevision, close, f, now, t]);

  // Groups by kind, best group first, at most PER_GROUP rows each until « Show all N ».
  const grouped = useMemo(() => {
    const byGroup = new Map<Group, { command: Command; score: number }[]>();
    for (const hit of results) byGroup.set(hit.command.group, [...(byGroup.get(hit.command.group) ?? []), hit]);
    const searching = asked.trim() !== '' && !looksLikeLink(asked.trim());
    const names = [...byGroup.keys()].sort((a, b) => searching
      ? (byGroup.get(b)![0].score - byGroup.get(a)![0].score) || GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b)
      : GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b));
    const groups: { name: Group; total: number; items: { command: Command; index: number }[] }[] = [];
    const flat: Command[] = [];
    for (const name of names) {
      const hits = byGroup.get(name)!;
      const shown = !searching || expanded.has(name) ? hits : hits.slice(0, PER_GROUP);
      const items = shown.map(hit => ({ command: hit.command, index: flat.push(hit.command) - 1 }));
      if (shown.length < hits.length) {
        const more: Command = { id: `more:${name}`, group: name, title: t.palette.showAll(hits.length), icon: <ChevronDown size={15} />, more: name, run: () => setExpanded(previous => new Set(previous).add(name)) };
        items.push({ command: more, index: flat.push(more) - 1 });
      }
      groups.push({ name, total: hits.length, items });
    }
    return { groups, flat };
  }, [results, expanded, asked, t]);

  useEffect(() => { setActive(0); setExpanded(new Set()); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const count = grouped.flat.length;
  const optionId = (index: number) => `${listId}-${index}`;
  const current = grouped.flat[active];
  const words = asked.trim();
  const open = (command: Command | undefined, newTab: boolean) => {
    if (!command) return;
    if (newTab && command.url && !command.more) { close(); window.open(command.url, '_blank', 'noopener'); return; }
    command.run();
  };
  // Tab moves between groups: the first row of the next one (Shift+Tab: the previous one).
  const jumpGroup = (step: 1 | -1) => {
    const starts = grouped.groups.map(group => group.items[0]?.index ?? 0);
    if (!starts.length) return;
    const at = starts.reduce((found, start, i) => (start <= active ? i : found), 0);
    setActive(starts[(at + step + starts.length) % starts.length]);
  };

  return (
    <div className="palette">
      <div className="palette__field">
        <Search size={17} aria-hidden="true" />
        <input
          data-autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={count ? optionId(active) : undefined}
          aria-label={t.palette.ariaInput}
          placeholder={t.palette.placeholder}
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => (count ? (i + 1) % count : 0)); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => (count ? (i - 1 + count) % count : 0)); }
            else if (event.key === 'Tab') { event.preventDefault(); jumpGroup(event.shiftKey ? -1 : 1); }
            else if (event.key === 'Enter') { event.preventDefault(); open(current, event.metaKey || event.ctrlKey); }
          }}
        />
        <kbd className="kbd">esc</kbd>
      </div>
      <div className="palette__body">
        <div className="palette__list" id={listId} role="listbox" ref={listRef} aria-label={t.palette.results} onMouseDown={event => event.preventDefault()}>
          {count === 0 && <p className="palette__empty">{t.palette.nothing(query)}</p>}
          {grouped.groups.map(group => (
            <div key={group.name} role="group" aria-label={t.palette.groups[group.name]}>
              <p className="palette__group" aria-hidden="true">{t.palette.groups[group.name]}</p>
              {group.items.map(({ command, index }) => (
                <div
                  key={command.id}
                  id={optionId(index)}
                  data-index={index}
                  data-group={group.name}
                  role="option"
                  aria-selected={index === active}
                  className={`palette__item${index === active ? ' is-active' : ''}${command.snippet ? ' has-snippet' : ''}${command.more ? ' is-more' : ''}`}
                  onMouseMove={() => { if (index !== active) setActive(index); }}
                  onClick={event => open(command, event.metaKey || event.ctrlKey)}
                >
                  <span className="palette__icon" aria-hidden="true">{command.icon}</span>
                  <span className="palette__text">
                    <span className="palette__title"><Marked text={command.title} query={command.more ? '' : words} /></span>
                    {command.snippet && <span className="palette__snippet"><Marked text={snippetAround(command.snippet, words)} query={words} /></span>}
                  </span>
                  {command.meta && !command.more && <span className="palette__meta">{command.meta}</span>}
                  {index === active && !command.more && <CornerDownLeft size={13} className="palette__enter" aria-hidden="true" />}
                </div>
              ))}
            </div>
          ))}
        </div>
        <aside className="palette__preview" aria-label={t.palette.preview} data-testid="palette-preview">
          {current && !current.more && (
            <>
              <h3 className="palette__preview-title">{current.title}</h3>
              <p className="palette__preview-meta">
                <span>{t.palette.groups[current.kind ?? current.group]}</span>
                {current.at && <span>{f.shortTime(current.at, now)}</span>}
                {current.project && <span>{current.project}</span>}
              </p>
              {current.lines
                ? <p className="palette__preview-lines"><Marked text={current.lines.trim().split('\n').slice(0, 6).join('\n').slice(0, 480)} query={words} /></p>
                : <p className="palette__preview-none">{t.palette.noPreview}</p>}
            </>
          )}
        </aside>
      </div>
      <footer className="palette__foot">
        <span><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd> {t.palette.navigate}</span>
        <span><kbd className="kbd">↵</kbd> {t.palette.open}</span>
        <span><kbd className="kbd">⌘</kbd><kbd className="kbd">↵</kbd> {t.palette.newTab}</span>
        <span><kbd className="kbd">tab</kbd> {t.palette.nextGroup}</span>
        <span><kbd className="kbd">/</kbd> {t.palette.filterView}</span>
        <span><kbd className="kbd">N</kbd> {t.palette.newTaskHint}</span>
      </footer>
    </div>
  );
}

/** The text with each place where the query occurs marked (accents and case ignored). */
function Marked({ text, query }: { text: string; query: string }) {
  const ranges = highlightRanges(text, query);
  if (!ranges.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([start, end], i) => {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<mark key={i} className="palette__mark">{text.slice(start, end)}</mark>);
    at = end;
  });
  if (at < text.length) parts.push(text.slice(at));
  return <Fragment>{parts}</Fragment>;
}
