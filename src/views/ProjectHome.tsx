import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { ArrowUpRight, BookOpen, ChevronRight, ExternalLink, EyeOff, File, FileText, Folder, FolderOpen, FolderPlus, GraduationCap, Link2, Lock, MoreHorizontal, Pencil, Plus, Search, Star, StickyNote, X } from 'lucide-react';
import type { BoardRequest, WorkBoardSnapshot } from '../../shared/work-board';
import { daysBetween, parisDayOf } from '../../shared/work-board';
import type { LocalProject, WorkMode, ProjectAudit, ProjectFilePreview, ProjectHome, ProjectHomeClosed, ProjectHomeFile, ProjectHomeObsolete, ProjectHomeTask } from '../../shared/work-projects';
import { PostponedLine, TodoLabel, TodoMenuHost, deletableTask, menuTarget } from '../components/TodoMenu';
import { PROJECT_BODY_MAX, WORK_MODES } from '../../shared/work-projects';
import type { WorkAgent } from '../../shared/work';
import { api, ApiFailure } from '../api';
import { useI18n } from '../i18n';
import { useUi } from '../state/ui';
import { useNow, useResource, useStoredChoice, useVisibleInterval, type Resource } from '../lib/hooks';
import { isObserver } from '../lib/uiTelemetry';
import { requestId } from '../lib/uuid';
import { parseWorkCapture } from '../lib/workPage';
import { workDueWords } from '../lib/workDue';
import type { CatalogueEntry } from '../../shared/catalogue';
import type { LibraryFolderRecord } from '../../shared/library-fs';
import { libraryEntries } from '../lib/artifactLibrary';
import { useCatalogue } from '../lib/catalogue';
import { catalogueOpenUrl } from '../lib/catalogueList';
import { inTree, newestFirst } from '../lib/libraryFolders';
import { Link, navigate, paths } from '../router';
import { useWork, workTicket } from '../lib/work';
import { useMainAgents } from '../lib/mainAgents';
import { projectName } from '../lib/privateName';
import { DocBody, DocProps, DocTitle, type BodySave } from '../components/DocPage';
import { AgentName, AgentsOn, agentList } from './WorkItemPage';
import {
  fileParts,
  groupHomeTasks,
  homeCounts,
  homeDue,
  linkCandidates,
  tickTarget,
  type HomeGroup,
} from '../lib/projectHome';
import { ActionMenu, anchorOf, type Anchor } from '../components/ChatControls';
import { Dialog } from '../components/Dialog';
import { GoalSection, NowSection, PlanSection, ProjectGoalSection, SinceSection, WaitingSection, usePlanView } from '../components/PlanSections';
import { ProjectAdd, ProjectDrop } from '../components/ProjectAddBar';
import { PageFrame } from '../components/PageFrame';
import { CaughtUp, ResumeLine, sinceRead, useNewSinceWords, useReadMark } from '../components/ReadSince';
import type { PageDetail } from '../../shared/pages';
import { Markdown } from '../components/Markdown';
import { courseHref, trainHref } from '../lib/planPage';
import type { PlanView } from '../../shared/project-plan';
import '../styles/project-home.css';
import { ProjectCsvTables } from './ProjectCsvTable';
import { ParentCrumb, SubProjects } from '../components/SubProjects';
import { ProjectBrief } from '../components/ProjectBrief';
import { LinkedFrom } from '../components/LinkedFrom';
import { keepPlace, peekPlace, placeTaken } from '../lib/projectTree';
import { TaskLinks, TaskPeek, TaskTitle } from '../components/TaskPeek';
import { agentGroups, hisTasks, taskParts, useStoredSet } from '../lib/tasks';
import { focusOrder } from '../../shared/work-board';

const dayDate = (day: string) => new Date(`${day}T12:00:00Z`);
/** Keeps "10 Nov" and "2 days late" whole when a narrow date column wraps. */
const keep = (text: string) => text.replace(/ /g, '\u00a0');

/**
 * A local project's Home (#193): the description, the tasks of both stores, the linked pages, files and links.
 * Ticks use the To-dos write route with its revision and Undo; agents never tick here.
 */
