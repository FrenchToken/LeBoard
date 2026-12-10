import { projectForPaths } from '../../shared/project-settings';
import { boardTimezone } from '../../shared/board-settings';
import type { AgentMessage, AgentSession, Ticket, WorkspaceSnapshot } from '../../shared/contracts';
import type { WorkAgent, WorkSnapshot, WorkStatus } from '../../shared/work';
import { tabOf } from '../../shared/attention';
import { continueSourceOf, forkSourceOf, interactionTime } from './chats';
import { lineageOf } from './roster';
import { isCareerText } from '../../shared/private-text';
import { buildCanvasForest } from './agentCanvasViews';

/** This projection does not infer relationships from folders, names, time or work assignments. */
export type CanvasRelation = 'spawn' | 'inside' | 'fork' | 'continue';
export type CanvasKind = 'project' | 'ticket' | 'no-ticket' | 'more' | 'agent' | 'job';
export type CanvasView = 'agent' | 'ticket' | 'project';
export const CANVAS_CHILD_LIMIT = 5;
export interface CanvasGroup {
  id: string; label: string; sessionCount: number; conversationCount: number; waitingCount: number;
}
export interface CanvasConversation {
  id: string; session: AgentSession; members: AgentSession[]; groupId: string;
  parentId: string | null; relation: CanvasRelation | null; lastActivity: number;
  workStatus: WorkStatus; nativeState: 'working' | 'waiting' | 'idle' | 'stopped' | 'unknown';
  requestIds: string[]; requestTicketIds: string[]; ticketIds: string[]; needsYou: boolean; pinned: boolean;
  jobId: string | null;
  statusSince: number;
}
export interface CanvasJob {
  id: string; workflow: 'work-recall' | 'morning-news'; date: string; members: AgentSession[];
  /** A reader is a distinct source location, only AFTER a native worker receipt qualifies the session as a job. */
  readers: { id: string; label: string; sessionIds: string[] }[];
}
export interface CanvasNode {
  id: string; kind: CanvasKind; label: string; groupId: string; depth: number; isLead: boolean;
  conversationId?: string; sessionId?: string; ticketId?: string; jobId?: string;
  parentId: string | null; relation: CanvasRelation | null; priority: number; lastActivity: number;
  needsYou: boolean; waitingCount: number; workStatus: WorkStatus; nativeState: CanvasConversation['nativeState'];
  /** Conversations folded here are membership, not an assertion of parentage. */
  foldedIds: string[]; memberCount: number; runCount: number;
  ticketIds?: string[];
  origin?: { conversationId: string; name: string; relation: CanvasRelation };
}
export interface CanvasEdge { id: string; source: string; target: string; kind: 'tree' | 'message'; messageCount?: number }
export interface CanvasModel {
  nodes: CanvasNode[]; edges: CanvasEdge[]; groups: CanvasGroup[];
  conversations: Map<string, CanvasConversation>; conversationOf: Map<string, string>; jobs: Map<string, CanvasJob>;
  tickets: Map<string, Pick<Ticket, 'id' | 'title' | 'number' | 'repository' | 'status' | 'url'> & Partial<Pick<Ticket, 'source' | 'issueState'>>>;
  /** All explicit links, including folded nodes, for inspecting the source and testing the projection. */
  lineage: { source: string; target: string; relation: CanvasRelation }[];
  missingWorkSessions: number; totalSessions: number;
  boundRoots: Set<string>; leadOf: Map<string, string>;
  stats: { needsYou: number; working: number; active: number; readers: number };
}
export interface CanvasOptions { now: number; view?: CanvasView; days?: 1 | 7; expanded?: ReadonlySet<string>; pinnedIds?: ReadonlySet<string>; selectedId?: string | null; messages?: AgentMessage[]; showMessages?: boolean;
  mainAgents?: WorkspaceSnapshot['mainAgents']; personalAgents?: WorkspaceSnapshot['personalAgents']; }

const time = (value: string | null | undefined) => Date.parse(value ?? '') || 0;
const STATUS_ORDER: WorkStatus[] = ['needs-owner', 'blocked', 'waiting-agent', 'working', 'idle', 'unknown'];
const statusRank = (status: WorkStatus) => STATUS_ORDER.indexOf(status);
export const conversationIdentity = (session: AgentSession) => session.desktopConversation?.id
  ? `conversation:${session.provider}:${session.desktopConversation.id}` : `session:${session.id}`;

