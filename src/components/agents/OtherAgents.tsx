import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, Ellipsis } from 'lucide-react';
import type { TeamNode } from '../../../shared/agents-team';
import type { RoutineSummary } from '../../../shared/workflow-details';
import { AgentCharacter } from './AgentCharacter';
import { PinToggle } from './PinToggle';
import { nodeName, useNodeFields, useTeam, useTeamWords } from './TeamContext';
import { stamp, ticketLine } from './agentWords';
import { chatPath } from './chatPath';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from '../ChatControls';
import { Dialog } from '../Dialog';
import { Link, paths } from '../../router';
import { useNow } from '../../lib/hooks';
import { usePrivacy } from '../../lib/privacy';
import { privateRow } from '../../lib/todayPage';
import { privateName } from '../../lib/privateName';
import { useWorkspace } from '../../state/workspace';
import { agentDisplayText } from '../../../shared/agents-team';
import { CHILDREN_OPEN, GROUP_PREVIEW, foldKey, groupByProject, nestByParent, projectIdentity, type Nested, type ProjectGroup } from '../../lib/agentProjects';

type Filter = 'detached' | 'recent' | 'elsewhere';
const FILTERS: Filter[] = ['detached', 'recent', 'elsewhere'];
type Tree = Nested<TeamNode>;
const times = (tree: Tree): number[] => [tree.at, ...tree.children.flatMap(times)];

/**
 * Conversations that are not on a main agent's team: one filter, then one fold per project (newest first),
 * sub-agents indented under their parent. Every row is shown here: active work never hides in a scratch fold.
 */
