import type { AgentSession, WorkspaceSnapshot } from '../shared/contracts';
import type { MainAgentsSnapshot } from '../shared/main-agents';
import type { PersonalAgentSnapshot } from '../shared/personal-agents';
import type { WorkAssignment, WorkSnapshot } from '../shared/work';
import type { AgentsTeam, TeamNode, TeamPresence } from '../shared/agents-team';
import { agentDisplayText, defaultAppearance } from '../shared/agents-team';
import { freshWorkObservation } from './work-activity';

const spawnSources = new Set(['Codex thread_spawn_edges', 'Codex threads.source.subagent.thread_spawn',
  'Claude Agent tool_use and child sidecar', 'Claude child sidecar, spawnDepth 1',
  'Claude Desktop spawnedFrom', 'La Régie native launch receipt']);

/** A containing transcript, fork, ticket, folder or title is never a delegation edge. */
export function projectAgentsTeam(workspace: WorkspaceSnapshot, directory: MainAgentsSnapshot,
  work: WorkSnapshot, roles: PersonalAgentSnapshot[], assignments: WorkAssignment[], at = new Date().toISOString(), outcomes: {sessionId:string;status:string;at:string}[] = []): AgentsTeam {
  const sessions = new Map(workspace.sessions.map(s => [s.id, s]));
  const aliases = new Map<string, Set<string>>();
  for (const session of workspace.sessions) {
    const ids = [...session.identity?.aliases ?? [], ...(session.desktopConversation?.currentSessionId === session.id ? session.desktopConversation.previousSessionIds : [])];
    for (const id of ids) { const targets = aliases.get(id) ?? new Set(); targets.add(session.id); aliases.set(id, targets); }
  }
  // A role's own earlier sessions (rotations, background lanes) are the same main agent, as the role store records them.
  // So is a plain session in the role's own folder: no spawn edge, no Desktop line or fork of its own, no worker.
  for (const entry of directory.entries) {
    if (entry.backing.kind !== 'role') continue;
    const role = roles.find(r => r.role === (entry.backing as { role: string }).role);
    const folder = sessions.get(entry.sessionId)?.directory;
    const plain = folder ? workspace.sessions.filter(s => s.directory === folder && !s.spawnedBy && !s.desktopConversation && !s.worker && s.kind !== 'background').map(s => s.id) : [];
    const ids = [...role?.sessions?.map(s => s.nativeId) ?? [], ...role?.runs?.map(r => r.nativeId) ?? [], ...plain];
    for (const native of ids) {
      const id = native.includes(':') ? native : `${entry.provider}:${native}`;
      if (!native || id === entry.sessionId) continue;
      const targets = aliases.get(id) ?? new Set(); targets.add(entry.sessionId); aliases.set(id, targets);
    }
  }
  const canonical = (id: string) => aliases.get(id)?.size === 1 ? [...aliases.get(id)!][0] : id;
  const entries = new Map(directory.entries.map(entry => [canonical(entry.sessionId), entry]));
  // One node per conversation: an earlier session folds into the session it continues, when that one is known.
  const earlier = new Map<string, string[]>();
  for (const id of sessions.keys()) {
    const into = canonical(id);
    if (into !== id && (sessions.has(into) || entries.has(into)) && !entries.has(id)) earlier.set(into, [...earlier.get(into) ?? [], id]);
  }
  const folded = new Set([...earlier.values()].flat());
  const newest = (id: string) => [id, ...earlier.get(id) ?? []].map(key => sessions.get(key)?.lastActivityAt ?? null)
    .reduce<string | null>((a, b) => b && (!a || Date.parse(b) > Date.parse(a)) ? b : a, null);
  const candidates = new Map<string, Set<string>>();
  const propose = (child: string, parent: string) => {
    child = canonical(child); parent = canonical(parent);
    const set = candidates.get(child) ?? new Set(); set.add(parent); candidates.set(child, set);
  };
  const trusted = (source: string) => spawnSources.has(source) || workspace.demo && source === 'Synthetic spawn';
  for (const session of workspace.sessions) {
    const edge = session.spawnedBy;
    if (edge && edge.relation !== 'parent-conversation' && trusted(edge.source)) propose(session.id, edge.parentSessionId);
    const desktop = session.desktopConversation?.parent;
    if (desktop?.relation === 'spawn') propose(session.id, desktop.sessionId);
  }
  for (const a of assignments) {
    const parent = a.source.actorSessionId, proof = a.source.delegationEvidence;
    if (a.source.kind === 'delegation' && parent && proof && trusted(proof.source) && proof.ref === `${parent}->${a.sessionId}`) propose(a.sessionId, parent);
  }
  const parents = new Map<string, string>();
  const warnings = new Set<string>();
  for (const [child, options] of candidates) {
    if (entries.has(child)) continue;
    if (options.size !== 1) { warnings.add('Some helper links conflict. Those conversations stay outside the team.'); continue; }
    const parent = [...options][0];
    if (sessions.has(parent) || entries.has(parent)) parents.set(child, parent);
    else warnings.add('Some parents are not available. Their helpers stay outside the team.');
  }
  for (const id of parents.keys()) {
    const seen = new Set<string>(); let next: string | undefined = id;
    while (next && !seen.has(next)) { seen.add(next); next = parents.get(next); }
    if (next) { for (const key of seen) parents.delete(key); warnings.add('A circular helper link was excluded.'); }
  }
  const ticketStatus = new Map((work.tickets ?? []).map(t => [t.ticket.id, t.ticket.status ?? null]));
  const runtime = new Map(work.sessions.map(s => [s.sessionId, s.runtimeObservation]));
  const requests = new Map((workspace.inputRequests ?? []).filter(r => !r.closed && !r.answer && !r.chatAnswer && !r.conversationAnswer && !r.disposition?.deletedAt && !r.disposition?.refusedAt).map(r => [r.id, r]));
  const cards = new Map<string, string[]>();
  for (const r of requests.values()) { const id = canonical(r.asker.sessionId); cards.set(id, [...cards.get(id) ?? [], r.id]); }
  const current = new Map<string, WorkAssignment>();
  for (const a of [...assignments].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))) current.set(canonical(a.sessionId), a);
  const nodes: TeamNode[] = [];
  for (const id of new Set([...sessions.keys(), ...entries.keys()])) {
    if (folded.has(id)) continue;
    const session = sessions.get(id), entry = entries.get(id), roleName = entry?.backing.kind === 'role' ? entry.backing.role : null, role = roles.find(r => r.role === roleName);
    let owner = entry ? id : parents.get(id), depth = 0;
    while (owner && !entries.has(owner)) { depth++; owner = parents.get(owner); }
    if (owner && owner !== id) depth++;
    const ownerEntry = owner ? entries.get(owner) : undefined;
    const a = current.get(id), observation = runtime.get(id);
    const own = observation?.evidence.source !== 'Native descendant turn activity' && freshWorkObservation(observation ?? undefined, at) ? observation : null;
    const freshPresence = session?.presence?.status === 'open' && Date.parse(at) - Date.parse(session.presence.observedAt) <= 30_000 && Date.parse(session.presence.observedAt) <= Date.parse(at);
    const presence: TeamPresence = { state: 'ready', evidence: null, observedAt: null, since: null, location: null, detail: 'Live activity is not available.' };
    // #425: a role Claude Desktop holds is never « Ready » because an idle observation came in: the hold says where it is.
    const idleOwn = own && !own.waitingForOwner && own.state !== 'working';
    if (own && !(idleOwn && role?.hold)) Object.assign(presence, { state: own.waitingForOwner ? 'waiting' : own.state === 'working' ? 'working' : 'ready', evidence: own.evidence.source, observedAt: own.evidence.observedAt, since: own.since, detail: null });
    else if (role?.status === 'running') Object.assign(presence, { state: 'working', evidence: 'Role runtime', observedAt: at, since: role.lastRun?.startedAt ?? null, detail: null });
    else if (role && !role.enabled) Object.assign(presence, { state: 'off', evidence: 'Role setting', observedAt: at, detail: null });
    else if (role?.status === 'uncertain') Object.assign(presence, { state: 'failed', evidence: 'Role runtime', observedAt: at, detail: 'The last turn needs checking.' });
    else if (freshPresence || role?.hold) Object.assign(presence, { state: 'elsewhere', evidence: role?.hold ? 'Role holder' : session?.presence?.source, observedAt: role?.hold ? at : session?.presence?.observedAt, since: role?.hold?.since ?? session?.presence?.startedAt ?? null,
      location: role?.hold?.owner === 'desktop' ? 'desktop' : role?.hold?.owner === 'terminal' ? 'terminal' : session?.presence?.surface ?? null, detail: null });
    else if (role?.status === 'idle') Object.assign(presence, { state: 'ready', evidence: 'Role runtime', observedAt: at, detail: null });
    const outcome = outcomes.find(turn => turn.sessionId === id);
    if (!own && outcome?.status === 'failed' && (!session?.lastActivityAt || Date.parse(outcome.at) >= Date.parse(session.lastActivityAt))) Object.assign(presence, { state: 'failed', evidence: 'Failed native turn', observedAt: outcome.at, since: outcome.at, detail: 'The last recorded turn failed.' });
    if (presence.location === 'desktop') presence.application = session?.provider === 'codex' ? 'Codex' : 'Claude Desktop';
    if (presence.state !== 'working' && (cards.get(id)?.length ?? 0) > 0) Object.assign(presence, { state: 'waiting', evidence: 'Open card', observedAt: at, detail: null });
    if (!entry && own?.state !== 'working' && !own?.waitingForOwner && a?.lifecycle === 'ended' && a.endReason === 'completed' && (!session?.lastActivityAt || Date.parse(session.lastActivityAt) <= Date.parse(a.endedAt ?? ''))) Object.assign(presence, { state: 'finished', evidence: 'Completed assignment', observedAt: a.endedAt, since: a.endedAt, detail: null });
    if (a?.declaration && ['blocked', 'waiting-agent'].includes(a.declaration.state)) presence.detail = agentDisplayText(a.declaration.reason, a.declaration.state === 'blocked' ? 'The work is blocked.' : 'Waiting for another helper.');
    if (entry?.unavailableReason) presence.detail = 'This conversation could not be verified. Sending stays unavailable.';
    const name = agentDisplayText(entry?.customLabel ? entry.label : session?.preferences?.titleOverride ?? (entry?.backing.kind === 'role' ? entry.label : session?.nativeName ?? session?.nativeTitle ?? session?.title ?? entry?.label));
    nodes.push({ sessionId: id, name, task: a ? agentDisplayText(a.ticket.title, 'Assigned work') : null, mainId: entry?.id ?? null, ownerId: owner ?? null,
      parentId: parents.get(id) ?? null, depth: owner ? depth : 0, assignmentActive: a?.lifecycle === 'active', createdAt: null, presence,
      appearance: ownerEntry?.appearance ?? defaultAppearance(ownerEntry), cardIds: cards.get(id) ?? [], familyCardIds: [],
      taskOnly: session?.spawnedBy?.address === 'task-only', background: Boolean(session?.worker),
      ticket: a ? { id: a.ticket.id, title: agentDisplayText(a.ticket.title, 'Assigned work'), number: a.ticket.number ?? null, status: ticketStatus.get(a.ticket.id) ?? null } : null,
      project: session?.project?.name ?? null, lastActivityAt: newest(id), earlierSessionIds: earlier.get(id) ?? [] });
  }
  for (const node of nodes) node.familyCardIds = [...new Set(nodes.filter(other => other.sessionId === node.sessionId || other.ownerId === node.sessionId).flatMap(other => other.cardIds))];
  return { observedAt: at, directory, family: directory.family ?? 'tiles', nodes, warnings: [...warnings] };
}
