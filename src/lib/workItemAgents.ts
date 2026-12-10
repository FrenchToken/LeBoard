import type { WorkAgent, WorkTicket } from '../../shared/work';
import { cardAgents, shownState } from './workCardAgents';

/*
 * #358: the Agents row of a work item page. Owner (17/11): « Ils disent qu'il y a trop d'agents qui travaillent dessus,
 * alors qu'il y en a pas autant ». The row shows who works on the ticket now, with role and state; the agents whose
 * assignment ended fold behind one count.
 */

/** The assignment ended, and the session did not come back to the ticket. */
export const assignmentEnded = (agent: WorkAgent) => agent.assignment.lifecycle === 'ended' && !agent.returned;

/**
 * The agents at work on the ticket now, in the Work card's order (implementers, then helpers and reviewers, then the
 * coordinator), and the ones whose assignment ended, newest first. A session listed as active is not listed again.
 */
export function agentGroups(work: WorkTicket): { active: WorkAgent[]; ended: WorkAgent[] } {
  const active = cardAgents(work);
  const seen = new Set(active.map(agent => agent.sessionId));
  const ended = [...work.endedAgents]
    .sort((a, b) => (b.assignment.endedAt ?? '').localeCompare(a.assignment.endedAt ?? ''))
    .filter(agent => !seen.has(agent.sessionId) && !!seen.add(agent.sessionId));
  return { active, ended };
}

export type AssignmentState = 'working' | 'needs-owner' | 'blocked' | 'waiting-agent' | 'assigned' | 'idle' | 'unknown' | 'ended';

/**
 * What the agent does on this ticket, from its assignment. An active assignment whose session is between turns is
 * "assigned", never "ready": the Tutor read « Prêt » while it held the ticket.
 */
export function assignmentState(agent: WorkAgent): AssignmentState {
  if (assignmentEnded(agent)) return 'ended';
  const status = shownState(agent).status;
  if ((status === 'idle' || status === 'unknown') && agent.assignment.lifecycle === 'active' && !agent.returned) return 'assigned';
  return status;
}

/**
 * #374: the Board page an agent's name opens. Every agent opens its own page: a main conversation its chat, a Claude Code
 * sub-agent (`claude:<parent>:agent:<id>`) its own transcript view (PR 294). A finished agent opens the same way. Only
 * an identity the Board cannot show falls back to the conversation that holds it.
 */
export function agentChatTarget(agent: Pick<WorkAgent, 'sessionId' | 'navigation'>): string | null {
  if (agent.navigation.kind !== 'unavailable') return agent.sessionId;
  return agent.navigation.parentSessionId;
}