export function OtherAgents({ other, routines }: { other: ReactNode; routines: readonly RoutineSummary[] | undefined }) {
  const team = useTeam()?.data!, { snapshot, index } = useWorkspace(), { fr } = useTeamWords(), fields = useNodeFields(), privacy = usePrivacy(), now = useNow();
  const [filter, setFilter] = useState<Filter>(() => { try { const saved = localStorage.getItem('agents-other-filter'); return FILTERS.includes(saved as Filter) ? saved as Filter : 'detached'; } catch { return 'detached'; } });
  const [all, setAll] = useState(false), [links, setLinks] = useState(false);
  const [anchor, setAnchor] = useState<Anchor | null>(null), trigger = useRef<HTMLButtonElement>(null);
  const choose = (value: Filter) => { setFilter(value); try { localStorage.setItem('agents-other-filter', value); } catch { /* Session only. */ } };

  const detached = team.nodes.filter(n => !n.mainId && !n.ownerId && !n.background && (n.presence.state === 'working' || n.presence.state === 'waiting' || n.assignmentActive));
  const taken = new Set(detached.map(n => n.sessionId)), nodes = new Map(team.nodes.map(n => [n.sessionId, n]));
  const recent = (snapshot?.sessions ?? []).filter(s => { const n = nodes.get(s.id); return n && !n.mainId && !n.ownerId && !n.background && !taken.has(s.id) && !s.archived && s.lastActivityAt && now - Date.parse(s.lastActivityAt) < 7 * 86_400_000; })
    .sort((a, b) => Date.parse(b.lastActivityAt!) - Date.parse(a.lastActivityAt!)).map(s => nodes.get(s.id)!);
  const elsewhere = team.nodes.filter(n => !n.mainId && n.presence.state === 'elsewhere');
  const lists: Record<Filter, TeamNode[]> = { detached, recent, elsewhere };
  const labels: Record<Filter, string> = fr ? { detached: 'Sans agent principal', recent: 'Récentes', elsewhere: 'Ouvert ailleurs' } : { detached: 'Without a main agent', recent: 'Recent', elsewhere: 'Open elsewhere' };
  const at = (n: TeamNode) => index.sessions.get(n.sessionId)?.lastActivityAt ?? n.lastActivityAt ?? n.presence.since ?? null;
  // Private rows never reach a group: they stay one plain count at the foot. A group whose own name is private joins that count.
  const list = lists[filter], visible = list.filter(n => privacy.reveal || !privateRow(fields(n)));
  const trees = nestByParent(visible, n => n.sessionId, n => n.parentId, n => Date.parse(at(n) ?? '') || null);
  const groups = groupByProject(trees, { now, at: tree => tree.at || null, size: tree => tree.size, times,
    identity: tree => { const session = index.sessions.get(tree.item.sessionId); return projectIdentity({ name: session?.project?.name ?? tree.item.project, directory: session?.directory, root: session?.project?.root, source: session?.project?.source }); } });
  const privateGroup = (group: ProjectGroup<Tree>) => !privacy.reveal && privateRow([group.label]);
  const shown = groups.filter(group => !privateGroup(group));
  const hidden = list.length - visible.length + groups.filter(privateGroup).reduce((sum, group) => sum + group.count, 0);
  useEffect(() => { if (hidden) privacy.found(); }, [hidden, privacy.found]);

  const jobs = routines?.filter(r => r.id !== 'coach' && r.id !== 'tutor' && r.enabled !== false) ?? [];
  const running = jobs.filter(r => r.state === 'running' || r.state === 'retrying').length;
  const nextJob = jobs.map(r => r.schedule.nextAt).filter((at): at is string => Boolean(at) && Date.parse(at!) > now).sort()[0];
  const nextText = nextJob ? ` · ${fr ? 'prochaine' : 'next'} ${new Date(nextJob).toLocaleTimeString(fr ? 'fr-FR' : 'en-GB', { hour: '2-digit', minute: '2-digit' })}` : '';
  const entries: MenuEntry[] = [{ kind: 'item', key: 'all', label: fr ? 'Toutes les conversations' : 'All conversations', onSelect: () => setAll(true) },
    { kind: 'item', key: 'links', label: `${fr ? 'Liens non vérifiés' : 'Unverified links'} · ${team.warnings.length}`, disabled: !team.warnings.length, onSelect: () => setLinks(true) }];

  return <section className="team-other" aria-labelledby="team-other-title">
    <div className="team-other__head">
      <h2 id="team-other-title" className="team-band-title">{fr ? 'Autres agents' : 'Other agents'}</h2>
      <div className="team-segments" role="group" aria-label={fr ? 'Filtrer les autres agents' : 'Filter other agents'}>
        {FILTERS.map(value => <button key={value} type="button" className="team-segment" aria-pressed={filter === value} onClick={() => choose(value)}>{labels[value]}<span className="team-segment__count">{lists[value].length}</span></button>)}
      </div>
      <button ref={trigger} type="button" className="icon-btn team-other__menu" aria-haspopup="menu" aria-expanded={Boolean(anchor)} aria-label={fr ? 'Plus d’options · Autres agents' : 'More options · Other agents'} onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}><Ellipsis size={16} aria-hidden="true" /></button>
      {anchor ? <ActionMenu anchor={anchor} align="end" label={fr ? 'Autres agents' : 'Other agents'} entries={entries} onClose={focus => { setAnchor(null); if (focus) trigger.current?.focus(); }} /> : null}
    </div>
    <div className="other-groups">
      {shown.map(group => <OtherGroup key={`${filter}:${group.key}`} group={group} at={at} />)}
      {!list.length ? <p className="agent-rows agent-rows__empty">{fr ? 'Aucune conversation ici.' : 'No conversation here.'}</p> : null}
    </div>
    <div className="team-other__foot">
      {hidden ? (privacy.observer ? <span className="tile-quiet">{hidden} {fr ? (hidden === 1 ? 'privée' : 'privées') : 'private'}</span>
        : <button type="button" className="tile-quiet tile-quiet--button" onClick={privacy.toggle}>{hidden} {fr ? (hidden === 1 ? 'privée' : 'privées') : 'private'}</button>) : null}
      <Link className="team-jobs-line" to={paths.workflows()}>{routines ? `${running} ${fr ? 'en cours' : 'running'}${nextText} · ${fr ? 'Routines' : 'Workflows'}` : (fr ? 'État indisponible · Routines' : 'Status unavailable · Workflows')}</Link>
    </div>
    {all ? <Dialog open size="lg" className="tile-all-sheet" title={fr ? 'Toutes les conversations' : 'All conversations'} onClose={() => setAll(false)}><div className="dialog__body">{other}</div></Dialog> : null}
    {links ? <Dialog open className="tile-all-sheet" title={fr ? 'Liens non vérifiés' : 'Unverified links'} onClose={() => setLinks(false)}><div className="dialog__body">{team.warnings.map(warning => <p key={warning}>{warning}</p>)}</div></Dialog> : null}
  </section>;
}

