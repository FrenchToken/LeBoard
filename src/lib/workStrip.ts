import type { WorkSnapshot } from '../../shared/work';
import { parisDayOf } from '../../shared/work-board';
import { agentLabel, jobTag, readableThreadTitle } from '../../shared/work-areas';
import { controlRows, type ControlRow } from './work';
import { isCareerText } from '../../shared/private-text';

/*
 * The agents strip on Work (#209). Every agent that runs, on a ticket or not, with what was observed.
 * The base is controlRows (the old AgentsAtWork count, commit 9337788): ticket agents plus main conversations a fresh
 * observation shows running. Two rules are added: "working" needs an observation that has not expired at `now`, and
 * conversations observed earlier today stay listed as idle or not observed, never as working.
 */
export type StripState = 'needs-you' | 'blocked' | 'waiting' | 'working' | 'idle' | 'unknown';
/** Card order: what needs Owner, what runs, what waits, then today's most recent idle threads; not observed last. */
export const STRIP_ORDER: StripState[] = ['needs-you', 'working', 'blocked', 'waiting', 'idle', 'unknown'];
/** An observation younger than this is a live observation: never "Not observed". */
export const OBSERVED_MS = 2 * 60_000;
/** A fallback name: no real name was known on this path. */
export const GENERIC_LABEL = /^((Claude|Codex|Agent) conversation|Working on .+)$/;

export interface StripAgent {
  sessionId: string;
  name: string;
  provider: ControlRow['provider'];
  state: StripState;
  /** When the state started, or the last observation for a row that is no longer observed. */
  since: string | null;
  tickets: ControlRow['tickets'];
  /** A ticket of this agent is in the current area and project scope. */
  here: boolean;
  reason: string | null;
  /** File paths taken out of the title: shown only in the details. */
  paths: string[];
  /** The last observation of this thread, for "last seen 3 h ago". */
  lastSeen: string | null;
  /** A scheduled or automation thread (newsroom, readers, recaps): counted once, never a card. */
  job: boolean;
  /** Observed working for 10 minutes or more with no ticket assignment: a card that says "Outside a ticket". */
  outside?: boolean;
}

const fresh = (expiresAt: string | null | undefined, now: number) => !!expiresAt && Date.parse(expiresAt) > now;

/** True only when a non-expired observation says this session is working now. */
function observedWorking(snapshot: WorkSnapshot, sessionId: string, now: number): boolean {
  const session = snapshot.sessions.find(item => item.sessionId === sessionId);
  if (session?.runtimeObservation?.state === 'working' && fresh(session.runtimeObservation.expiresAt, now)) return true;
  return snapshot.tickets.some(({ agents, returned = [] }) => [...agents, ...returned].some(agent => agent.sessionId === sessionId
    && (agent.signals.some(signal => signal.status === 'working' && fresh(signal.expiresAt, now))
      || (agent.runtimeObservation?.state === 'working' && fresh(agent.runtimeObservation.expiresAt, now)))));
}

