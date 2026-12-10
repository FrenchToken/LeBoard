import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, ChevronDown, CircleSlash, ChevronRight, ChevronUp, Clock, Link as LinkIcon, Maximize2, MoreHorizontal, Play, Plus, RotateCcw, Send, X } from 'lucide-react';
import type { CloseReason, Ticket } from '../../shared/contracts';
import type { BoardRequest } from '../../shared/work-board';
import { isLate } from '../../shared/work-board';
import type { WorkAgent, WorkTicket } from '../../shared/work';
import { LOCAL_STATUSES } from '../../shared/work-projects';
import { WORK_ITEM_BODY_MAX, workItemId, type WorkItemPage } from '../../shared/work-items';
import { defaultAppearance } from '../../shared/agents-team';
import { api, ApiFailure } from '../api';
import { useI18n } from '../i18n';
import { useUi } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { isTypingTarget, useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { isObserver } from '../lib/uiTelemetry';
import { requestId } from '../lib/uuid';
import { useWork, workTicket, STATUS_ORDER } from '../lib/work';
import { shownState } from '../lib/workCardAgents';
import { agentChatTarget, agentGroups, assignmentEnded as ended, assignmentState } from '../lib/workItemAgents';
import { ReferenceRepository } from '../lib/references';
import { Timeline } from '../components/Timeline';
import { ticketStages } from '../lib/planPage';
import { UNREAD_PROJECT_STATUS, laneMove, ticketIsClosed, workEntries } from '../lib/workPage';
import { workColumn } from '../../shared/work-projects';
import { moveKey } from '../lib/tickets';
import { useMoves } from '../state/moves';
import { menuTarget, useTodoMenu } from '../components/TodoMenu';
import { workDueWords } from '../lib/workDue';
import { areaSources, entryArea, requestArea, workProjectOf } from '../lib/workAreas';
import { projectHomePath } from '../lib/projectHome';
import { privateName, projectName } from '../lib/privateName';
import { PrivateGuard } from '../lib/privacy';
import { useMainAgents } from '../lib/mainAgents';
import { navigate, paths } from '../router';
import { MoveMenu } from '../components/MoveMenu';
import { DateControl } from '../components/WorkBoard';
import { GithubMark } from '../components/WorkSquare';
import { AgentCharacter } from '../components/agents/AgentCharacter';
import { AgentLink } from '../components/AgentLink';
import { TicketThreadSection } from '../components/TicketThread';
import { ActionMenu, anchorOf, type Anchor } from '../components/ChatControls';
import { Dialog } from '../components/Dialog';
import { RunTicketSheet, TicketRunStrip, useTicketLauncher, type RunTicketDraft } from '../components/RunTicketSheet';
import { openTicketDispatchInChat } from '../lib/t3SideChannelActions';
import {
  AddFilePath, DocBody, DocProps, DocRow, DocSection, DocTitle, FileIcon, LinkPagePicker, PageIcon, UrlIcon, fileRowParts, useUpdatedWord, type BodySave,
} from '../components/DocPage';

/*
 * A Work item as a page (15/11, approved mock-up "peek"). The same document opens in a side peek over Work
 * (`?item=<key>`) and as a full page (`/work/item/<key>`). Title, body and links are the item's own; state, due and
 * agents come from the board's existing reads and write through their existing paths.
 */

/** The full-page address of an item. */
export const workItemPath = (key: string) => `/work/item/${encodeURIComponent(key)}`;

/** The Work address with `?item=` set or removed, keeping every other parameter. */
export function withItem(key: string | null): string {
  const url = new URL(window.location.href);
  if (key) url.searchParams.set('item', key); else url.searchParams.delete('item');
  return url.pathname + url.search;
}

/**
 * The side peek: a right panel on a desktop, the full screen on a phone. Previous and next follow `order` (the
 * current column order on the board, the row order in the list).
 */
export function WorkItemPeek({ itemKey, order, onClose }: { itemKey: string; order: string[]; onClose?: () => void }) {
  const w = useI18n().t.workItem;
  const { notify } = useUi();
  const panel = useRef<HTMLElement>(null);
  const at = order.indexOf(itemKey);
  const close = () => (onClose ? onClose() : navigate(withItem(null)));
  const go = (step: number) => { const next = order[at + step]; if (at >= 0 && next) navigate(withItem(next), { replace: true }); };
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || isTypingTarget(event.target) || document.querySelector('dialog[open], [role="menu"]')) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const [runNonce, setRunNonce] = useState(0);
  const crumb = useItemCrumb(itemKey);
  return (
    <>
      <div className="doc-scrim" aria-hidden="true" onClick={close} />
      <aside ref={panel} tabIndex={-1} className="doc-peek" role="dialog" aria-modal="false" aria-label={w.label} data-item-key={itemKey}>
        <div className="doc-bar">
          <button type="button" className="doc-icon" aria-label={w.close} title={w.close} onClick={close}><X size={17} /></button>
          <button type="button" className="doc-icon" aria-label={w.previous} title={w.previous} disabled={at <= 0} onClick={() => go(-1)}><ChevronUp size={17} /></button>
          <button type="button" className="doc-icon" aria-label={w.next} title={w.next} disabled={at < 0 || at >= order.length - 1} onClick={() => go(1)}><ChevronDown size={17} /></button>
          <span className="doc-bar__crumb">{crumb}</span>
          <span className="doc-bar__end">
            <ItemDispatchControl itemKey={itemKey} onDispatched={() => setRunNonce((n) => n + 1)} />
            <ItemCloseControl itemKey={itemKey} />
            <button type="button" className="doc-tb" aria-label={w.copyLink} title={w.copyLink}
              onClick={() => void navigator.clipboard?.writeText(new URL(workItemPath(itemKey), window.location.origin).href).then(() => notify({ tone: 'success', title: w.linkCopied }), () => {})}>
              <LinkIcon size={16} aria-hidden="true" /><span>{w.copyLink}</span>
            </button>
            <button type="button" className="doc-tb" aria-label={w.openFull} title={w.openFull}
              onClick={() => navigate(workItemPath(itemKey) + (isObserver() ? '?observer=1' : ''))}>
              <Maximize2 size={16} aria-hidden="true" /><span>{w.openFull}</span>
            </button>
          </span>
        </div>
        <WorkItemDoc key={itemKey} itemKey={itemKey} runNonce={runNonce} />
      </aside>
    </>
  );
}

