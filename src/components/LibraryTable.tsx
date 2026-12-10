import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { PrivateRows } from './PrivateRows';
import { catalogueDeleteTarget, useLibraryItemDelete } from './LibraryDelete';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import type { CatalogueEntry } from '../../shared/catalogue';
import { boardTimezone } from '../../shared/board-settings';
import { libraryType, projectLabel } from '../../shared/artifact-library';
import { LIBRARY_GROUPS, libraryGroupOf, type LibraryGroup } from '../lib/artifactLibrary';
import type { LocalProjectRef } from '../../shared/work-projects';
import { Folder, Lock } from 'lucide-react';
import { projectChip } from '../lib/projectHome';
import '../styles/project-home.css';
import { useI18n } from '../i18n';
import { catalogueOpenUrl, subLine } from '../lib/catalogueList';
import { displaySort, isTemporary, librarySection, LIBRARY_COLUMNS, OLD_COLUMNS, PROJECT_COLUMNS, type LibraryColumn, type LibraryDisplay } from '../lib/libraryDisplay';
import { useShape } from '../lib/display';
import { Link, navigate } from '../router';
import { Dialog } from './Dialog';
import { Segmented, morph } from './System';
import { TicketLink, useDayName } from './CatalogueRow';
import { NoteOutboxRowCount } from './NoteOutbox';
import { useNoteOutbox } from '../lib/useNoteOutbox';
import { useNow } from '../lib/hooks';
import { api } from '../api';
import { updateCatalogueEntries, refreshCatalogue } from '../lib/catalogue';
import type { LibraryAction } from '../../shared/library-actions';
import '../styles/library-table.css';

const WIDTHS: Record<LibraryColumn, number> = { tags: 260, needs: 100, from: 120, kind: 110, project: 110, origin: 120, lifetime: 100, ticket: 110, pr: 120, updated: 136, created: 136, opened: 100 };
function useLabels() {
  const { t } = useI18n(), L = t.catalogue.library, T = t.catalogue.table;
  return { title: T.title, tags: L.tagsColumn, needs: L.needs, from: T.from, kind: L.kind, project: L.project, origin: L.origin,
    lifetime: L.lifetime, ticket: L.ticket, pr: t.catalogue.prs.chip,
    updated: T.updated, created: T.created, opened: T.opens };
}

export function LibraryDisplayControls({ value, onChange }: { value: LibraryDisplay; onChange: (next: Partial<LibraryDisplay>) => void }) {
  const { t } = useI18n(), L = t.catalogue.library;
  const labels = useLabels();
  const [open, setOpen] = useState(false);
  const [shape, setShape] = useShape();
  return <>
    <Segmented label={L.view} value={value.mode} options={[{ value: 'tree', label: t.catalogue.tree.tree }, { value: 'map', label: t.locale.startsWith('fr') ? 'Carte' : 'Map' }, { value: 'table', label: L.table }, { value: 'groups', label: L.groups }]} onChange={mode => onChange({ mode })} />
    <button type="button" className="btn btn--ghost" data-library-display aria-haspopup="dialog" onClick={() => setOpen(true)}><SlidersHorizontal size={16} aria-hidden="true" />{t.display.label}</button>
    <Dialog open={open} onClose={() => setOpen(false)} title={L.display} size="sm">
      <div className="library-display">
        <Segmented label={t.display.style} value={shape} onChange={setShape} options={[{ value: 'square', label: t.display.gentle }, { value: 'sharp', label: t.display.sharp }, { value: 'soft', label: t.display.soft }]} />
        <div className="library-display__presets"><button type="button" className="btn" onClick={() => onChange({ columns: PROJECT_COLUMNS })}>{L.projectColumns}</button>
          <button type="button" className="btn" onClick={() => onChange({ columns: OLD_COLUMNS })}>{L.oldColumns}</button></div>
        <fieldset><legend>{L.columns}</legend>{LIBRARY_COLUMNS.map(id => <label key={id}><input type="checkbox" checked={value.columns.includes(id)} onChange={() => onChange({ columns: value.columns.includes(id) ? value.columns.filter(column => column !== id) : [...value.columns, id] })} />{labels[id]}</label>)}</fieldset>
        <fieldset className="library-display__retention"><legend>{L.leave}</legend>{([['week', L.week], ['answered', L.afterAnswer], ['manual', L.manual]] as const).map(([leave, label]) => <label key={leave}><input type="radio" name="library-retention" checked={value.leave === leave} onChange={() => onChange({ leave })} />{label}</label>)}</fieldset>
      </div>
    </Dialog>
  </>;
}

