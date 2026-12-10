import { ArrowUpRight, Circle, CircleCheck, CircleDashed, CircleSlash } from 'lucide-react';
import type { ReactNode } from 'react';
import { PrivateRows } from './PrivateRows';
import { PostponedLine, TodoLabel, TodoMenuHost, deletableTask, type TodoMenuTarget } from './TodoMenu';
import { useI18n } from '../i18n';
import { privateName } from '../lib/privateName';
import { isObserver } from '../lib/uiTelemetry';
import { navigate } from '../router';
import { withItem } from '../views/WorkItemPage';
import { parisDayOf, type AskedRow, type AskedState } from '../../shared/work-board';
import '../styles/work-asked.css';

/*
 * #337: Work › Asked. Every task he gave an agent, newest first, like Linear's "Created by me": one list, one row per
 * task, the same columns on every row. A to-do an agent recorded keeps his row menu (#336: retag, move to backlog,
 * close); a ticket opens on the Board's item page and on GitHub. The page filters, searches and scopes the rows.
 */

const STATE_ICON: Record<AskedState, ReactNode> = {
  open: <Circle size={15} aria-hidden="true" />,
  'in-progress': <CircleDashed size={15} aria-hidden="true" />,
  done: <CircleCheck size={15} aria-hidden="true" />,
  closed: <CircleSlash size={15} aria-hidden="true" />,
};

export interface AskedListProps {
  rows: AskedRow[];
  /** Before the filters: whether he has asked anything at all. */
  total: number;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onClear: (() => void) | null;
  /** The row's project, through the page's name gate; null: no project. */
  projectOf: (row: AskedRow) => string | null;
  /** The Work item key that opens the row's page in the peek. */
  itemKey: (row: AskedRow) => string;
  onChanged: () => void;
}

/** The row menu writes as the To-dos row it is. A ticket and a closed to-do have no menu. */
function target(row: AskedRow): TodoMenuTarget | null {
  if (row.kind !== 'todo' || row.revision === null || row.state === 'closed') return null;
  return { id: row.id, title: row.title, revision: row.revision, due: row.due, state: row.state === 'open' ? 'todo' : row.state,
    label: row.label, backlog: row.backlog };
}

export function AskedList({ rows, total, loading, failed, onRetry, onClear, projectOf, itemKey, onChanged }: AskedListProps) {
  const { t, f } = useI18n(), w = t.workPage, a = w.askedPage;
  const observer = isObserver();
  const now = new Date().toISOString(), today = parisDayOf(now);
  const when = (at: string) => parisDayOf(at) === today ? f.clockTime(at) : f.axisDay.format(new Date(at));
  if (failed) return <div className="wa-empty" role="alert">{w.unread} <button type="button" className="btn btn--ghost" onClick={onRetry}>{w.retry}</button></div>;
  if (loading) return <div className="wa-empty" role="status">{t.common.loading}</div>;
  if (!total) return <div className="wa-empty" role="status">{a.empty}</div>;
  return (
    <section className="wa" aria-label={a.label} data-asked-view="">
      <div className="wa-head" aria-hidden="true">
        <span />
        <span>{a.columns.title}</span>
        <span>{a.columns.label}</span>
        <span>{a.columns.project}</span>
        <span>{a.columns.agent}</span>
        <span>{a.columns.asked}</span>
        <span>{a.columns.state}</span>
        <span />
      </div>
      {!rows.length && <div className="wa-empty" role="status">{a.noMatch}{onClear && <> <button type="button" className="btn btn--ghost" onClick={onClear}>{w.clear}</button></>}</div>}
      <div className="wa-rows" role="list">
        <PrivateRows items={rows} fields={(row) => [row.title, row.ticket?.title, row.agent?.name]} atEnd>
          {(row) => {
            const project = projectOf(row), key = itemKey(row), number = row.ticket?.number;
            return (
              <TodoMenuHost key={row.id} item={observer ? null : target(row)} deletable={observer || row.state === 'closed' ? null : deletableTask(row.id, row.title, row.revision ?? undefined)} now={now} onChanged={onChanged}>
                {(menu) => (
                  <div className={`wa-row is-${row.state}`} role="listitem" data-asked-id={row.id} data-asked-kind={row.kind} data-asked-state={row.state} {...menu.rowProps}>
                    <span className="wa-state__ic" role="img" aria-label={a.states[row.state]}>{STATE_ICON[row.state]}</span>
                    <span className="wa-title">
                      {number !== null && number !== undefined && <span className="wa-tk">#{number}</span>}
                      <a className="wa-text" href={withItem(key)} onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                        event.preventDefault();
                        navigate(withItem(key));
                      }}>{row.title}</a>
                      {row.kind === 'ticket' && row.ticket?.url && (
                        <a className="wa-gh" href={row.ticket.url} target="_blank" rel="noreferrer" aria-label={a.openTicket(number ? `#${number}` : row.title)} title={a.openTicket(number ? `#${number}` : row.title)}>
                          <ArrowUpRight size={14} aria-hidden="true" />
                        </a>
                      )}
                      {row.backlog && row.state !== 'done' && row.state !== 'closed' && <span className="wa-bk">{a.backlog}</span>}
                    </span>
                    <span className="wa-label">{row.label ? <TodoLabel label={row.label} /> : <span className="wa-none">—</span>}</span>
                    <span className="wa-project">{project ?? <span className="wa-none">{w.noProject}</span>}</span>
                    <span className="wa-agent">{row.agent ? privateName(row.agent.name, 'agent') : '—'}</span>
                    <time className="wa-date" dateTime={row.askedAt} title={new Date(row.askedAt).toLocaleString()}>{when(row.askedAt)}</time>
                    <span className="wa-state">{a.states[row.state]}</span>
                    <span className="todo-row-acts">{menu.deleteButton}{menu.button ?? <span className="todo-more-slot" aria-hidden="true" />}</span>
                    {/* A phone shows the same facts on one line under the title. */}
                    <span className="wa-m"><span className="wa-m__in">
                      {row.label && <span><TodoLabel label={row.label} /></span>}
                      <span>{project ?? w.noProject}</span>
                      {row.agent && <span>{privateName(row.agent.name, 'agent')}</span>}
                      <span>{when(row.askedAt)}</span>
                      <span>{a.states[row.state]}</span>
                      {row.backlog && row.state !== 'done' && row.state !== 'closed' && <span>{a.backlog}</span>}
                    </span></span>
                    {row.postponed && <PostponedLine row={{ postponed: row.postponed, due: row.due, state: row.state === 'done' ? 'done' : 'todo' }} className="wa-sub todo-postponed" />}
                  </div>
                )}
              </TodoMenuHost>
            );
          }}
        </PrivateRows>
      </div>
    </section>
  );
}