/** `/work/item/<key>`: the same document on its own page. */
export function WorkItemFullPage({ itemKey }: { itemKey: string }) {
  const w = useI18n().t.workItem;
  const { notify } = useUi();
  const [runNonce, setRunNonce] = useState(0);
  const crumb = useItemCrumb(itemKey);
  const back = () => navigate(paths.tickets() + (isObserver() ? '?observer=1' : ''));
  return (
    <div className="view doc-page" data-item-key={itemKey}>
      <div className="doc-bar">
        <button type="button" className="doc-icon" aria-label={w.back} title={w.back} onClick={back}><X size={17} /></button>
        <span className="doc-bar__crumb">{w.crumbWork} › {crumb}</span>
        <span className="doc-bar__end">
          <ItemDispatchControl itemKey={itemKey} onDispatched={() => setRunNonce((n) => n + 1)} />
          <ItemCloseControl itemKey={itemKey} />
          <button type="button" className="doc-tb" aria-label={w.copyLink} title={w.copyLink}
            onClick={() => void navigator.clipboard?.writeText(window.location.href.replace(/[?&]observer=1/, '')).then(() => notify({ tone: 'success', title: w.linkCopied }), () => {})}>
            <LinkIcon size={16} aria-hidden="true" /><span>{w.copyLink}</span>
          </button>
        </span>
      </div>
      <WorkItemDoc itemKey={itemKey} runNonce={runNonce} />
    </div>
  );
}

/**
 * #364: close or finish the item from its bar, as GitHub's « Close issue » or Things' « Mark done ». A ticket's Close is
 * the board's own move into Done (the card menu and a drag to Done do the same; GitHub closes the issue after it), and
 * its toast has Undo. A GitHub ticket's arrow offers Close as not planned: the same move, with the reason the sync
 * writes to GitHub. A to-do's Done is the to-do row's tick; its arrow opens the to-do row menu (Postpone, Close with
 * an optional reason). A closed item shows Reopen. The label keeps one width, so nothing in the bar moves.
 */
function ItemDispatchControl({ itemKey, onDispatched }: { itemKey: string; onDispatched?: () => void }) {
  const { t, locale } = useI18n();
  const fr = locale === 'fr';
  const words = t.workItem.runner;
  const { id, entry, row, projects } = useItemContext(itemKey);
  const { snapshot: work } = useWork();
  const { afterMutation } = useWorkspace();
  const page = useResource(`work-item:${id}`, (_, signal) => api.workItemPage(id, signal));
  const { draft, setDraft, launch, busy } = useTicketLauncher(onDispatched);
  const [moreAnchor, setMoreAnchor] = useState<Anchor | null>(null);
  if (isObserver()) return null;

  const local = projects.data?.projects ?? [];
  const pid = entry ? workProjectOf(entry) : row?.projectId ?? null;
  const projTitle = local.find(p => p.id === pid)?.title ?? entry?.project?.title ?? null;
  const tw = workTicket(work, entry?.ticket.id ?? id);
  const title = page.data?.title ?? entry?.ticket.title ?? row?.title ?? id;
  const body = page.data?.body ?? entry?.ticket.body ?? row?.why ?? null;
  const number = entry?.ticket.number ?? (page.data?.source.kind === 'github' ? page.data.source.number : null);
  const url = entry?.ticket.url ?? (page.data?.source.kind === 'github' ? page.data.source.url : null);
  const repository = entry?.ticket.repository ?? (page.data?.source.kind === 'github' ? page.data.source.repository : null);

  const item: RunTicketDraft = {
    ticketId: id,
    title,
    body,
    projectName: projTitle,
    creatorName: page.data?.creator?.name ?? row?.createdBy?.name,
    runMode: page.data?.creator?.runMode ?? row?.runMode,
  };

  const buildDispatchPayload = () => {
    const selected = typeof window !== 'undefined' ? window.getSelection()?.toString().trim() ?? '' : '';
    return {
      ticketId: id,
      number,
      title,
      project: projTitle,
      status: entry?.status ?? entry?.ticket.status ?? row?.state ?? null,
      summary: body,
      body,
      url,
      path: workItemPath(itemKey),
      repository,
      pageCreator: page.data?.creator ?? null,
      createdBy: row?.createdBy ?? null,
      workTicket: tw,
      quotedText: selected.length >= 2 ? selected : undefined,
    };
  };

  const handleSendToAgent = () => {
    openTicketDispatchInChat(buildDispatchPayload());
  };

  const handleSendToNewAgent = () => {
    openTicketDispatchInChat(buildDispatchPayload(), { forceNewAgent: true });
  };

  const sendLabel = fr ? 'Envoyer à l’agent' : 'Send to agent';
  const moreLabel = fr ? 'Plus d’options d’envoi' : 'More run options';

  return (
    <>
      <button
        type="button"
        className="doc-run-btn"
        data-item-run
        data-ticket-send-agent
        disabled={busy}
        title={fr ? 'Ouvrir dans le chat agent avec le ticket cité' : 'Open in Agent Chat with this ticket quoted'}
        onClick={handleSendToAgent}
      >
        <Send size={13} aria-hidden="true" />
        <span>{sendLabel}</span>
      </button>
      <button
        type="button"
        className="doc-icon"
        data-item-run-more
        aria-label={moreLabel}
        title={moreLabel}
        aria-haspopup="menu"
        aria-expanded={!!moreAnchor}
        disabled={busy}
        onClick={event => setMoreAnchor(moreAnchor ? null : anchorOf(event.currentTarget))}
      >
        <MoreHorizontal size={15} aria-hidden="true" />
      </button>
      {moreAnchor ? (
        <ActionMenu
          anchor={moreAnchor}
          label={moreLabel}
          align="end"
          onClose={() => setMoreAnchor(null)}
          entries={[
            {
              kind: 'item',
              key: 'new-agent-chat',
              label: fr ? 'Nouvel agent dans le chat' : 'New agent in chat',
              icon: <Plus size={14} />,
              onSelect: handleSendToNewAgent,
            },
            {
              kind: 'item',
              key: 'quick-run',
              label: item.creatorName
                ? (item.runMode === 'subagent' ? words.viaAgent(item.creatorName) : words.withAgent(item.creatorName))
                : (fr ? 'Lancer directement' : 'Quick run now'),
              icon: <Play size={14} />,
              onSelect: () => void launch(item),
            },
            {
              kind: 'item',
              key: 'run-options',
              label: words.options,
              icon: <Clock size={14} />,
              onSelect: () => setDraft(item),
            },
          ]}
        />
      ) : null}
      <RunTicketSheet
        draft={draft}
        onClose={() => setDraft(null)}
        onDispatched={() => {
          page.reload();
          void afterMutation();
          onDispatched?.();
        }}
      />
    </>
  );
}

