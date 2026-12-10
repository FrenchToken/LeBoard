import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight, Lock } from 'lucide-react';
import type { TeamNode } from '../../../shared/agents-team';
import { agentDisplayText } from '../../../shared/agents-team';
import { AgentCharacter } from './AgentCharacter';
import { TeamStatus, nodeName, nodePath, useNodeFields, useTeam, useTeamWords } from './TeamContext';
import { PrivateRows } from '../PrivateRows';
import { Link } from '../../router';
import { privateName } from '../../lib/privateName';
import { useNow } from '../../lib/hooks';
import { usePrivacy } from '../../lib/privacy';
import { privateRow } from '../../lib/todayPage';
import { stamp } from './agentWords';
import { EARLIER_PAGE, groupHelpers, type HelperGroup } from '../../lib/railHelpers';
import {
  buildAgentForest,
  collectAncestorIds,
  isActiveNode,
  resolveProjectTag,
  type AgentProjectTag,
  type AgentTreeNode,
} from '../../lib/agentHierarchy';

/*
 * The helpers of one main agent, for the rail beside its conversation.
 * Supports recursive sub-agent nesting (level 2 -> level 3 -> level 4+) when expanded.
 * Active helpers come first. The others fold into one "N earlier" line, shown a page at a time.
 */

export interface RailExpandCommand {
  mode: 'auto' | 'expanded' | 'collapsed';
  seq: number;
}

function useStoredFold(name: string, forced: boolean, initial = false): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try {
      const saved = localStorage.getItem(`agents-fold:${name}`);
      return saved === null ? initial : saved === 'open';
    } catch {
      return initial;
    }
  });
  return [open || forced, () => setOpen(value => {
    const next = !(value || forced);
    try { localStorage.setItem(`agents-fold:${name}`, next ? 'open' : 'closed'); } catch { /* Session only. */ }
    return next;
  })];
}

export function RailHelpers({ helpers, root, selectedId, onNavigate, ownerName = null }: { helpers: TeamNode[]; root: string | null | undefined; selectedId: string | null; onNavigate?: () => void; ownerName?: string | null }) {
  const { fr } = useTeamWords();
  const { active, earlier } = useMemo(() => groupHelpers(helpers, root), [helpers, root]);
  const selectedEarlier = earlier.some(group => group.node.sessionId === selectedId || group.below.some(node => node.sessionId === selectedId));
  const [open, toggle] = useStoredFold('rail-earlier', selectedEarlier);
  const [shown, setShown] = useState(EARLIER_PAGE);
  const selectedAt = earlier.findIndex(group => group.node.sessionId === selectedId || group.below.some(node => node.sessionId === selectedId));
  const limit = Math.max(shown, selectedAt + 1);
  const total = active.length + earlier.length;
  const [team, toggleTeam] = useStoredFold('rail-team', helpers.some(node => node.sessionId === selectedId), true);
  return <section className="rail-helpers" aria-label={fr ? 'Son équipe' : 'Their team'}>
    <h2 className="rail-helpers__title"><button type="button" className="rail-helpers__toggle" aria-expanded={team} onClick={toggleTeam}>
      <ChevronRight size={14} className="rail-chevron" aria-hidden="true" /><span className="rail-fold__label">{ownerName ? (fr ? `Aides de ${ownerName}` : `${ownerName}’s helpers`) : (fr ? 'Son équipe' : 'Their team')}</span><span className="rail-count">{total}</span>
    </button></h2>
    {team && active.length ? <HelperRows groups={active} selectedId={selectedId} onNavigate={onNavigate} /> : null}
    {team && earlier.length ? <div className="rail-fold">
      <button type="button" className="rail-fold__toggle" aria-expanded={open} onClick={toggle}>
        <ChevronRight size={14} className="rail-chevron" aria-hidden="true" /><span className="rail-fold__label">{fr ? 'Plus anciennes' : 'Earlier'}</span><span className="rail-count">{earlier.length}</span>
      </button>
      {open ? <>
        <HelperRows groups={earlier.slice(0, limit)} selectedId={selectedId} onNavigate={onNavigate} />
        {earlier.length > limit ? <button type="button" className="rail-fold__more" onClick={() => setShown(limit + EARLIER_PAGE)}>
          {fr ? `Afficher ${Math.min(EARLIER_PAGE, earlier.length - limit)} de plus` : `Show ${Math.min(EARLIER_PAGE, earlier.length - limit)} more`}
        </button> : null}
      </> : null}
    </div> : null}
  </section>;
}

