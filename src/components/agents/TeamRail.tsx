import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  FolderOpen,
  GitBranch,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  X,
} from 'lucide-react';
import { AgentCharacter } from './AgentCharacter';
import { TeamFold, nodeName, nodePath, useNodeFields, useTeam, useTeamWords } from './TeamContext';
import { TeamTree } from './TeamTree';
import { AgentTreeList, RailHelpers, RailRow, type RailExpandCommand } from './RailHelpers';
import { PrivateRows } from '../PrivateRows';
import { Link, paths } from '../../router';
import { useT3Overview } from '../../lib/t3Timeline';
import { usePrivacy } from '../../lib/privacy';
import { privateRow } from '../../lib/todayPage';
import {
  AGENT_RAIL_ACTIVE_KEY,
  AGENT_RAIL_NESTED_KEY,
  AGENT_RAIL_VIEWS,
  buildAgentForest,
  collectAncestorIds,
  filterAgentForest,
  forestContainsId,
  forestHasNestedChildren,
  groupAgentsByProject,
  isActiveNode,
  nodeMatchesQuery,
  readRailBool,
  readRailView,
  writeRailBool,
  writeRailView,
  type AgentProjectGroup,
  type AgentRailView,
} from '../../lib/agentHierarchy';
import '../../styles/agent-thread.css';

/**
 * The rail beside one conversation. It scrolls on its own and never makes the page longer.
 * Supports 3 switchable views (`Par projet`, `Arbre`, `Équipe`), recursive sub-agent nesting
 * (sub-agent inside sub-agent at arbitrary depth), and live/all filtering.
 */

const PROJECT_PAGE_SIZE = 12;
const TREE_PAGE_SIZE = 24;

function RailT3Threads({ onNavigate, initial = true }: { onNavigate?: () => void; initial?: boolean }) {
  const { fr } = useTeamWords();
  const { read } = useT3Overview();
  const overview = read.status === 'ready' ? read.view : null;
  if (!overview || overview.engine.state !== 'connected') return null;
  const active = overview.threads.filter(t => !t.archived);
  if (!active.length) return null;
  const sorted = [...active].sort((a, b) => Number(b.working || b.waitingForApproval) - Number(a.working || a.waitingForApproval));
  const running = active.filter(t => t.working || t.waitingForApproval).length;
  const shown = sorted.slice(0, 8);
  return (
    <TeamFold
      name="t3-threads"
      label={running ? (fr ? `Threads T3 · ${running} actif${running > 1 ? 's' : ''}` : `T3 Threads · ${running} live`) : (fr ? 'Threads T3' : 'T3 Threads')}
      count={active.length}
      initial={initial}
    >
      <ul className="rail-t3-list">
        <PrivateRows items={shown} fields={th => [th.title, th.projectName]} atEnd as="li">
          {th => (
            <li key={th.id}>
              <Link to={paths.t3Studio(th.id)} className="rail-t3-row" onClick={onNavigate}>
                <span className={`rail-t3-dot is-${th.waitingForApproval ? 'waiting' : th.working ? 'working' : 'idle'}`} aria-hidden="true" />
                <span className="rail-t3-body">
                  <span className="rail-t3-title">{th.title}</span>
                  {th.projectName ? <span className="rail-t3-project">{th.projectName}</span> : null}
                </span>
              </Link>
            </li>
          )}
        </PrivateRows>
      </ul>
      {active.length > shown.length ? (
        <Link to={paths.t3Studio()} className="rail-t3-more" onClick={onNavigate}>
          {fr ? `Tous les threads T3 (${active.length}) →` : `All T3 threads (${active.length}) →`}
        </Link>
      ) : null}
    </TeamFold>
  );
}