function ItemCloseControl({ itemKey }: { itemKey: string }) {
  const { t } = useI18n(), w = t.workItem;
  const { entry, row, requests } = useItemContext(itemKey);
  const { moves, move } = useMoves();
  const { afterMutation } = useWorkspace();
  const now = new Date(useNow()).toISOString();
  const todo = useTodoMenu(entry ? null : menuTarget(row), { now, onChanged: () => { requests.reload(); void afterMutation(); } });
  const [closeMenu, setCloseMenu] = useState<Anchor | null>(null);
  if (isObserver()) return null;
  const label = (shown: string, other: string) => (
    <span className="doc-close__label"><span>{shown}</span><span aria-hidden="true">{other}</span></span>
  );
  if (entry) {
    const done = workColumn(entry.status) === 'done' || ticketIsClosed(entry.ticket);
    const toDone = laneMove(entry, 'done');
    const target = done ? laneMove(entry, 'todo').target ?? laneMove(entry, 'backlog').target : toDone.target;
    const pending = moves.get(moveKey(entry.ticket))?.phase === 'pending';
    const why = !target ? t.workPage.dropRefusal[toDone.reason ?? 'missingStatus'] : undefined;
    const close = (closeReason?: CloseReason) => { if (target) void move(entry.ticket, target, closeReason ? { closeReason } : undefined); };
    const main = (
      <button type="button" className="doc-close" data-item-close={done ? 'reopen' : 'close'} disabled={!target || pending} title={why}
        aria-label={done ? w.reopenItem : w.closeTicket} onClick={() => close()}>
        {done ? <RotateCcw size={15} aria-hidden="true" /> : <CheckCircle2 size={15} aria-hidden="true" />}
        {label(done ? w.reopenItem : w.closeItem, done ? w.closeItem : w.reopenItem)}
      </button>
    );
    // A local task has no GitHub issue to close as not planned: Close alone.
    if (entry.ticket.source !== 'github') return main;
    // The arrow keeps its place when the ticket is closed (hidden), so Reopen sits where Close was.
    return (
      <span className="doc-split">
        {main}
        <button type="button" className="doc-close doc-close--more" aria-label={w.closeMore} title={w.closeMore} aria-haspopup="menu" aria-expanded={!!closeMenu}
          disabled={!target || pending} {...(done ? { 'aria-hidden': true, tabIndex: -1, style: { visibility: 'hidden' as const } } : {})}
          onClick={event => setCloseMenu(closeMenu ? null : anchorOf(event.currentTarget))}>
          <ChevronDown size={15} aria-hidden="true" />
        </button>
        {closeMenu && !done && <ActionMenu anchor={closeMenu} label={w.closeMore} align="end" onClose={() => setCloseMenu(null)}
          entries={[{ kind: 'item', key: 'not-planned', label: w.closeNotPlanned, icon: <CircleSlash size={14} />, onSelect: () => close('not_planned') }]} />}
      </span>
    );
  }
  const target = menuTarget(row);
  if (!row || !target) return null;
  const done = row.state === 'done';
  return (
    <span className="doc-split" data-item-close={done ? 'reopen' : 'done'}>
      <button type="button" className="doc-close" disabled={todo.busy} onClick={todo.tick}>
        {done ? <RotateCcw size={15} aria-hidden="true" /> : <CheckCircle2 size={15} aria-hidden="true" />}
        {label(done ? w.reopenItem : w.doneItem, done ? w.doneItem : w.reopenItem)}
      </button>
      <button type="button" className="doc-close doc-close--more" aria-label={w.moreDone} title={w.moreDone} aria-haspopup="menu" disabled={todo.busy}
        onClick={event => todo.open(anchorOf(event.currentTarget))}>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {todo.element}
    </span>
  );
}

