import type { WorkAgent, WorkTicket } from '../../shared/work';

/*
 * #291: the agents of one Work card. The card shows a small stack of the agents at work on the ticket; a click opens a
 * popover with each agent, its model, its state, its parent ("via …") and a link to its conversation.
 */

const STATUS_ORDER: WorkAgent['status'][] = ['needs-owner', 'blocked', 'waiting-agent', 'working', 'idle', 'unknown'];

/** The active agents of a ticket: implementers first, then reviewers, then the coordinator and other main agents. */
export function cardAgents(work: WorkTicket | undefined): WorkAgent[] {
  if (!work) return [];
  const seen = new Set<string>();
  const active = [...work.agents, ...(work.returned ?? [])].filter((agent) => !seen.has(agent.sessionId) && !!seen.add(agent.sessionId));
  // Implementers, then reviewers and other sub-agents, then the coordinator and other main agents.
  const rank = (agent: WorkAgent) => (agent.role === 'implementer' ? 0 : agent.parent || agent.role === 'reviewer' ? 1 : 2);
  return active.sort((a, b) => rank(a) - rank(b) || STATUS_ORDER.indexOf(shownState(a).status) - STATUS_ORDER.indexOf(shownState(b).status));
}

/** A short model name for a badge: "Opus" for `claude-opus-5-5`. Null when the source records no model. */
export function modelLabel(model: string | null | undefined): string | null {
  if (!model) return null;
  const family = /\b(opus|sonnet|haiku|fable)\b/i.exec(model.replace(/[-_.]/g, ' '))?.[1];
  if (family) return family[0].toUpperCase() + family.slice(1).toLowerCase();
  // Other providers: the last word of the model id ("gpt-6.1-sol" gives "Sol").
  const tail = model.split(/[-_/ ]/).filter(Boolean).at(-1) ?? model;
  return /^[a-z]+$/i.test(tail) ? tail[0].toUpperCase() + tail.slice(1) : model;
}

/*
 * #313: an agent's own `blocked` declaration is what its card says until it declares again. The projection retires a
 * claim once a newer turn runs or after 6 hours, so a coordinator that keeps working on other tickets came back as a
 * green "Working" on the ticket it said waits for him. The card, its popover and every "N working" count read this.
 */
export interface ShownState {
  status: WorkAgent['status'];
  reason: string | null;
  since: string | null;
  /** The agent's own `blocked` declaration sets this state (not a live observation or an open card). */
  declared: boolean;
}

/** A blocked declaration waits on the owner when it names no agent to wait for. */
const waitsOnOwner = (waitingOn: { sessionId?: string | null } | null | undefined) => !waitingOn?.sessionId?.trim();
/** "Waiting for Owner: the tool name" under "Waiting for you" would say it twice. */
const ownReason = (reason: string | null) =>
  reason?.replace(/^\s*(?:(?:waiting|waits) (?:for|on) (?:owner|you|the owner)|blocked)\s*[:·—–-]\s*/i, '').trim() || reason;

export function shownState(agent: WorkAgent): ShownState {
  const declared = agent.assignment?.lifecycle === 'active' && !agent.returned ? agent.assignment.declaration : null;
  // An open card or the agent's app asking him already says "Waiting for you", with its own words.
  if (agent.status === 'needs-owner' || declared?.state !== 'blocked') return { status: agent.status, reason: agent.reason, since: agent.since, declared: false };
  return { status: waitsOnOwner(declared.waitingOn) ? 'needs-owner' : 'blocked', reason: ownReason(declared.reason), since: declared.since, declared: true };
}

/** Working now, as a card counts it: never an assignment that declared it is blocked. */
export const shownWorking = (agent: WorkAgent) => shownState(agent).status === 'working';