function HelperRows({ groups, selectedId, onNavigate }: { groups: HelperGroup[]; selectedId: string | null; onNavigate?: () => void }) {
  const fields = useNodeFields();
  return <ul className="rail-rows"><PrivateRows items={groups} fields={group => fields(group.node)} atEnd as="li">
    {group => <HelperRow key={group.node.sessionId} group={group} selectedId={selectedId} onNavigate={onNavigate} />}
  </PrivateRows></ul>;
}

function HelperRow({ group, selectedId, onNavigate }: { group: HelperGroup; selectedId: string | null; onNavigate?: () => void }) {
  const { fr } = useTeamWords();
  const subForest = useMemo(() => buildAgentForest(group.below, { nested: true, fallbackToOwner: false }), [group.below]);
  const ancestors = useMemo(() => collectAncestorIds(subForest, selectedId), [subForest, selectedId]);
  const inside = group.below.some(node => node.sessionId === selectedId);
  const [open, setOpen] = useState(inside);
  useEffect(() => {
    if (inside) setOpen(true);
  }, [inside]);
  const count = group.below.length;
  const childActiveCount = group.below.filter(isActiveNode).length;
  return <li className="rail-group">
    <RailRow node={group.node} selected={selectedId === group.node.sessionId} onNavigate={onNavigate}>
      {count ? <button type="button" className={`rail-row__sub${childActiveCount > 0 ? ' has-live' : ''}`} aria-expanded={open} onClick={() => setOpen(value => !value)}
        aria-label={fr ? `${count} sous-aides de ${nodeName(group.node)}` : `${count} sub-helpers of ${nodeName(group.node)}`}>
        <ChevronRight size={14} className="rail-chevron" aria-hidden="true" />
        {childActiveCount > 0 ? <span className="rail-live-dot" aria-hidden="true" /> : null}
        <span>{count}</span>
      </button> : null}
    </RailRow>
    {open && count ? (
      <AgentTreeList items={subForest} selectedId={selectedId} ancestors={ancestors} onNavigate={onNavigate} nestedLevel={1} />
    ) : null}
  </li>;
}

/**
 * Recursive sub-agent list used by Par projet, Arbre, and nested helpers.
 * Renders arbitrary depth (`agent -> sub-agent -> sub-sub-agent`) with privacy gating at every level.
 */
export function AgentTreeList({
  items,
  selectedId,
  ancestors,
  onNavigate,
  forceExpand = false,
  nestedLevel = 0,
  showProjectTag = false,
  parentProject = null,
  expandCommand,
}: {
  items: AgentTreeNode[];
  selectedId: string | null;
  ancestors: Set<string>;
  onNavigate?: () => void;
  forceExpand?: boolean;
  nestedLevel?: number;
  showProjectTag?: boolean;
  parentProject?: string | null;
  expandCommand?: RailExpandCommand;
}) {
  const fields = useNodeFields();
  return (
    <ul className={`rail-rows${nestedLevel > 0 ? ' rail-rows--tree' : ''}`} data-tree-depth={nestedLevel}>
      <PrivateRows items={items} fields={item => fields(item.node)} atEnd as="li">
        {item => (
          <AgentTreeBranch
            key={item.node.sessionId}
            item={item}
            selectedId={selectedId}
            ancestors={ancestors}
            onNavigate={onNavigate}
            forceExpand={forceExpand}
            nestedLevel={nestedLevel}
            showProjectTag={showProjectTag}
            parentProject={parentProject}
            expandCommand={expandCommand}
          />
        )}
      </PrivateRows>
    </ul>
  );
}