/** What the board knows about this key: the entry (ticket and project) or the to-do row. */
function useItemContext(itemKey: string) {
  const { snapshot } = useWorkspace();
  const id = workItemId(itemKey);
  const requests = useResource('work-item-requests', (_, signal) => api.workBoard({}, signal));
  const projects = useResource('work-item-projects', (_, signal) => api.workProjects(signal));
  useVisibleInterval(requests.refresh, 30_000);
  const entries = useMemo(() => (snapshot ? workEntries(snapshot) : []), [snapshot]);
  const entry = entries.find(e => e.key === itemKey) ?? entries.find(e => e.ticket.id === id || e.ticket.aliases?.includes(id)) ?? null;
  const row = (requests.data?.rows ?? []).find(r => r.id === id && r.kind === 'todo') ?? null;
  return { id, entry, row, requests, projects, snapshot };
}

function useItemCrumb(itemKey: string): string {
  const { t } = useI18n(), w = t.workItem;
  const { entry, row, projects } = useItemContext(itemKey);
  const local = projects.data?.projects ?? [];
  const pid = entry ? workProjectOf(entry) : row?.projectId ?? null;
  const localTitle = local.find(p => p.id === pid)?.title;
  const project = localTitle ? projectName(localTitle, true) : entry?.project ? privateName(entry.project.title) : w.noProject;
  const state = entry ? entry.status : row ? w.todoStates[row.state] : '';
  return [project, state].filter(Boolean).join(' · ');
}

