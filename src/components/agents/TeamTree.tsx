import type { TeamNode } from '../../../shared/agents-team';
import { useNodeFields } from './TeamContext';
import { PrivateRows } from '../PrivateRows';
import { RailRow } from './RailHelpers';

/** Agents without a main agent, in the rail: the same row as every other agent (#220), their own helpers indented. */
export function TeamTree({ nodes, selectedId, depth = 0 }: { nodes: TeamNode[]; selectedId?: string | null; depth?: number }) {
  const fields = useNodeFields();
  const ids = new Set(nodes.map(n => n.sessionId)), roots = nodes.filter(n => !n.parentId || !ids.has(n.parentId));
  return <ul className={`team-tree rail-rows${depth ? ' rail-rows--sub' : ''}`}><PrivateRows items={roots} fields={fields} atEnd as="li">{node => <li key={node.sessionId}>
    <RailRow node={node} selected={selectedId === node.sessionId} sub={depth > 0} className={`team-tree__row${selectedId === node.sessionId ? ' is-selected' : ''}`} />
    {nodes.some(n => n.parentId === node.sessionId) ? <TeamTree nodes={descendants(nodes, node.sessionId)} selectedId={selectedId} depth={depth + 1} /> : null}
  </li>}</PrivateRows></ul>;
}

export function descendants(nodes: TeamNode[], id: string): TeamNode[] {
  const found = new Set([id]); let added = true;
  while (added) { added = false; for (const node of nodes) if (node.parentId && found.has(node.parentId) && !found.has(node.sessionId)) { found.add(node.sessionId); added = true; } }
  return nodes.filter(node => node.sessionId !== id && found.has(node.sessionId));
}
