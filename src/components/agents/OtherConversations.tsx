import { pathPastHome } from '../../lib/rooms';
import { useMemo, useState, type ReactNode } from 'react';
import { Ellipsis, Eye, EyeOff } from 'lucide-react';
import type { AgentSession } from '../../../shared/contracts';
import { agentDisplayText } from '../../../shared/agents-team';
import type { ChatQuery } from '../../lib/agentQuery';
import { buildChatModel, desktopRuns, interactionTime, preferCurrentRuns, type ChatNode } from '../../lib/chats';
import { SCRATCH_KEY, foldKey, groupByProject, projectIdentity } from '../../lib/agentProjects';
import { useNow } from '../../lib/hooks';
import { folderTails, lineageOf } from '../../lib/roster';
import { agentName, agentNamesRaw } from '../../lib/agents';
import { providerName } from '../../lib/sessions';
import { useWorkspace } from '../../state/workspace';
import { useI18n } from '../../i18n';
import { usePrivacy } from '../../lib/privacy';
import { privateName } from '../../lib/privateName';
import { Link } from '../../router';
import { ChatMenu, RenameField, useChatActions } from '../ChatActions';
import { ChatSearch, FilterButton, FilterChips, anchorOf, type Anchor } from '../ChatControls';
import { Select } from '../Select';
import { PrivateGroup, PrivateRows } from '../PrivateRows';
import { privateRow } from '../../lib/todayPage';
import { GroupRows } from '../../views/Rooms';
import { TeamFold, TeamStatus, useTeam, useTeamWords } from './TeamContext';
import { PinToggle } from './PinToggle';
import { applyRailHidden, hiddenGroupKey, useRailHidden, withoutHidden } from '../../lib/railHidden';
import { ActionMenu } from '../ChatControls';
import { isObserver } from '../../lib/uiTelemetry';
import { paths } from '../../router';

const QUICK_PROVIDERS = ['all', 'claude', 'codex', 'gemini'] as const;
const QUICK_ACTIVITY = ['all', 'state:waiting', 'state:working'] as const;

function countMatches(nodes: ChatNode[]): number {
  return nodes.reduce((total, node) => total + Number(!node.context) + countMatches(node.children), 0);
}

/**
 * The archive is secondary. Organisation and native actions remain the existing shared controls.
 * Three folds (#278): "Other conversations" (his chats), "Background jobs" (runs the Board launched; never counted
 * as his) and "Hidden" (what he hid from the rail, to show again). Hiding is per Board and display only.
 */