/** The document: title, properties, body, then To-dos, Files, Linked pages, Links and Agents on this item. */
export function WorkItemDoc({ itemKey, runNonce = 0 }: { itemKey: string; runNonce?: number }) {
  const { t, f } = useI18n(), w = t.workItem;
  const { notify } = useUi();
  const { afterMutation } = useWorkspace();
  const observer = isObserver();
  const clock = useNow(), now = new Date(clock).toISOString();
  const { id, entry, row, requests, projects } = useItemContext(itemKey);
  const page = useResource(`work-item:${id}`, (_, signal) => api.workItemPage(id, signal));
  const runsRes = useResource(observer ? null : `work-item-runs:${id}:${runNonce}`, (_, signal) => api.ticketRuns({ ticketId: id }, signal));
  useVisibleInterval(page.refresh, 30_000);
  useVisibleInterval(runsRes.refresh, 30_000);
  const { snapshot: work } = useWork();
  const crew = useMainAgents();
  const [adding, setAdding] = useState<'page' | 'file' | null>(null);
  const finished = useFinishedFold();
  const data = page.data;
  const ticket: Ticket | null = entry?.ticket ?? null;
  const tw = ticket ? workTicket(work, ticket.id) : null;
  const sources = useMemo(() => areaSources(projects.data?.areas), [projects.data]);
  const groups = useMemo(() => (tw ? agentGroups(tw) : { active: [], ended: [] }), [tw]);
  const changed = () => { page.reload(); requests.reload(); void afterMutation(); };
  if (!data) {
    return (
      <div className="doc">
        {page.error ? <p role="alert">{page.error.status === 404 ? w.missing : w.loadFailed} <button type="button" className="doc-btn" onClick={page.reload}>{w.retry}</button></p>
          : <p role="status" className="doc-quiet">{t.common.loading}</p>}
      </div>
    );
  }
  const writable = !observer && data.writable;
  async function rename(title: string): Promise<boolean> {
    try {
      await api.editWorkItem(data!.id, { title, expectedTitle: data!.title });
      changed();
      return true;
    } catch (error) {
      if (error instanceof ApiFailure && error.code === 'WORK_ITEM_STALE') { notify({ tone: 'danger', title: `${w.stale} ${w.reload}` }); page.reload(); return true; }
      notify({ tone: 'danger', title: error instanceof ApiFailure && error.code === 'WORK_ITEM_SYNC_FAILED' ? w.syncFailed : w.saveFailed });
      return false;
    }
  }
  async function saveBody(text: string, revision: string): Promise<BodySave> {
    try {
      await api.editWorkItem(data!.id, { body: text, expectedRevision: revision });
      changed();
      return { kind: 'saved' };
    } catch (error) {
      if (error instanceof ApiFailure && error.code === 'WORK_ITEM_STALE') {
        try {
          const fresh = await api.workItemPage(data!.id);
          return { kind: 'stale', theirs: fresh.body, revision: fresh.revision };
        } catch { return { kind: 'failed' }; }
      }
      return { kind: error instanceof ApiFailure && error.code === 'WORK_ITEM_SYNC_FAILED' ? 'sync-failed' : 'failed' };
    }
  }
  const link = (input: { kind: 'page' | 'file' | 'url'; ref: string }) => api.linkWorkItem(data.id, { ...input, requestId: requestId() }).then(() => { page.reload(); });
  const unlink = (linkId: string) => void api.unlinkWorkItem(data.id, linkId).then(() => page.reload(), () => notify({ tone: 'danger', title: t.workPage.writeFailed }));
  const fields: unknown[] = [ticket ?? row ?? { title: data.title }];
  return (
    <PrivateGuard fields={fields}>
      <article className="doc" data-work-item={data.id} data-item-kind={data.kind}>
        <DocTitle title={data.title} editable={writable} onRename={rename} />
        <DocProps rows={properties()} />
        <ReferenceRepository.Provider value={ticket?.repository ?? null}>
          <DocBody body={data.body} revision={data.revision} editable={writable} max={WORK_ITEM_BODY_MAX} onSave={saveBody} onReload={() => page.reload()} repository={ticket?.repository ?? null} />
        </ReferenceRepository.Provider>
        <TicketThreadSection itemId={data.id} refreshKey={work?.observedAt ?? null} />
        {ticket && <ItemTodos ticket={ticket} rows={requests.data?.rows ?? []} now={now} observer={observer} onChanged={() => requests.reload()} />}
        <DocSection id="files" title={w.files} count={data.files.length} addLabel={w.addFile} onAdd={observer ? undefined : () => setAdding('file')}>
          {data.files.map(file => {
            const parts = fileRowParts(file.path);
            return <DocRow key={file.linkId} icon={<FileIcon />} title={parts.name} meta={file.exists ? parts.folder : t.workPage.projectHome.notFound} data={{ 'file-path': file.path }}
              menu={observer ? undefined : { label: t.workPage.projectHome.rowActions(parts.name), remove: w.removeLink, onRemove: () => unlink(file.linkId) }} />;
          })}
        </DocSection>
        <LinkedPages data={data} work={tw} observer={observer} onAdd={() => setAdding('page')} onRemove={unlink} />
        {data.urls.length > 0 && (
          <DocSection id="links" title={w.links} count={data.urls.length}>
            {data.urls.map(url => <DocRow key={url.linkId} icon={<UrlIcon />} title={url.title} href={url.url} meta={safeHost(url.url)}
              menu={observer ? undefined : { label: t.workPage.projectHome.rowActions(url.title), remove: w.removeLink, onRemove: () => unlink(url.linkId) }} />)}
          </DocSection>
        )}
        <TicketRunStrip runs={runsRes.data?.runs ?? []} observer={observer} onChanged={() => { runsRes.reload(); changed(); }} />
        <AgentsOn title={w.agentsOn} groups={groups} owner={row?.owner ?? null} crew={crew} finished={finished} />
        {observer && <p className="doc-quiet doc-end">{w.readOnly}</p>}
      </article>
      <Dialog open={adding !== null && !observer} onClose={() => setAdding(null)} title={adding === 'page' ? w.linkPage : w.addFile} size="sm">
        {adding === 'page' && <LinkPagePicker linked={new Set(data.pages.map(p => p.id))} onLink={ref => link({ kind: 'page', ref })} onClose={() => setAdding(null)} />}
        {adding === 'file' && <AddFilePath onAdd={path => link({ kind: 'file', ref: path }).then(() => { setAdding(null); return 'ok' as const; },
          error => error instanceof ApiFailure && error.code === 'PROJECT_LINK_PATH_RELATIVE' ? 'relative' as const : 'failed' as const)} />}
      </Dialog>
    </PrivateGuard>
  );

  function properties(): { key: string; label: string; value: ReactNode }[] {
    const local = projects.data?.projects ?? [];
    const pid = entry ? workProjectOf(entry) : row?.projectId ?? null;
    const localProject = local.find(p => p.id === pid);
    const projectValue = localProject
      ? <a className="doc-link" href={projectHomePath(localProject)} onClick={event => { event.preventDefault(); navigate(projectHomePath(localProject) + (observer ? '?observer=1' : '')); }}>
        <i className="doc-pdot" aria-hidden="true" />{projectName(localProject.title, true)}</a>
      : entry?.project ? <span><i className="doc-pdot" aria-hidden="true" />{privateName(entry.project.title)}</span>
      : <span className="doc-quiet">{w.noProject}</span>;
    const area = entry ? entryArea(entry, sources) : row ? requestArea(row, sources) : null;
    const rows: { key: string; label: string; value: ReactNode }[] = [{ key: 'project', label: w.project, value: projectValue }];
    rows.push({ key: 'state', label: w.state, value: stateValue() });
    // #358: who works on it now, with role and state; the ones that finished fold behind one count.
    const { active, ended: done } = groups;
    rows.push({ key: 'agent', label: active.length > 1 ? w.agents : w.agent, value: active.length || done.length
      ? <span className="doc-agents doc-agents--rows">
        {active.map(agent => <AgentName key={agent.assignmentId} agent={agent} crew={crew} />)}
        {/* #398: « None active · 1 finished » on one line, never « None » above « 1 finished ». */}
        {!active.length && row?.owner && <span>{row.owner.name}</span>}
        {!active.length && !row?.owner && done.length > 0
          ? <span className="doc-agents__line" data-agents-line><span className="doc-quiet">{w.noneActive} ·</span><FinishedFold count={done.length} fold={finished} /></span>
          : !active.length && !row?.owner && <span className="doc-quiet">{w.none}</span>}
        {done.length > 0 && (active.length > 0 || !!row?.owner) && <FinishedFold count={done.length} fold={finished} />}
        {done.length > 0 && finished.open && done.map(agent => <AgentName key={agent.assignmentId} agent={agent} crew={crew} />)}
      </span>
      : row?.owner ? <span>{row.owner.name}</span> : <span className="doc-quiet">{w.none}</span> });
    const due = ticket?.due ?? row?.due ?? null;
    const dueWritable = !observer && (row ? true : ticket?.source === 'local' && ticket.revision !== undefined);
    if (row || ticket?.source === 'local')
      rows.push({ key: 'due', label: w.due, value: dueWritable
        ? <span className={due && isLate(due, new Date(now)) ? 'is-late' : undefined}><DateControl due={due} now={now} onChange={next => void writeDue(next)} /></span>
        : due ? <span>{workDueWords(due, new Date(now), t, f)}</span> : <span className="doc-quiet">{w.empty}</span> });
    rows.push({ key: 'source', label: w.source, value: sourceValue() });
    rows.push({ key: 'area', label: w.area, value: area ? t.workPage.areas[area] : <span className="doc-quiet">{w.toSort}</span> });
    return rows;
  }
  function sourceValue(): ReactNode {
    const source = data!.source;
    if (source.kind === 'github') {
      const state = source.state === 'closed' ? w.issueClosed : source.state === 'draft' ? w.issueDraft : w.issueOpen;
      return <span className="doc-source"><GithubMark />
        {source.url ? <a className="doc-link" href={source.url} target="_blank" rel="noreferrer">{w.github(source.number)}</a> : <span>{w.github(source.number)}</span>}
        <span className="doc-quiet">{state}{source.syncedAt ? ` · ${w.synced(f.clockTime(source.syncedAt))}` : ''}</span></span>;
    }
    return <span>{source.kind === 'local' ? w.localTask : w.todo}</span>;
  }
  /** #398: a GitHub item names both states (« Board: To validate · GitHub: closed ») and offers a jump to its thread. */
  function stateValue(): ReactNode {
    const board = boardStateValue(), source = data!.source;
    const github = source.kind === 'github' ? (source.state === 'closed' ? w.issueClosed : source.state === 'draft' ? w.issueDraft : w.issueOpen) : null;
    return <span className="doc-state" data-state-line>
      {github && <span className="doc-quiet">{w.boardState}:</span>}{board}
      {github && <span className="doc-quiet" data-github-state>· {w.githubState}: {github}</span>}
      <button type="button" className="doc-jump" aria-label={w.threadJumpLabel} data-thread-jump
        onClick={() => document.querySelector('[data-section="thread"]')?.scrollIntoView({ block: 'start' })}>{w.threadJump} ↓</button>
    </span>;
  }
  function boardStateValue(): ReactNode {
    // #364: an issue outside every project moves between the Board's own lanes too.
    const boardOwned = entry?.kind === 'none' && entry.ticket.boardStatus !== undefined && entry.status !== UNREAD_PROJECT_STATUS;
    if (entry && (entry.kind === 'local' || entry.kind === 'project' || boardOwned) && !observer) {
      const order = entry.project ? entry.project.statuses : LOCAL_STATUSES;
      return <MoveMenu ticket={entry.ticket} order={order} variant="field" />;
    }
    if (row) return <TodoState row={row} observer={observer} onChanged={() => requests.reload()} />;
    return <span>{entry?.status || '—'}</span>;
  }
  async function writeDue(due: string | null) {
    const target = row ?? (ticket && ticket.revision !== undefined ? { id: ticket.id, revision: ticket.revision } : null);
    if (!target) return;
    try {
      await api.workBoardTodo({ action: 'update', requestId: requestId(), id: target.id, expectedRevision: target.revision, due });
      changed();
    } catch { notify({ tone: 'danger', title: t.workPage.writeFailed }); }
  }
}

