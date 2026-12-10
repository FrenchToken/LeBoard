import { projectOrder as configuredProjectOrder } from '../../shared/project-settings';
import type { CanvasConversation, CanvasModel, CanvasNode, CanvasOptions, CanvasEdge } from './agentCanvas';
import { rawAgentName } from './agents';

export const canvasPriority = (c: Pick<CanvasConversation, 'needsYou' | 'nativeState' | 'workStatus'>) => c.needsYou ? 0
  : c.nativeState === 'working' || c.workStatus === 'working' ? 1 : 2;
type OrderedNode = Pick<CanvasNode, 'priority' | 'lastActivity' | 'id'> & Partial<Pick<CanvasNode, 'kind'>>;
export const canvasOrder = (a: OrderedNode, b: OrderedNode) => Number(a.kind === 'more') - Number(b.kind === 'more')
  || a.priority - b.priority || b.lastActivity - a.lastActivity || a.id.localeCompare(b.id);
const orderAgents = (a: CanvasConversation, b: CanvasConversation) => canvasPriority(a) - canvasPriority(b) || b.lastActivity - a.lastActivity || a.id.localeCompare(b.id);
type Sources = Omit<CanvasModel, 'nodes' | 'edges' | 'stats'>;

/** Three display forests over the same native evidence. Assignment edges never become native lineage. */
export function buildCanvasForest(source: Sources, options: CanvasOptions): CanvasModel {
  const { conversations, boundRoots, jobs } = source;
  const { now, view = 'agent', days = 1, expanded = new Set<string>() } = options;
  const cutoff = now - days * 86_400_000;
  const originalGroups = new Map([...conversations.values()].map(c => [c.id, c.groupId]));
  const activeGroups = new Set([...conversations.values()].filter(c => c.lastActivity >= cutoff || c.needsYou || canvasPriority(c) < 2).map(c => c.groupId));
  for (const c of conversations.values()) if (!activeGroups.has(c.groupId)) c.groupId = 'other';
  const groupCounts = new Map<string, CanvasModel['groups'][number]>();
  for (const c of conversations.values()) {
    const g = groupCounts.get(c.groupId) ?? { id: c.groupId, label: c.groupId === 'other' ? 'Other' : source.groups.find(g => g.id === c.groupId)?.label ?? 'Other',
      sessionCount: 0, conversationCount: 0, waitingCount: 0 };
    g.sessionCount += c.members.length; g.conversationCount += 1; g.waitingCount += Number(c.needsYou); groupCounts.set(g.id, g);
  }
  const parentOf = (c: CanvasConversation) => {
    const p = c.parentId ? conversations.get(c.parentId) : undefined;
    return !boundRoots.has(c.id) && p && !p.jobId && originalGroups.get(p.id) === originalGroups.get(c.id) ? p : null;
  };
  const selected = source.conversationOf.get(options.selectedId ?? '');
  const keep = new Set<string>();
  for (const c of conversations.values()) if (!c.jobId && (c.needsYou || canvasPriority(c) < 2 || c.pinned || selected === c.id
    || (!c.session.archived && c.lastActivity >= cutoff))) {
    let item: CanvasConversation | null = c;
    while (item && !keep.has(item.id)) { keep.add(item.id); item = parentOf(item); }
  }
  const children = new Map<string, CanvasConversation[]>();
  for (const c of conversations.values()) if (keep.has(c.id)) {
    const p = parentOf(c);
    if (p && keep.has(p.id)) children.set(p.id, [...(children.get(p.id) ?? []), c]);
  }
  children.forEach(list => list.sort(orderAgents));
  const priorities = new Map<string, number>();
  const familyPriority = (c: CanvasConversation): number => {
    if (!priorities.has(c.id)) priorities.set(c.id, Math.min(canvasPriority(c), ...(children.get(c.id) ?? []).map(familyPriority)));
    return priorities.get(c.id)!;
  };
  const roots = [...conversations.values()].filter(c => keep.has(c.id) && !parentOf(c))
    .sort((a, b) => familyPriority(a) - familyPriority(b) || b.lastActivity - a.lastActivity || a.id.localeCompare(b.id));
  const nodes: CanvasNode[] = [], edges: CanvasEdge[] = [];
  const base = (id: string, kind: CanvasNode['kind'], label: string, groupId: string, depth: number, parentId: string | null): CanvasNode => ({
    id, kind, label, groupId, depth, parentId, isLead: false, relation: null, priority: 2, lastActivity: 0, needsYou: false,
    waitingCount: 0, workStatus: 'unknown', nativeState: 'unknown', foldedIds: [], memberCount: 0, runCount: 0,
  });
  const emit = (n: CanvasNode) => {
    nodes.push(n);
    if (n.parentId) edges.push({ id: `tree:${n.parentId}>${n.id}`, source: n.parentId, target: n.id, kind: 'tree' });
    return n;
  };
  type Child = { id: string; priority: number; lastActivity: number; render: (parent: CanvasNode) => void };
  const branch = (parent: CanvasNode, items: Child[]) => {
    const sorted = [...items].sort(canvasOrder);
    const shown = expanded.has(parent.id) ? sorted : sorted.slice(0, 5);
    for (const item of shown) item.render(parent);
    if (shown.length < sorted.length) emit({ ...base(`more:${parent.id}`, 'more', `+${sorted.length - shown.length} more`, parent.groupId, parent.depth + 1, parent.id),
      foldedIds: sorted.slice(shown.length).map(c => c.id), memberCount: sorted.length - shown.length });
  };
  const agent = (c: CanvasConversation, parent: CanvasNode | null, context = '', scope: string | null = null) => {
    const nativeParent = parentOf(c);
    const origin = !nativeParent && c.parentId ? conversations.get(c.parentId) : undefined;
    const n = emit({ ...base(context ? `${context}/${c.id}` : c.id, 'agent', rawAgentName(c.session), c.groupId, parent ? parent.depth + 1 : 0, parent?.id ?? null),
      conversationId: c.id, sessionId: c.session.id, isLead: !nativeParent, relation: c.relation,
      priority: familyPriority(c), lastActivity: c.lastActivity, needsYou: c.needsYou, waitingCount: c.requestIds.length,
      workStatus: c.workStatus, nativeState: c.nativeState, memberCount: 1, runCount: c.members.length, ticketIds: c.ticketIds,
      ...(origin && c.relation ? { origin: { conversationId: origin.id, name: rawAgentName(origin.session), relation: c.relation } } : {}),
    });
    // Under a ticket, only sub-agents on that ticket; the rest is one quiet line, not a repeated subtree (6 Nov review).
    const all = children.get(c.id) ?? [], inScope = scope ? all.filter(k => k.ticketIds.includes(scope)) : all;
    branch(n, inScope.map(child => ({ ...child, priority: familyPriority(child), render: p => { agent(child, p, context, scope); } })));
    if (scope && all.length > inScope.length) emit({ ...base(`elsewhere:${n.id}`, 'more', `+${all.length - inScope.length} on other tickets`, n.groupId, n.depth + 1, n.id),
      foldedIds: all.filter(k => !inScope.includes(k)).map(k => k.id), memberCount: all.length - inScope.length });
    return n;
  };
  const visibleJobs = [...jobs.values()].filter(job => job.members.some(s => {
    const c = conversations.get(source.conversationOf.get(s.id) ?? '');
    return c && (c.pinned || c.needsYou || canvasPriority(c) < 2 || c.lastActivity >= cutoff);
  }));
  const jobNode = (id: string, parent: CanvasNode | null) => {
    const job = jobs.get(id)!;
    const members = [...conversations.values()].filter(c => c.jobId === id);
    const needsYou = members.some(c => c.needsYou), working = members.some(c => canvasPriority(c) === 1);
    return emit({ ...base(id, 'job', job.workflow === 'work-recall' ? 'Work recall' : 'Morning news', members[0]?.groupId ?? 'other', parent ? parent.depth + 1 : 0, parent?.id ?? null),
      isLead: true, jobId: id, memberCount: job.readers.length, runCount: job.members.length, needsYou, waitingCount: members.filter(c => c.needsYou).length,
      priority: needsYou ? 0 : working ? 1 : 2, nativeState: working ? 'working' : 'unknown', lastActivity: Math.max(0, ...members.map(c => c.lastActivity)) });
  };
  if (view === 'agent') {
    for (const root of roots) agent(root, null);
    for (const job of visibleJobs) jobNode(job.id, null);
  } else if (view === 'project') {
    const order = configuredProjectOrder();
    const ids = new Set([...roots.map(c => c.groupId), ...visibleJobs.map(j => conversations.get(source.conversationOf.get(j.members[0].id) ?? '')?.groupId ?? 'other')]);
    for (const groupId of [...ids].sort((a, b) => (order.indexOf(a) < 0 ? 3 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 3 : order.indexOf(b)) || a.localeCompare(b))) {
      const list = roots.filter(c => c.groupId === groupId);
      const scheduled = visibleJobs.filter(j => conversations.get(source.conversationOf.get(j.members[0].id) ?? '')?.groupId === groupId);
      const n = emit({ ...base(`group:${groupId}`, 'project', groupCounts.get(groupId)?.label ?? 'Other', groupId, 0, null),
        memberCount: list.length, priority: Math.min(2, ...list.map(familyPriority)), lastActivity: Math.max(0, ...list.map(c => c.lastActivity)) });
      branch(n, [...list.map(c => ({ ...c, priority: familyPriority(c), render: (p: CanvasNode) => { agent(c, p); } })),
        ...scheduled.map(j => ({ id: j.id, priority: 2, lastActivity: 0, render: (p: CanvasNode) => { jobNode(j.id, p); } }))]);
    }
  } else {
    const assignments = new Map<string, CanvasConversation[]>();
    for (const c of conversations.values()) if (keep.has(c.id)) for (const id of c.ticketIds) if (source.tickets.has(id)) assignments.set(id, [...(assignments.get(id) ?? []), c]);
    const rows = [...assignments].map(([id, assigned]) => ({ id, assigned: assigned.sort(orderAgents), priority: Math.min(...assigned.map(canvasPriority)), lastActivity: Math.max(...assigned.map(c => c.lastActivity)) })).sort(canvasOrder);
    for (const row of rows) {
      const t = source.tickets.get(row.id)!;
      const n = emit({ ...base(`ticket:${t.id}`, 'ticket', t.title, row.assigned[0].groupId, 0, null), ticketId: t.id, memberCount: row.assigned.length,
        priority: row.priority, lastActivity: row.lastActivity, needsYou: row.assigned.some(c => c.needsYou), waitingCount: row.assigned.filter(c => c.needsYou).length });
      branch(n, row.assigned.map(c => ({ ...c, priority: canvasPriority(c), render: p => { agent(c, p, `${n.id}/assignment:${c.id}`, t.id); } })));
    }
    const unassigned = roots.filter(c => !c.ticketIds.length);
    if (unassigned.length || visibleJobs.length) {
      const n = emit({ ...base('no-ticket', 'no-ticket', 'No ticket', 'other', 0, null), memberCount: unassigned.length + visibleJobs.length });
      branch(n, [...unassigned.map(c => ({ ...c, priority: canvasPriority(c), render: (p: CanvasNode) => { agent(c, p, 'no-ticket'); } })),
        ...visibleJobs.map(j => ({ id: j.id, priority: 2, lastActivity: 0, render: (p: CanvasNode) => { jobNode(j.id, p); } }))]);
    }
  }
  if (options.showMessages && selected) for (const message of options.messages ?? []) {
    if (message.from.kind !== 'agent' || message.to.kind !== 'agent') continue;
    const from = source.conversationOf.get(message.from.sessionId), to = source.conversationOf.get(message.to.sessionId);
    if (from !== selected && to !== selected) continue;
    const a = nodes.find(n => n.conversationId === from), b = nodes.find(n => n.conversationId === to);
    if (a && b && a.id !== b.id) edges.push({ id: `message:${message.id}`, source: a.id, target: b.id, kind: 'message', messageCount: 1 });
  }
  const groups = [...groupCounts.values()].filter(g => nodes.some(n => n.groupId === g.id));
  const active = [...keep].map(id => conversations.get(id)!);
  return { ...source, groups, nodes, edges, stats: { needsYou: active.filter(c => c.needsYou).length,
    working: active.filter(c => canvasPriority(c) === 1).length, active: active.length, readers: visibleJobs.reduce((n, j) => n + j.readers.length, 0) } };
}