/** A folder groups the display. It never supplies an agent parent. */
export function canvasDisplayGroup(session: AgentSession): { id: string; label: string } {
  const paths = `${session.directory ?? ''}/\n${session.project?.root ?? ''}/`.replaceAll('\\', '/');
  if (session.worker?.workflow === 'work-recall' || session.worker?.workflow === 'morning-news') return { id: 'other', label: 'Other' };
  const project = projectForPaths([session.directory, session.project?.root], true);
  if (project) return { id: project.id, label: project.private ? 'Private project' : project.canvasLabel ?? project.label ?? project.id };
  const label = session.project?.name || session.directory?.replace(/\/$/, '').split('/').at(-1) || 'No project';
  if (isCareerText(label) || /^(?:scratch(?:-|$)|temp(?:-|$)|tmp(?:-|$)|New project \d+$|memory$|reader-\d+$|synthesis$|No project$|projects$|source$)/i.test(label)
    || /(?:^|\/)(?:scratch-[^/]+|tmp|temp|memory(?:-wt)?|New project \d+)(?:\/|$)|\/(?:work-brief|newsroom)\/runs\//i.test(paths)) return { id: 'other', label: 'Other' };
  return { id: session.project?.id ? `project:${session.project.id}` : `folder:${session.directory ?? ''}`, label };
}

function parisDate(at: string | null | undefined): string | null {
  if (!time(at)) return null;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(at!));
  return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type)?.value).join('-');
}

export function canvasJobId(session: AgentSession): string | null {
  const worker = session.worker;
  if (worker?.workflow !== 'work-recall' && worker?.workflow !== 'morning-news') return null;
  // An absent date remains absent. It is never assigned to today's edition.
  return `job:${worker.workflow}:${parisDate(worker.observedAt) ?? `undated:${session.id}`}`;
}

function representative(members: AgentSession[]): AgentSession {
  return [...members].sort((a, b) => Number(b.desktopConversation?.currentSessionId === b.id) - Number(a.desktopConversation?.currentSessionId === a.id)
    || (interactionTime(b) ?? 0) - (interactionTime(a) ?? 0) || a.id.localeCompare(b.id))[0];
}