const safeHost = (url: string) => { try { return new URL(url).hostname; } catch { return url; } };

/** Active agents first, the most urgent first; then the ones that ended, newest first, at most three (the project page). */
export function agentList(work: WorkTicket): WorkAgent[] {
  const active = [...work.agents, ...(work.returned ?? [])].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
  const done = [...work.endedAgents].sort((a, b) => (b.assignment.endedAt ?? '').localeCompare(a.assignment.endedAt ?? '')).slice(0, 3);
  return [...active, ...done.filter(agent => !active.some(other => other.sessionId === agent.sessionId))];
}

/** One remembered fold for the finished agents of every item page (the property row and the section share it). */
const FOLD_KEY = 'master-board.work-item.finished-agents';
function useFinishedFold() {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(FOLD_KEY) === 'open'; } catch { return false; } });
  const toggle = () => setOpen(was => {
    try { localStorage.setItem(FOLD_KEY, was ? 'closed' : 'open'); } catch { /* Kept for this page only. */ }
    return !was;
  });
  return { open, toggle };
}
type Fold = ReturnType<typeof useFinishedFold>;

function FinishedFold({ count, fold }: { count: number; fold: Fold }) {
  const w = useI18n().t.workItem;
  return (
    <button type="button" className="doc-fold" aria-expanded={fold.open} data-finished-fold onClick={fold.toggle}>
      {fold.open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}{w.finishedCount(count)}
    </button>
  );
}

