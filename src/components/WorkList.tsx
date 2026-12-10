import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, Link2, LockKeyhole, Play, Plus, Star, Trash2, X } from 'lucide-react';
import type { CharacterFamily } from '../../shared/agents-team';
import type { MainAgentEntry } from '../../shared/main-agents';
import type { BoardRequest } from '../../shared/work-board';
import type { WorkAgent } from '../../shared/work';
import { AREA_IDS, type AreaId } from '../../shared/work-areas';
import { useI18n } from '../i18n';
import { usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';
import { splitPrivate } from '../lib/workAreas';
import type { AgentMark, ItemFacts, WorkBoardItem } from '../lib/workPage';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { copyText } from './Copy';
import { useUi } from '../state/ui';
import { workItemCopyId } from '../lib/contextMenuHelpers';
import { GithubMark } from './WorkSquare';
import { CardAgent, ProjectDot, StatusRing } from './WorkPro';
import { deletableTask, type TaskDeleteTarget } from './TodoMenu';

/* The Work List (15 Nov 2026): dense 42 px rows (status, title, project, agent and state, due, source), grouped like the Board. */

/** One item as the Board and the List show it. Built once per item in Work.tsx; filters, groups and counts read the same facts. */
export interface WorkItemView {
  key: string;
  item: WorkBoardItem;
  title: string;
  /** The status column: backlog, todo, active, review, done or other:<status>. */
  column: string;
  done: boolean;
  /** An open question to the owner: the orange edge. */
  waiting: boolean;
  projectId: string;
  projectName: string;
  agent: { lead: WorkAgent; helpers: WorkAgent[]; mark: AgentMark; name: string } | null;
  due: { words: string; late: boolean; today: boolean } | null;
  github: number | null;
  href: string;
  fields: unknown[];
  facts: ItemFacts;
}

export interface WorkListGroup {
  id: string;
  /** Already through the name gate (a local project's own title in his view). */
  title: string;
  /** A status ring, a project dot, or nothing. */
  ring?: string;
  dot?: string;
  items: WorkItemView[];
  folded?: boolean;
  onFold?: () => void;
  onAdd?: () => void;
  quick?: ReactNode;
  /** Group by project: the area and favourite controls of the former project groups. */
  project?: { area: AreaId | null; areaEditable: boolean; favourite: boolean };
}

export function WorkList({ groups, crew, family, observer, show, selected, onOpen, onToggle, onArea, onFavourite, onDelete, onRun }: {
  groups: WorkListGroup[];
  crew: MainAgentEntry[];
  family: CharacterFamily;
  observer: boolean;
  show: { project: boolean; source: boolean; due: boolean; agent: boolean };
  selected: string | null;
  onOpen: (item: WorkItemView) => void;
  onToggle: (row: BoardRequest) => void;
  onArea: (projectId: string, area: AreaId | null) => void;
  onFavourite: (projectId: string) => void;
  onDelete?: (target: TaskDeleteTarget) => void;
  onRun?: (item: WorkItemView) => void;
}) {
  const { t } = useI18n(), w = t.workPage, p = w.pro;
  const fr = t.locale.startsWith('fr');
  const privacy = usePrivacy();
  const { notify } = useUi();
  const [menu, setMenu] = useState<{ group: WorkListGroup; anchor: Anchor } | null>(null);
  const [rowMenu, setRowMenu] = useState<{ item: WorkItemView; del: TaskDeleteTarget | null; anchor: Anchor } | null>(null);
  const deleteTargetOf = (item: WorkItemView): TaskDeleteTarget | null => {
    if (observer || !onDelete) return null;
    if (item.item.kind === 'todo') return deletableTask(item.item.row.id, item.item.row.title, item.item.row.revision);
    return deletableTask(item.item.entry.ticket.id, item.item.entry.ticket.title);
  };
  const isPrivate = (item: WorkItemView) => !privacy.reveal && privateRow(item.fields);
  const lead = (item: WorkItemView) => {
    if (item.item.kind === 'todo' && item.item.row.kind === 'todo') {
      const row = item.item.row, checked = row.state === 'done';
      return <button type="button" role="checkbox" aria-checked={checked} aria-label={`${w.done}: ${row.title}`} disabled={observer}
        className={`wl-box${checked ? ' is-on' : ''}`} onClick={event => { event.preventDefault(); event.stopPropagation(); onToggle(row); }}>{checked && <Check size={12} />}</button>;
    }
    return <StatusRing column={item.column} />;
  };
  const showAct = !observer && !!onDelete;
  const cols = ['lead', 'title', ...(show.project ? ['proj'] : []), ...(show.agent ? ['agent'] : []), ...(show.due ? ['due'] : []), ...(show.source ? ['src'] : []), ...(showAct ? ['act'] : [])];
  return <div className="wp-list" data-cols={cols.join(' ')} style={{ '--wp-list-cols': cols.map(col => ({ lead: '22px', title: 'minmax(0, 1fr)', proj: '170px', agent: '240px', due: '110px', src: '76px', act: '28px' })[col]).join(' ') } as React.CSSProperties}>
    <div className="wp-lhead" aria-hidden="true">
      <span /><span>{p.columns.title}</span>
      {show.project && <span>{p.columns.project}</span>}
      {show.agent && <span>{p.columns.agent}</span>}
      {show.due && <span className="wp-lr__due">{p.columns.due}</span>}
      {show.source && <span>{p.columns.source}</span>}
      {showAct && <span />}
    </div>
    {groups.map(group => {
      const { shown, hidden } = splitPrivate(group.items, isPrivate);
      const fold = group.onFold;
      const label = <>
        {group.ring && <StatusRing column={group.ring} />}{group.dot && <ProjectDot id={group.dot} />}
        <span className="wp-lg__name">{group.title}</span><span className="wp-n">{group.items.length}</span>
      </>;
      return <section key={group.id} className={`wp-lg${group.folded ? ' is-folded' : ''}`} data-list-group={group.id} aria-label={group.title}>
        <div className="wp-lg__h">
          {fold ? <button type="button" className="wp-lg__fold" aria-expanded={!group.folded} onClick={fold}>
            {group.folded ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}{label}
          </button> : <span className="wp-lg__fold">{label}</span>}
          {group.project && !observer && <button type="button" className={`wl-fav${group.project.favourite ? ' is-on' : ''}`} aria-pressed={group.project.favourite}
            aria-label={w.favourite} onClick={() => onFavourite(group.id)}><Star size={13} fill={group.project.favourite ? 'currentColor' : 'none'} /></button>}
          {group.project && (group.project.areaEditable && !observer
            ? <button type="button" className="wl-area" aria-haspopup="menu" aria-label={w.setArea(group.title)}
              onClick={event => setMenu({ group, anchor: anchorOf(event.currentTarget) })}>{w.areas[group.project.area ?? 'to-sort']}</button>
            : <span className="wl-area">{w.areas[group.project.area ?? 'to-sort']}</span>)}
          <span className="wp-sp" />
          {group.folded && <span className="wp-lg__state">{p.folded}</span>}
          {group.onAdd && !group.folded && <button type="button" className="wp-ib" aria-label={p.addTo(group.title)} onClick={group.onAdd}><Plus size={15} aria-hidden="true" /></button>}
        </div>
        {!group.folded && <>
          {group.quick}
          {shown.map(item => {
            const del = deleteTargetOf(item);
            return <a key={item.key} href={item.href}
            className={`wp-lr${item.waiting ? ' has-you' : ''}${item.done ? ' is-done' : ''}${selected === item.key ? ' is-selected' : ''}`}
            data-work-card data-entry={item.key} {...(item.item.kind === 'ticket' ? { 'data-ticket': item.item.entry.ticket.id } : { 'data-request-id': item.item.row.id })}
            {...(del ? { 'data-todo-row': '' } : {})}
            {...(rowMenu?.item.key === item.key ? { 'data-menu-open': '' } : {})}
            onContextMenu={event => {
              if ((event.target as HTMLElement).closest('input, textarea, [contenteditable]')) return;
              event.preventDefault();
              event.stopPropagation();
              const keyboard = event.clientX === 0 && event.clientY === 0;
              setRowMenu({
                item,
                del,
                anchor: keyboard ? anchorOf(event.currentTarget) : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY },
              });
            }}
            onClick={event => { if (!event.metaKey && !event.ctrlKey && event.button === 0) { event.preventDefault(); onOpen(item); } }}>
            <span className="wp-lr__lead">{lead(item)}</span>
            <span className="wp-lr__t">{item.title}</span>
            {show.project && <span className="wp-lr__proj"><ProjectDot id={item.projectId} /><span>{item.projectName}</span></span>}
            {show.agent && <span className="wp-lr__agent">{item.agent
              ? <CardAgent lead={item.agent.lead} helpers={[]} mark={item.agent.mark} name={item.agent.name} crew={crew} family={family} />
              : <span className="wp-dash">—</span>}</span>}
            {show.due && <span className="wp-lr__due">{item.due
              ? <span className={`wp-due${item.due.late ? ' is-late' : item.due.today ? ' is-today' : ''}`}>{item.due.words}</span>
              : <span className="wp-dash">—</span>}</span>}
            {show.source && <span className="wp-lr__src">{item.github !== null ? <span className="wp-src"><GithubMark />#{item.github}</span> : p.sources.local}</span>}
            {showAct && <span className="wp-lr__act">{del ? <button type="button" className="item-delete-btn" data-delete-item="task" aria-label={w.todoMenu.deleteTask(del.title)} title={w.todoMenu.delete}
              onClick={event => { event.preventDefault(); event.stopPropagation(); onDelete!(del); }}><X size={14} aria-hidden="true" /></button> : null}</span>}
          </a>;
          })}
          {hidden > 0 && <div className="wl-private" role="note">
            <LockKeyhole size={14} aria-hidden="true" />
            <span><b>{w.privateItems(hidden)}</b><span className="wl-private__hint"> · {w.privateHint}</span></span>
            {!privacy.observer && <button type="button" className="wl-show" onClick={privacy.toggle}>{w.show}</button>}
          </div>}
        </>}
      </section>;
    })}
    {menu && <ActionMenu anchor={menu.anchor} label={w.setArea(menu.group.title)} onClose={() => setMenu(null)}
      entries={[...AREA_IDS, null].map(area => ({ kind: 'radio' as const, key: area ?? 'to-sort', label: w.areas[area ?? 'to-sort'],
        checked: menu.group.project?.area === area, onSelect: () => onArea(menu.group.id, area) }))} />}
    {rowMenu && (() => {
      const { item, del } = rowMenu;
      const copyId = workItemCopyId(item);
      const githubUrl = item.item.kind === 'ticket' && item.item.entry.ticket.source === 'github' ? item.item.entry.ticket.url : null;
      const entries: MenuEntry[] = [
        ...(!observer && onRun ? [
          {
            kind: 'item' as const,
            key: 'run-agent',
            label: fr ? 'Lancer avec un agent…' : 'Run with agent…',
            icon: <Play size={14} />,
            onSelect: () => onRun(item),
          },
          { kind: 'separator' as const, key: 'sep-run' },
        ] : []),
        { kind: 'item', key: 'open', label: fr ? 'Ouvrir' : 'Open', icon: <ExternalLink size={14} />, onSelect: () => onOpen(item) },
        ...(githubUrl ? [{
          kind: 'item' as const,
          key: 'github',
          label: p.openGithub,
          icon: <ExternalLink size={14} />,
          onSelect: () => { window.open(githubUrl, '_blank', 'noopener,noreferrer'); },
        }] : []),
        {
          kind: 'item',
          key: 'copy-link',
          label: p.copyLink,
          icon: <Link2 size={14} />,
          onSelect: () => {
            void copyText(new URL(item.href, window.location.origin).href).then(ok =>
              notify({ tone: ok ? 'success' : 'danger', title: m => (ok ? m.workPage.pro.linkCopied : m.workPage.pro.copyFailed) }),
            );
          },
        },
        {
          kind: 'item',
          key: 'copy-id',
          label: fr ? 'Copier l’ID' : 'Copy ID',
          icon: <Copy size={14} />,
          tag: copyId,
          tagMono: true,
          onSelect: () => {
            void copyText(copyId).then(ok =>
              notify({
                tone: ok ? 'success' : 'danger',
                title: ok ? (fr ? 'ID copié' : 'ID copied') : (m => m.workPage.pro.copyFailed),
              }),
            );
          },
        },
        ...(del && onDelete ? [
          { kind: 'separator' as const, key: 'sep-delete' },
          { kind: 'item' as const, key: 'delete', label: w.todoMenu.delete, icon: <Trash2 size={14} />, danger: true, onSelect: () => onDelete(del) },
        ] : []),
      ];
      return <ActionMenu anchor={rowMenu.anchor} align="start" label={w.todoMenu.taskMenu(item.title)} className="todo-menu" onClose={() => setRowMenu(null)} entries={entries} />;
    })()}
  </div>;
}