export function LibraryTable({ rows, total, onShowAll, display, onDisplay, query, opened, leadName }: {
  rows: CatalogueEntry[]; display: LibraryDisplay; onDisplay: (next: Partial<LibraryDisplay>) => void;
  /** Every Library page, before any filter: the M in "Showing N of M". */
  total: number; onShowAll: () => void;
  query: string; opened: string | null; leadName: (entry: CatalogueEntry) => string;
}) {
  const { t } = useI18n(), L = t.catalogue.library, T = t.catalogue.table;
  const labels = useLabels();
  const day = useDayName(Date.now());
  const outbox = useNoteOutbox();
  const clock = new Intl.DateTimeFormat(t.locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: boardTimezone() });
  const when = (at: string) => Number.isFinite(Date.parse(at)) ? `${day(at)} ${clock.format(new Date(at))}` : '';
  const [folds, setFolds] = useState<Set<string>>(() => new Set(['answered', 'archived']));
  const [filter, setFilter] = useState<'all' | 'needs' | 'unread' | 'temporary'>('all');
  const now = useNow();
  const root = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const privacy = usePrivacy();
  const selectableRows = rows.filter(entry => !entry.private && (privacy.reveal || !privateRow([entry])));
  const selectableKeys = new Set(selectableRows.map(entry => entry.key));
  const [selection, setSelected] = useState<Set<string>>(() => new Set());
  // Derive safe action targets immediately, before the pruning effect runs.
  const selected = new Set([...selection].filter(key => selectableKeys.has(key)));
  useEffect(() => {
    setSelected(current => {
      const next = new Set([...current].filter(key => selectableKeys.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [rows, privacy.reveal, privacy.revision]);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{ id: string; count: number } | null>(null);
  const [failure, setFailure] = useState<'action' | 'undo' | null>(null);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const activeOperation = useRef<object | null>(null);
  const perform = async (action: LibraryAction) => {
    const before = selectableRows.filter(entry => selected.has(entry.key));
    if (!before.length || busy) return;
    const keys = before.map(entry => entry.key).sort(), signature = JSON.stringify({ action, keys });
    if (pending.current?.signature !== signature) pending.current = { signature, id: crypto.randomUUID() };
    setBusy(true); setFailure(null);
    const operation = {}; activeOperation.current = operation;
    const optimistic = before.map(entry => action === 'archive' ? { ...entry, archivedAt: new Date().toISOString() }
      : action === 'keep' ? { ...entry, kept: true }
      : action === 'restore' ? { ...entry, archivedAt: null, ...(entry.tier === 'quiet' && entry.reason === 'fact' ? { tier: 'main' as const } : {}) }
      : { ...entry, initiative: action });
    morph(() => { if (activeOperation.current === operation) updateCatalogueEntries(optimistic); });
    try {
      const result = await api.libraryAction(keys, action, pending.current!.id);
      activeOperation.current = null;
      morph(() => updateCatalogueEntries(result.entries)); setSelected(new Set());
      setReceipt({ id: result.undoId, count: before.length }); pending.current = null;
    } catch { activeOperation.current = null; updateCatalogueEntries(before); refreshCatalogue(); setFailure('action'); }
    finally { setBusy(false); }
  };
  const undo = async () => {
    if (!receipt || busy) return;
    setBusy(true); setFailure(null);
    try { const result = await api.undoLibraryAction(receipt.id); morph(() => updateCatalogueEntries(result.entries)); setReceipt(null); }
    catch { setFailure('undo'); }
    finally { setBusy(false); }
  };
  const select = (key: string) => setSelected(old => { const next = new Set(old); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const toggle = (key: string, all = false) => morph(() => setFolds(old => {
    const next = new Set(old);
    for (const id of all ? [...new Set([...old, ...LIBRARY_GROUPS, 'active', 'answered', 'archived'])] : [key]) {
      if (old.has(key)) next.delete(id); else next.add(id);
    }
    return next;
  }));
  const origin = (entry: CatalogueEntry) => entry.initiative === 'asked' ? L.asked : entry.initiative === 'pushed' ? L.pushed : L.unknown;
  const kind = (entry: CatalogueEntry) => L.kinds[libraryType(entry)] ?? '';
  const projectWords = (entry: CatalogueEntry) => entry.localProjects?.length ? entry.localProjects.map(project => projectChip(project, t.workPage.projectHome.privateProject).label).join(', ') : entry.project ? projectLabel(entry.project) : '';
  /** Kind · project as quiet words; "Needs you" first, in orange, when a card is open; Temporary or Kept last. */
  const tags = (entry: CatalogueEntry) => {
    // #314: a native Board document says so, with who wrote it and when: "Native document · Tutor · 16 Nov".
    const words = (entry.native ? [L.kind1.native, leadName(entry), day(entry.at)] : [L.kind1[libraryType(entry)], projectWords(entry)])
      .concat(entry.kept ? L.kept : isTemporary(entry) ? L.temporary : '').filter(Boolean).join(' · ');
    return <>{entry.openCards.length > 0 && <><Link to={catalogueOpenUrl(entry)} className="library-table__need">{L.needs}</Link>{words && ' · '}</>}{words}</>;
  };
  const needCount = rows.filter(entry => entry.openCards.length).length;
  const temporaryCount = rows.filter(entry => isTemporary(entry) && !entry.kept).length;
  const unfiltered = rows.length === total && filter === 'all';
  // Today's quick filters, now quiet words on the count line. A zero count hides, except "Nothing needs you" on the full list.
  // #443: « N new » left the Library: what arrives is in « Nouveau » (the bell, and the Inbox tab).
  const quick = ([['needs', needCount ? L.needCount(needCount) : L.nothingNeeds, needCount], ['temporary', L.temporaryCount(temporaryCount), temporaryCount]] as const)
    .filter(([id, , n]) => filter === id || n > 0 || id === 'needs' && unfiltered);
  const filtered = rows.filter(entry => filter === 'all' || filter === 'needs' && entry.openCards.length || filter === 'unread' && !entry.read || filter === 'temporary' && isTemporary(entry) && !entry.kept);
  const sorted = displaySort(filtered, display, leadName);
  const visibleKeys = sorted.filter(entry => {
    if (!selectableKeys.has(entry.key)) return false;
    if (query.trim()) return true;
    const section = librarySection(entry, now, display.leave);
    return section === 'active' ? !folds.has(display.mode === 'groups' ? libraryGroupOf(entry) : 'active') : !folds.has(section);
  }).map(entry => entry.key);
  const columns = ['title', ...display.columns] as const;
  const grid = [...columns.map(id => id === 'title' ? `minmax(${display.widths.title ?? 260}px,1fr)` : `${display.widths[id] ?? WIDTHS[id]}px`), '28px'].join(' ');
  const header = <div className="library-table__head" role="row">{columns.map(id => <div key={id} role="columnheader" aria-sort={display.sort === id ? display.dir === 'asc' ? 'ascending' : 'descending' : 'none'}>
    {id === 'title' && <input type="checkbox" aria-label={L.selectAll} disabled={busy || !visibleKeys.length} checked={visibleKeys.length > 0 && visibleKeys.every(key => selected.has(key))} onChange={() => setSelected(visibleKeys.every(key => selected.has(key)) ? new Set() : new Set(visibleKeys))} />}
    <button type="button" onClick={() => onDisplay({ sort: id, dir: display.sort === id ? display.dir === 'asc' ? 'desc' : 'asc' : ['updated', 'created', 'opened', 'needs'].includes(id) ? 'desc' : 'asc' })}>{labels[id]}{display.sort === id && (display.dir === 'asc' ? ' ↑' : ' ↓')}</button>
    <span role="separator" aria-label={L.resize(labels[id])} aria-orientation="vertical" aria-valuenow={display.widths[id] ?? (id === 'title' ? 260 : WIDTHS[id])} tabIndex={0}
      onKeyDown={event => { if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return; event.preventDefault(); onDisplay({ widths: { ...display.widths, [id]: Math.max(70, Math.min(800, (display.widths[id] ?? (id === 'title' ? 260 : WIDTHS[id])) + (event.key === 'ArrowRight' ? 20 : -20))) } }); }}
      onPointerDown={event => {
        event.preventDefault(); const element = event.currentTarget; element.setPointerCapture(event.pointerId);
        const start = event.clientX, width = display.widths[id] ?? (id === 'title' ? 260 : WIDTHS[id]);
        const move = (next: PointerEvent) => { root.current?.style.setProperty('--library-grid', [...columns.map(column => column === id ? `${Math.max(70, Math.min(800, width + next.clientX - start))}px` : column === 'title' ? `minmax(${display.widths.title ?? 260}px,1fr)` : `${display.widths[column] ?? WIDTHS[column]}px`), '28px'].join(' ')); };
        const end = (next: PointerEvent) => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', end); element.removeEventListener('pointercancel', cancel); onDisplay({ widths: { ...display.widths, [id]: Math.max(70, Math.min(800, width + next.clientX - start)) } }); };
        const cancel = () => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', end); element.removeEventListener('pointercancel', cancel); root.current?.style.setProperty('--library-grid', grid); };
        element.addEventListener('pointermove', move); element.addEventListener('pointerup', end); element.addEventListener('pointercancel', cancel);
      }} />
  </div>)}<div role="columnheader" aria-hidden="true" /></div>;
  const cell = (entry: CatalogueEntry, id: LibraryColumn): ReactNode => {
    switch (id) {
      case 'tags': return tags(entry);
      case 'needs': return entry.openCards.length ? <Link to={catalogueOpenUrl(entry)} className="library-table__need">{t.catalogue.questions(entry.openCards.length)}</Link> : null;
      case 'from': return leadName(entry);
      case 'kind': return kind(entry);
      case 'project': return entry.localProjects?.length ? <ProjectChips projects={entry.localProjects} /> : entry.project ? projectLabel(entry.project) : null;
      case 'origin': return origin(entry);
      case 'lifetime': return entry.kept ? L.kept : isTemporary(entry) ? L.temporary : null;
      case 'ticket': return entry.ticket ? <TicketLink ticket={entry.ticket} /> : null;
      case 'pr': return entry.pullRequests.map(pr => <TicketLink key={pr.ref} ticket={pr} />);
      case 'updated': return <time dateTime={entry.at}>{when(entry.at)}</time>;
      case 'created': return <time dateTime={entry.createdAt}>{when(entry.createdAt)}</time>;
      case 'opened': return entry.fresh === 'updated' ? L.newVersion : !entry.read ? T.never : entry.opens ? T.times(entry.opens) : T.read;
    }
  };
  const row = (entry: CatalogueEntry) => (
    <LibraryTableRow
      key={entry.key}
      entry={entry}
      isSelected={selected.has(entry.key)}
      isOpen={opened === entry.key}
      isCurrent={cursor === entry.key}
      busy={busy}
      selectLabel={L.select(entry.title)}
      onSelect={() => select(entry.key)}
      onOpen={() => morph(() => navigate(catalogueOpenUrl(entry)))}
      columns={display.columns}
      renderCell={id => cell(entry, id)}
      originTitle={origin(entry)}
      mobileTags={tags(entry)}
      mobileWhen={when(entry.at)}
      outboxData={outbox.data}
    />
  );
  const active = sorted.filter(entry => librarySection(entry, now, display.leave) === 'active');
  const section = (key: string, label: string, items: CatalogueEntry[], children?: ReactNode, why?: string) => {
    if (!items.length) return null;
    const folded = folds.has(key) && !query.trim();
    return <section key={key} role="rowgroup" aria-label={label} data-library-group={LIBRARY_GROUPS.includes(key as LibraryGroup) ? key : undefined}>
      <button type="button" className="library-table__group" aria-expanded={!folded} onClick={event => toggle(key, event.altKey)}><ChevronDown size={16} aria-hidden="true" style={{ transform: folded ? 'rotate(-90deg)' : undefined }} />{label}<span>{items.length}</span>{why && <small className="library-table__why">{why}</small>}</button>
      {!folded && (children ?? <PrivateRows items={items} fields={entry => [entry]} masked={entry => entry.private}>{row}</PrivateRows>)}
    </section>;
  };
  return <>
    <div className="library-summary" aria-label={L.all}>
      <span className="library-summary__showing" data-library-showing>{L.showing(filtered.length, total)}</span>
      {filtered.length < total && <button type="button" className="library-summary__all" onClick={() => morph(() => { setFilter('all'); onShowAll(); })}>{L.showAll(total)}</button>}
      {quick.map(([id, label]) => <button key={id} type="button" data-quick={id} aria-pressed={filter === id} onClick={() => morph(() => setFilter(old => old === id ? 'all' : id))}>{label}</button>)}
    </div>
    <div ref={root} className="library-table alibrary__rows" role="table" aria-label={T.label} data-library-view={display.mode} style={{ '--library-grid': grid } as CSSProperties}
      onKeyDown={event => {
        if ((event.target as HTMLElement).closest('input, button, [role=separator]') || event.metaKey || event.ctrlKey || event.altKey) return;
        const links = [...root.current?.querySelectorAll<HTMLAnchorElement>('.alibrary__title') ?? []];
        const current = links.findIndex(link => link.closest('[data-key]')?.getAttribute('data-key') === cursor);
        const next = event.key === 'j' || event.key === 'ArrowDown' ? Math.min(links.length - 1, current + 1) : event.key === 'k' || event.key === 'ArrowUp' ? Math.max(0, current - 1) : null;
        if (next === null || !links[next]) return;
        event.preventDefault(); setCursor(links[next].closest('[data-key]')!.getAttribute('data-key')); links[next].focus();
      }} tabIndex={0}>
      {header}
      {display.mode === 'groups'
        // Groups answer "what do I open next?": an open card, not opened yet, opened before (Library v2, 15 Nov 2026).
        ? <>{unfiltered && active.length > 0 && !active.some(entry => libraryGroupOf(entry) === 'needs') && <p className="library-table__quiet">{L.nothingOpen}</p>}
          {LIBRARY_GROUPS.map(id => section(id, L.groupNames[id], active.filter(entry => libraryGroupOf(entry) === id), undefined, L.groupWhy[id]))}</>
        // #443 (owner, 18 Nov 2026): the importance × learning grouping left the Library; the table is one list.
        : section('active', L.all, active)}
      {section('answered', L.answered, sorted.filter(entry => librarySection(entry, now, display.leave) === 'answered'))}
      {section('archived', L.archived, sorted.filter(entry => librarySection(entry, now, display.leave) === 'archived'))}
    </div>
    {selected.size > 0 && <div className="library-selection" role="toolbar" aria-label={L.selection} aria-busy={busy}><span>{L.selected(selected.size)}</span>
      {(['archive', 'keep', 'restore', 'asked', 'pushed'] as const).map(action => <button type="button" key={action} disabled={busy} onClick={() => void perform(action)}>{L[action]}</button>)}
      <button type="button" disabled={busy} onClick={() => setSelected(new Set())}>{L.clearSelection}</button>
      {failure && <span role="alert">{L.failed}</span>}
    </div>}
    {selected.size === 0 && (receipt || failure) && <div className="library-selection" role={failure ? 'alert' : 'status'}>
      <span>{failure ? failure === 'undo' ? L.undoFailed : L.failed : L.changed(receipt!.count)}</span>
      {receipt && <button type="button" disabled={busy} onClick={() => void undo()}>{L.undo}</button>}
    </div>}
  </>;
}

/** #193: the local projects that link a page, as chips in the Project column. A private project reads "Private project". */
function ProjectChips({ projects }: { projects: LocalProjectRef[] }) {
  const { t } = useI18n();
  return <>{projects.map(project => {
    const chip = projectChip(project, t.workPage.projectHome.privateProject);
    return <span key={project.id} className="ph-chip" data-local-project={project.id} title={chip.label}>{chip.private ? <Lock size={13} aria-hidden="true" /> : <Folder size={13} aria-hidden="true" />}{chip.label}</span>;
  })}</>;
}

function LibraryTableRow({ entry, isSelected, isOpen, isCurrent, busy, selectLabel, onSelect, onOpen, columns, renderCell, originTitle, mobileTags, mobileWhen, outboxData }: {
  entry: CatalogueEntry; isSelected: boolean; isOpen: boolean; isCurrent: boolean; busy: boolean; selectLabel: string;
  onSelect: () => void; onOpen: () => void; columns: readonly LibraryColumn[]; renderCell: (id: LibraryColumn) => ReactNode;
  originTitle: string; mobileTags: ReactNode; mobileWhen: string; outboxData: ReturnType<typeof useNoteOutbox>['data'];
}) {
  const { contextMenuProps, deleteButton, menuElement } = useLibraryItemDelete(catalogueDeleteTarget(entry));
  return (
    <div
      role="row"
      data-key={entry.key}
      aria-selected={isSelected}
      className={`library-table__row${isSelected ? ' is-selected' : ''}${!entry.read ? ' is-unread' : ''}${isOpen ? ' is-open' : ''}${isCurrent ? ' is-current' : ''}`}
      style={{ viewTransitionName: `library-${entry.key.replace(/[^a-zA-Z0-9_-]/g, '-')}` }}
      {...contextMenuProps}
    >
      <div role="cell" className="library-table__title">
        <input type="checkbox" aria-label={selectLabel} checked={isSelected} disabled={busy} onChange={onSelect} />
        <div className="library-table__main">
          <Link className="alibrary__title" to={catalogueOpenUrl(entry)} onClick={event => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault(); onOpen();
          }}>{entry.title}</Link>
          {subLine(entry) && <span className="library-table__summary">{subLine(entry)}</span>}
          <NoteOutboxRowCount data={outboxData} store={entry.store} id={entry.id} />
        </div>
      </div>
      {columns.map(id => <div role="cell" className={`library-table__cell library-table__${id}`} title={id === 'origin' ? originTitle : undefined} key={id}>{renderCell(id)}</div>)}
      <div role="cell" className="library-table__act">{deleteButton}</div>
      <div className="library-table__mobile"><span>{mobileTags}</span><time dateTime={entry.at}>{mobileWhen}</time></div>
      {menuElement}
    </div>
  );
}