export function stripAgents(snapshot: WorkSnapshot, now: number, options: {
  /** Tickets in the current scope; null when every ticket is in scope. */
  scopeTicketIds: Set<string> | null;
  /** The raw provider name of a session, for its file paths. */
  rawName?: (sessionId: string) => string | null;
  /**
   * The session's name from the workspace's own session list (his board name, else the native name). The work snapshot
   * can be built before the server has read the native sessions; its name is then only a fallback. This source wins.
   */
  nameOf?: (sessionId: string) => string | null;
  /** A Board job thread: background session or a first line like "[MASTER_BOARD_NEWSROOM]". */
  isJob?: (sessionId: string) => boolean;
}): StripAgent[] {
  const label = (sessionId: string, name: string, provider: string, ticket?: Parameters<typeof agentLabel>[2]) => {
    const known = options.nameOf?.(sessionId);
    const own = known ? agentLabel(known, provider) : null;
    return own && !GENERIC_LABEL.test(own) ? own : agentLabel(name, provider, ticket);
  };
  const isJob = (sessionId: string, name: string) => !!options.isJob?.(sessionId) || !!jobTag(options.rawName?.(sessionId)) || !!jobTag(name);
  const today = parisDayOf(new Date(now));
  const rows = new Map<string, StripAgent>();
  const outside = new Set((snapshot.outsideTicket ?? []).map(row => row.sessionId));
  const paths = (sessionId: string, name: string) => readableThreadTitle(options.rawName?.(sessionId) ?? name).paths;
  for (const row of controlRows(snapshot, now)) {
    let state: StripState = row.state === 'quiet' ? 'idle' : row.state;
    if (state === 'working' && !observedWorking(snapshot, row.sessionId, now)) state = 'unknown';
    if (row.state === 'quiet') {
      const agents = snapshot.tickets.flatMap(({ agents, returned = [] }) => [...agents, ...returned]).filter(agent => agent.sessionId === row.sessionId);
      if (agents.length && agents.every(agent => agent.status === 'unknown')) state = 'unknown';
    }
    const first = row.tickets[0];
    const ticket = first ? { ref: first.ref, number: Number(/#(\d+)$/.exec(first.ref)?.[1] ?? NaN) || null, title: first.title } : null;
    rows.set(row.sessionId, { sessionId: row.sessionId, name: label(row.sessionId, row.name, row.provider, ticket), provider: row.provider, state, since: row.since,
      tickets: row.tickets, here: row.tickets.some(ticket => !options.scopeTicketIds || options.scopeTicketIds.has(ticket.id)), reason: row.reason,
      paths: paths(row.sessionId, row.name), lastSeen: row.since,
      // An agent on a ticket is never a background job: it declared its work.
      job: !row.tickets.length && isJob(row.sessionId, row.name), outside: !row.tickets.length && outside.has(row.sessionId) });
  }
  // Main conversations observed today, not running now: listed, never as working.
  for (const session of snapshot.sessions) {
    const seen = session.runtimeObservation;
    if (!seen || session.parent || rows.has(session.sessionId)) continue;
    const expired = !fresh(seen.expiresAt, now);
    // The last moment the thread was known: its observation, never later than the observation's expiry.
    const observedAt = seen.evidence?.observedAt ?? seen.since ?? null;
    const at = observedAt && expired && seen.expiresAt && Date.parse(seen.expiresAt) < Date.parse(observedAt) ? seen.expiresAt : observedAt;
    if (!at || parisDayOf(at) !== today) continue;
    let state: StripState = seen.state === 'idle' ? 'idle' : expired || seen.state === 'unknown' ? 'unknown' : 'working';
    if (state === 'working') continue; // controlRows already holds every fresh working conversation.
    // Seen less than two minutes ago: it is observed, so never "Not observed · last seen now".
    if (state === 'unknown' && now - Date.parse(at) < OBSERVED_MS) state = 'idle';
    rows.set(session.sessionId, { sessionId: session.sessionId, name: label(session.sessionId, session.name, session.provider), provider: session.provider, state,
      since: seen.since ?? at, tickets: [], here: false, reason: null, paths: paths(session.sessionId, session.name), lastSeen: at,
      job: isJob(session.sessionId, session.name), outside: outside.has(session.sessionId) });
  }
  const time = (row: StripAgent) => Date.parse(row.lastSeen ?? row.since ?? '') || 0;
  return [...rows.values()].sort((a, b) => STRIP_ORDER.indexOf(a.state) - STRIP_ORDER.indexOf(b.state) || time(b) - time(a) || a.name.localeCompare(b.name));
}

/** Count working states in the supplied projection. */
export const workingCount = (agents: StripAgent[]) => agents.filter(agent => agent.state === 'working').length;

/**
 * A strip card is private when ANY field it can show is private: name, task reason, ticket refs and titles, detail paths.
 * A private card is never rendered; it only adds to the strip's private count (Sol review, PR 211).
 */
export const stripAgentPrivate = (agent: StripAgent) =>
  isCareerText([agent.name, agent.reason ?? '', ...agent.tickets.flatMap(ticket => [ticket.ref, ticket.title]), ...agent.paths].join('\n'));

/** Cards and the job count: job threads never get a card. */
export function splitJobs(agents: StripAgent[]): { agents: StripAgent[]; jobs: number } {
  return { agents: agents.filter(agent => !agent.job), jobs: agents.filter(agent => agent.job).length };
}

/** The Work strip shows scoped ticket work; other live conversations get one count. */
export function ticketStrip(agents: StripAgent[]) {
  return {
    // An agent that has worked outside a ticket for 10 minutes gets its own card; other live conversations get one count.
    agents: agents.filter(agent => !agent.job && (agent.tickets.length > 0 ? agent.here : !!agent.outside)),
    outsideWorking: agents.filter(agent => !agent.job && !agent.tickets.length && !agent.outside && agent.state === 'working').length,
  };
}

/** One visible projection supplies both the page header and the strip counts. */
export function stripSummary(agents: StripAgent[], reveal = false) {
  const scoped = ticketStrip(agents);
  const hidden = reveal ? [] : scoped.agents.filter(stripAgentPrivate);
  const shown = scoped.agents.filter(agent => !hidden.includes(agent));
  return { shown, hidden, outsideWorking: scoped.outsideWorking, counts: {
    working: workingCount(shown),
    idle: shown.filter(agent => agent.state === 'idle').length,
    unknown: shown.filter(agent => agent.state === 'unknown').length,
  } };
}