/** Two independent snapshots are joined by exact session identities, never by title or directory. Pure; keeps all runs. */
export function projectAgentCanvas(workspace: WorkspaceSnapshot, work: WorkSnapshot | null, options: CanvasOptions): CanvasModel {
  const { now } = options;
  const conversations = new Map<string, CanvasConversation>();
  const conversationOf = new Map<string, string>();
  const sourceIndex = new Map<string, AgentSession>();
  const groupsById = new Map<string, CanvasGroup>();
  const sourceGroups = new Map<string, string>();
  const jobs = new Map<string, CanvasJob>();
  for (const s of workspace.sessions) {
    const group = canvasDisplayGroup(s);
    const g = groupsById.get(group.id) ?? { ...group, sessionCount: 0, conversationCount: 0, waitingCount: 0 };
    g.sessionCount += 1; groupsById.set(g.id, g); sourceGroups.set(s.id, g.id);
    const id = conversationIdentity(s);
    const c = conversations.get(id) ?? { id, session: s, members: [], groupId: g.id, parentId: null, relation: null, lastActivity: 0,
      workStatus: 'unknown', nativeState: 'unknown', requestIds: [], requestTicketIds: [], ticketIds: [], needsYou: false, pinned: false, jobId: canvasJobId(s), statusSince: 0 } satisfies CanvasConversation;
    c.members.push(s); c.lastActivity = Math.max(c.lastActivity, interactionTime(s) ?? 0, time(s.lastActivityAt));
    c.pinned ||= s.preferences?.pinned === true || options.pinnedIds?.has(id) === true
      || [...(options.pinnedIds ?? [])].some(key => key.endsWith(`/${id}`)) || options.pinnedIds?.has(canvasJobId(s) ?? '') === true;
    conversations.set(id, c);
    for (const key of [s.id, s.nativeId, s.bridgeId, ...(s.identity?.aliases ?? [])].filter((v): v is string => !!v)) {
      // Conflicting native aliases do not acquire a guessed owner.
      if (conversationOf.has(key) && conversationOf.get(key) !== id) { conversationOf.set(key, ''); sourceIndex.delete(key); }
      else if (conversationOf.get(key) !== '') { conversationOf.set(key, id); sourceIndex.set(key, s); }
    }
    const jobId = canvasJobId(s);
    if (jobId) {
      const job = jobs.get(jobId) ?? { id: jobId, workflow: s.worker!.workflow as CanvasJob['workflow'], date: parisDate(s.worker?.observedAt) ?? '', members: [], readers: [] };
      job.members.push(s); jobs.set(jobId, job);
    }
  }
  for (const c of conversations.values()) {
    c.session = representative(c.members); c.groupId = sourceGroups.get(c.session.id)!;
    c.jobId = canvasJobId(c.session);
    c.nativeState = c.session.state;
    groupsById.get(c.groupId)!.conversationCount += 1;
  }
  for (const job of jobs.values()) {
    const readers = new Map<string, CanvasJob['readers'][number]>();
    for (const s of job.members) {
      const folder = s.directory?.replaceAll('\\', '/').replace(/\/$/, '').split('/').at(-1) ?? '';
      const isReader = /reader/i.test(s.worker?.role ?? '') || /^reader-\d+$/.test(folder);
      if (!isReader) continue;
      const key = s.directory || s.id;
      const r = readers.get(key) ?? { id: key, label: /^reader-\d+$/.test(folder) ? `Reader ${Number(folder.slice(7)) + 1}` : folder || 'Reader', sessionIds: [] };
      r.sessionIds.push(s.id); readers.set(key, r);
    }
    job.readers = [...readers.values()].sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }));
  }
  const tickets = new Map<string, CanvasModel['tickets'] extends Map<string, infer T> ? T : never>(workspace.tickets.map(t => [t.id, t]));
  const linked = new Map<string, { ticketId: string; active: boolean; at: number }[]>();
  const missing = new Set<string>();
  const getConversation = (id: string) => {
    const key = conversationOf.get(id);
    return key ? conversations.get(key) : undefined;
  };
  const addTicket = (c: CanvasConversation, ticketId: string, active: boolean, at: number) => {
    linked.set(c.id, [...(linked.get(c.id) ?? []), { ticketId, active, at }]);
  };
  const request = (sessionId: string, requestId: string, ticketId?: string | null) => {
    const c = getConversation(sessionId); if (!c) { missing.add(sessionId); return; }
    if (!c.requestIds.includes(requestId)) c.requestIds.push(requestId);
    if (ticketId && tickets.has(ticketId)) {
      addTicket(c, ticketId, true, now);
      if (!c.requestTicketIds.includes(ticketId)) c.requestTicketIds.push(ticketId);
    }
  };
  const applyAgent = (agent: WorkAgent, ticketId: string) => {
    const c = getConversation(agent.sessionId);
    if (!c) { if (agent.assignment.lifecycle === 'active') missing.add(agent.sessionId); return; }
    const active = agent.assignment.lifecycle === 'active' || agent.returned === true;
    addTicket(c, ticketId, active, time(agent.assignment.updatedAt));
    if (active && statusRank(agent.status) < statusRank(c.workStatus)) { c.workStatus = agent.status; c.statusSince = time(agent.since); }
  };
  for (const row of work?.tickets ?? []) {
    if (!tickets.has(row.ticket.id)) tickets.set(row.ticket.id, row.ticket);
    for (const agent of [...row.agents, ...row.endedAgents, ...(row.returned ?? [])]) applyAgent(agent, row.ticket.id);
    for (const r of row.requests) if (r.status === 'open') request(r.sessionId, r.id, row.ticket.id);
  }
  for (const r of workspace.inputRequests ?? []) if (tabOf(r) === 'owe') request(r.asker.sessionId, r.id, r.ticketId);
  for (const s of work?.sessions ?? []) {
    const c = getConversation(s.sessionId), observation = s.runtimeObservation;
    if (!c || !observation || time(observation.expiresAt) <= now) continue;
    // A current observation takes priority over a historical catalogue state. Waiting children are not excluded.
    if (observation.waitingForOwner) c.nativeState = 'waiting';
    else if (c.nativeState !== 'waiting' && (observation.state === 'working' || c.nativeState !== 'working')) c.nativeState = observation.state;
    if (observation.waitingForOwner || observation.state === c.nativeState) c.statusSince = time(observation.since) || c.statusSince;
  }
  for (const c of conversations.values()) {
    const links = linked.get(c.id) ?? [];
    const active = links.filter(l => l.active);
    const latest = Math.max(0, ...links.map(l => l.at));
    c.ticketIds = [...new Set((active.length ? active : links.filter(l => l.at === latest)).map(l => l.ticketId))];
    c.needsYou = c.requestIds.length > 0 || c.nativeState === 'waiting' || c.workStatus === 'needs-owner';
    if (c.needsYou) groupsById.get(c.groupId)!.waitingCount += 1;
  }
  const nativeLineage = lineageOf(workspace.sessions, sourceIndex);
  // The same proven sources as chatGraph; folds and conversation merging are resolved AFTER the links.
  for (const c of conversations.values()) {
    for (const s of [c.session, ...c.members.filter(m => m.id !== c.session.id)]) {
      const direct = nativeLineage.parentOf.get(s.id);
      const desktopParent = s.desktopConversation?.parent;
      const fork = forkSourceOf(s, workspace.sessions);
      const continued = continueSourceOf(s, workspace.sessions);
      const sourceId = direct?.session.id ?? desktopParent?.sessionId ?? fork?.id ?? continued?.id;
      const parentId = sourceId ? conversationOf.get(sourceId) : null;
      if (!parentId || parentId === c.id || !conversations.has(parentId)) continue;
      c.parentId = parentId;
      c.relation = direct ? direct.relation === 'spawn' ? 'spawn' : 'inside' : desktopParent?.relation ?? (fork ? 'fork' : 'continue');
      break;
    }
  }
  for (const c of [...conversations.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const seen = new Set([c.id]);
    for (let p = c.parentId; p; p = conversations.get(p)?.parentId ?? null) {
      if (seen.has(p)) { c.parentId = null; c.relation = null; break; }
      seen.add(p);
    }
  }
  const lineage = [...conversations.values()].filter(c => c.parentId && c.relation)
    .map(c => ({ source: c.parentId!, target: c.id, relation: c.relation! }));
  const boundRoots = new Set<string>();
  const bind = (sessionId: string, desktopId?: string, provider = 'claude') => {
    const exact = conversationOf.get(sessionId);
    if (exact && conversations.get(exact)?.session.provider === provider) boundRoots.add(exact);
    if (desktopId) for (const c of conversations.values()) if (c.session.provider === provider && c.members.some(s => s.desktopConversation?.id === desktopId)) boundRoots.add(c.id);
  };
  for (const entry of (options.mainAgents ?? workspace.mainAgents)?.entries ?? []) {
    bind(entry.sessionId, entry.backing.kind === 'session' ? entry.backing.desktopId : undefined, entry.provider);
  }
  for (const role of options.personalAgents ?? workspace.personalAgents ?? []) bind(`claude:${role.nativeId}`, role.desktopId);
  const leadOf = new Map<string, string>();
  // TODO: Call server/catalogue-lead.ts leadResolver after PR 137 (canonical main-agent roots) merges, through a shared pure adapter.
  // A recorded binding is an ownership boundary. Never walk through it, even inside the same folder or group.
  for (const c of conversations.values()) {
    let lead = c;
    const guard = new Set<string>();
    while (!boundRoots.has(lead.id) && lead.parentId && (lead.relation === 'spawn' || lead.relation === 'inside') && !guard.has(lead.id)) {
      guard.add(lead.id); lead = conversations.get(lead.parentId)!;
    }
    leadOf.set(c.id, lead.id);
  }
  return buildCanvasForest({ conversations, conversationOf, jobs, tickets, lineage, boundRoots, leadOf,
    groups: [...groupsById.values()], missingWorkSessions: missing.size, totalSessions: workspace.sessions.length }, options);
}