export function OtherConversations({ chat, selectedId, groupId = null }: { chat: ChatQuery; selectedId: string | null; groupId?: string | null }) {
  const { snapshot, index } = useWorkspace(), { t } = useI18n(), privacy = usePrivacy();
  const team = useTeam()?.data, { fr } = useTeamWords(), actions = useChatActions();
  const [menu, setMenu] = useState<{ session: AgentSession; anchor: Anchor } | null>(null), [renaming, setRenaming] = useState<string | null>(null);
  const [limit, setLimit] = useState(40);
  const sessions = useMemo(() => {
    // A running Board job stays under Background jobs: it is never shown as a conversation without a main agent.
    const owned = new Set(team?.nodes.filter(n => n.mainId || n.ownerId || (!n.background && (n.presence.state === 'working' || n.presence.state === 'waiting' || n.assignmentActive))).map(n => n.sessionId));
    return (snapshot?.sessions ?? []).filter(s => !owned.has(s.id));
  }, [snapshot, team]);
  const lineage = useMemo(() => lineageOf(sessions, index.sessions), [sessions, index]);
  const model = useMemo(() => buildChatModel({ sessions: preferCurrentRuns(sessions, lineage, desktopRuns(sessions)), lineage,
    needsOf: session => team?.nodes.find(n => n.sessionId === session.id)?.cardIds.length ?? 0, providerLabel: session => providerName(session.provider, t), keep: new Set() }, chat.filters, folderTails(sessions.map(s => s.directory))), [sessions, lineage, team, t, chat.filters, privacy.revision, privacy.reveal]);
  const now = useNow();
  /*
   * One group per project: the configured Board project, else the repository or folder. Scratch, temporary and
   * one-off folders gone quiet fold into one closed "Scratch & one-off" group at the bottom.
   */
  const groups = useMemo(() => {
    if (chat.filters.group !== 'project') return model.groups.map(group => ({ key: group.key, label: group.name, nodes: group.nodes, count: group.nodes.length, fold: `project:${foldKey(group.key)}` }));
    const tree = (node: ChatNode): ChatNode[] => [node, ...node.children.flatMap(tree)];
    const time = (node: ChatNode) => interactionTime(node.session) ?? (Date.parse(node.session.lastActivityAt ?? '') || null);
    return groupByProject(model.groups.flatMap(group => group.nodes), {
      now, foldNoise: true, order: chat.filters.sort === 'name' ? 'name' : 'latest',
      identity: node => projectIdentity({ name: node.session.project?.name, directory: node.session.directory, root: node.session.project?.root, source: node.session.project?.source }),
      at: node => Math.max(0, ...tree(node).map(row => time(row) ?? 0)) || null, size: node => tree(node).length, times: node => tree(node).map(time),
    }).map(group => ({ key: group.key, label: group.label, nodes: group.items, count: group.count, fold: `project:${foldKey(group.key)}` }));
  }, [model, chat.filters.group, chat.filters.sort, now]);
  const hiddenStore = useRailHidden(), observer = isObserver();
  const [groupMenu, setGroupMenu] = useState<{ key: string; label: string | null; anchor: Anchor } | null>(null);
  // Hidden groups and conversations leave the rail whole, with their sub-agents; the rest stays where it was.
  const view = useMemo(() => {
    const ids = new Set(hiddenStore.items.filter(item => item.kind === 'conversation').map(item => item.key));
    const shown = applyRailHidden(groups, hiddenStore.items), pinned = withoutHidden(model.pinned, ids), jobs = withoutHidden(model.scheduled?.nodes ?? [], ids);
    return { ...shown, pinned: pinned.nodes, jobs: jobs.nodes, hiddenRows: [...pinned.removed, ...shown.hiddenRows, ...jobs.removed], jobsHidden: jobs.count };
  }, [groups, model, hiddenStore.items]);
  const scratch = view.groups.find(group => group.key === SCRATCH_KEY);
  const otherCount = countMatches(view.pinned) + view.groups.reduce((count, group) => count + countMatches(group.nodes), 0);
  const jobsCount = Math.max(0, model.scheduledTotal - view.jobsHidden);
  const hiddenItems = view.hiddenGroups.length + view.hiddenRows.length;
  const groupAction = (key: string, label: string | null) => <button type="button" className="icon-btn team-fold__more" aria-haspopup="menu" aria-expanded={groupMenu?.key === key} aria-label={`${fr ? 'Actions du groupe' : 'Group actions'} · ${label ?? (fr ? 'Sans projet' : 'No project')}`}
    onClick={event => setGroupMenu({ key, label, anchor: anchorOf(event.currentTarget) })}><Ellipsis size={16} aria-hidden="true" /></button>;
  const fields = (row: ChatNode) => [...agentNamesRaw(row.session), pathPastHome(row.session.directory), row.session.project?.name];
  const renderRows = (nodes: ChatNode[]): ReactNode => <ul className="other-rows"><PrivateRows items={nodes} fields={fields} atEnd as="li" limit={limit}>{row => {
    const session = row.session, node = team?.nodes.find(n => n.sessionId === session.id), name = agentDisplayText(agentName(session));
    return <li key={session.id}><div className={`other-row${selectedId === session.id ? ' is-selected' : ''}`}>
      {renaming === session.id ? <RenameField session={session} onSave={value => actions.rename(session, value)} onDone={() => setRenaming(null)} /> : <Link to={chat.pathFor(session.id, chat.query)}><span>{name}</span><TeamStatus presence={node?.presence ?? { state: 'ready', evidence: null, observedAt: null, since: null, location: null, detail: 'Live activity is not available.' }} />{model.disambiguation.get(session.id) ? <small>{privateName(agentDisplayText(model.disambiguation.get(session.id)))}</small> : null}</Link>}
      <PinToggle session={session} name={name} />
      <button type="button" className="icon-btn" aria-label={`${fr ? 'Actions' : 'Actions'} · ${name}`} onClick={event => setMenu({ session, anchor: anchorOf(event.currentTarget) })}><Ellipsis size={18} /></button>
    </div>{row.children.length ? <TeamFold name={`children:${session.id}`} label={fr ? 'Conversations liées' : 'Related conversations'} count={row.children.length}>{renderRows(row.children)}</TeamFold> : null}</li>;
  }}</PrivateRows>{nodes.length > limit ? <li><button className="btn btn--ghost" onClick={() => setLimit(value => value + 40)}>{fr ? 'Afficher davantage' : 'Show more'}</button></li> : null}</ul>;
  return <><TeamFold name="other" label={fr ? 'Autres conversations' : 'Other conversations'} count={otherCount}>
    <div className="other-tools"><ChatSearch value={chat.filters.q} onChange={q => chat.setFilters({ q })} onArrowDown={() => document.querySelector<HTMLElement>('.other-rows a')?.focus()} />
      <FilterButton filters={chat.filters} setFilters={chat.setFilters} sessions={sessions}>
        <label>{fr ? 'Grouper par' : 'Group by'}<Select value={chat.filters.group} onChange={event => chat.setFilters({ group: event.target.value as typeof chat.filters.group })}><option value="project">{fr ? 'Projet' : 'Project'}</option><option value="state">{fr ? 'État' : 'State'}</option><option value="none">{fr ? 'Aucun' : 'None'}</option></Select></label>
        <label>{fr ? 'Trier par' : 'Sort by'}<Select value={chat.filters.sort} onChange={event => chat.setFilters({ sort: event.target.value as typeof chat.filters.sort })}><option value="interaction">{fr ? 'Activité récente' : 'Recent activity'}</option><option value="name">{fr ? 'Nom' : 'Name'}</option></Select></label>
      </FilterButton></div>
    <div className="other-quick-filters" role="group" aria-label={t.chats.filters.provider}>
      {QUICK_PROVIDERS.map(provider => <button key={provider} type="button" aria-pressed={chat.filters.provider === provider}
        onClick={() => chat.setFilters({ provider })}>{provider === 'all' ? t.chats.filters.all : provider === 'claude' ? t.chats.filters.claudeShort : providerName(provider, t)}</button>)}
    </div>
    <div className="other-quick-filters" role="group" aria-label={t.chats.filters.live}>
      {QUICK_ACTIVITY.map(live => <button key={live} type="button" aria-pressed={chat.filters.live === live}
        onClick={() => chat.setFilters({ live })}>{live === 'all' ? t.chats.filters.all : live === 'state:waiting' ? t.chats.filters.waiting : t.chats.filters.activeNow}</button>)}
    </div>
    <FilterChips filters={chat.filters} setFilters={chat.setFilters} sessions={sessions} showProvider={chat.filters.provider === 'other'} />
    {view.pinned.length ? <TeamFold name="pinned" label={fr ? 'Épinglées' : 'Pinned'} initial count={view.pinned.length}>{renderRows(view.pinned)}</TeamFold> : null}
    <TeamFold name="groups" label={fr ? 'Groupes' : 'Groups'} initial><GroupRows currentId={groupId} /></TeamFold>
    {view.groups.filter(group => group.key !== SCRATCH_KEY).map(group => privateRow([group.label]) && !privacy.reveal ? <PrivateGroup key={group.key} count={group.count} />
      : <TeamFold key={group.key} name={group.fold} label={privateName(agentDisplayText(group.label, fr ? 'Sans projet' : 'No project'))} initial count={group.count}
        action={chat.filters.group === 'project' ? groupAction(group.key, group.label) : undefined}>{renderRows(group.nodes)}</TeamFold>)}
    {scratch ? <TeamFold name="project:scratch" className="team-fold--scratch" label={fr ? 'Essais et ponctuels' : 'Scratch & one-off'} count={scratch.count} forceOpen={model.filtering}
      action={groupAction(SCRATCH_KEY, fr ? 'Essais et ponctuels' : 'Scratch & one-off')}>{renderRows(scratch.nodes)}</TeamFold> : null}
    {!otherCount ? <p className="team-secondary">{fr ? 'Aucune conversation correspondante.' : 'No matching conversations.'}</p> : null}
  </TeamFold>
    <TeamFold name="background-jobs" label={fr ? 'Tâches de fond' : 'Background jobs'} count={jobsCount}>
      {view.jobs.length ? renderRows(view.jobs) : <p className="team-secondary">{fr ? 'Aucune tâche récente.' : 'No recent job.'}</p>}
      <Link className="team-jobs-line rail-jobs-line" to={paths.workflows()}>{fr ? 'Routines' : 'Workflows'}</Link>
    </TeamFold>
    {hiddenItems ? <TeamFold name="rail-hidden" className="team-fold--hidden" label={fr ? 'Masquées' : 'Hidden'} count={hiddenItems}>
      <ul className="other-rows rail-hidden">
        {view.hiddenGroups.map(group => { const name = group.key === SCRATCH_KEY ? (fr ? 'Essais et ponctuels' : 'Scratch & one-off') : privateRow([group.label]) && !privacy.reveal ? (fr ? 'Groupe privé' : 'Private group') : privateName(agentDisplayText(group.label, fr ? 'Sans projet' : 'No project')); return <li key={`g:${group.key}`}><div className="other-row rail-hidden__row">
          <span className="rail-hidden__name">{name}<small>{fr ? `Groupe · ${group.count}` : `Group · ${group.count}`}</small></span>
          <ShowAgain name={name} disabled={observer} onShow={() => void hiddenStore.show({ key: `group:${group.key}`, kind: 'group' })} />
        </div></li>; })}
        <PrivateRows items={view.hiddenRows} fields={fields} atEnd as="li">{row => { const name = agentDisplayText(agentName(row.session)); return <li key={row.session.id}><div className="other-row rail-hidden__row">
          <Link to={chat.pathFor(row.session.id, chat.query)}><span>{name}</span>{row.children.length ? <small>{fr ? `et ${row.children.length} liée${row.children.length > 1 ? 's' : ''}` : `and ${row.children.length} related`}</small> : null}</Link>
          <ShowAgain name={name} disabled={observer} onShow={() => void hiddenStore.show({ key: row.session.id, kind: 'conversation' })} />
        </div></li>; }}</PrivateRows>
      </ul>
    </TeamFold> : null}
    {menu ? <ChatMenu session={menu.session} link={lineage.parentOf.get(menu.session.id) ?? null} anchor={menu.anchor} onClose={() => setMenu(null)} actions={actions} query={chat.query} onRename={() => setRenaming(menu.session.id)} view="list" pathFor={chat.pathFor}
      onHide={() => void hiddenStore.hideConversation(menu.session.id)} /> : null}
    {groupMenu ? <ActionMenu anchor={groupMenu.anchor} label={fr ? 'Actions du groupe' : 'Group actions'} onClose={() => setGroupMenu(null)}
      entries={[{ kind: 'item', key: 'hide', label: fr ? 'Masquer le groupe' : 'Hide group', icon: <EyeOff size={14} />, note: fr ? 'Rangé dans Masquées, en bas de la liste.' : 'Hidden at the bottom of the list.', disabled: observer, onSelect: () => void hiddenStore.hideGroup(groupMenu.key, groupMenu.label) }]} /> : null}
    <p className="sr-only" role="status">{actions.announcement}</p>
    {hiddenStore.failed && hiddenStore.loaded ? <p className="team-secondary" role="status">{fr ? 'Masquage non enregistré. Réessayez.' : 'Hiding was not saved. Try again.'}</p> : null}
  </>;
}

/** One quiet control per hidden row: it shows the row again where it was. */
function ShowAgain({ name, onShow, disabled }: { name: string; onShow: () => void; disabled: boolean }) {
  const { fr } = useTeamWords();
  return <button type="button" className="btn btn--ghost rail-hidden__show" disabled={disabled} aria-label={`${fr ? 'Réafficher' : 'Show again'} · ${name}`} onClick={onShow}>
    <Eye size={15} aria-hidden="true" />{fr ? 'Réafficher' : 'Show'}
  </button>;
}
