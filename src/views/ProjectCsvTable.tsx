import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, ExternalLink, RefreshCw, X } from 'lucide-react';
import type { ProjectCsvTable as CsvTable, ProjectHomeFile } from '../../shared/work-projects';
import { csvNorm } from '../../shared/work-projects';
import { api, ApiFailure } from '../api';
import { useI18n } from '../i18n';
import { useUi } from '../state/ui';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { Select } from '../components/Select';
import '../styles/csv-table.css';

/*
 * #325: a linked `.csv` as a table on the project's Work tab, like a Notion or Airtable table: sortable columns, the
 * status as a select in its cell, a link cell opens its URL, a click on a row opens it in the side panel. Every change
 * is written to the file at once (the server checks the file's hash). The file stays the source of truth: a refresh
 * every 30 s, and the refresh button, show an agent's edit.
 */

const LONG = 80;
const isUrl = (value: string) => /^https?:\/\/\S+$/i.test(value.trim());
const NAME_COLUMNS = ['nom', 'name', 'title', 'titre'];

type Sort = { column: number; dir: 1 | -1 } | null;
type Write = (row: number, values: { column: number; value: string }[]) => Promise<boolean>;

function compare(a: string, b: string): number {
  const x = Number(a.replace(',', '.')), y = Number(b.replace(',', '.'));
  if (a.trim() && b.trim() && Number.isFinite(x) && Number.isFinite(y)) return x - y;
  if (!a.trim() !== !b.trim()) return a.trim() ? -1 : 1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** One table per linked `.csv` file of the project. */
export function ProjectCsvTables({ files, projectId, observer }: { files: ProjectHomeFile[]; projectId: string; observer: boolean }) {
  const csv = files.filter(file => file.exists && /\.csv$/i.test(file.path));
  if (!csv.length) return null;
  return <>{csv.map(file => <CsvSection key={file.linkId} file={file} projectId={projectId} observer={observer} />)}</>;
}

function CsvSection({ file, projectId, observer }: { file: ProjectHomeFile; projectId: string; observer: boolean }) {
  const C = useI18n().t.planPage.csvTable;
  const { notify } = useUi();
  const name = file.title && file.upload ? file.title : file.path.split('/').pop() ?? file.path;
  const read = useResource(observer ? null : `project-csv:${projectId}:${file.linkId}`, (_, signal) => api.projectCsvTable(projectId, file.linkId, signal));
  useVisibleInterval(read.refresh, 30_000, !observer);
  // The table a write returned, until a newer read arrives.
  const [written, setWritten] = useState<{ at: number; table: CsvTable } | null>(null);
  const table = written && (!read.loadedAt || written.at > read.loadedAt) ? written.table : read.data;
  const hash = useRef<string | null>(null);
  hash.current = table?.hash ?? null;
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [sort, setSort] = useState<Sort>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [state, setState] = useState<{ tone: 'saving' | 'saved' | 'failed' | 'stale'; at: number } | null>(null);

  // Writes run one after the other, each with the hash the previous one returned.
  const write: Write = (row, values) => {
    const run = queue.current.then(async () => {
      if (!hash.current) return false;
      setState({ tone: 'saving', at: Date.now() });
      try {
        const next = await api.writeProjectCsv(projectId, { linkId: file.linkId, hash: hash.current, row, values });
        hash.current = next.hash;
        setWritten({ at: Date.now(), table: next });
        setState({ tone: 'saved', at: Date.now() });
        return true;
      } catch (error) {
        const stale = error instanceof ApiFailure && error.code === 'PROJECT_CSV_STALE';
        setState({ tone: stale ? 'stale' : 'failed', at: Date.now() });
        if (stale) { setWritten(null); read.reload(); notify({ tone: 'danger', title: C.stale }); }
        return false;
      }
    });
    queue.current = run.catch(() => {});
    return run;
  };

  const rows = useMemo(() => {
    if (!table) return [];
    if (!sort) return table.rows;
    return [...table.rows].sort((a, b) => sort.dir * compare(a.cells[sort.column] ?? '', b.cells[sort.column] ?? ''));
  }, [table, sort]);
  const nameColumn = useMemo(() => {
    if (!table) return 0;
    const at = table.columns.findIndex(column => NAME_COLUMNS.includes(csvNorm(column)));
    return at >= 0 ? at : 0;
  }, [table]);
  // The status shows next to the name, so it is in view without a sideways scroll. The file keeps its column order.
  const order = useMemo(() => {
    const all = table?.columns.map((_, at) => at) ?? [];
    const status = table?.statusColumn ?? null;
    if (status === null || status === nameColumn) return all;
    const rest = all.filter(at => at !== status);
    rest.splice(rest.indexOf(nameColumn) + 1, 0, status);
    return rest;
  }, [table, nameColumn]);
  const long = useMemo(() => new Set(table?.columns.map((_, column) => column).filter(column => table.rows.some(row => row.cells[column].length > LONG || /\n/.test(row.cells[column]))) ?? []), [table]);
  const current = table && open !== null ? table.rows.find(row => row.index === open) ?? null : null;

  const failure = read.error;
  const failWords = failure?.code === 'PROJECT_FILE_MISSING' ? C.missing : failure?.code === 'PROJECT_CSV_NOT_UTF8' ? C.notUtf8 : failure?.code === 'PROJECT_CSV_TOO_LARGE' ? C.tooLarge : C.failed;
  return (
    <section className="pl-sec csv" data-csv-link={file.linkId} aria-labelledby={`csv-h-${file.linkId}`}>
      <h2 className="pl-sec__h" id={`csv-h-${file.linkId}`}>
        <span className="csv__name">{name}</span>
        {table && <span className="pl-sub">{C.rows(table.rows.length)}</span>}
        {!observer && <button type="button" className="pl-edit csv__refresh" aria-label={C.refresh} title={C.refresh} onClick={() => { setWritten(null); read.reload(); }}>
          <RefreshCw size={16} aria-hidden="true" className={read.loading ? 'csv__spin' : undefined} />
        </button>}
      </h2>
      {observer ? <p className="pl-none">{C.observer}</p>
        : !table ? <p className="pl-none" role={failure ? 'alert' : 'status'}>{failure ? failWords : C.loading}</p>
        : <>
          {table.statusColumn !== null && <Counters table={table} />}
          {!table.rows.length ? <p className="pl-none">{C.empty}</p> : (
            <div className="csv__scroll" role="region" aria-label={name} tabIndex={0}>
              <table className="csv__table">
                <thead>
                  <tr>{order.map(at => {
                    const column = table.columns[at];
                    const sorted = sort?.column === at ? sort.dir : 0;
                    return (
                      <th key={at} scope="col" aria-sort={sorted === 1 ? 'ascending' : sorted === -1 ? 'descending' : 'none'} className={long.has(at) ? 'csv__long' : undefined}>
                        <button type="button" aria-label={C.sort(column)} onClick={() => setSort(sorted === 0 ? { column: at, dir: 1 } : sorted === 1 ? { column: at, dir: -1 } : null)}>
                          <span>{column}</span>
                          {sorted === 1 ? <ArrowUp size={14} aria-hidden="true" /> : sorted === -1 ? <ArrowDown size={14} aria-hidden="true" /> : null}
                        </button>
                      </th>
                    );
                  })}</tr>
                </thead>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.index} data-csv-row={row.index} className={open === row.index ? 'is-open' : undefined}
                      onClick={(event) => { if (!(event.target as HTMLElement).closest('a,button,[role=combobox],[role=listbox]')) setOpen(row.index); }}>
                      {order.map(at => [at, row.cells[at]] as const).map(([at, cell]) => (
                        <td key={at} className={long.has(at) ? 'csv__long' : undefined} title={cell.length > 30 ? cell : undefined}>
                          {at === table.statusColumn ? <StatusSelect table={table} value={cell} label={`${C.status} · ${row.cells[nameColumn] || C.row(row.index)}`} onPick={value => void write(row.index, [{ column: at, value }])} />
                            : at === nameColumn ? <button type="button" className="csv__open" aria-label={C.open(cell || C.row(row.index))} onClick={() => setOpen(row.index)}>{cell || C.row(row.index)}</button>
                            : isUrl(cell) ? <a href={cell.trim()} target="_blank" rel="noreferrer noopener">{cell.trim().replace(/^https?:\/\/(www\.)?/i, '')}</a>
                            : <span>{cell.replace(/\s+/g, ' ')}</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className={`csv__state${state?.tone === 'failed' || state?.tone === 'stale' ? ' is-bad' : ''}`} role="status" aria-live="polite" data-csv-state={state?.tone ?? ''}>
            {state?.tone === 'saving' ? C.saving : state?.tone === 'saved' ? C.saved : state?.tone === 'failed' ? C.saveFailed : state?.tone === 'stale' ? C.stale : C.fileLine(name)}
          </p>
        </>}
      {table && current && <RowPeek table={table} row={current} nameColumn={nameColumn} long={long} write={write} onClose={() => setOpen(null)} state={state?.tone ?? null} />}
    </section>
  );
}

function Counters({ table }: { table: CsvTable }) {
  const C = useI18n().t.planPage.csvTable;
  const day = (value: string) => new Date(`${value}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return (
    <div className="csv__counts" aria-label={C.counters}>
      {table.contactColumn !== null && (
        <span className="csv__count csv__count--week" data-csv-sent-week={table.sentThisWeek} title={C.sentWeekHint(day(table.week.from), day(table.week.to))}>
          {C.sentWeek}<b>{table.sentThisWeek}</b>
        </span>
      )}
      {table.counts.map(entry => (
        <span key={entry.status || '-'} className="csv__count" data-csv-count={entry.status}>
          <span className="csv__dot" data-status={csvNorm(entry.status)} aria-hidden="true" />
          {entry.status || C.noStatus}<b>{entry.count}</b>
        </span>
      ))}
    </div>
  );
}

function StatusSelect({ table, value, label, onPick }: { table: CsvTable; value: string; label: string; onPick: (value: string) => void }) {
  const C = useI18n().t.planPage.csvTable;
  const choices = table.statuses.some(item => item === value) || !value ? table.statuses : [value, ...table.statuses];
  return (
    <Select className="select csv__status" value={value} aria-label={label} data-status={csvNorm(value)}
      onChange={event => { if (event.target.value !== value) onPick(event.target.value); }}>
      <option value="">{C.noStatus}</option>
      {choices.map(item => <option key={item} value={item}>{item}</option>)}
    </Select>
  );
}

/** The row in the side panel: every field, editable; a change is written when the field loses focus. */
function RowPeek({ table, row, nameColumn, long, write, onClose, state }: {
  table: CsvTable; row: CsvTable['rows'][number]; nameColumn: number; long: Set<number>; write: Write; onClose: () => void; state: string | null;
}) {
  const C = useI18n().t.planPage.csvTable;
  const panel = useRef<HTMLElement>(null);
  // His text while he types. A field he is not editing shows the file's value, so an agent's edit appears on refresh.
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [copied, setCopied] = useState<number | null>(null);
  useEffect(() => { setDrafts({}); panel.current?.focus({ preventScroll: true }); }, [row.index]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open], [role="combobox"][aria-expanded="true"]')) { event.preventDefault(); onClose(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const valueOf = (column: number) => drafts[column] ?? row.cells[column];
  const commit = async (column: number) => {
    const draft = drafts[column];
    if (draft === undefined) return;
    if (draft === row.cells[column]) { setDrafts(({ [column]: _, ...rest }) => rest); return; }
    // Saved or refused, the field shows the file again (a refusal says why in the status line).
    await write(row.index, [{ column, value: draft }]);
    setDrafts(({ [column]: _, ...rest }) => rest);
  };
  const copy = (column: number) => void navigator.clipboard?.writeText(valueOf(column)).then(() => { setCopied(column); setTimeout(() => setCopied(old => (old === column ? null : old)), 1600); }, () => {});
  const title = row.cells[nameColumn] || C.row(row.index);
  return (
    <>
      <div className="doc-scrim" aria-hidden="true" onClick={onClose} />
      <aside ref={panel} tabIndex={-1} className="doc-peek ph-peek csv-peek" role="dialog" aria-modal="false" aria-label={title} data-csv-peek={row.index}>
        <div className="doc-bar">
          <button type="button" className="doc-icon" aria-label={C.close} title={C.close} onClick={onClose}><X size={17} /></button>
          <span className="doc-bar__crumb ph-peek__name">{title}</span>
          <span className="doc-bar__end csv-peek__state" data-csv-state={state ?? ''}>{state === 'saving' ? C.saving : state === 'saved' ? C.saved : ''}</span>
        </div>
        <div className="ph-peek__body csv-peek__body">
          {table.statusColumn !== null && (
            <div className="csv-peek__field csv-peek__field--status">
              <span className="csv-peek__label" id={`csv-status-${row.index}`}>{table.columns[table.statusColumn]}</span>
              <StatusSelect table={table} value={row.cells[table.statusColumn]} label={`${C.status} · ${title}`} onPick={value => void write(row.index, [{ column: table.statusColumn!, value }])} />
            </div>
          )}
          {table.columns.map((column, at) => {
            if (at === table.statusColumn) return null;
            const value = valueOf(at), big = long.has(at), url = isUrl(row.cells[at]);
            const id = `csv-f-${row.index}-${at}`;
            const props = {
              id, value, 'data-csv-field': at,
              onChange: (event: { target: { value: string } }) => { const next = event.target.value; setDrafts(old => ({ ...old, [at]: next })); },
              onBlur: () => void commit(at),
            };
            return (
              <div key={at} className={`csv-peek__field${big ? ' csv-peek__field--long' : ''}`}>
                <label className="csv-peek__label" htmlFor={id}>{column}</label>
                <div className="csv-peek__control">
                  {big ? <textarea {...props} rows={Math.min(14, Math.max(3, value.split('\n').length + Math.ceil(value.length / 70)))}
                      onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) (event.target as HTMLTextAreaElement).blur(); }} />
                    : <input {...props} onKeyDown={event => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur(); }} />}
                  {big && <button type="button" className="doc-tb csv-peek__copy" data-csv-copy={at} onClick={() => copy(at)}><Copy size={15} aria-hidden="true" /><span>{copied === at ? C.copied : C.copy}</span></button>}
                  {url && <a className="doc-tb csv-peek__copy" href={row.cells[at].trim()} target="_blank" rel="noreferrer noopener" aria-label={C.openLink} title={C.openLink}><ExternalLink size={15} aria-hidden="true" /></a>}
                </div>
              </div>
            );
          })}
        </div>
      </aside>
    </>
  );
}