type Crew = ReturnType<typeof useMainAgents>;
function appearanceOf(agent: WorkAgent, crew: Crew) {
  const entries = crew.entries ?? [];
  const entry = entries.find(e => e.sessionId === agent.sessionId) ?? entries.find(e => e.sessionId === agent.root.sessionId);
  return entry?.appearance ?? defaultAppearance(entry);
}
/** #358: the state word of an assignment, with its tone (green for working now, orange when it waits for him). */
function stateOf(agent: WorkAgent, w: ReturnType<typeof useI18n>['t']['workItem']): { word: string; tone: 'live' | 'need' | 'quiet' } {
  const state = assignmentState(agent);
  if (state === 'ended') return { word: w.ended, tone: 'quiet' };
  if (state === 'assigned') return { word: w.assigned, tone: 'quiet' };
  return { word: w.agentStates[state] ?? state, tone: state === 'working' ? 'live' : state === 'needs-owner' ? 'need' : 'quiet' };
}

function StateWord({ agent }: { agent: WorkAgent }) {
  const w = useI18n().t.workItem;
  const state = stateOf(agent, w);
  return <span className={`doc-state${state.tone === 'need' ? ' is-need' : state.tone === 'live' ? ' is-live' : ''}`}>{state.tone === 'live' && <i className="doc-dot" aria-hidden="true" />}{state.word}</span>;
}

export function AgentName({ agent, crew }: { agent: WorkAgent; crew: Crew }) {
  const { t } = useI18n();
  const status = shownState(agent).status;
  const role = ended(agent) ? '' : t.ticketWork.role[agent.role] ?? '';
  return (
    <span className="doc-agent" data-agent-session={agent.sessionId} data-agent-state={ended(agent) ? 'ended' : 'active'}>
      <AgentLink target={agentChatTarget(agent)} name={privateName(agent.name, 'agent')} className="doc-agent__link">
        <AgentCharacter appearance={appearanceOf(agent, crew)} family={crew.family ?? 'tiles'} state={status === 'needs-owner' ? 'waiting' : status === 'working' ? 'working' : 'ready'} size={20} helper={!!agent.parent} />
        <span className="doc-agent__name">{privateName(agent.name, 'agent')}</span>
      </AgentLink>
      {role && <span className="doc-agent__role">{role}</span>}
      <StateWord agent={agent} />
    </span>
  );
}

/**
 * Each agent's state and its last end message, linked to its chat: the ones at work now, then the finished ones behind
 * the same fold as the property row. A to-do's owner when no agent declared work.
 */
export function AgentsOn({ title, groups, agents, owner, crew, finished }: {
  title: string;
  /** The item page: the ones at work now, and the finished ones behind the fold. */
  groups?: { active: WorkAgent[]; ended: WorkAgent[] };
  /** The project page: one list, as before. */
  agents?: WorkAgent[];
  owner: { id: string; name: string } | null; crew: Crew; finished?: Fold;
}) {
  const { t, f } = useI18n(), w = t.workItem;
  const now = useNow();
  const { active, ended: done } = groups ?? { active: agents ?? [], ended: [] };
  if (!active.length && !done.length && !owner) return <DocSection id="agents" title={title}><p className="doc-quiet doc-none">{w.noAgent}</p></DocSection>;
  const row = (agent: WorkAgent) => {
    const message = agent.assignment.result?.summary ?? agent.assignment.note?.text ?? null;
    const when = ended(agent) && agent.assignment.endedAt ? f.relativeTime(agent.assignment.endedAt, now) : agent.since ? w.since(f.relativeTime(agent.since, now)) : '';
    const name = privateName(agent.name, 'agent');
    const role = ended(agent) ? '' : t.ticketWork.role[agent.role] ?? '';
    const status = shownState(agent).status;
    return (
      <div key={agent.assignmentId} className="doc-act" data-agent-session={agent.sessionId} data-agent-state={ended(agent) ? 'ended' : 'active'}>
        <AgentCharacter appearance={appearanceOf(agent, crew)} family={crew.family ?? 'tiles'} state={status === 'needs-owner' ? 'waiting' : status === 'working' ? 'working' : 'ready'} size={26} helper={!!agent.parent} />
        <div className="doc-act__main">
          <div className="doc-act__top">
            <AgentLink target={agentChatTarget(agent)} name={name} className="doc-act__name">{name}</AgentLink>
            {role && <span className="doc-agent__role">{role}</span>}
            <StateWord agent={agent} />
            {when && <span className="doc-quiet">{when}</span>}
          </div>
          {message && <div className="doc-act__msg">{privateName(message, 'conversation')}</div>}
        </div>
      </div>
    );
  };
  return (
    <DocSection id="agents" title={title} count={active.length || (owner ? 1 : undefined)}>
      {active.map(row)}
      {!active.length && owner && <div className="doc-act"><span className="doc-act__dot" aria-hidden="true" /><div className="doc-act__main"><div className="doc-act__top"><b className="doc-act__name">{owner.name}</b></div></div></div>}
      {!active.length && !owner && <p className="doc-quiet doc-none">{w.noAgent}</p>}
      {done.length > 0 && finished && <div className="doc-act-fold"><FinishedFold count={done.length} fold={finished} /></div>}
      {done.length > 0 && finished?.open && done.map(row)}
    </DocSection>
  );
}