/** One project: a fold with its count; the newest conversations first, then "N more". */
function OtherGroup({ group, at }: { group: ProjectGroup<Tree>; at: (n: TeamNode) => string | null }) {
  const { fr } = useTeamWords(), [more, setMore] = useState(false);
  const storage = `agents-fold:other-group:${foldKey(group.key)}`;
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(storage) !== 'closed'; } catch { return true; } });
  const toggle = () => setOpen(value => { try { localStorage.setItem(storage, value ? 'closed' : 'open'); } catch { /* Session only. */ } return !value; });
  const name = privateName(agentDisplayText(group.label, fr ? 'Sans projet' : 'No project'));
  const rows = more ? group.items : group.items.slice(0, GROUP_PREVIEW), rest = group.items.length - rows.length;
  return <section className="other-group" data-project-group="">
    <button type="button" className="other-group__head" aria-expanded={open} onClick={toggle}>
      <ChevronRight size={16} className="other-group__chevron" aria-hidden="true" /><span className="other-group__name">{name}</span><span className="other-group__count">{group.count}</span>
    </button>
    {open ? <>
      <ul className="agent-rows">{rows.map(tree => <OtherRow key={tree.item.sessionId} tree={tree} at={at} />)}</ul>
      {rest > 0 || more ? <button type="button" className="tile-link other-group__more" onClick={() => setMore(value => !value)}>{more ? (fr ? 'Afficher moins' : 'Show less') : `${rest} ${fr ? 'de plus' : 'more'}`}</button> : null}
    </> : null}
  </section>;
}

/** A conversation, its sub-agents indented below it: open up to three, folded behind one line above that. */
function OtherRow({ tree, at, sub = false }: { tree: Tree; at: (n: TeamNode) => string | null; sub?: boolean }) {
  const team = useTeam()?.data!, { index } = useWorkspace(), { fr } = useTeamWords(), now = useNow(), n = tree.item;
  const many = tree.children.length > CHILDREN_OPEN;
  const [open, setOpen] = useState(!many);
  const meta = n.ticket ? ticketLine(n, fr) : null;
  return <li className={`agent-node${sub ? ' agent-node--sub' : ''}`}>
    <div className="agent-row">
      <Link className="agent-row__open" to={chatPath(n)}>
        <AgentCharacter appearance={n.appearance} family={team.family} state={n.presence.state} helper size={sub ? 24 : 30} />
        <span className="agent-row__col"><span className="agent-row__name">{nodeName(n)}</span>{meta ? <span className="agent-row__meta">{meta}</span> : null}</span>
        <time className="agent-row__time">{stamp(at(n), now, fr)}</time>
      </Link>
      {many ? <button type="button" className="agent-row__sub" aria-expanded={open} onClick={() => setOpen(value => !value)}
        aria-label={fr ? `${tree.children.length} sous-agents de ${nodeName(n)}` : `${tree.children.length} sub-agents of ${nodeName(n)}`}>
        <ChevronRight size={13} className="rail-chevron" aria-hidden="true" />{tree.children.length}
      </button> : null}
      <PinToggle session={index.sessions.get(n.sessionId) ?? null} name={nodeName(n)} />
    </div>
    {tree.children.length && open ? <ul className="agent-rows agent-rows--sub">{tree.children.map(child => <OtherRow key={child.item.sessionId} tree={child} at={at} sub />)}</ul> : null}
  </li>;
}