function AgentTreeBranch({
  item,
  selectedId,
  ancestors,
  onNavigate,
  forceExpand,
  nestedLevel,
  showProjectTag,
  parentProject,
  expandCommand,
}: {
  item: AgentTreeNode;
  selectedId: string | null;
  ancestors: Set<string>;
  onNavigate?: () => void;
  forceExpand: boolean;
  nestedLevel: number;
  showProjectTag: boolean;
  parentProject: string | null;
  expandCommand?: RailExpandCommand;
}) {
  const { fr } = useTeamWords();
  const privacy = usePrivacy();
  const hasChildren = item.children.length > 0;
  const descendantCount = item.totalCount - 1;
  const childActiveCount = item.activeCount - (isActiveNode(item.node) ? 1 : 0);
  const isAncestor = ancestors.has(item.node.sessionId);
  const [open, setOpen] = useState(() => isAncestor || (nestedLevel === 0 && childActiveCount > 0));

  useEffect(() => {
    if (isAncestor) setOpen(true);
  }, [isAncestor]);

  useEffect(() => {
    if (!expandCommand || expandCommand.seq === 0) return;
    if (expandCommand.mode === 'expanded') setOpen(true);
    else if (expandCommand.mode === 'collapsed') setOpen(false);
  }, [expandCommand]);

  const expanded = forceExpand || open;
  const isMain = Boolean(item.node.mainId) && nestedLevel === 0;
  const isSub = nestedLevel > 0;

  const projectTag = showProjectTag
    ? resolveProjectTag(item.node, isSub ? parentProject : undefined, {
        reveal: privacy.reveal,
        isPrivateProject: raw => privateRow([raw]),
        privateLabel: fr ? 'Projet privé' : 'Private project',
        scratchLabel: fr ? 'Brouillon' : 'Scratch',
      })
    : null;
  const nextParentProject = item.node.project?.trim() || parentProject || null;

  return (
    <li className={`rail-group${isSub ? ' rail-group--sub' : ''}`}>
      <RailRow
        node={item.node}
        main={isMain}
        sub={isSub}
        selected={selectedId === item.node.sessionId}
        onNavigate={onNavigate}
        projectTag={projectTag}
      >
        {item.node.familyCardIds.length > 0 && nestedLevel === 0 ? (
          <span className="team-cards rail-row__cards" aria-label={fr ? 'Cartes pour vous' : 'Cards for you'}>
            {item.node.familyCardIds.length}
          </span>
        ) : null}
        {hasChildren ? (
          <button
            type="button"
            className={`rail-row__sub${childActiveCount > 0 ? ' has-live' : ''}`}
            aria-expanded={expanded}
            onClick={() => setOpen(value => !value)}
            aria-label={fr ? `${descendantCount} sous-agent${descendantCount > 1 ? 's' : ''} de ${nodeName(item.node)}` : `${descendantCount} sub-agent${descendantCount > 1 ? 's' : ''} under ${nodeName(item.node)}`}
            title={fr ? `${descendantCount} sous-agent${descendantCount > 1 ? 's' : ''}` : `${descendantCount} sub-agent${descendantCount > 1 ? 's' : ''}`}
          >
            <ChevronRight size={14} className="rail-chevron" aria-hidden="true" />
            {childActiveCount > 0 ? <span className="rail-live-dot" aria-hidden="true" /> : null}
            <span>{descendantCount}</span>
          </button>
        ) : null}
      </RailRow>
      {expanded && hasChildren ? (
        <AgentTreeList
          items={item.children}
          selectedId={selectedId}
          ancestors={ancestors}
          onNavigate={onNavigate}
          forceExpand={forceExpand}
          nestedLevel={nestedLevel + 1}
          showProjectTag={showProjectTag}
          parentProject={nextParentProject}
          expandCommand={expandCommand}
        />
      ) : null}
    </li>
  );
}

/**
 * One row grammar for the whole rail (#220): face, name, time on the right, one status line.
 * Main agents, helpers and their helpers all use it; only the face size and the indent change.
 */
export function RailRow({
  node,
  selected,
  onNavigate,
  sub = false,
  main = false,
  className = '',
  projectTag = null,
  children,
}: {
  node: TeamNode;
  selected: boolean;
  onNavigate?: () => void;
  sub?: boolean;
  main?: boolean;
  className?: string;
  projectTag?: AgentProjectTag | null;
  children?: ReactNode;
}) {
  const team = useTeam()?.data, { fr } = useTeamWords(), now = useNow();
  const task = node.task ? privateName(agentDisplayText(node.task)) : null;
  const at = stamp(node.presence.since ?? node.lastActivityAt ?? null, now, fr);
  return <div className={`rail-row${selected ? ' is-selected' : ''}${sub ? ' rail-row--sub' : ''}${main ? ' rail-row--main' : ''}${className ? ` ${className}` : ''}`} data-depth={main ? 'main' : sub ? 'deep' : 'direct'}>
    <AgentCharacter appearance={node.appearance} family={team?.family} state={node.presence.state} size={main ? 28 : sub ? 22 : 26} helper={!main} />
    <Link to={nodePath(node)} className="rail-row__link" aria-current={selected ? 'page' : undefined} onClick={onNavigate} title={task ?? undefined}>
      <span className="rail-row__top"><span className="rail-row__name">{nodeName(node)}</span>{at ? <time className="rail-row__time" dateTime={node.presence.since ?? node.lastActivityAt ?? undefined}>{at}</time> : null}</span>
      <span className="rail-row__meta">
        <TeamStatus presence={node.presence} />
        {projectTag ? (
          <span
            className={`rail-row__project${projectTag.isPrivate ? ' is-private' : ''}${projectTag.isScratch ? ' is-scratch' : ''}`}
            title={projectTag.isPrivate ? undefined : projectTag.label}
          >
            {projectTag.isPrivate ? <Lock size={11} aria-hidden="true" /> : null}
            <span>{projectTag.label}</span>
          </span>
        ) : null}
      </span>
    </Link>
    {children}
  </div>;
}