function TodoState({ row, observer, onChanged }: { row: BoardRequest; observer: boolean; onChanged: () => void }) {
  const { t } = useI18n(), w = t.workItem;
  const { notify } = useUi();
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  if (observer) return <span>{w.todoStates[row.state]}</span>;
  async function set(state: BoardRequest['state']) {
    try { await api.workBoardTodo({ action: 'update', requestId: requestId(), id: row.id, expectedRevision: row.revision, state }); onChanged(); }
    catch { notify({ tone: 'danger', title: t.workPage.writeFailed }); }
  }
  return (
    <>
      <button type="button" className="doc-value-btn" aria-haspopup="menu" aria-expanded={!!anchor} onClick={event => setAnchor(anchorOf(event.currentTarget))}>{w.todoStates[row.state]}</button>
      {anchor && <ActionMenu anchor={anchor} label={w.state} onClose={() => setAnchor(null)}
        entries={(['todo', 'in-progress', 'done'] as const).map(state => ({ kind: 'radio' as const, key: state, label: w.todoStates[state], checked: row.state === state, onSelect: () => void set(state) }))} />}
    </>
  );
}

/** To-dos linked to this ticket: his own (ticked here) and agent requests (read-only). */
function ItemTodos({ ticket, rows, now, observer, onChanged }: { ticket: Ticket; rows: BoardRequest[]; now: string; observer: boolean; onChanged: () => void }) {
  const { t, f } = useI18n(), w = t.workItem;
  const { notify } = useUi();
  const [text, setText] = useState<string | null>(null);
  const linked = rows.filter(r => r.ticket?.id === ticket.id || (ticket.aliases ?? []).includes(r.ticket?.id ?? ''));
  if (!linked.length && observer) return null;
  const done = linked.filter(r => r.state === 'done').length;
  // #450: the ticket's stages on the Board's one timeline: each to-do on the day it was done, or on its due day.
  const stages = ticketStages(linked);
  async function tick(row: BoardRequest) {
    try { await api.workBoardTodo({ action: 'update', requestId: requestId(), id: row.id, expectedRevision: row.revision, state: row.state === 'done' ? 'todo' : 'done' }); onChanged(); }
    catch { notify({ tone: 'danger', title: t.workPage.writeFailed }); }
  }
  async function add() {
    const title = text?.trim();
    if (!title) { setText(null); return; }
    try { await api.workBoardTodo({ action: 'create', requestId: requestId(), title, ticket: ticket.id }); setText(null); onChanged(); }
    catch { notify({ tone: 'danger', title: t.workPage.writeFailed }); }
  }
  return (
    <DocSection id="todos" title={w.todos} count={linked.length ? w.todosDone(done, linked.length) : undefined} addLabel={w.addTodo} onAdd={observer ? undefined : () => setText('')}>
      {stages.some(stage => stage.date) && <Timeline items={stages} label={t.planPage.timeline.label} />}
      {linked.map(row => {
        const own = row.kind === 'todo';
        const meta = [row.kind === 'agent' && row.owner ? row.owner.name : null, row.state === 'done' && row.doneAt ? f.shortDay(row.doneAt.slice(0, 10)) : row.due ? workDueWords(row.due, new Date(now), t, f) : null].filter(Boolean).join(' · ');
        return (
          <div key={row.id} className={`doc-todo${row.state === 'done' ? ' is-done' : ''}`} data-request-id={row.id}>
            <button type="button" role="checkbox" className="doc-check" aria-checked={row.state === 'done'} aria-label={`${t.workPage.done}: ${row.title}`} disabled={observer || !own} onClick={() => void tick(row)}>
              {row.state === 'done' && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>}
            </button>
            <span className="doc-todo__t">{row.title}</span>
            {meta && <span className={`doc-row__m${row.state !== 'done' && isLate(row.due, new Date(now)) ? ' is-late' : ''}`}>{meta}</span>}
          </div>
        );
      })}
      {text !== null ? (
        <form className="doc-add" onSubmit={event => { event.preventDefault(); void add(); }}>
          <Plus size={16} aria-hidden="true" />
          <input autoFocus aria-label={w.addTodoLabel} placeholder={w.addTodoLabel} value={text} maxLength={600} onChange={event => setText(event.target.value)}
            onBlur={() => void add()} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setText(null); } }} />
        </form>
      ) : !observer && <button type="button" className="doc-add" onClick={() => setText('')}><Plus size={16} aria-hidden="true" />{w.addTodo}</button>}
    </DocSection>
  );
}

/** The item's own linked pages, then the Board pages that name this ticket. */
function LinkedPages({ data, work, observer, onAdd, onRemove }: { data: WorkItemPage; work: WorkTicket | null; observer: boolean; onAdd: () => void; onRemove: (linkId: string) => void }) {
  const { t } = useI18n(), w = t.workItem, h = t.workPage.projectHome;
  const updated = useUpdatedWord();
  const own = new Set(data.pages.map(p => p.id));
  const named = (work?.artifacts ?? []).filter(item => !own.has(item.id));
  return (
    <DocSection id="pages" title={w.linkedPages} count={data.pages.length + named.length} addLabel={w.linkPage} onAdd={observer ? undefined : onAdd}>
      {data.pages.map(page => <DocRow key={page.linkId} icon={<PageIcon />} title={page.title} href={paths.artifacts(page.id)} data={{ 'page-id': page.id }}
        meta={page.updatedAt === null ? h.gone : updated(page.updatedAt)}
        menu={observer ? undefined : { label: h.rowActions(page.title), remove: w.removeLink, onRemove: () => onRemove(page.linkId) }} />)}
      {named.map(item => <DocRow key={item.id} icon={<PageIcon />} title={item.title} href={paths.artifacts(item.id)} data={{ 'page-id': item.id }} meta={w.library} />)}
    </DocSection>
  );
}