export function ProjectHomeView({
  project,
  requests,
  captureAgents,
  onChange,
  onHide,
}: {
  project: LocalProject;
  requests: Resource<WorkBoardSnapshot>;
  captureAgents: string[];
  onChange: () => void;
  onHide: () => void;
}) {
  const { t } = useI18n(),
    w = t.workPage,
    h = w.projectHome,
    wi = t.workItem;
  const { notify } = useUi();
  const observer = isObserver();
  const work = useWork();
  const crew = useMainAgents();
  const areas = useResource('work-item-projects', (_, signal) => api.workProjects(signal));
  const catalogue = useCatalogue();
  const libraryFoldersRes = useResource('library-folders', (_, signal) => api.libraryFolders(signal));
  const clock = useNow(),
    now = new Date(clock).toISOString();
  const home = useResource(`project-home:${project.id}`, (_, signal) => api.workProjectHome(project.id, signal));
  useVisibleInterval(home.refresh, 30_000);
  // A change seen in the projects list (an agent's edit, a new count) reads the home again.
  // #339: a new parent or a sub-project's new count reads it again too.
  const seen = `${project.revision}:${project.parentId ?? ''}:${JSON.stringify(project.treeCounts ?? project.counts ?? null)}`;
  const first = useRef(seen);
  useEffect(() => {
    if (first.current !== seen) home.refresh();
    first.current = seen;
  }, [seen, home]);
  // #275: the six sections of the page (goal of the week, NOW, Waiting for you, Since yesterday, Plan, Resources).
  const plan = usePlanView(project.id);
  const [adding, setAdding] = useState<'task' | 'page' | 'file' | null>(null);
  const [newMenu, setNewMenu] = useState<Anchor | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  // The revision read when the dialog opened: a background refresh never moves it (a newer save → PROJECT_STALE).
  const [renaming, setRenaming] = useState<{ title: string; revision: number } | null>(null);
  const [failure, setFailure] = useState(false);
  // #381: Accueil · Work · Notes (#450: · Audit, when the project has one). A project with its Home page opens on Accueil;
  // without one, Accueil (its plan) until he has done a NOW on this page (#286), Work after. His click keeps his tab.
  // #458: Back (or a breadcrumb link) from a sub-project returns here at the tab and scroll he left; any other way in
  // opens at the top. Read once, at the first render.
  const [place] = useState(() => peekPlace(project.slug));
  const [picked, setPicked] = useState<ProjectTab | null>(() => (place?.tab && (ALL_TABS as readonly string[]).includes(place.tab) ? place.tab as ProjectTab : null));
  const [preview, setPreview] = useState<ProjectHomeFile | null>(null);
  const data = home.data;
  const header = data?.project ?? project;
  const changed = () => {
    home.reload();
    plan.reload();
    catalogue.reload();
    libraryFoldersRes.reload();
    onChange();
  };
  const isMain = !!plan.view?.mainProject && (plan.view.mainProject === project.id || plan.view.mainProject === project.slug);
  async function makeMain() {
    setMenu(false);
    if (observer) return;
    try {
      await api.briefingPreferences({ mainProject: project.id });
      plan.reload();
      notify({ tone: 'success', title: t.planPage.main.set });
    } catch { notify({ tone: 'danger', title: w.writeFailed }); }
  }
  /** `revision`: the one he acted on. The Private switch acts on the state on screen, so it passes the shown revision. */
  async function edit(patch: { title?: string; private?: boolean }, revision: number) {
    if (observer) return;
    try {
      await api.editWorkProject(project.id, { ...patch, expectedRevision: revision });
      changed();
    } catch (error) {
      home.reload();
      notify({ tone: 'danger', title: error instanceof ApiFailure && error.code === 'PROJECT_STALE' ? h.stale.replace(/ —$/, '') : w.writeFailed });
    }
  }
  /** Chantier 3: the project's mode A, B or C, or null. No revision: the title and body stay as they are. */
  async function setWorkMode(workMode: WorkMode | null) {
    if (observer) return;
    try {
      await api.editWorkProject(project.id, { workMode, expectedRevision: (data?.project ?? project).revision });
      changed();
    } catch { home.reload(); notify({ tone: 'danger', title: w.writeFailed }); }
  }
  // #398: a tab opens at its own top, with the heading and the tabs in view; it never keeps the last tab's scroll. The tab
  // bar keeps its place (one shell): when he had scrolled past the bar's own spot, the bar stays stuck at the top and the
  // new tab starts right under it; otherwise nothing scrolls.
  const root = useRef<HTMLDivElement>(null), toTop = useRef(false);
  useLayoutEffect(() => {
    if (!toTop.current) return;
    toTop.current = false;
    const inner = root.current?.querySelector<HTMLElement>('.ph__in');
    for (let node = root.current?.parentElement ?? null; node; node = node.parentElement) {
      if (node.scrollTop <= 0) continue;
      const barSpot = inner ? Math.max(0, Math.round(inner.getBoundingClientRect().top - node.getBoundingClientRect().top - node.clientTop + node.scrollTop + parseFloat(getComputedStyle(inner).paddingTop))) : 0;
      node.scrollTop = Math.min(node.scrollTop, barSpot);
    }
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }, [picked]);
  // #458: the scroll this page had when he opened a sub-project, once its content is there; else its top.
  const placed = useRef(false);
  const ready = !!home.data && (!!plan.view || !!plan.error);
  useLayoutEffect(() => {
    if (placed.current || !ready) return;
    placed.current = true;
    placeTaken();
    const scroller = scrollerOf(root.current);
    if (scroller) scroller.scrollTop = place?.top ?? 0;
  }, [ready, place]);
  /** Before a sub-project (or a page it holds) opens: this page's tab and scroll, for Back. */
  const keep = () => keepPlace(project.slug, { tab: picked, top: scrollerOf(root.current)?.scrollTop ?? 0 });
  const catalogueByKey = useMemo(() => {
    const map = new Map<string, CatalogueEntry>();
    for (const entry of catalogue.data?.entries ?? []) {
      map.set(entry.key, entry);
      if (entry.store === 'page') map.set(entry.id, entry);
    }
    return map;
  }, [catalogue.data]);
  const projectChildren = data?.children;
  const projectLibrary = useMemo(
    () => buildProjectLibraryModel(project?.id ?? '', projectChildren ?? [], catalogue.data?.entries ?? [], libraryFoldersRes.data?.folders ?? [], observer),
    [project?.id, projectChildren, catalogue.data, libraryFoldersRes.data, observer],
  );
  if (!data)
    return (
      <div className="ph" data-project-home={project.slug}>
        <div className="ph__in">
          {home.error ? (
            <p role="alert">
              {home.error.status === 404 ? h.missing : h.failed} <button className="btn btn--ghost" onClick={home.reload}>{w.retry}</button>
            </p>
          ) : (
            <p role="status" className="ph-none">{t.common.loading}</p>
          )}
        </div>
      </div>
    );
  const counts = homeCounts(data, now);
  const libraryCount = catalogue.data ? projectLibrary.totalCount : data.pages.length;
  const isNew = !counts.tasks && !counts.pages && !counts.files && !data.urls.length;
  // Agents at work on the project's local tasks, then the owners of its To-dos rows (15/11).
  const taskIds = data.tasks.filter((task) => task.kind === 'task').map((task) => task.id);
  const agents = dedupeAgents(taskIds.flatMap((id) => { const tw = workTicket(work.snapshot, id); return tw ? agentList(tw) : []; }));
  const owners = [...new Map((requests.data?.rows ?? []).filter((row) => row.projectId === project.id && row.owner && row.state !== 'done').map((row) => [row.owner!.id, row.owner!])).values()];
  const area = areas.data?.areas?.[project.id];
  async function saveBody(text: string, revision: number): Promise<BodySave> {
    try {
      await api.editWorkProject(project.id, { body: text, expectedRevision: revision });
      changed();
      return { kind: 'saved' };
    } catch (error) {
      if (error instanceof ApiFailure && error.code === 'PROJECT_STALE') {
        try {
          const current = await api.workProjectHome(project.id);
          return { kind: 'stale', theirs: current.project.body, revision: current.project.revision };
        } catch { return { kind: 'failed' }; }
      }
      return { kind: 'failed' };
    }
  }
  const living = !!data.home?.exists;
  // #450: the Audit tab exists while an audit is designated; a click on it, then a cleared audit, falls back to Home.
  const tab: ProjectTab | null = (picked === 'audit' && !data.audit ? null : picked) ?? (living ? 'home' : plan.view ? (plan.view.nowDone ? 'work' : 'home') : null);
  // #450: Home with its page and Audit show a Board page under the slim bar; Home without a page shows the plan there.
  const paged = tab === 'home' || tab === 'audit';
  const shownPage = tab === 'audit' ? data.audit : tab === 'home' ? data.home : null;
  const pickTab = (next: ProjectTab) => { if (next !== tab) toTop.current = true; setPicked(next); };
  // #306: while Audit is open, the properties fold into one line and the audit page takes the full main width.
  const props = [
    { key: 'kind', label: wi.kind, value: <><i className="doc-pdot" aria-hidden="true" />{wi.localProject}{header.private && <span className="ph-private"><Lock size={13} aria-hidden="true" />{h.private}</span>}</> },
    { key: 'area', label: wi.area, value: area ? w.areas[area] : <span className="doc-quiet">{wi.toSort}</span> },
    { key: 'mode', label: h.workMode.label, value: <WorkModePicker mode={header.workMode ?? null} observer={observer} onPick={(next) => void setWorkMode(next)} /> },
    { key: 'agents', label: wi.agents, value: agents.length || owners.length
      ? <span className="doc-agents">{agents.slice(0, 4).map((agent) => <AgentName key={agent.assignmentId} agent={agent} crew={crew} />)}
        {owners.filter((owner) => !agents.some((agent) => agent.name === owner.name)).map((owner) => <span key={owner.id} className="doc-agent">{owner.name}</span>)}</span>
      : <span className="doc-quiet">{wi.none}</span> },
    { key: 'open', label: wi.openItems, value: <span>{counts.open}{' · '}
      <a className="doc-link" href={`/tickets?projet=${encodeURIComponent(project.id)}&vue=board`} onClick={(event) => {
        event.preventDefault(); navigate(`/tickets?projet=${encodeURIComponent(project.id)}&vue=board${observer ? '&observer=1' : ''}`);
      }}>{wi.seeOnBoard}</a></span> },
  ];
  // #312: the + / New / ⋯ actions, in the Work header and in the Accueil bar.
  const actions = observer ? null : (
            <div className="ph-actions">
              <ProjectAdd projectId={project.id} onAdded={(kind) => { changed(); if (kind === 'todo') requests.reload(); }} />
              <button ref={newButton} className="ph-btn ph-btn--primary" type="button" aria-haspopup="menu" aria-expanded={!!newMenu}
                onClick={(event) => setNewMenu(anchorOf(event.currentTarget))}>
                <Plus size={16} aria-hidden="true" />
                {h.new}
              </button>
              {newMenu && <ActionMenu anchor={newMenu} label={h.new} entries={[
                { kind: 'item', key: 'task', label: h.addTask, onSelect: () => setAdding('task') },
                { kind: 'item', key: 'page', label: h.linkPage, onSelect: () => setAdding('page') },
                { kind: 'item', key: 'file', label: h.addFile, onSelect: () => setAdding('file') },
              ]} onClose={(returnFocus) => { setNewMenu(null); if (returnFocus) newButton.current?.focus(); }} />}
              <button
                className="ph-btn ph-btn--icon"
                type="button"
                aria-label={h.actionsForProject(header.title)}
                title={h.actionsForProject(header.title)}
                aria-haspopup="menu"
                aria-expanded={menu}
                onClick={() => setMenu(!menu)}
              >
                <MoreHorizontal size={18} />
              </button>
              {menu && (
                <ProjectMenu
                  label={h.actionsForProject(header.title)}
                  private={header.private}
                  onClose={() => setMenu(false)}
                  onRename={() => {
                    setMenu(false);
                    if (data) setRenaming({ title: data.project.title, revision: data.project.revision });
                  }}
                  onPrivate={() => data && void edit({ private: !data.project.private }, data.project.revision)}
                  isMain={isMain}
                  onMain={() => void makeMain()}
                  onHide={() => {
                    setMenu(false);
                    onHide();
                  }}
                />
              )}
            </div>
  );
  return (
    <div ref={root} className={`ph${paged ? ' ph--audit' : ''}`} data-project-home={header.slug} data-project-revision={header.revision}>
      <div className="ph__in doc">
        {paged ? (
          // #312: with Accueil open, the project chrome is one slim sticky bar; the living page's own H1 is the title.
          <div className="ph-bar" data-audit-bar="">
            <ProjectTabs tab={tab} home={data.home} audit={data.audit} open={counts.open} libraryCount={libraryCount} onTab={pickTab} />
            <span className="ph-bar__title" title={projectName(header.title, true)}>{projectName(header.title, true)}</span>
            {isMain && <span className="ph-bar__main" title={`${t.planPage.main.chip} · ${t.planPage.main.hint}`} aria-label={t.planPage.main.chip}><Star size={14} aria-hidden="true" /></span>}
            {header.workMode && <WorkModeBadge mode={header.workMode} />}
            {shownPage?.exists && <AuditMeta key={shownPage.pageId} audit={shownPage} />}
            {actions}
          </div>
        ) : <>
          {/* #398 (board-ui-design principle 1, one shell): Work, Library and Notes keep the tabs in the same slim sticky bar as
              Home, at the same place; the title and the properties follow under it. */}
          <div className="ph-bar ph-bar--tabs" data-tabs-bar="">
            <ProjectTabs tab={tab} home={data.home} audit={data.audit} open={counts.open} libraryCount={libraryCount} onTab={pickTab} />
          </div>
          {data.parent && <ParentCrumb parent={data.parent} ancestors={data.ancestors} current={projectName(header.title, true)} back />}
          <div className="ph-head">
            <DocTitle title={projectName(header.title, true)} editable={!observer} className="ph-title"
              onRename={async (title) => { await edit({ title }, header.revision); return true; }} />
            {actions}
          </div>
          <DocProps rows={props} />
          {isMain && <p className="pl-mainline"><Star size={14} aria-hidden="true" />{t.planPage.main.chip} · {t.planPage.main.hint}</p>}
        </>}
        {/* #458: on Accueil and Audit the breadcrumb sits under the slim bar, at the place it has on Work and Notes. */}
        {paged && data.parent && <ParentCrumb parent={data.parent} ancestors={data.ancestors} current={projectName(header.title, true)} back className="pl-crumb--paged" />}
        <ProjectBrief view={plan.view ?? null} home={data} onOpen={keep} planRef={project.id}
          onSaved={(view) => { plan.show(view); home.reload(); requests.reload(); }} onReload={plan.reload} />
        {tab === null ? <p className="pl-none" role={plan.error ? 'alert' : 'status'}>{plan.error ? h.failed : t.common.loading}{plan.error && <> <button className="btn btn--ghost" onClick={() => { plan.reload(); setPicked('work'); }}>{w.retry}</button></>}</p>
          : <div className="ph-tabpanel" role="tabpanel" id={`ph-panel-${tab}`} aria-labelledby={`ph-tab-${tab}`} data-tab={tab}>
            {tab === 'audit' ? <AuditTab audit={data.audit} onReload={changed} />
              : tab === 'home' ? <HomeTab home={data.home} view={plan.view} planError={!!plan.error} planRef={project.id} subProjects={data.children}
                projectId={project.id} library={projectLibrary} observer={observer} onOpenLibraryTab={() => pickTab('library')} onOpen={keep}
                onSaved={(view) => { plan.show(view); home.reload(); requests.reload(); }} onReload={changed} onPlanReload={plan.reload} />
              : tab === 'library' ? <ProjectLibraryTab projectId={project.id} projectTitle={projectName(header.title, true)} library={projectLibrary}
                loading={!catalogue.data && !catalogue.failure} observer={observer} onLinkExisting={() => setAdding('page')} onChanged={changed} onOpen={keep} />
              : tab === 'notes' ? <NotesTab body={header.body} revision={header.revision} observer={observer} onSave={saveBody} onReload={changed} /> : <>
              {plan.view ? <ProjectSections view={plan.view} subProjects={data.children} onOpen={keep} planRef={project.id} onSaved={(view) => { plan.show(view); home.reload(); requests.reload(); }} onReload={plan.reload} />
                : <p className="pl-none" role={plan.error ? 'alert' : 'status'}>{plan.error ? h.failed : t.common.loading}{plan.error && <> <button className="btn btn--ghost" onClick={plan.reload}>{w.retry}</button></>}</p>}
              <ProjectCsvTables files={data.files} projectId={project.id} observer={observer} />
              {failure && (
                <p role="alert">
                  {w.writeFailed} <button className="btn btn--ghost" onClick={() => { setFailure(false); changed(); }}>{w.retry}</button>
                </p>
              )}
              <section className="pl-sec pl-sec--resources" data-plan-section="resources" aria-labelledby="pl-resources">
              <h2 className="pl-sec__h" id="pl-resources">{t.planPage.resources}</h2>
              <div className="ph-grid pl-resgrid">
                <Tasks
                  home={data}
                  now={now}
                  rows={requests.data?.rows ?? null}
                  observer={observer}
                  projectId={project.id}
                  onChanged={() => {
                    changed();
                    requests.reload();
                  }}
                  onFailure={() => setFailure(true)}
                />
                <Pages home={data} now={now} observer={observer} projectId={project.id} catalogueByKey={catalogueByKey} libraryCount={libraryCount} onOpenLibraryTab={() => pickTab('library')} onChanged={changed} onFailure={() => setFailure(true)} />
                <Files home={data} observer={observer} projectId={project.id} onChanged={changed} onFailure={() => setFailure(true)} open={preview?.linkId ?? null} onOpen={setPreview} />
                {data.urls.length > 0 && <Links home={data} observer={observer} projectId={project.id} onChanged={changed} onFailure={() => setFailure(true)} />}
                {plan.view && <PlanNotes view={plan.view} projectId={project.id} observer={observer} onChanged={changed} />}
                {plan.view && <ProjectCourses view={plan.view} />}
                <AgentsOn title={wi.agentActivity} agents={agents} owner={!agents.length ? owners[0] ?? null : null} crew={crew} />
              </div>
              </section>
            </>}
          </div>}
        <LinkedFrom items={data.linkedFrom ?? []} onOpen={keep} />
        <div className="ph-meta">
          {observer && <span>{w.readOnly}</span>}
          {isNew ? <span>{h.noTasks}</span> : <>
            <span>{counts.tasks} {h.taskCount(counts.tasks)}</span>
            {counts.dueToday > 0 && <span>{counts.dueToday} {h.todayCount}</span>}
            {counts.late > 0 && <span>{counts.late} {h.lateCount}</span>}
            <span>{counts.pages} {h.pageCount(counts.pages)}</span>
            <span>{counts.files} {h.fileCount(counts.files)}</span>
          </>}
        </div>
      </div>
      {preview && <FilePeek file={preview} projectId={project.id} observer={observer} onClose={() => setPreview(null)} />}
      {!observer && <ProjectDrop projectId={project.id} onAdded={() => changed()} />}
      <Dialog open={adding !== null && !observer} onClose={() => setAdding(null)}
        title={adding === 'page' ? h.linkPage : adding === 'file' ? h.addFile : h.addTask} className="ph-create" size="sm">
        {adding === 'task' && <Capture now={now} projectId={project.id} captureAgents={captureAgents}
          onCreated={() => { setAdding(null); changed(); requests.reload(); }} />}
        {adding === 'page' && <LinkPage home={data} projectId={project.id} onClose={() => setAdding(null)} onChanged={changed} />}
        {adding === 'file' && <AddFile projectId={project.id} onCreated={() => { setAdding(null); changed(); }} />}
      </Dialog>
      <Dialog open={renaming !== null} onClose={() => setRenaming(null)} title={h.renameTitle} size="sm">
        <form
          className="work-create"
          onSubmit={(event) => {
            event.preventDefault();
            const title = renaming?.title.trim();
            const revision = renaming?.revision;
            setRenaming(null);
            if (title && revision !== undefined && title !== header.title) void edit({ title }, revision);
          }}
        >
          <label>
            {w.projectName}
            <input autoFocus value={renaming?.title ?? ''} maxLength={180} required onChange={(event) => { const title = event.target.value; setRenaming((old) => (old ? { ...old, title } : old)); }} />
          </label>
          <button className="btn btn--primary" type="submit">{h.save}</button>
        </form>
      </Dialog>
    </div>
  );
}