function ProjectGroupSection({
  group,
  selectedId,
  onNavigate,
  defaultOpen,
  forceOpen,
  expandCommand,
}: {
  group: AgentProjectGroup;
  selectedId: string | null;
  onNavigate?: () => void;
  defaultOpen: boolean;
  forceOpen: boolean;
  expandCommand?: RailExpandCommand;
}) {
  const { fr } = useTeamWords();
  const hasSelected = useMemo(() => forestContainsId(group.roots, selectedId), [group.roots, selectedId]);
  const ancestors = useMemo(() => collectAncestorIds(group.roots, selectedId), [group.roots, selectedId]);
  const [open, setOpen] = useState(() => defaultOpen || hasSelected);
  const [limit, setLimit] = useState(PROJECT_PAGE_SIZE);

  useEffect(() => {
    if (hasSelected) setOpen(true);
  }, [hasSelected]);

  useEffect(() => {
    if (!expandCommand || expandCommand.seq === 0) return;
    if (expandCommand.mode === 'expanded') setOpen(true);
    else if (expandCommand.mode === 'collapsed') setOpen(false);
  }, [expandCommand]);

  const expanded = forceOpen || open;

  const selectedIndex = useMemo(
    () => (selectedId ? group.roots.findIndex(r => r.node.sessionId === selectedId || ancestors.has(r.node.sessionId)) : -1),
    [group.roots, selectedId, ancestors],
  );
  const effectiveLimit = Math.max(limit, selectedIndex + 1);
  const visibleRoots = group.roots.slice(0, effectiveLimit);
  const remaining = group.roots.length - visibleRoots.length;

  return (
    <section className={`rail-proj${group.activeCount > 0 ? ' is-live' : ''}${group.isScratch ? ' is-scratch' : ''}`}>
      <button
        type="button"
        className="rail-proj__head"
        aria-expanded={expanded}
        onClick={() => setOpen(v => !v)}
      >
        <ChevronRight size={14} className="rail-chevron" aria-hidden="true" />
        <span className="rail-proj__icon" aria-hidden="true">
          {group.isPrivate ? <Lock size={14} /> : expanded ? <FolderOpen size={15} /> : <Folder size={15} />}
        </span>
        <span className="rail-proj__name">{group.label}</span>
        {group.activeCount > 0 ? (
          <span className="rail-proj__live" title={fr ? `${group.activeCount} actif${group.activeCount > 1 ? 's' : ''}` : `${group.activeCount} active`}>
            <span className="rail-live-dot" aria-hidden="true" />
            {group.activeCount}
          </span>
        ) : null}
        <span className="rail-count">{group.totalCount}</span>
      </button>
      {expanded ? (
        <div className="rail-proj__body">
          <AgentTreeList
            items={visibleRoots}
            selectedId={selectedId}
            ancestors={ancestors}
            onNavigate={onNavigate}
            forceExpand={forceOpen}
            expandCommand={expandCommand}
          />
          {remaining > 0 ? (
            <button
              type="button"
              className="rail-fold__more"
              onClick={() => setLimit(v => v + PROJECT_PAGE_SIZE)}
            >
              {fr ? `Afficher ${Math.min(PROJECT_PAGE_SIZE, remaining)} de plus` : `Show ${Math.min(PROJECT_PAGE_SIZE, remaining)} more`}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function TeamRail({ selectedId, other, onNavigate }: { selectedId: string | null; other: ReactNode; onNavigate?: () => void }) {
  const team = useTeam()?.data, fields = useNodeFields(), { fr } = useTeamWords(), privacy = usePrivacy();
  const collapsible = !onNavigate;
  const [collapsed, setCollapsed] = useState(() => { try { return collapsible && localStorage.getItem('agents-rail') === 'collapsed'; } catch { return false; } });
  const [view, setView] = useState<AgentRailView>(readRailView);
  const [nested, setNested] = useState<boolean>(() => readRailBool(AGENT_RAIL_NESTED_KEY, true));
  const [activeOnly, setActiveOnly] = useState<boolean>(() => readRailBool(AGENT_RAIL_ACTIVE_KEY, false));
  const [query, setQuery] = useState('');
  const [treeLimit, setTreeLimit] = useState(TREE_PAGE_SIZE);
  const [expandCommand, setExpandCommand] = useState<RailExpandCommand>({ mode: 'auto', seq: 0 });

  const toggle = () => setCollapsed(value => {
    try { localStorage.setItem('agents-rail', value ? 'open' : 'collapsed'); } catch { /* Session only. */ }
    return !value;
  });
  const chooseView = (next: AgentRailView) => {
    setView(next);
    writeRailView(next);
  };
  const toggleNested = () => setNested(v => {
    const next = !v;
    writeRailBool(AGENT_RAIL_NESTED_KEY, next);
    return next;
  });
  const toggleActiveOnly = () => setActiveOnly(v => {
    const next = !v;
    writeRailBool(AGENT_RAIL_ACTIVE_KEY, next);
    return next;
  });
  const toggleExpandAll = () => setExpandCommand(prev => ({
    mode: prev.mode === 'expanded' ? 'collapsed' : 'expanded',
    seq: prev.seq + 1,
  }));

  const nonBg = useMemo(() => (team?.nodes ?? []).filter(n => !n.background), [team?.nodes]);

  const projectGroups = useMemo(
    () => groupAgentsByProject(nonBg, {
      nested,
      activeOnly,
      query,
      reveal: privacy.reveal,
      isPrivateProject: raw => privateRow([raw]),
      privateLabel: fr ? 'Projet privé' : 'Private project',
      unassignedLabel: fr ? 'Sans projet' : 'No project',
      scratchLabel: fr ? 'Brouillons & tests' : 'Scratch & runs',
    }),
    [nonBg, nested, activeOnly, query, privacy.reveal, fr],
  );

  const globalForest = useMemo(() => {
    let forest = buildAgentForest(nonBg, { nested, fallbackToOwner: true });
    if (activeOnly) forest = filterAgentForest(forest, isActiveNode);
    if (query.trim()) {
      forest = filterAgentForest(forest, node => nodeMatchesQuery(node, query, {
        reveal: privacy.reveal,
        isPrivateProject: raw => privateRow([raw]),
      }));
    }
    return forest;
  }, [nonBg, nested, activeOnly, query, privacy.reveal]);

  const globalAncestors = useMemo(() => collectAncestorIds(globalForest, selectedId), [globalForest, selectedId]);

  if (!team) return <p role="status">{fr ? 'Lecture de l’équipe…' : 'Reading the team…'}</p>;
  const mains = team.directory.entries.flatMap(entry => team.nodes.find(n => n.mainId === entry.id) ?? []);
  const current = team.nodes.find(n => n.sessionId === selectedId), root = current?.ownerId ?? current?.sessionId;
  const helpers = team.nodes.filter(n => n.ownerId === root && !n.mainId && !n.background);
  const detached = team.nodes.filter(n => !n.mainId && !n.ownerId && !n.background && (n.presence.state === 'working' || n.presence.state === 'waiting' || n.assignmentActive));
  const label = collapsed ? (fr ? 'Afficher l’équipe' : 'Show the team') : (fr ? 'Masquer l’équipe' : 'Hide the team');
  const toggleButton = collapsible ? <button type="button" className="rail-collapse" onClick={toggle} aria-expanded={!collapsed} aria-label={label} title={label}>
    {collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
  </button> : null;

  if (collapsed) return <div className="team-rail is-collapsed">{toggleButton}<ul className="rail-strip"><PrivateRows items={mains} fields={fields} atEnd as="li">{node => <li key={node.sessionId}>
    <Link to={nodePath(node)} className={selectedId === node.sessionId ? 'is-selected' : undefined} aria-label={nodeName(node)} title={nodeName(node)}>
      <AgentCharacter appearance={node.appearance} family={team.family} state={node.presence.state} size={34} />
    </Link>
  </li>}</PrivateRows></ul></div>;

  const owner = root ? team.nodes.find(n => n.sessionId === root) : undefined;
  const activeTotal = nonBg.filter(isActiveNode).length;
  const searching = query.trim().length > 0;
  const viewLabels: Record<AgentRailView, string> = {
    project: fr ? 'Par projet' : 'By project',
    tree: fr ? 'Arbre' : 'Tree',
    team: fr ? 'Équipe' : 'Team',
  };

  const canToggleExpand = view === 'project'
    ? projectGroups.projects.length > 0 || Boolean(projectGroups.scratch)
    : nested && forestHasNestedChildren(globalForest);
  const allExpanded = expandCommand.mode === 'expanded';
  const expandLabel = allExpanded
    ? (fr ? 'Tout replier' : 'Collapse all')
    : (fr ? 'Tout déplier' : 'Expand all');

  const selectedTreeIndex = selectedId
    ? globalForest.findIndex(r => r.node.sessionId === selectedId || globalAncestors.has(r.node.sessionId))
    : -1;
  const effectiveTreeLimit = Math.max(treeLimit, selectedTreeIndex + 1);
  const visibleTreeRoots = globalForest.slice(0, effectiveTreeLimit);
  const remainingTreeRoots = globalForest.length - visibleTreeRoots.length;

  return <div className="team-rail">
    <div className="rail-head">
      <h2 className="rail-head__label">{view === 'team' ? (fr ? 'Agents principaux' : 'Main agents') : (fr ? 'Agents' : 'Agents')}</h2>
      {toggleButton}
    </div>

    <div className="rail-views" role="tablist" aria-label={fr ? 'Vue des agents' : 'Agents view'}>
      {AGENT_RAIL_VIEWS.map(mode => (
        <button
          key={mode}
          type="button"
          role="tab"
          aria-selected={view === mode}
          className={`rail-view-tab${view === mode ? ' is-on' : ''}`}
          onClick={() => chooseView(mode)}
        >
          {viewLabels[mode]}
        </button>
      ))}
    </div>

    {view !== 'team' ? (
      <div className="rail-controls">
        <div className="rail-toggles" role="group" aria-label={fr ? 'Options d’affichage' : 'Display options'}>
          <button
            type="button"
            className="rail-pill"
            aria-pressed={nested}
            onClick={toggleNested}
            title={fr ? 'Imbriquer les sous-agents dans leurs parents' : 'Nest sub-agents inside their parent'}
          >
            <GitBranch size={14} aria-hidden="true" />
            <span>{fr ? 'Imbriqué' : 'Nested'}</span>
          </button>
          <button
            type="button"
            className="rail-pill"
            aria-pressed={activeOnly}
            onClick={toggleActiveOnly}
            title={fr ? 'Afficher uniquement les agents actifs' : 'Show active agents only'}
          >
            {activeTotal > 0 ? <span className="rail-live-dot" aria-hidden="true" /> : null}
            <span>{fr ? 'Actifs' : 'Active'}</span>
            {activeTotal > 0 ? <span className="rail-pill__count">{activeTotal}</span> : null}
          </button>
          {canToggleExpand ? (
            <button
              type="button"
              className="rail-expand-all"
              onClick={toggleExpandAll}
              aria-label={expandLabel}
              title={expandLabel}
            >
              {allExpanded ? <ChevronsDownUp size={15} aria-hidden="true" /> : <ChevronsUpDown size={15} aria-hidden="true" />}
            </button>
          ) : null}
        </div>
        <label className="rail-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={fr ? 'Filtrer par projet ou agent…' : 'Filter project or agent…'}
            aria-label={fr ? 'Filtrer les agents' : 'Filter agents'}
          />
          {query ? (
            <button type="button" className="rail-search__clear" onClick={() => setQuery('')} aria-label={fr ? 'Effacer' : 'Clear'}>
              <X size={14} aria-hidden="true" />
            </button>
          ) : null}
        </label>
      </div>
    ) : null}

    {view === 'project' ? (
      <div className="rail-projects">
        {projectGroups.projects.length === 0 && !projectGroups.scratch ? (
          <p className="rail-empty">
            {activeOnly
              ? (fr ? 'Aucun agent actif pour le moment.' : 'No active agents right now.')
              : (fr ? 'Aucun agent ne correspond à ce filtre.' : 'No matching agents.')}
          </p>
        ) : (
          <>
            {projectGroups.projects.map((group, idx) => (
              <ProjectGroupSection
                key={group.key}
                group={group}
                selectedId={selectedId}
                onNavigate={onNavigate}
                defaultOpen={group.activeCount > 0 || idx < 2}
                forceOpen={searching || activeOnly}
                expandCommand={expandCommand}
              />
            ))}
            {projectGroups.scratch ? (
              <ProjectGroupSection
                key={projectGroups.scratch.key}
                group={projectGroups.scratch}
                selectedId={selectedId}
                onNavigate={onNavigate}
                defaultOpen={false}
                forceOpen={searching}
                expandCommand={expandCommand}
              />
            ) : null}
          </>
        )}
        <RailT3Threads onNavigate={onNavigate} initial={false} />
        {other}
      </div>
    ) : view === 'tree' ? (
      <div className="rail-tree-view">
        {visibleTreeRoots.length === 0 ? (
          <p className="rail-empty">
            {activeOnly
              ? (fr ? 'Aucun agent actif pour le moment.' : 'No active agents right now.')
              : (fr ? 'Aucun agent ne correspond à ce filtre.' : 'No matching agents.')}
          </p>
        ) : (
          <>
            <AgentTreeList
              items={visibleTreeRoots}
              selectedId={selectedId}
              ancestors={globalAncestors}
              onNavigate={onNavigate}
              forceExpand={searching || activeOnly}
              showProjectTag
              expandCommand={expandCommand}
            />
            {remainingTreeRoots > 0 ? (
              <button
                type="button"
                className="rail-fold__more"
                onClick={() => setTreeLimit(v => v + TREE_PAGE_SIZE)}
              >
                {fr ? `Afficher ${Math.min(TREE_PAGE_SIZE, remainingTreeRoots)} de plus` : `Show ${Math.min(TREE_PAGE_SIZE, remainingTreeRoots)} more`}
              </button>
            ) : null}
          </>
        )}
        <RailT3Threads onNavigate={onNavigate} initial={false} />
        {other}
      </div>
    ) : (
      <>
        <section aria-label={fr ? 'Agents permanents' : 'Always-on agents'}><ul className="team-main-rows rail-rows"><PrivateRows items={mains} fields={fields} atEnd as="li">{node => <li key={node.sessionId}>
          <RailRow node={node} main selected={selectedId === node.sessionId} onNavigate={onNavigate}>
            {node.familyCardIds.length ? <span className="team-cards rail-row__cards" aria-label={fr ? 'Cartes pour vous' : 'Cards for you'}>{node.familyCardIds.length}</span> : null}
          </RailRow>
        </li>}</PrivateRows></ul></section>
        {helpers.length ? <RailHelpers helpers={helpers} root={root} selectedId={selectedId} onNavigate={onNavigate} ownerName={owner?.mainId ? nodeName(owner) : null} /> : null}
        {detached.length ? <TeamFold name="detached" label={fr ? 'Sans agent principal' : 'Without a main agent'} count={detached.length}><TeamTree nodes={detached} selectedId={selectedId} /></TeamFold> : null}
        <RailT3Threads onNavigate={onNavigate} />
        {other}
      </>
    )}
  </div>;
}
