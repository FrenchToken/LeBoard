import type { TeamNode } from '../../../shared/agents-team';
import { paths } from '../../router';
import { messageHash } from '../../lib/messageAnchor';

/** The full chat of a node: a main agent at its directory address, any other conversation at its own. */
export function chatPath(node: Pick<TeamNode, 'sessionId' | 'mainId'>, messageId?: string | null): string {
  const base = node.mainId ? paths.mainAgent(node.mainId) : paths.agents(node.sessionId);
  return messageId ? `${base}${messageHash(messageId)}` : base;
}