/** The ⋯ menu: Rename, Private as a switch with its one-line note, Hide project. */
function ProjectMenu({ label, private: isPrivate, onClose, onRename, onPrivate, onHide, isMain, onMain }: { label: string; private: boolean; onClose: () => void; onRename: () => void; onPrivate: () => void; onHide: () => void; isMain: boolean; onMain: () => void }) {
  const M = useI18n().t.planPage.main;
  const h = useI18n().t.workPage.projectHome,
    hide = useI18n().t.workPage.hide;
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.querySelector<HTMLElement>('[role^=menuitem]')?.focus();
    const away = (event: PointerEvent) => {
      if (!root.current?.parentElement?.contains(event.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [onClose]);
  function keys(event: ReactKeyboardEvent) {
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      onClose();
      (root.current?.previousElementSibling as HTMLElement | null)?.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  }
  return (
    <div className="ph-menu" role="menu" aria-label={label} ref={root} onKeyDown={keys}>
      <button type="button" role="menuitem" className="ph-menu__row" onClick={onRename}>
        <Pencil size={16} aria-hidden="true" />
        {h.rename}
      </button>
      <button type="button" role="menuitemcheckbox" aria-checked={isPrivate} className={`ph-menu__row${isPrivate ? ' is-on' : ''}`} onClick={onPrivate}>
        <Lock size={16} aria-hidden="true" />
        {h.private}
        <span className={`sw${isPrivate ? ' is-on' : ''}`} aria-hidden="true" />
      </button>
      <small>{h.privateNote}</small>
      <hr />
      <button type="button" role="menuitemcheckbox" aria-checked={isMain} className={`ph-menu__row${isMain ? ' is-on' : ''}`} onClick={onMain} data-menu="main-project">
        <Star size={16} aria-hidden="true" />
        {isMain ? M.is : M.make}
      </button>
      <small>{M.hint}</small>
      <hr />
      <button type="button" role="menuitem" className="ph-menu__row" onClick={onHide}>
        <EyeOff size={16} aria-hidden="true" />
        {hide}
      </button>
    </div>
  );
}

function Tasks({
  home,
  now,
  rows,
  observer,
  projectId,
  onChanged,
  onFailure,
}: {
  home: ProjectHome;
  now: string;
  rows: BoardRequest[] | null;
  observer: boolean;
  projectId: string;
  onChanged: () => void;
  onFailure: () => void;
}) {
  const { t, f, locale } = useI18n(),
    w = t.workPage,
    h = w.projectHome,
    T = t.tasks;
  const { notify } = useUi();
  const weekday = useMemo(() => new Intl.DateTimeFormat(locale === 'fr' ? 'fr-FR' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }), [locale]);
  const [pending, setPending] = useState<Map<string, ProjectHomeTask['state']>>(() => new Map());
  const [busy, setBusy] = useState(false);
  const [doneFold, setDoneFold] = useStoredChoice(`master-board.project-home.done:${projectId}`, 'hidden', ['hidden', 'shown']);
  const showDone = doneFold === 'shown';
  // #337: someday to-dos, folded like Done, out of Late, Today, Upcoming and Anytime.
  const [backlogFold, setBacklogFold] = useStoredChoice(`master-board.project-home.backlog:${projectId}`, 'hidden', ['hidden', 'shown']);
  const showBacklog = backlogFold === 'shown';
  // #287: to-dos an agent marked obsolete, folded like Done. Restore is his one click back.
  const [obsoleteFold, setObsoleteFold] = useStoredChoice(`master-board.project-home.obsolete:${projectId}`, 'hidden', ['hidden', 'shown']);
  const showObsolete = obsoleteFold === 'shown';
  const obsolete = home.obsolete ?? [];
  async function restore(item: ProjectHomeObsolete) {
    if (observer || busy) return;
    setBusy(true);
    try {
      await api.workBoardTodo({ action: 'restore', requestId: requestId(), id: item.id, expectedRevision: item.revision });
      onChanged();
      notify({ tone: 'success', title: (m) => m.workPage.projectHome.restored });
    } catch {
      onFailure();
    } finally {
      setBusy(false);
    }
  }
  // #336: what he closed as not needed from the row menu, folded like Obsolete, with Restore.
  const [closedFold, setClosedFold] = useStoredChoice(`master-board.project-home.closed:${projectId}`, 'hidden', ['hidden', 'shown']);
  const showClosed = closedFold === 'shown';
  const closed = home.closed ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  async function reopen(item: ProjectHomeClosed) {
    if (observer || busy) return;
    setBusy(true);
    try {
      await api.workBoardTodo({ action: 'restore', requestId: requestId(), id: item.id, expectedRevision: item.revision });
      onChanged();
      notify({ tone: 'success', title: (m) => m.workPage.todoMenu.restored });
    } catch {
      onFailure();
    } finally {
      setBusy(false);
    }
  }
  /** #336: Edit from the row menu: the title in place; Enter saves (with Undo), Escape or a click away keeps it. */
  async function rename(row: BoardRequest, title: string) {
    setEditing(null);
    if (!title || title === row.title || observer) return;
    try {
      const saved = await api.workBoardTodo({ action: 'update', requestId: requestId(), id: row.id, expectedRevision: row.revision, title });
      onChanged();
      notify({ tone: 'success', title: (m) => m.workPage.saved, action: { label: (m) => m.workPage.undo, run: () => {
        void api.workBoardTodo({ action: 'update', requestId: requestId(), id: row.id, expectedRevision: saved.revision, title: row.title }).then(onChanged, onFailure);
      } } });
    } catch {
      onFailure();
    }
  }
  useEffect(() => setPending(new Map()), [home]);
  const tasks = home.tasks.map((task) => (pending.has(task.id) ? { ...task, state: pending.get(task.id)!, doneAt: pending.get(task.id) === 'done' ? now : null } : task));
  // #365: « À toi » is his tasks only; an agent's tasks fold under « Aux agents », one line per agent.
  const mine = hisTasks(tasks);
  const groups = groupHomeTasks(mine, now);
  const open = [...groups.late, ...groups.today, ...groups.upcoming, ...groups.anytime];
  // His focus: at most five open rows, late and dated first; the rest fold under « + n autres ».
  const focus = focusOrder(open, now);
  const shown = new Set(focus.shown.map((task) => task.id));
  const [moreFold, setMoreFold] = useStoredChoice(`master-board.project-home.more:${projectId}`, 'hidden', ['hidden', 'shown']);
  const showMore = moreFold === 'shown';
  const crew = agentGroups(tasks);
  const [openAgents, toggleAgent] = useStoredSet(`master-board.project-home.agents:${projectId}`);
  const [peek, setPeek] = useState<string | null>(null);
  const peeked = peek ? tasks.find((task) => task.id === peek) ?? null : null;
  async function tick(task: ProjectHomeTask, row: BoardRequest) {
    if (observer || busy) return;
    const state = task.state === 'done' ? 'todo' : 'done';
    setBusy(true);
    setPending((old) => new Map(old).set(task.id, state));
    try {
      const saved = await api.workBoardTodo({ action: 'update', requestId: requestId(), id: row.id, expectedRevision: row.revision, state });
      onChanged();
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
                state: row.state,
                ...(row.taskStatus ? { taskStatus: row.taskStatus } : {}),
              })
              .then(onChanged, onFailure);
          },
        },
      });
    } catch {
      setPending((old) => {
        const next = new Map(old);
        next.delete(task.id);
        return next;
      });
      onFailure();
    } finally {
      setBusy(false);
    }
  }
  const stateWord = (task: ProjectHomeTask, row: BoardRequest | null) =>
    row?.taskStatus ?? (task.state === 'done' ? w.done : task.state === 'in-progress' ? w.active : w.todo);
  function dueText(task: ProjectHomeTask): { text: string; late: boolean } {
    if (task.state === 'done') return { text: task.doneAt ? f.axisDay.format(new Date(task.doneAt)) : '', late: false };
    // #337: a backlog to-do keeps its date, quietly: it is never late.
    if (task.backlog) return { text: task.due ? weekday.format(dayDate(parisDayOf(task.due))).replace(',', '') : '', late: false };
    const due = homeDue(task.due, now);
    const time = task.due && task.due.length > 10 ? ` ${f.clockTime(task.due)}` : '';
    switch (due.kind) {
      case 'none': return { text: '', late: false };
      case 'late': return { text: `${keep(f.axisDay.format(dayDate(due.day)))} · ${keep(h.daysLate(Math.max(1, due.days)))}`, late: true };
      case 'today': return { text: `${h.today}${time}`, late: false };
      case 'tomorrow': return { text: `${h.tomorrow}${time}`, late: false };
      case 'day': return { text: `${weekday.format(dayDate(due.day)).replace(',', '')}${time}`, late: false };
    }
  }
  function row(task: ProjectHomeTask) {
    const target = tickTarget(task, rows);
    const due = dueText(task);
    const item = task.kind === 'todo' ? menuTarget(target) : null;
    return (
      <TodoMenuHost key={`${task.kind}:${task.id}`} item={item && { ...item, state: task.state }} deletable={observer ? null : deletableTask(task.id, task.title, target?.revision ?? task.revision)} now={now} onChanged={onChanged} onFailure={onFailure}
        onDone={() => target && void tick(task, target)} onEdit={() => setEditing(task.id)}>
        {(menu) => (
      <div className={`ph-task${task.state === 'done' ? ' is-done' : ''}`} data-task-id={task.id} data-task-kind={task.kind} {...menu.rowProps}>
        <button
          type="button"
          role="checkbox"
          className="ph-check"
          aria-checked={task.state === 'done'}
          aria-label={`${w.done}: ${task.title}`}
          disabled={observer || busy || !target}
          onClick={() => target && void tick(task, target)}
        >
          {task.state === 'done' && (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 6 9 17l-5-5" />
            </svg>
          )}
        </button>
        <div className="ph-task__text">
          <span className="ph-task__line">
          {editing === task.id && target ? (
            <input className="ph-task__edit" aria-label={w.taskTitle} defaultValue={task.title} autoFocus maxLength={600}
              onBlur={(event) => void rename(target, event.target.value.trim())}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') { event.currentTarget.value = task.title; event.currentTarget.blur(); }
              }} />
          ) : task.kind === 'todo' ? <TaskTitle task={taskParts(task)} onOpen={() => setPeek(task.id)} /> : <span className="ph-task__title">{task.title}</span>}
          {/* #337 */}
          <TodoLabel label={task.label} />
          </span>
          {task.kind === 'task' && <span className="ph-task__meta">{h.workTask(stateWord(task, target))}</span>}
          <PostponedLine row={task} className="ph-task__meta todo-postponed" />
        </div>
        <span className={`ph-task__due${due.late ? ' is-late' : ''}`}>{due.text}</span>
        {!observer && <span className="todo-row-acts">{menu.deleteButton}{menu.button ?? <span className="todo-more-slot" aria-hidden="true" />}</span>}
      </div>
        )}
      </TodoMenuHost>
    );
  }
  /** #365: an agent's task: its state ring, its title (the peek), its proof once done. He never ticks it. */
  function agentRow(task: ProjectHomeTask) {
    const parts = taskParts(task);
    return (
      <TodoMenuHost key={task.id} item={null} deletable={observer ? null : deletableTask(task.id, task.title, task.revision)} now={now} onChanged={onChanged} onFailure={onFailure}>
        {(menu) => (
          <div className={`ph-task ph-task--agent${task.state === 'done' ? ' is-done' : ''}`} data-task-id={task.id} data-task-kind="todo" data-owner={task.owner?.id} {...menu.rowProps}>
            <span className={`task-ring task-ring--${task.state}`} aria-hidden="true" />
            <div className="ph-task__text">
              <span className="ph-task__line"><TaskTitle task={parts} onOpen={() => setPeek(task.id)} /><TodoLabel label={task.label} /></span>
              {task.state === 'done' && (task.result || parts.proof.length > 0) && (
                <span className="ph-task__meta" data-proof="">{task.result}{parts.proof.length > 0 && <TaskLinks values={parts.proof} />}</span>
              )}
            </div>
            <span className={`ph-task__due${task.state === 'in-progress' ? ' is-active' : ''}`}>{T.states[task.state]}</span>
            {!observer && <span className="todo-row-acts">{menu.deleteButton}<span className="todo-more-slot" aria-hidden="true" /></span>}
          </div>
        )}
      </TodoMenuHost>
    );
  }
  const names: Record<HomeGroup, string> = { late: h.late, today: h.today, upcoming: h.upcoming, anytime: h.anytime, backlog: h.backlog, done: h.done };
  const agentOpen = crew.reduce((sum, group) => sum + group.todo + group.active, 0);
  return (
    <section className="ph-sec" aria-label={t.workItem.todos} data-tasks="">
      <h2>
        {t.workItem.todos}
        <span>{home.tasks.length}</span>
      </h2>
      {!home.tasks.length && <div className="ph-empty">{h.emptyTasks}</div>}
      {home.tasks.length > 0 && <div className="ph-owner" data-owner="owner">
      <h3 className="ph-owner__h">{T.yours}<span>{open.length}</span></h3>
      {!open.length && <div className="ph-task__meta ph-owner__none">{T.noTasks}</div>}
      {(['late', 'today', 'upcoming', 'anytime'] as const)
        .map((key) => ({ key, rows: groups[key].filter((task) => shown.has(task.id)) }))
        .filter((group) => group.rows.length)
        .map(({ key, rows: list }) => (
          <div key={key} className="ph-group" data-group={key}>
            <h4>
              {names[key]}
              <span>{list.length}</span>
            </h4>
            {list.map(row)}
          </div>
        ))}
      {focus.more.length > 0 && (
        <>
          <button className="ph-fold ph-foldmore" type="button" aria-expanded={showMore} data-fold="more" onClick={() => setMoreFold(showMore ? 'hidden' : 'shown')}>
            <ChevronRight size={15} aria-hidden="true" style={{ transform: showMore ? 'rotate(90deg)' : undefined }} />
            {T.more(focus.more.length)}
          </button>
          {showMore && <div className="ph-group ph-group--more" data-group="more">{focus.more.map(row)}</div>}
        </>
      )}
      {groups.backlog.length > 0 && (
        <>
          <button className="ph-fold" type="button" aria-expanded={showBacklog} data-fold="backlog" onClick={() => setBacklogFold(showBacklog ? 'hidden' : 'shown')}>
            <ChevronRight size={15} aria-hidden="true" style={{ transform: showBacklog ? 'rotate(90deg)' : undefined }} />
            {h.backlog}
            <span>{groups.backlog.length}</span>
          </button>
          {showBacklog && (
            <div className="ph-group ph-group--backlog" data-group="backlog">
              {groups.backlog.map(row)}
            </div>
          )}
        </>
      )}
      {groups.done.length > 0 && (
        <>
          <button className="ph-fold" type="button" aria-expanded={showDone} onClick={() => setDoneFold(showDone ? 'hidden' : 'shown')}>
            <ChevronRight size={15} aria-hidden="true" style={{ transform: showDone ? 'rotate(90deg)' : undefined }} />
            {h.done}
            <span>{groups.done.length}</span>
          </button>
          {showDone && (
            <div className="ph-group ph-group--done" data-group="done">
              {groups.done.map(row)}
            </div>
          )}
        </>
      )}
      {closed.length > 0 && (
        <>
          <button className="ph-fold" type="button" aria-expanded={showClosed} onClick={() => setClosedFold(showClosed ? 'hidden' : 'shown')}>
            <ChevronRight size={15} aria-hidden="true" style={{ transform: showClosed ? 'rotate(90deg)' : undefined }} />
            {t.workPage.todoMenu.closed}
            <span>{closed.length}</span>
          </button>
          {showClosed && (
            <div className="ph-group ph-group--done" data-group="closed">
              {closed.map((item) => (
                <div key={item.id} className="ph-task is-obsolete is-closed" data-task-id={item.id} data-task-kind="todo">
                  <div className="ph-task__text">
                    <span className="ph-task__title">{item.title}</span>
                    <span className={`ph-task__reason${item.reason ? '' : ' is-empty'}`}>{item.reason ?? t.workPage.todoMenu.noReason}</span>
                    <span className="ph-task__meta">{item.droppedBy ? `${T.dropped(item.droppedBy)} · ${keep(f.axisDay.format(new Date(item.at)))}` : t.workPage.todoMenu.closedOn(keep(f.axisDay.format(new Date(item.at))))}</span>
                  </div>
                  {!observer && !item.droppedBy && (
                    <button className="ph-btn ph-btn--quiet ph-restore" type="button" disabled={busy} aria-label={t.workPage.todoMenu.restoreTitle(item.title)}
                      onClick={() => void reopen(item)}>
                      {h.restore}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {obsolete.length > 0 && (
        <>
          <button className="ph-fold" type="button" aria-expanded={showObsolete} onClick={() => setObsoleteFold(showObsolete ? 'hidden' : 'shown')}>
            <ChevronRight size={15} aria-hidden="true" style={{ transform: showObsolete ? 'rotate(90deg)' : undefined }} />
            {h.obsolete}
            <span>{obsolete.length}</span>
          </button>
          {showObsolete && (
            <div className="ph-group ph-group--done" data-group="obsolete">
              {obsolete.map((item) => (
                <div key={item.id} className="ph-task is-obsolete" data-task-id={item.id} data-task-kind="todo">
                  <div className="ph-task__text">
                    <span className="ph-task__title">{item.title}</span>
                    <span className="ph-task__reason">{item.reason}</span>
                    <span className="ph-task__meta">{h.obsoleteBy(item.name, keep(f.axisDay.format(new Date(item.at))))}</span>
                  </div>
                  {!observer && (
                    <button className="ph-btn ph-btn--quiet ph-restore" type="button" disabled={busy} aria-label={h.restoreTitle(item.title)}
                      onClick={() => void restore(item)}>
                      {h.restore}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      </div>}
      {crew.length > 0 && (
        <div className="ph-owner ph-owner--agents" data-owner="agents">
          <h3 className="ph-owner__h">{T.agents}<span>{agentOpen}</span></h3>
          {crew.map((group) => {
            const expanded = openAgents.has(group.owner.id);
            return (
              <div key={group.owner.id} className="ph-agent" data-agent={group.owner.id}>
                <button type="button" className="ph-agent__line" aria-expanded={expanded} onClick={() => toggleAgent(group.owner.id)}>
                  <ChevronRight size={15} aria-hidden="true" />
                  <span className="ph-agent__name">{group.owner.name}</span>
                  <span className="ph-agent__counts">{T.counts(group.todo, group.active, group.done)}</span>
                  {!observer && <span className="todo-more-slot" aria-hidden="true" />}
                </button>
                {expanded && <div className="ph-group" data-group="agent">{group.tasks.map(agentRow)}</div>}
              </div>
            );
          })}
        </div>
      )}
      {peeked && <TaskPeek task={taskParts(peeked)} project={projectName(home.project.title, true)} onClose={() => setPeek(null)} />}
    </section>
  );
}

/** The existing smart capture: a date in the text becomes the due date, shown before it is added. */
function Capture({ now, projectId, captureAgents, onCreated }: { now: string; projectId: string; captureAgents: string[]; onCreated: () => void }) {
  const { t, f } = useI18n(),
    h = t.workPage.projectHome;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const parsed = parseWorkCapture(text, now, captureAgents);
  async function add() {
    if (busy || !parsed.title || parsed.invalid) return;
    setBusy(true);
    setFailed(false);
    try {
      await api.workBoardTodo({
        action: 'create',
        requestId: requestId(),
        title: parsed.title,
        due: parsed.due,
        projectId,
        ...(parsed.owner ? { assignee: parsed.owner as 'coach' | 'tutor' } : {}),
      });
      setText('');
      onCreated();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form
        className="ph-create__form"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <label className="ph-capture__field">
          <span>{h.captureLabel}</span>
          <input
            autoFocus
            aria-label={h.captureLabel}
            value={text}
            maxLength={600}
            disabled={busy}
            title={t.workPage.captureHelp}
            onChange={(event) => setText(event.target.value)}
            placeholder={h.captureSample.replace(/[“”«»]/g, '').trim()}
          />
        </label>
        <div className="ph-create__preview" aria-live="polite">
          {parsed.due && <span>{workDueWords(parsed.due, now, t, f)}</span>}
          {parsed.owner && <span> · {parsed.owner}</span>}
        </div>
        {parsed.invalid && <p role="alert">{t.workPage.dateError}</p>}
        {failed && <p role="alert">{t.workPage.writeFailed}</p>}
        <button className="ph-btn ph-btn--primary" type="submit" disabled={busy || !parsed.title || !!parsed.invalid}>{h.addTask}</button>
      </form>
    </>
  );
}

function updatedWord(at: string, now: string, t: ReturnType<typeof useI18n>['t'], f: ReturnType<typeof useI18n>['f']) {
  const distance = daysBetween(parisDayOf(at), parisDayOf(now));
  return t.workPage.projectHome.updated(distance === 0 ? t.workPage.today.toLowerCase() : f.shortDay(parisDayOf(at)));
}

function RowMenu({ title, onRemove }: { title: string; onRemove: () => void }) {
  const h = useI18n().t.workPage.projectHome;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="ph-more"
        aria-label={h.rowActions(title)}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setAnchor(anchorOf(event.currentTarget));
        }}
      >
        <MoreHorizontal size={16} />
      </button>
      {anchor && (
        <ActionMenu anchor={anchor} label={h.rowActions(title)} entries={[{ kind: 'item', key: 'remove', label: h.remove, onSelect: onRemove }]} onClose={(returnFocus) => { setAnchor(null); if (returnFocus) button.current?.focus(); }} />
      )}
    </>
  );
}

interface Part {
  home: ProjectHome;
  observer: boolean;
  projectId: string;
  onChanged: () => void;
  onFailure: () => void;
}

function useUnlink({ projectId, onChanged, onFailure }: Pick<Part, 'projectId' | 'onChanged' | 'onFailure'>) {
  return (linkId: string) => void api.unlinkWorkProject(projectId, linkId).then(onChanged, onFailure);
}

function appendObserverParam(url: string, observer: boolean): string {
  if (!observer || url.includes('observer=1')) return url;
  const hashIdx = url.indexOf('#');
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
  return `${base}${base.includes('?') ? '&' : '?'}observer=1${hash}`;
}

/** Route any linked project page (`<id>`, `page:<id>`, or `artifact:<id>`) to its real reader URL. */
function projectPageHref(pageId: string, catalogueByKey: Map<string, CatalogueEntry>, observer: boolean): string {
  const entry = catalogueByKey.get(pageId) ?? catalogueByKey.get(`page:${pageId}`);
  if (entry) return appendObserverParam(catalogueOpenUrl(entry), observer);
  if (pageId.startsWith('artifact:')) {
    return appendObserverParam(`/bibliotheque/${encodeURIComponent(pageId.slice('artifact:'.length))}?read=1`, observer);
  }
  const bare = pageId.startsWith('page:') ? pageId.slice('page:'.length) : pageId;
  return appendObserverParam(paths.artifacts(bare), observer);
}

interface ProjectLibrarySection {
  path: string;
  entries: CatalogueEntry[];
}

interface ProjectLibrarySubproject {
  id: string;
  slug: string;
  title: string;
  entries: CatalogueEntry[];
}

interface ProjectLibraryModel {
  sections: ProjectLibrarySection[];
  unsectioned: CatalogueEntry[];
  subprojects: ProjectLibrarySubproject[];
  sectionPaths: string[];
  totalCount: number;
}

function collectDescendantIds(children: ProjectHome['children']): Set<string> {
  const ids = new Set<string>();
  const walk = (nodes: ProjectHome['children']) => {
    for (const node of nodes) {
      if (ids.has(node.id)) continue;
      ids.add(node.id);
      if (node.children?.length) walk(node.children);
    }
  };
  walk(children);
  return ids;
}

function buildProjectLibraryModel(
  projectId: string,
  children: ProjectHome['children'],
  entries: readonly CatalogueEntry[],
  folders: readonly LibraryFolderRecord[],
  observer: boolean,
): ProjectLibraryModel {
  const scope = `local:${projectId}`;
  const visible = entries.filter((entry) => inTree(entry) && (!observer || !entry.private));
  const descendantIds = collectDescendantIds(children);

  // Deduplicate: pages linked to both a parent and a child sub-project live under the child sub-project.
  const directEntries = visible
    .filter((entry) => {
      const ids = entry.localProjects?.map((p) => p.id) ?? [];
      if (!ids.includes(projectId)) return false;
      return !ids.some((id) => descendantIds.has(id));
    })
    .sort(newestFirst);

  const sectionMap = new Map<string, CatalogueEntry[]>();
  for (const folder of folders) {
    if (folder.project === scope && folder.path) {
      if (!sectionMap.has(folder.path)) sectionMap.set(folder.path, []);
    }
  }
  const unsectioned: CatalogueEntry[] = [];
  for (const entry of directEntries) {
    const path = entry.folderPath?.trim();
    if (path) {
      const list = sectionMap.get(path) ?? [];
      list.push(entry);
      sectionMap.set(path, list);
    } else {
      unsectioned.push(entry);
    }
  }
  const sections: ProjectLibrarySection[] = [...sectionMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, list]) => ({ path, entries: list.sort(newestFirst) }));

  const subprojects: ProjectLibrarySubproject[] = children
    .filter((child) => !observer || !child.private)
    .map((child) => {
      const subtree = new Set<string>([child.id, ...collectDescendantIds(child.children ?? [])]);
      const childEntries = visible
        .filter((entry) => entry.localProjects?.some((p) => subtree.has(p.id)))
        .sort(newestFirst);
      return {
        id: child.id,
        slug: child.slug,
        title: projectName(child.title, !child.private),
        entries: childEntries,
      };
    });

  const seenKeys = new Set<string>(directEntries.map((e) => e.key));
  for (const sub of subprojects) for (const e of sub.entries) seenKeys.add(e.key);

  return {
    sections,
    unsectioned,
    subprojects,
    sectionPaths: sections.map((s) => s.path),
    totalCount: seenKeys.size,
  };
}

function Pages({
  home,
  now,
  observer,
  projectId,
  catalogueByKey,
  libraryCount,
  onOpenLibraryTab,
  onChanged,
  onFailure,
}: Part & {
  now: string;
  catalogueByKey: Map<string, CatalogueEntry>;
  libraryCount: number;
  onOpenLibraryTab: () => void;
}) {
  const { t, f } = useI18n(),
    h = t.workPage.projectHome;
  const fr = t.locale.startsWith('fr');
  const unlink = useUnlink({ projectId, onChanged, onFailure });
  const librarySpaceHref = appendObserverParam(`/bibliotheque?space=${encodeURIComponent(`local:${projectId}`)}`, observer);

  const grouped = useMemo(() => {
    const bySection = new Map<string, typeof home.pages>();
    let hasNamedSection = false;
    for (const page of home.pages) {
      const entry = catalogueByKey.get(page.id) ?? catalogueByKey.get(`page:${page.id}`);
      const sec = entry?.folderPath?.trim() || '';
      if (sec) hasNamedSection = true;
      const list = bySection.get(sec) ?? [];
      list.push(page);
      bySection.set(sec, list);
    }
    if (!hasNamedSection) return [{ label: null as string | null, pages: home.pages }];
    const named = [...bySection.entries()]
      .filter(([k]) => k !== '')
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, pages]) => ({ label, pages }));
    const root = bySection.get('') ?? [];
    if (root.length) named.push({ label: fr ? 'Général' : 'General', pages: root });
    return named;
  }, [home.pages, catalogueByKey, fr]);

  return (
    <section className="ph-sec ph-sec--pages" aria-label={t.workItem.linkedPages}>
      <div className="ph-sec__headrow">
        <h2>
          {t.workItem.linkedPages}
          <span>{home.pages.length}</span>
        </h2>
        <div className="ph-sec__links">
          <button type="button" className="ph-sec__link" onClick={onOpenLibraryTab}>
            {fr ? `Bibliothèque (${libraryCount})` : `Library (${libraryCount})`}
          </button>
          <a
            className="ph-sec__link"
            href={librarySpaceHref}
            onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              navigate(librarySpaceHref);
            }}
          >
            {fr ? 'Ouvrir' : 'Open in Library'}
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        </div>
      </div>
      {!home.pages.length && <div className="ph-none">{h.noPages}</div>}
      {grouped.map((group, idx) => (
        <div key={group.label ?? `root-${idx}`} className={group.label ? 'ph-pagegroup' : undefined}>
          {group.label && (
            <div className="ph-pagegroup__h">
              <Folder size={13} aria-hidden="true" />
              <span>{group.label}</span>
              <span className="ph-num">{group.pages.length}</span>
            </div>
          )}
          {group.pages.map((page) => {
            const href = projectPageHref(page.id, catalogueByKey, observer);
            return (
              <div
                key={page.linkId}
                className="ph-item"
                data-page-id={page.id}
              >
                <FileText size={18} aria-hidden="true" />
                <a className="ph-item__title" href={href} onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault(); navigate(href);
                }}>{page.title}</a>
                <span className="ph-item__sub">
                  {page.updatedAt === null ? h.gone : `${updatedWord(page.updatedAt, now, t, f)}${page.read ? ` · ${h.read}` : ''}`}
                </span>
                <span className="ph-item__end">
                  {page.read === false && <span className="ph-unread" role="img" aria-label={h.unread} />}
                  {!observer && (
                    <span className="ph-item__hover">
                      <RowMenu title={page.title} onRemove={() => unlink(page.linkId)} />
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}

/** "Link a page": a search over Library pages & native docs by title. A page already in the project says "Linked". */
function LinkPage({ home, projectId, onClose, onChanged }: { home: ProjectHome; projectId: string; onClose: () => void; onChanged: () => void }) {
  const { t, f } = useI18n(),
    h = t.workPage.projectHome;
  const catalogue = useCatalogue();
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const now = new Date(useNow()).toISOString();
  const pages = useMemo(
    () =>
      libraryEntries(catalogue.data?.entries ?? [])
        .filter((entry) => entry.store === 'page' || entry.store === 'artifact')
        .map((entry) => ({
          id: entry.store === 'artifact' ? entry.key : entry.id,
          title: entry.title,
          at: entry.at,
        })),
    [catalogue.data],
  );
  const linked = useMemo(() => {
    const set = new Set<string>();
    for (const page of home.pages) {
      set.add(page.id);
      if (page.id.startsWith('page:')) set.add(page.id.slice('page:'.length));
    }
    return set;
  }, [home.pages]);
  const results = linkCandidates(pages, query, linked);
  useEffect(() => setCursor(0), [query]);
  function link(id: string) {
    if (linked.has(id) || busy) return;
    setBusy(true);
    setFailed(false);
    void api.linkWorkProject(projectId, { kind: 'page', ref: id, requestId: requestId() }).then(() => {
      onChanged();
      onClose();
    }, () => { setBusy(false); setFailed(true); });
  }
  return (
    <div className="ph-pop" aria-busy={busy}>
      <label className="ph-pop__search">
        <Search size={17} aria-hidden="true" />
        <input
          autoFocus
          aria-label={h.searchPages}
          placeholder={h.searchPages}
          value={query}
          role="combobox"
          aria-expanded="true"
          aria-controls="ph-link-results"
          aria-activedescendant={results[cursor] ? `ph-link-${results[cursor].id}` : undefined}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setCursor((at) => Math.max(0, Math.min(results.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (results[cursor]) link(results[cursor].id);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }
          }}
        />
      </label>
      <div className="ph-pop__label">{h.libraryPages}</div>
      <div id="ph-link-results" role="listbox" aria-label={h.libraryPages}>
        {catalogue.failure ? <p role="alert">{h.failed} <button className="ph-btn" onClick={catalogue.reload}>{t.workPage.retry}</button></p>
          : !catalogue.data && <div className="ph-pop__label">{t.common.loading}</div>}
        {catalogue.data && !results.length && <div className="ph-pop__label">{h.noMatch}</div>}
        {results.map((page, at) => (
          <div
            key={page.id}
            id={`ph-link-${page.id}`}
            role="option"
            aria-selected={at === cursor}
            aria-disabled={page.linked}
            className={`ph-pop__row${at === cursor ? ' is-on' : ''}`}
            onPointerEnter={() => setCursor(at)}
            onClick={() => link(page.id)}
          >
            <FileText size={18} aria-hidden="true" />
            <span>{page.parts.map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}</span>
            <small>{page.linked ? `${updatedWord(page.at, now, t, f)} · ${h.linked}` : updatedWord(page.at, now, t, f)}</small>
            <em>{page.linked ? h.linked : at === cursor ? h.linkKey : ''}</em>
          </div>
        ))}
      </div>
      {failed && <p role="alert">{t.workPage.writeFailed}</p>}
      <div className="ph-pop__foot">
        <span>{h.keyMove}</span>
        <span>{h.keyLink}</span>
        <span>{h.keyClose}</span>
      </div>
    </div>
  );
}

/** #286: Reveal in Finder for one linked path. A receipt or a failure in words, where he looks. */
function useReveal(projectId: string) {
  const F = useI18n().t.planPage.filePreview;
  const { notify } = useUi();
  return (file: ProjectHomeFile) => void api.revealProjectFile(projectId, file.linkId).then(
    () => notify({ tone: 'success', title: `${F.revealed} · ${fileParts(file.path).name}` }),
    () => notify({ tone: 'danger', title: F.revealFailed }),
  );
}

/** #286: a click on a file opens its preview beside the page; Reveal in Finder sits in the row and in the preview. */
function Files({ home, observer, projectId, onChanged, onFailure, open, onOpen }: Part & { open: string | null; onOpen: (file: ProjectHomeFile) => void }) {
  const { t } = useI18n(),
    h = t.workPage.projectHome,
    F = t.planPage.filePreview;
  const { notify } = useUi();
  const unlink = useUnlink({ projectId, onChanged, onFailure });
  const reveal = useReveal(projectId);
  return (
    <section className="ph-sec" aria-label={h.files}>
      <h2>
        {h.files}
        <span>{home.files.length}</span>
      </h2>
      {!home.files.length && <div className="ph-none">{h.noFiles}</div>}
      {home.files.map((file) => {
        const parts = fileParts(file.path);
        const photo = !!file.upload && imageName(file.path);
        const name = file.upload ? file.title || parts.name : parts.name;
        return (
          <div key={file.linkId} className={`ph-item${photo ? ' ph-item--photo' : ''}${observer ? '' : ' ph-item--open'}${open === file.linkId ? ' is-open' : ''}`}
            data-file-path={file.path} data-link-id={file.linkId} title={file.path}
            onClick={observer ? undefined : (event) => { if (!(event.target as HTMLElement).closest('button,a,[role=menu]')) onOpen(file); }}>
            {photo ? <img className="pl-thumb" src={file.upload} alt="" loading="lazy" /> : <File size={18} aria-hidden="true" />}
            {observer ? (file.upload ? <a className="ph-item__title" href={file.upload} target="_blank" rel="noreferrer">{name}</a> : <span className="ph-item__title">{name}</span>)
              : <button type="button" className="ph-item__title ph-file__open" aria-label={F.preview(name)} aria-expanded={open === file.linkId} onClick={() => onOpen(file)}>{name}</button>}
            <span className="ph-item__sub mono">{parts.folder}</span>
            <span className="ph-item__end">
              <span className="ph-item__hover">
                {!observer && file.exists && <button type="button" className="ph-rowbtn" data-reveal="" onClick={() => reveal(file)}>{F.reveal}</button>}
                <button
                  type="button"
                  className="ph-rowbtn"
                  onClick={() => {
                    void navigator.clipboard?.writeText(file.path).then(
                      () => notify({ tone: 'success', title: h.pathCopied }),
                      () => {},
                    );
                  }}
                >
                  {h.copyPath}
                </button>
                {!observer && <RowMenu title={parts.name} onRemove={() => unlink(file.linkId)} />}
              </span>
              {!file.exists && <span className="ph-tag">{h.notFound}</span>}
            </span>
          </div>
        );
      })}
    </section>
  );
}

/** #286: the file's preview beside the page (full screen on a phone): Markdown rendered, PDF, picture, code, a folder's first entries. */
function FilePeek({ file, projectId, observer, onClose }: { file: ProjectHomeFile; projectId: string; observer: boolean; onClose: () => void }) {
  const F = useI18n().t.planPage.filePreview;
  const panel = useRef<HTMLElement>(null);
  const reveal = useReveal(projectId);
  const shown = useResource(`project-file:${projectId}:${file.linkId}`, (_, signal) => api.projectFilePreview(projectId, file.linkId, signal));
  const name = file.upload ? file.title || fileParts(file.path).name : fileParts(file.path).name;
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [file.linkId]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], [role="menu"]')) { event.preventDefault(); onClose(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const missing = shown.error instanceof ApiFailure && shown.error.code === 'PROJECT_FILE_MISSING';
  return (
    <>
      <div className="doc-scrim" aria-hidden="true" onClick={onClose} />
      <aside ref={panel} tabIndex={-1} className="doc-peek ph-peek" role="dialog" aria-modal="false" aria-label={F.preview(name)} data-preview-link={file.linkId} data-preview-kind={shown.data?.kind ?? ''}>
        <div className="doc-bar">
          <button type="button" className="doc-icon" aria-label={F.close} title={F.close} onClick={onClose}><X size={17} /></button>
          <span className="doc-bar__crumb ph-peek__name">{name}</span>
          <span className="doc-bar__end">
            {!observer && file.exists && <button type="button" className="doc-tb ph-peek__reveal" data-reveal="" aria-label={F.reveal} title={F.reveal} onClick={() => reveal(file)}>
              <FolderOpen size={16} aria-hidden="true" /><span>{F.reveal}</span>
            </button>}
          </span>
        </div>
        <div className="ph-peek__body">
          <p className="ph-peek__path mono">{file.path}</p>
          {shown.data ? <PreviewBody preview={shown.data} />
            : shown.error ? <p className="ph-peek__note" role="alert">{missing ? F.missing : F.failed}</p>
            : <p className="ph-peek__note" role="status">{F.loading}</p>}
        </div>
      </aside>
    </>
  );
}

/** One file as the Board draws it. Text never becomes HTML: Markdown renders as React elements, code in a monospace block. */
function PreviewBody({ preview }: { preview: ProjectFilePreview }) {
  const F = useI18n().t.planPage.filePreview;
  const [pdf, setPdf] = useState<string | null>(null);
  useEffect(() => {
    if (preview.kind !== 'pdf' || !preview.data) return;
    const bytes = Uint8Array.from(atob(preview.data), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    setPdf(url);
    return () => URL.revokeObjectURL(url);
  }, [preview]);
  switch (preview.kind) {
    case 'markdown': return <div className="ph-peek__md"><Markdown text={preview.text ?? ''} className="md--reading" /></div>;
    case 'text': return <pre className="ph-peek__code">{preview.text}</pre>;
    case 'image': return <img className="ph-peek__img" src={`data:${preview.mediaType};base64,${preview.data}`} alt={preview.name} />;
    case 'pdf': return pdf ? <iframe className="ph-peek__pdf" src={pdf} title={preview.name} /> : <p className="ph-peek__note" role="status">{F.loading}</p>;
    case 'folder': return (
      <div className="ph-peek__folder">
        <p className="ph-peek__note">{preview.total ? F.folder(preview.entries?.length ?? 0, preview.total) : F.empty}</p>
        <ul>{preview.entries?.map((entry) => <li key={entry.name}>{entry.folder ? <Folder size={16} aria-hidden="true" /> : <File size={16} aria-hidden="true" />}<span>{entry.name}</span></li>)}</ul>
      </div>
    );
    case 'too-large': return <p className="ph-peek__note">{F.tooLarge(`${(preview.bytes / 1024 / 1024).toFixed(1)} MB`)}</p>;
    default: return <p className="ph-peek__note">{F.other}</p>;
  }
}

type ProjectTab = 'home' | 'work' | 'library' | 'notes' | 'audit';
const ALL_TABS: readonly ProjectTab[] = ['home', 'work', 'library', 'notes', 'audit'];

/**
 * #381: Accueil · Work · Library · Notes (#286: one fixed height, so switching never moves the header). #450: · Audit, last, only
 * while the project has an audit: the audit keeps its own tab and never shows under Accueil.
 */
function ProjectTabs({ tab, home, audit, open, libraryCount, onTab }: { tab: ProjectTab | null; home: ProjectAudit | null; audit: ProjectAudit | null; open: number; libraryCount: number; onTab: (tab: ProjectTab) => void }) {
  const { t } = useI18n();
  const T = t.planPage.tabs;
  const fr = t.locale.startsWith('fr');
  const TABS = ALL_TABS.filter(key => key !== 'audit' || audit);
  const tabLabel = (key: ProjectTab) => (key === 'library' ? (fr ? 'Bibliothèque' : 'Library') : T[key]);
  const keys = (event: ReactKeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const at = TABS.indexOf(tab ?? 'home');
    const next = TABS[(at + (event.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    onTab(next);
    // #312: the Audit bar and the Work header hold different tab bars: focus the new one once it is drawn.
    requestAnimationFrame(() => document.getElementById(`ph-tab-${next}`)?.focus({ preventScroll: true }));
  };
  return (
    <div className="ph-tabs" role="tablist" aria-label={T.label} onKeyDown={keys}>
      {TABS.map((key) => (
        <button key={key} type="button" role="tab" id={`ph-tab-${key}`} aria-controls={`ph-panel-${key}`} aria-selected={tab === key} tabIndex={tab === key || (tab === null && key === 'home') ? 0 : -1}
          className={`ph-tab${tab === key ? ' is-on' : ''}`} data-tab={key} onClick={() => onTab(key)}>
          {tabLabel(key)}
          {key === 'home' && home?.exists && home.read === false && <i className="ph-tab__dot" role="img" aria-label={T.updated} />}
          {key === 'audit' && audit?.exists && audit.read === false && <i className="ph-tab__dot" role="img" aria-label={T.auditUpdated} />}
          {key === 'work' && <span className="ph-tab__n">{open}</span>}
          {key === 'library' && <span className="ph-tab__n">{libraryCount}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * #312: in the Audit bar, "updated <date> by <agent> · What changed ▸" (a popover with the latest version's note) and
 * Open full page. Esc, a click away or the button again closes the popover.
 */
function AuditMeta({ audit }: { audit: ProjectAudit }) {
  const { t, f } = useI18n(), A = t.planPage.audit;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); button.current?.focus({ preventScroll: true }); } };
    // A click inside the audit page (another document) is a click away too.
    const blur = () => setTimeout(() => { if (document.activeElement instanceof HTMLIFrameElement) setOpen(false); });
    document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', key, true); window.addEventListener('blur', blur);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key, true); window.removeEventListener('blur', blur); };
  }, [open]);
  const by = A.by(audit.updatedAt ? f.axisDay.format(new Date(audit.updatedAt)) : '', audit.by);
  return (
    <div ref={box} className="ph-audit__head">
      <span className="ph-audit__meta" data-audit-meta="">{by}</span>
      {audit.changed && <>
        <span className="ph-audit__sep" aria-hidden="true">·</span>
        <button ref={button} type="button" className="ph-audit__changes" aria-expanded={open} aria-controls="ph-audit-changed" data-audit-changes=""
          onClick={() => setOpen(!open)}>{A.changed}<ChevronRight size={14} aria-hidden="true" /></button>
        {open && <div className="ph-changed" id="ph-audit-changed" role="dialog" aria-label={A.changed}>
          <p className="ph-audit__changed" data-audit-changed=""><b>{A.changed}</b> · {audit.changed}</p>
          {/* On a narrow bar "updated … by …" folds away: it stays here. */}
          <p className="ph-changed__by">{by}</p>
        </div>}
      </>}
      <a className="ph-audit__open" href={paths.artifacts(audit.pageId)} title={A.open} aria-label={A.open} onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); navigate(paths.artifacts(audit.pageId));
      }}><ExternalLink size={16} aria-hidden="true" /></a>
    </div>
  );
}

/**
 * #381: Accueil. With a Home page (the page `board_project home` sets), the page alone, at full width.
 * #450: without one, the plan, in the order he reads a project. #458: the project brief above carries its goal and NOW,
 * so Accueil shows the goal of the week, the dated timeline with today, and the sub-projects. Never the audit (its own tab) and never the Markdown body (under Notes).
 */
function HomeTab({
  home,
  view,
  planError,
  planRef,
  subProjects,
  projectId,
  library,
  observer,
  onOpenLibraryTab,
  onOpen,
  onSaved,
  onReload,
  onPlanReload,
}: {
  home: ProjectAudit | null;
  view: PlanView | null;
  planError: boolean;
  planRef: string;
  subProjects: ProjectHome['children'];
  projectId: string;
  library: ProjectLibraryModel;
  observer: boolean;
  onOpenLibraryTab: () => void;
  onOpen: () => void;
  onSaved: (view: PlanView) => void;
  onReload: () => void;
  onPlanReload: () => void;
}) {
  const { t } = useI18n(), A = t.planPage.audit;
  // #458 round 3: a parent with a Home page shows the page, then its sub-projects and clickable Library subsections under it.
  if (home?.exists) return <div className="ph-audit"><AuditPage pageId={home.pageId} title={home.title} onRead={onReload} />
    {(subProjects.length > 0 || library.totalCount > 0) && <div className="pl-page ph-home__subs">
      <SubProjects items={subProjects} onOpen={onOpen} />
      <ProjectLibraryPreview projectId={projectId} library={library} observer={observer} onOpenLibraryTab={onOpenLibraryTab} onOpen={onOpen} />
    </div>}</div>;
  const props = view && { view, planRef, onSaved, onReload: onPlanReload };
  return (
    <div className="ph-audit ph-home" data-home="plan">
      {props ? <div className="pl-page" data-plan-owner={props.view.owner}>
        {/* #458: the band above is Accueil's header (But, Maintenant with Start, Vue d'ensemble): the plan keeps only what it
            does not carry, the goal of the week and the timeline, then the whole view of a parent: its sub-projects & Library. */}
        <GoalSection {...props} compact={!!props.view.plan.projectGoal} />
        <PlanSection {...props} />
        <SubProjects items={subProjects} onOpen={onOpen} />
        <ProjectLibraryPreview projectId={projectId} library={library} observer={observer} onOpenLibraryTab={onOpenLibraryTab} onOpen={onOpen} />
      </div> : <p className="pl-none" role={planError ? 'alert' : 'status'}>{planError ? t.workPage.projectHome.failed : t.common.loading}
        {planError && <> <button className="btn btn--ghost" onClick={onPlanReload}>{t.workPage.retry}</button></>}</p>}
      <p className="ph-home__none" role="status" data-home-none="">{home ? A.gone : A.none}</p>
    </div>
  );
}

/** Compact clickable Library preview grouped by Subsections, shown on the Home tab. */
function ProjectLibraryPreview({
  projectId,
  library,
  observer,
  onOpenLibraryTab,
  onOpen,
}: {
  projectId: string;
  library: ProjectLibraryModel;
  observer: boolean;
  onOpenLibraryTab: () => void;
  onOpen: () => void;
}) {
  const { t, f } = useI18n();
  const fr = t.locale.startsWith('fr');
  if (library.totalCount === 0 && library.sections.length === 0) return null;
  const spaceHref = appendObserverParam(`/bibliotheque?space=${encodeURIComponent(`local:${projectId}`)}`, observer);
  const blocks: { key: string; label: string; entries: CatalogueEntry[]; href?: string }[] = [
    ...library.sections.filter((s) => s.entries.length > 0).map((s) => ({ key: `sec:${s.path}`, label: s.path, entries: s.entries })),
    ...(library.unsectioned.length > 0 ? [{ key: 'sec:general', label: fr ? 'Pages' : 'Pages', entries: library.unsectioned }] : []),
    ...library.subprojects
      .filter((sub) => sub.entries.length > 0)
      .map((sub) => ({
        key: `sub:${sub.id}`,
        label: sub.title,
        entries: sub.entries,
        href: `/projects/${encodeURIComponent(sub.slug || sub.id)}${observer ? '?observer=1' : ''}`,
      })),
  ];
  return (
    <section className="ph-lib-prev" data-project-library-preview="" aria-label={fr ? 'Bibliothèque du projet' : 'Project library'}>
      <div className="ph-lib-prev__head">
        <div className="ph-lib-prev__title">
          <BookOpen size={15} aria-hidden="true" />
          <h3>{fr ? 'Bibliothèque' : 'Library'}</h3>
          <span className="ph-num">{library.totalCount}</span>
        </div>
        <div className="ph-lib-prev__acts">
          <button type="button" className="ph-sec__link" onClick={onOpenLibraryTab}>
            {fr ? 'Tout voir' : 'View all'}
          </button>
          <a
            className="ph-sec__link"
            href={spaceHref}
            onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              navigate(spaceHref);
            }}
          >
            {fr ? 'Ouvrir dans Bibliothèque' : 'Open in Library'}
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        </div>
      </div>
      <div className="ph-lib-prev__grid">
        {blocks.map((block) => (
          <div key={block.key} className="ph-lib-prev__group">
            <div className="ph-lib-prev__ghead">
              {block.href ? (
                <a
                  href={block.href}
                  className="ph-lib-prev__glink"
                  onClick={(event) => {
                    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    onOpen();
                    navigate(block.href!);
                  }}
                >
                  <FolderOpen size={13} aria-hidden="true" />
                  <span>{block.label}</span>
                </a>
              ) : (
                <span className="ph-lib-prev__gname">
                  <Folder size={13} aria-hidden="true" />
                  <span>{block.label}</span>
                </span>
              )}
              <span className="ph-num">{block.entries.length}</span>
            </div>
            <ul className="ph-lib-prev__list">
              {block.entries.slice(0, 4).map((entry) => {
                const href = appendObserverParam(catalogueOpenUrl(entry), observer);
                return (
                  <li key={entry.key}>
                    <a
                      href={href}
                      className="ph-lib-prev__item"
                      onClick={(event) => {
                        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        onOpen();
                        navigate(href);
                      }}
                    >
                      <span className="ph-lib-prev__icon" aria-hidden="true">{entry.icon || <FileText size={13} />}</span>
                      <span className="ph-lib-prev__name">{entry.title}</span>
                      <span className="ph-lib-prev__date ph-num">{f.shortDay(parisDayOf(entry.at))}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
            {block.entries.length > 4 && (
              <button type="button" className="ph-lib-prev__more" onClick={onOpenLibraryTab}>
                {fr ? `+ ${block.entries.length - 4} autres` : `+ ${block.entries.length - 4} more`}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** First-class Library tab inside a Project Hub: real Subsections (folderPath), Child Projects, Pages, inline + New page & + New section. */
function ProjectLibraryTab({
  projectId,
  projectTitle,
  library,
  loading,
  observer,
  onLinkExisting,
  onChanged,
  onOpen,
}: {
  projectId: string;
  projectTitle: string;
  library: ProjectLibraryModel;
  loading: boolean;
  observer: boolean;
  onLinkExisting: () => void;
  onChanged: () => void;
  onOpen: () => void;
}) {
  const { t, f } = useI18n();
  const fr = t.locale.startsWith('fr');
  const { notify } = useUi();
  const [query, setQuery] = useState('');
  const [composer, setComposer] = useState<'page' | 'section' | null>(null);
  const [pageTitle, setPageTitle] = useState('');
  const [pageSection, setPageSection] = useState('');
  const [sectionName, setSectionName] = useState('');
  const [busy, setBusy] = useState(false);

  const spaceKey = `local:${projectId}`;
  const spaceHref = appendObserverParam(`/bibliotheque?space=${encodeURIComponent(spaceKey)}`, observer);
  const needle = query.trim().toLowerCase();

  const matchEntry = (entry: CatalogueEntry) => {
    if (!needle) return true;
    const title = entry.title.toLowerCase();
    const folder = (entry.folderPath || '').toLowerCase();
    const summary = (entry.summary || '').toLowerCase();
    return title.includes(needle) || folder.includes(needle) || summary.includes(needle);
  };

  const filteredSections = useMemo(
    () =>
      library.sections
        .map((sec) => ({
          ...sec,
          entries: sec.entries.filter(matchEntry),
          nameMatches: !needle || sec.path.toLowerCase().includes(needle),
        }))
        .filter((sec) => !needle || sec.entries.length > 0 || sec.nameMatches),
    [library.sections, needle],
  );
  const filteredUnsectioned = useMemo(() => library.unsectioned.filter(matchEntry), [library.unsectioned, needle]);
  const filteredSubprojects = useMemo(
    () =>
      library.subprojects
        .map((sub) => ({ ...sub, entries: sub.entries.filter(matchEntry) }))
        .filter((sub) => !needle || sub.entries.length > 0 || sub.title.toLowerCase().includes(needle)),
    [library.subprojects, needle],
  );

  function openNewPageIn(sectionPath = '') {
    if (observer) return;
    setPageSection(sectionPath);
    setPageTitle('');
    setComposer('page');
  }

  async function createPage(event: React.FormEvent) {
    event.preventDefault();
    const title = pageTitle.trim();
    if (!title || busy || observer) return;
    setBusy(true);
    try {
      const created = await api.createLibraryPage({
        title,
        localProject: projectId,
        folderPath: pageSection.trim() || null,
        lang: fr ? 'fr' : 'en',
      });
      setPageTitle('');
      setComposer(null);
      onChanged();
      notify({ tone: 'success', title: fr ? `Page créée · ${created.title}` : `Page created · ${created.title}` });
      onOpen();
      navigate(created.url);
    } catch {
      notify({ tone: 'danger', title: t.workPage.writeFailed });
    } finally {
      setBusy(false);
    }
  }

  async function createSection(event: React.FormEvent) {
    event.preventDefault();
    const path = sectionName.trim();
    if (!path || busy || observer) return;
    setBusy(true);
    try {
      await api.mutateLibraryFolder({ action: 'create', project: spaceKey, path });
      setSectionName('');
      setComposer(null);
      onChanged();
      notify({ tone: 'success', title: fr ? `Section créée · ${path}` : `Section created · ${path}` });
    } catch {
      notify({ tone: 'danger', title: t.workPage.writeFailed });
    } finally {
      setBusy(false);
    }
  }

  const renderEntryRow = (entry: CatalogueEntry, showFolderBadge = false) => {
    const href = appendObserverParam(catalogueOpenUrl(entry), observer);
    const title = entry.title;
    return (
      <a
        key={entry.key}
        href={href}
        className="ph-lib__row"
        data-library-entry={entry.key}
        onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpen();
          navigate(href);
        }}
      >
        <span className="ph-lib__row-icon" aria-hidden="true">
          {entry.icon ? <span className="ph-lib__emoji">{entry.icon}</span> : <FileText size={15} />}
        </span>
        <span className="ph-lib__row-title">{title}</span>
        {entry.private && <Lock size={12} className="ph-lib__row-lock" aria-label={fr ? 'Privé' : 'Private'} />}
        {showFolderBadge && entry.folderPath && <span className="ph-lib__row-tag">{entry.folderPath}</span>}
        {!entry.read && <span className="ph-unread" role="img" aria-label={t.workPage.projectHome.unread} />}
        <span className="ph-lib__row-date ph-num">{f.shortDay(parisDayOf(entry.at))}</span>
      </a>
    );
  };

  const sectionCount = library.sections.length;
  const subCount = library.subprojects.length;
  const isEmpty = library.totalCount === 0 && sectionCount === 0 && subCount === 0;

  return (
    <section className="ph-lib" data-project-library={projectId} aria-label={fr ? `Bibliothèque · ${projectTitle}` : `Library · ${projectTitle}`}>
      <div className="ph-lib__head">
        <div className="ph-lib__summary">
          <span className="ph-num">{library.totalCount}</span>{' '}
          {fr ? (library.totalCount === 1 ? 'page' : 'pages') : (library.totalCount === 1 ? 'page' : 'pages')}
          {sectionCount > 0 && (
            <>
              <span className="ph-lib__dot" aria-hidden="true">·</span>
              <span className="ph-num">{sectionCount}</span>{' '}
              {fr ? (sectionCount === 1 ? 'section' : 'sections') : (sectionCount === 1 ? 'section' : 'sections')}
            </>
          )}
          {subCount > 0 && (
            <>
              <span className="ph-lib__dot" aria-hidden="true">·</span>
              <span className="ph-num">{subCount}</span>{' '}
              {fr ? (subCount === 1 ? 'sous-projet' : 'sous-projets') : (subCount === 1 ? 'sub-project' : 'sub-projects')}
            </>
          )}
        </div>
        <div className="ph-lib__acts">
          {!observer && (
            <>
              <button
                type="button"
                className="ph-btn ph-btn--primary ph-lib__btn"
                data-library-new-page=""
                onClick={() => openNewPageIn('')}
              >
                <Plus size={14} aria-hidden="true" />
                {fr ? 'Nouvelle page' : 'New page'}
              </button>
              <button
                type="button"
                className="ph-btn ph-lib__btn"
                data-library-new-section=""
                onClick={() => { setSectionName(''); setComposer(composer === 'section' ? null : 'section'); }}
              >
                <FolderPlus size={14} aria-hidden="true" />
                {fr ? 'Nouvelle section' : 'New section'}
              </button>
              <button
                type="button"
                className="ph-btn ph-btn--quiet ph-lib__btn"
                onClick={onLinkExisting}
              >
                <Link2 size={14} aria-hidden="true" />
                {t.workPage.projectHome.linkPage}
              </button>
            </>
          )}
          <a
            className="ph-btn ph-btn--quiet ph-lib__btn"
            data-open-in-library=""
            href={spaceHref}
            onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              navigate(spaceHref);
            }}
          >
            {fr ? 'Ouvrir dans Bibliothèque' : 'Open in Library'}
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </div>

      {!observer && composer === 'page' && (
        <form className="ph-lib__composer" onSubmit={(e) => void createPage(e)} data-library-composer="page">
          <input
            autoFocus
            type="text"
            className="ph-lib__input"
            value={pageTitle}
            maxLength={180}
            disabled={busy}
            placeholder={fr ? 'Titre de la nouvelle page…' : 'New page title…'}
            aria-label={fr ? 'Titre de la nouvelle page' : 'New page title'}
            onChange={(e) => setPageTitle(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setComposer(null); }}
          />
          {library.sectionPaths.length > 0 && (
            <select
              className="ph-lib__select"
              value={pageSection}
              disabled={busy}
              aria-label={fr ? 'Section' : 'Section'}
              onChange={(e) => setPageSection(e.target.value)}
            >
              <option value="">{fr ? 'Racine du projet' : 'Project root'}</option>
              {library.sectionPaths.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          )}
          <button type="submit" className="ph-btn ph-btn--primary ph-lib__btn" disabled={busy || !pageTitle.trim()}>
            {fr ? 'Créer' : 'Create'}
          </button>
          <button type="button" className="ph-btn ph-btn--quiet ph-lib__btn" disabled={busy} onClick={() => setComposer(null)}>
            {fr ? 'Annuler' : 'Cancel'}
          </button>
        </form>
      )}

      {!observer && composer === 'section' && (
        <form className="ph-lib__composer" onSubmit={(e) => void createSection(e)} data-library-composer="section">
          <input
            autoFocus
            type="text"
            className="ph-lib__input"
            value={sectionName}
            maxLength={160}
            disabled={busy}
            placeholder={fr ? 'Nom de la section (ex. Specs & Architecture)…' : 'Section name (e.g. Specs & Architecture)…'}
            aria-label={fr ? 'Nom de la section' : 'Section name'}
            onChange={(e) => setSectionName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setComposer(null); }}
          />
          <button type="submit" className="ph-btn ph-btn--primary ph-lib__btn" disabled={busy || !sectionName.trim()}>
            {fr ? 'Créer' : 'Create'}
          </button>
          <button type="button" className="ph-btn ph-btn--quiet ph-lib__btn" disabled={busy} onClick={() => setComposer(null)}>
            {fr ? 'Annuler' : 'Cancel'}
          </button>
        </form>
      )}

      {library.totalCount > 8 && (
        <label className="ph-lib__search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder={fr ? 'Filtrer les pages et sections…' : 'Filter pages and sections…'}
            aria-label={fr ? 'Filtrer les pages et sections' : 'Filter pages and sections'}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="ph-lib__clear" aria-label={fr ? 'Effacer' : 'Clear'} onClick={() => setQuery('')}>
              <X size={13} />
            </button>
          )}
        </label>
      )}

      {loading ? (
        <p className="ph-none" role="status">{t.common.loading}</p>
      ) : isEmpty ? (
        <div className="ph-empty">
          {fr ? 'Aucune page dans la bibliothèque de ce projet.' : 'No pages in this project library yet.'}
        </div>
      ) : (
        <div className="ph-lib__groups">
          {filteredSections.map((sec) => (
            <div key={sec.path} className="ph-lib__sec" data-library-section={sec.path}>
              <div className="ph-lib__sechead">
                <Folder size={14} aria-hidden="true" />
                <h3>{sec.path}</h3>
                <span className="ph-num">{sec.entries.length}</span>
                {!observer && (
                  <button
                    type="button"
                    className="ph-lib__secadd"
                    title={fr ? `Nouvelle page dans ${sec.path}` : `New page in ${sec.path}`}
                    aria-label={fr ? `Nouvelle page dans ${sec.path}` : `New page in ${sec.path}`}
                    onClick={() => openNewPageIn(sec.path)}
                  >
                    <Plus size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
              {sec.entries.length > 0 ? (
                <div className="ph-lib__rows">{sec.entries.map((entry) => renderEntryRow(entry))}</div>
              ) : (
                <div className="ph-lib__emptysec">
                  <span>{fr ? 'Section vide' : 'Empty section'}</span>
                  {!observer && (
                    <button type="button" className="ph-sec__link" onClick={() => openNewPageIn(sec.path)}>
                      {fr ? '+ Ajouter une page' : '+ Add page'}
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}

          {filteredUnsectioned.length > 0 && (
            <div className="ph-lib__sec" data-library-section="root">
              <div className="ph-lib__sechead">
                <BookOpen size={14} aria-hidden="true" />
                <h3>{filteredSections.length > 0 ? (fr ? 'Autres pages' : 'General') : (fr ? 'Pages' : 'Pages')}</h3>
                <span className="ph-num">{filteredUnsectioned.length}</span>
              </div>
              <div className="ph-lib__rows">{filteredUnsectioned.map((entry) => renderEntryRow(entry))}</div>
            </div>
          )}

          {filteredSubprojects.map((sub) => {
            const subHref = `/projects/${encodeURIComponent(sub.slug || sub.id)}${observer ? '?observer=1' : ''}`;
            return (
              <div key={sub.id} className="ph-lib__sec ph-lib__sec--sub" data-library-subproject={sub.id}>
                <div className="ph-lib__sechead">
                  <FolderOpen size={14} aria-hidden="true" />
                  <h3>
                    <a
                      href={subHref}
                      className="ph-lib__sublink"
                      onClick={(event) => {
                        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        onOpen();
                        navigate(subHref);
                      }}
                    >
                      {sub.title}
                    </a>
                  </h3>
                  <span className="ph-num">{sub.entries.length}</span>
                  <a
                    href={subHref}
                    className="ph-sec__link ph-lib__subopen"
                    onClick={(event) => {
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      onOpen();
                      navigate(subHref);
                    }}
                  >
                    {fr ? 'Sous-projet' : 'Sub-project'}
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </a>
                </div>
                {sub.entries.length > 0 ? (
                  <div className="ph-lib__rows">{sub.entries.map((entry) => renderEntryRow(entry, true))}</div>
                ) : (
                  <div className="ph-lib__emptysec">
                    <span>{fr ? 'Aucune page pour l’instant' : 'No pages yet'}</span>
                  </div>
                )}
              </div>
            );
          })}

          {needle && filteredSections.length === 0 && filteredUnsectioned.length === 0 && filteredSubprojects.length === 0 && (
            <div className="ph-none">{t.workPage.projectHome.noMatch}</div>
          )}
        </div>
      )}
    </section>
  );
}

/** #450: Audit. The project's opening audit, as Accueil shows a Home page: the page alone, at full width. */
function AuditTab({ audit, onReload }: { audit: ProjectAudit | null; onReload: () => void }) {
  const A = useI18n().t.planPage.audit;
  if (!audit) return null;
  if (!audit.exists) return <div className="ph-audit"><p className="ph-home__none" role="status">{A.auditGone}</p></div>;
  return <div className="ph-audit" data-audit-tab=""><AuditPage pageId={audit.pageId} title={audit.title} onRead={onReload} /></div>;
}

/** #381: Notes. The project's Markdown body, kept whole, edited in place with the rich editor (#358). */
/**
 * Chantier 3: the project's work mode as one compact segmented control (— / A / B / C), each segment with its hint.
 * Observer mode shows the chosen mode as a read-only badge.
 */
function WorkModePicker({ mode, observer, onPick }: { mode: WorkMode | null; observer: boolean; onPick: (mode: WorkMode | null) => void }) {
  const m = useI18n().t.workPage.projectHome.workMode;
  if (observer) return mode ? <WorkModeBadge mode={mode} /> : <span className="doc-quiet" title={m.noneHint}>{m.none}</span>;
  const options: { value: WorkMode | null; label: string; title: string }[] = [
    { value: null, label: m.none, title: m.noneHint },
    ...WORK_MODES.map((value) => ({ value, label: m.short[value], title: `${m.full[value]} · ${m.hint[value]}` })),
  ];
  return (
    <span className="ph-mode" role="radiogroup" aria-label={m.group} data-work-mode={mode ?? ''}>
      {options.map((option) => {
        const on = option.value === mode;
        return (
          <button key={option.value ?? 'none'} type="button" role="radio" aria-checked={on} className={`ph-mode__seg${on ? ' is-on' : ''}`}
            title={option.title} aria-label={option.title} data-mode={option.value ?? 'none'} onClick={() => { if (!on) onPick(option.value); }}>
            {option.label}
          </button>
        );
      })}
      {mode && <span className="ph-mode__hint">{m.hint[mode]}</span>}
    </span>
  );
}
function WorkModeBadge({ mode }: { mode: WorkMode }) {
  const m = useI18n().t.workPage.projectHome.workMode;
  return <span className="ph-mode-badge" data-work-mode={mode} title={`${m.full[mode]} · ${m.hint[mode]}`}>{m.full[mode]}</span>;
}

function NotesTab({ body, revision, observer, onSave, onReload }: { body: string; revision: number; observer: boolean; onSave: (text: string, revision: number) => Promise<BodySave>; onReload: () => void }) {
  const A = useI18n().t.planPage.audit;
  return (
    <section className="pl-sec pl-sec--body ph-notes" aria-label={A.notes} data-notes="">
      <DocBody body={body} revision={revision} editable={!observer} max={PROJECT_BODY_MAX} onSave={onSave} onReload={onReload} />
    </section>
  );
}

/**
 * #312: the audit page as the page itself, at scale 1, sandboxed on the content origin like every Board page, across
 * the full main width. The frame is as tall as the page and the Work view scrolls it under the slim bar: one scroll.
 * The page learns what is visible (PageFrame `doc`), so its sticky table of contents stays under the bar.
 */
function AuditPage({ pageId, title, onRead }: { pageId: string; title: string; onRead: () => void }) {
  const { t } = useI18n(), A = t.planPage.audit;
  const page = useResource(`page:${pageId}`, (_, signal) => api.page(pageId, signal));
  const latest = page.data?.versions[0];
  // He read the latest version here: the page leaves his unread list and the Audit tab loses its dot.
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (!page.data || page.data.read || isObserver()) return;
    const key = `${page.data.id}:${page.data.latest.version}`;
    if (marked.current === key) return;
    marked.current = key;
    void api.markPageRead(page.data.id, page.data.latest.version).then(onRead, () => { marked.current = null; });
  }, [page.data, onRead]);
  const box = useRef<HTMLDivElement>(null);
  // The visible area starts under the slim bar (or at the view's top edge before the bar sticks).
  const doc = useMemo(() => {
    const parts = () => {
      const bar = box.current?.closest('.ph')?.querySelector<HTMLElement>('.ph-bar') ?? null;
      let scroll = box.current?.parentElement ?? null;
      while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
      return { bar, top: scroll ? scroll.getBoundingClientRect().top + scroll.clientTop : 0 };
    };
    return {
      viewTop: () => { const { bar, top } = parts(); return Math.max(top, bar ? bar.getBoundingClientRect().bottom : top); },
      // #398: a section link lands under the bar where the bar will be once the scroll is over: stuck at the view's top.
      // The bar's bottom now is lower (about 150 px) while the pane is at its top, so the section stopped that far down.
      aimTop: () => {
        const { bar, top } = parts();
        if (!bar) return top;
        return top + (Number.parseFloat(getComputedStyle(bar).top) || 0) + bar.getBoundingClientRect().height;
      },
    };
  }, []);
  if (!page.data) return <p className="ph-audit__state" role={page.error ? 'alert' : 'status'}>{page.error ? A.failed : A.loading}</p>;
  if (!latest?.contentUrl) return <p className="ph-audit__state" role="alert">{A.failed}</p>;
  return (
    <div ref={box} className="ph-audit__page" data-fill="content">
      <SinceReadFrame key={page.data.id} page={page.data} latest={latest} src={latest.contentUrl} title={t.pages.frame(title)} doc={doc} />
    </div>
  );
}

/**
 * #450: the page he read before marks each section added or changed since his last read « Nouveau depuis ta lecture du
 * <date> », and one line above it says how many, with « Reprendre ici » (the reader's own words, components/ReadSince).
 */
function SinceReadFrame({ page, latest, src, title, doc }: { page: PageDetail; latest: PageDetail['versions'][number]; src: string; title: string; doc: { viewTop: () => number; aimTop?: () => number } }) {
  const { t } = useI18n();
  const mark = useReadMark(page);
  const words = useNewSinceWords(mark);
  const fresh = sinceRead(page, latest.version, mark);
  const [resume, setResume] = useState<{ id: string; serial: number } | null>(null);
  const stepState = fresh.length ? { steps: fresh, inbox: false, show: t.attention.page.show, answered: t.attention.page.answered, earlier: t.attention.page.earlier, fresh: words.fresh } : undefined;
  return <>
    <ResumeLine steps={fresh} mark={mark} onResume={id => setResume(old => ({ id, serial: (old?.serial ?? 0) + 1 }))} />
    <PageFrame key={latest.version} src={src} title={title} minHeight="480px" doc={doc} views={{ pageId: page.id, version: latest }} stepState={stepState} resume={resume} />
    <CaughtUp pageId={page.id} version={latest.version} active={fresh.length > 0} />
  </>;
}

function AddFile({ projectId, onCreated }: { projectId: string; onCreated: () => void }) {
  const { t } = useI18n(), h = t.workPage.projectHome;
  const [path, setPath] = useState('');
  const [error, setError] = useState<'relative' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  async function add() {
    const value = path.trim();
    if (!value || busy) return;
    if (!value.startsWith('/')) { setError('relative'); return; }
    setBusy(true);
    setError(null);
    try {
      await api.linkWorkProject(projectId, { kind: 'file', ref: value, requestId: requestId() });
      onCreated();
    } catch (failure) {
      setError(failure instanceof ApiFailure && failure.code === 'PROJECT_LINK_PATH_RELATIVE' ? 'relative' : 'failed');
    } finally { setBusy(false); }
  }
  return <form className="ph-create__form" onSubmit={(event) => { event.preventDefault(); void add(); }}>
    <label>{h.addFile}
      <input autoFocus value={path} placeholder={h.filePlaceholder} spellCheck={false} disabled={busy}
        onChange={(event) => { setPath(event.target.value); setError(null); }} />
    </label>
    {error && <p role="alert">{error === 'relative' ? h.pathRelative : t.workPage.writeFailed}</p>}
    <button className="ph-btn ph-btn--primary" type="submit" disabled={busy || !path.trim()}>{h.save}</button>
  </form>;
}

function Links({ home, observer, projectId, onChanged, onFailure }: Part) {
  const h = useI18n().t.workPage.projectHome;
  const unlink = useUnlink({ projectId, onChanged, onFailure });
  return (
    <section className="ph-sec" aria-label={h.links}>
      <h2>
        {h.links}
        <span>{home.urls.length}</span>
      </h2>
      {home.urls.map((link) => (
        <div key={link.linkId} className="ph-item">
          <Link2 size={18} aria-hidden="true" />
          <a className="ph-item__title" href={link.url} target="_blank" rel="noreferrer">{link.title || new URL(link.url).hostname}</a>
          <span className="ph-item__sub">{new URL(link.url).hostname}</span>
          <span className="ph-item__end">
            {!observer && (
              <span className="ph-item__hover">
                <RowMenu title={link.title || link.url} onRemove={() => unlink(link.linkId)} />
              </span>
            )}
          </span>
        </div>
      ))}
    </section>
  );
}

/** One row per agent session: an agent on two tasks of the project shows once, in its most urgent state. */
function dedupeAgents(agents: WorkAgent[]): WorkAgent[] {
  const seen = new Set<string>();
  return agents.filter((agent) => (seen.has(agent.sessionId) ? false : (seen.add(agent.sessionId), true)));
}

const imageName = (path: string) => /\.(png|jpe?g|gif|webp)$/i.test(path);

/** #275: the six sections, in the approved order (layout A). Resources follow in the page itself. */
function ProjectSections({ subProjects, onOpen, ...props }: { view: PlanView; subProjects: ProjectHome['children']; onOpen: () => void; planRef: string; onSaved: (view: PlanView) => void; onReload: () => void }) {
  return (
    <div className="pl-page" data-plan-owner={props.view.owner}>
      <ProjectGoalSection {...props} />
      <GoalSection {...props} compact={!!props.view.plan.projectGoal} />
      <NowSection {...props} />
      <SubProjects items={subProjects} onOpen={onOpen} />
      <WaitingSection view={props.view} />
      <SinceSection view={props.view} />
      <PlanSection {...props} />
    </div>
  );
}

/** His notes from the add bar. Agents read them with `board_project get`. */
function PlanNotes({ view, projectId, observer, onChanged }: { view: PlanView; projectId: string; observer: boolean; onChanged: () => void }) {
  const { t, f } = useI18n(), P = t.planPage;
  const { notify } = useUi();
  return (
    <section className="ph-sec" aria-label={P.notes} data-resource="notes">
      <h2>{P.notes}<span>{view.notes.length}</span></h2>
      {!view.notes.length && <div className="ph-none">{P.noNotes}</div>}
      {view.notes.map((note) => (
        <div key={note.id} className="ph-item" data-note-id={note.id}>
          <StickyNote size={18} aria-hidden="true" />
          <div className="ph-item__title pl-note"><Markdown text={note.text} className="md--reading pl-note__md" /></div>
          <span className="ph-item__sub">{note.addedBy === 'owner' ? P.you : note.addedBy} · {f.axisDay.format(new Date(note.addedAt))}</span>
          {!observer && <span className="ph-item__end"><span className="ph-item__hover">
            <button type="button" className="ph-more" aria-label={`${P.remove}: ${note.text.slice(0, 40)}`}
              onClick={() => void api.removePlanNote(projectId, note.id).then(onChanged, () => notify({ tone: 'danger', title: P.writeFailed }))}><X size={15} /></button>
          </span></span>}
        </div>
      ))}
    </section>
  );
}

/** Courses: the record's own, then each course a train names. */
function ProjectCourses({ view }: { view: PlanView }) {
  const P = useI18n().t.planPage;
  const seen = new Set<string>();
  const rows = [
    ...view.plan.resources.filter((resource) => resource.kind === 'course').map((resource) => ({ key: resource.ref, title: resource.title, sub: resource.sub ?? null, target: courseHref({ ref: resource.ref }) })),
    ...view.plan.trains.filter((train) => train.kind === 'course').map((train) => ({ key: train.ref, title: train.label, sub: train.via, target: trainHref(train) })),
  ].filter((row) => (seen.has(row.key) ? false : (seen.add(row.key), true)));
  if (!rows.length) return null;
  return (
    <section className="ph-sec" aria-label={P.courses} data-resource="courses">
      <h2>{P.courses}<span>{rows.length}</span></h2>
      {rows.map((row) => (
        <div key={row.key} className="ph-item">
          <GraduationCap size={18} aria-hidden="true" />
          {row.target ? (row.target.external ? <a className="ph-item__title" href={row.target.href} target="_blank" rel="noreferrer">{row.title}</a>
            : <Link className="ph-item__title" to={row.target.href}>{row.title}</Link>) : <span className="ph-item__title">{row.title}</span>}
          {row.sub && <span className="ph-item__sub">{row.sub}</span>}
        </div>
      ))}
    </section>
  );
}

/** The element that scrolls the project page (the Work view's pane), or null. */
function scrollerOf(node: HTMLElement | null): HTMLElement | null {
  for (let at = node?.parentElement ?? null; at; at = at.parentElement) if (/(auto|scroll)/.test(getComputedStyle(at).overflowY)) return at;
  return null;
}
