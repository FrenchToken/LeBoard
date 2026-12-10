import { useEffect, useSyncExternalStore } from 'react';
import type { PersonalAgentRun, PersonalAgentSnapshot, PersonalRole } from '../../shared/personal-agents';
import { api, toFailure, type ApiFailure, type PersonalAgentsRead, type ReaderRunView } from '../api';
import { knownParam, mergeSections } from '../../shared/sections';
import { useVisibleInterval } from './hooks';
import { isLost } from './nativeChat';
import { requestId as newIdentity } from './uuid';

/** The main agents, in the order they are shown: priorities, then course content, then the skills behind it. A role the server does not list is not shown. */
export const MAIN_ROLES: readonly PersonalRole[] = ['coach', 'tutor', 'editor'];
/** The model a role runs when the server does not report one (the runtime's own default). */
export const DEFAULT_ROLE_MODEL = 'claude-opus-5-5';

/** The board's identity of a role's native Claude Code conversation. */
export const roleSessionId = (agent: Pick<PersonalAgentSnapshot, 'nativeId'>) => `claude:${agent.nativeId}`;
export const roleModel = (agent: PersonalAgentSnapshot) => (agent as PersonalAgentSnapshot & { model?: string | null }).model ?? DEFAULT_ROLE_MODEL;
export const uncertainRun = (agent: PersonalAgentSnapshot): PersonalAgentRun | null => agent.runs.find(run => run.status === 'uncertain') ?? null;

/*
 * Fields of the role contract newer than shared/personal-agents.ts: read as optional,
 * so an older server simply shows less (no unread count).
 */
/** `provider`: when the server says it; a role runs Claude Code otherwise. */
export interface RoleReply { runId: string; nativeId: string; at: string; text: string; provider?: 'claude' | 'codex' }
export interface RoleInbox { unseenCount: number; latestReply: RoleReply | null; seenAt: string | null }
type WithContract = PersonalAgentSnapshot & { inbox?: RoleInbox | null };

export const roleInbox = (agent: PersonalAgentSnapshot): RoleInbox | null => (agent as WithContract).inbox ?? null;
export const roleUnseen = (agent: PersonalAgentSnapshot) => Math.max(0, roleInbox(agent)?.unseenCount ?? 0);

/**
 * The role's latest completed reply: the server's inbox when it has one, else the newest completed run with a reply
 * (an older server). Never a running or failed turn.
 */
export function latestReply(agent: PersonalAgentSnapshot): RoleReply | null {
  const inbox = roleInbox(agent);
  if (inbox) return inbox.latestReply;
  const run = [...agent.runs].filter(item => item.status === 'completed' && item.reply.trim())
    .sort((a, b) => (b.finishedAt ?? b.startedAt).localeCompare(a.finishedAt ?? a.startedAt))[0];
  return run ? { runId: run.id, nativeId: run.nativeId, at: run.finishedAt ?? run.startedAt, text: run.reply } : null;
}

/** Something that stopped or blocks the role, said rather than left as silence. Null when it is fine. */
export type RoleProblem =
  | { kind: 'uncertain'; run: PersonalAgentRun }
  | { kind: 'retrying'; attempt: number; maxAttempts: number; nextAt: string | null }
  | { kind: 'failed'; run: PersonalAgentRun; detail: string | null }
  | { kind: 'unavailable' } | { kind: 'disabled' } | { kind: 'manual' };
export function roleProblem(agent: PersonalAgentSnapshot): RoleProblem | null {
  const unsure = uncertainRun(agent);
  if (unsure) return { kind: 'uncertain', run: unsure };
  if (agent.hold) return null;
  if (agent.retry) return { kind: 'retrying', attempt: agent.retry.attempt, maxAttempts: agent.retry.maxAttempts, nextAt: agent.retry.nextAt };
  if (agent.status === 'unavailable') return { kind: 'unavailable' };
  if (agent.status === 'disabled' || !agent.enabled) return { kind: 'disabled' };
  if (agent.mode === 'manual') return { kind: 'manual' };
  const last = agent.lastRun;
  if (last?.status === 'resolved' && ['withdrawn', 'preempted', 'retry-recovered'].includes(last.resolution ?? '')) return null;
  if (last && last.status !== 'running' && last.status !== 'retrying' && (last.error || last.notice)) {
    return { kind: 'failed', run: last, detail: last.notice?.message ?? last.diagnostic?.lastErrorLine ?? last.error };
  }
  return null;
}

/** Your messages the board holds for the role and has not delivered yet, or is delivering now; oldest first. */
export const waitingMessages = (agent: PersonalAgentSnapshot) => agent.events
  .filter(event => event.type === 'human-message' && (event.state === 'queued' || event.state === 'running' || event.state === 'uncertain'))
  .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

interface State { agents: PersonalAgentSnapshot[] | null; readerRuns: ReaderRunView[]; failed: boolean }
let state: State = { agents: null, readerRuns: [], failed: false };
/** The last full read and its section hashes: an unchanged section is not sent again (shared/sections.ts). */
let lastRead: PersonalAgentsRead | null = null;
let known: Record<string, string> | null = null;
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;

/*
 * A role bound to another native conversation (an explicit rebind, or its Desktop chat advancing): whoever lists the
 * main agents reads again at once rather than at its next poll, so no link keeps pointing at the previous one.
 */
const bindingListeners = new Set<() => void>();
export function onRoleBindingChange(listener: () => void) { bindingListeners.add(listener); }
const bindings = (agents: PersonalAgentSnapshot[] | null) => (agents ? agents.map(agent => `${agent.role}:${agent.nativeId}`).sort().join('|') : null);
function noteBindings(before: PersonalAgentSnapshot[] | null, after: PersonalAgentSnapshot[] | null) {
  const was = bindings(before);
  if (was !== null && was !== bindings(after)) bindingListeners.forEach(listener => listener());
}

/** A snapshot one of the role's own endpoints returned: replaces that role at once, without waiting for the next read. */
export function adoptPersonalAgent(snapshot: PersonalAgentSnapshot | null | undefined) {
  if (!snapshot || typeof snapshot !== 'object' || !MAIN_ROLES.includes(snapshot.role) || !state.agents) return;
  const before = state.agents;
  state = { ...state, agents: state.agents.map(agent => (agent.role === snapshot.role ? snapshot : agent)) };
  // The shown agents are no longer what the server hashed: read them in full next time.
  if (known) { const { agents: _agents, ...rest } = known; known = rest; }
  noteBindings(before, state.agents);
  listeners.forEach(listener => listener());
}

/*
 * "Seen" is recorded only for a completed reply actually on screen (see the role conversation), once per reply,
 * never from a fetch or from Today. The server keeps it monotonic; a failure is simply tried on the next view.
 */
const seenSent = new Set<string>();
export function markReplySeen(role: PersonalRole, runId: string) {
  const key = `${role}:${runId}`;
  if (seenSent.has(key)) return;
  seenSent.add(key);
  api.personalAgentSeen(role, { runId }).then(adoptPersonalAgent, () => { seenSent.delete(key); });
}

/** One shared read of the main agents; the rail, the workspace and the assistant panel all use it. */
export function refreshPersonalAgents(): Promise<void> {
  let changed = true;
  inflight ??= api.personalAgents(undefined, knownParam(known))
    .then(async response => {
      let data = mergeSections<PersonalAgentsRead>(lastRead, response);
      if (!data) { response = await api.personalAgents(); data = mergeSections<PersonalAgentsRead>(null, response); }
      if (!data) throw new Error('Incomplete agents read.');
      known = response.sectionHashes ?? null;
      // Nothing changed since the last read: keep the same state, so no view renders again.
      if (lastRead && !state.failed && state.agents && response.unchanged?.includes('agents') && response.unchanged.includes('reader')) { lastRead = data; changed = false; return; }
      lastRead = data;
      const before = state.agents;
      state = { agents: MAIN_ROLES.map(role => data.agents.find(agent => agent.role === role)).filter((a): a is PersonalAgentSnapshot => Boolean(a)), readerRuns: data.reader?.runs ?? [], failed: false };
      reconcileRoleSends(state.agents ?? []);
      noteBindings(before, state.agents);
    })
    .catch(() => { state = { ...state, failed: true }; })
    .finally(() => { inflight = null; if (changed) listeners.forEach(listener => listener()); });
  return inflight;
}

function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

export function usePersonalAgents(): State {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => { void refreshPersonalAgents(); }, []);
  useVisibleInterval(() => { void refreshPersonalAgents(); }, 8_000);
  return snapshot;
}

/** The last read of the main agents, without starting or repeating a read: for a label that may wait for the next one. */
export function useKnownPersonalAgents(): PersonalAgentSnapshot[] | null {
  return useSyncExternalStore(subscribe, () => state, () => state).agents;
}

/** The main agent whose native conversation this board session is, if any. */
export function useMainAgentFor(sessionId: string | null | undefined): PersonalAgentSnapshot | null {
  const { agents } = usePersonalAgents();
  if (!sessionId || !agents) return null;
  return agents.find(agent => roleSessionId(agent) === sessionId) ?? null;
}

/*
 * Who the side panel talks to: one main agent, by its directory entry ID (never a native ID that may change), or the
 * separate board assistant. Kept for this browser, across tabs and reloads. Only you change it: a removed agent stays
 * chosen and is said to be gone, so a draft is never carried silently to someone else.
 */
export type Recipient = 'assistant' | string;
export const ASSISTANT: Recipient = 'assistant';
export const roleEntryId = (role: PersonalRole) => `role:${role}`;
const RECIPIENT_KEY = 'mb.assistant.recipient';
function loadRecipient(): Recipient | null {
  const read = (storage: () => Storage) => { try { return storage().getItem(RECIPIENT_KEY); } catch { return null; } };
  // A tab of the previous version kept 'coach' or 'tutor' for itself: the same agent, under its entry ID.
  const value = read(() => localStorage) ?? read(() => sessionStorage);
  if (!value) return null;
  return value === 'coach' || value === 'tutor' ? roleEntryId(value) : value;
}
/** `null`: nothing chosen yet in this browser, so the first main agent. */
let recipient: Recipient | null = loadRecipient();
const recipientListeners = new Set<() => void>();
export function setRecipient(next: Recipient) {
  recipient = next;
  try { localStorage.setItem(RECIPIENT_KEY, next); } catch { /* the choice still holds in memory */ }
  recipientListeners.forEach(listener => listener());
}
export function getRecipient(): Recipient | null {
  return recipient;
}

export function useRecipient(): Recipient | null {
  return useSyncExternalStore(listener => { recipientListeners.add(listener); return () => { recipientListeners.delete(listener); }; }, () => recipient, () => recipient);
}

/** Your unsent message to the Coach or the Tutor: kept for this browser tab, across pages and reloads, until it is sent. */
const DRAFT_PREFIX = 'mb.role.draft.';
const roleDrafts = new Map<PersonalRole, string>();
const draftListeners = new Set<() => void>();
export function roleDraft(role: PersonalRole): string {
  let text = roleDrafts.get(role);
  if (text === undefined) {
    try { text = sessionStorage.getItem(DRAFT_PREFIX + role) ?? ''; } catch { text = ''; }
    roleDrafts.set(role, text);
  }
  return text;
}
export function setRoleDraft(role: PersonalRole, text: string) {
  roleDrafts.set(role, text);
  try { if (text) sessionStorage.setItem(DRAFT_PREFIX + role, text); else sessionStorage.removeItem(DRAFT_PREFIX + role); } catch { /* Kept in memory only. */ }
  draftListeners.forEach(listener => listener());
}
export function useRoleDraft(role: PersonalRole): string {
  return useSyncExternalStore(listener => { draftListeners.add(listener); return () => { draftListeners.delete(listener); }; }, () => roleDraft(role), () => roleDraft(role));
}

/*
 * One send per role at a time, shared by the role page and the side panel. Request identity:
 * - a send whose outcome is unknown (no answer, a server failure) keeps its exact request (same ID, same text)
 *   until it is retried or reconciled with the role's queue; its text cannot be edited meanwhile, so no other
 *   payload ever travels under that ID. It is kept for this tab across reloads, like the draft;
 * - a send the server clearly refused releases its ID: the next send, edited or not, is a new request.
 */
export type RoleSendState =
  | { phase: 'idle' }
  | { phase: 'sending'; requestId: string; text: string }
  | { phase: 'uncertain'; requestId: string; text: string; failure: ApiFailure | null }
  | { phase: 'refused'; failure: ApiFailure };

const SEND_PREFIX = 'mb.role.send.';
const IDLE: RoleSendState = { phase: 'idle' };
const roleSends = new Map<PersonalRole, RoleSendState>();
const sendListeners = new Set<() => void>();

function readSend(role: PersonalRole): RoleSendState {
  let current = roleSends.get(role);
  if (current) return current;
  current = IDLE;
  try {
    const stored = JSON.parse(sessionStorage.getItem(SEND_PREFIX + role) ?? 'null') as { requestId?: unknown; text?: unknown } | null;
    // A send interrupted by a reload has an unknown outcome: the same request, never a new one.
    if (stored && typeof stored.requestId === 'string' && typeof stored.text === 'string') current = { phase: 'uncertain', requestId: stored.requestId, text: stored.text, failure: null };
  } catch { /* Nothing kept. */ }
  roleSends.set(role, current);
  return current;
}

function putSend(role: PersonalRole, next: RoleSendState) {
  roleSends.set(role, next);
  try {
    if (next.phase === 'sending' || next.phase === 'uncertain') sessionStorage.setItem(SEND_PREFIX + role, JSON.stringify({ requestId: next.requestId, text: next.text }));
    else sessionStorage.removeItem(SEND_PREFIX + role);
  } catch { /* Kept in memory only. */ }
  sendListeners.forEach(listener => listener());
}

export function useRoleSend(role: PersonalRole): RoleSendState {
  return useSyncExternalStore(listener => { sendListeners.add(listener); return () => { sendListeners.delete(listener); }; }, () => readSend(role), () => readSend(role));
}

async function deliverRoleMessage(role: PersonalRole, id: string, text: string) {
  putSend(role, { phase: 'sending', requestId: id, text });
  try {
    await api.personalAgentMessage(role, { requestId: id, text });
    // Accepted means queued. The draft is cleared only if it still is the text that was sent.
    if (roleDraft(role).trim() === text) setRoleDraft(role, '');
    putSend(role, IDLE);
    await refreshPersonalAgents();
  } catch (error) {
    const failure = toFailure(error);
    putSend(role, isLost(failure, error) ? { phase: 'uncertain', requestId: id, text, failure } : { phase: 'refused', failure });
    if (!isLost(failure, error)) void refreshPersonalAgents();
  }
}

/** A new message, with a new request. Ignored while a send is in flight or unconfirmed (that one must be settled first). */
export function sendRoleMessage(role: PersonalRole, text: string): boolean {
  const current = readSend(role);
  if (current.phase === 'sending' || current.phase === 'uncertain' || !text.trim()) return false;
  void deliverRoleMessage(role, newIdentity(), text.trim());
  return true;
}

/** The unconfirmed send again: the same request ID and the same text, so the server can never queue it twice. */
export function retryRoleMessage(role: PersonalRole) {
  const current = readSend(role);
  if (current.phase === 'uncertain') void deliverRoleMessage(role, current.requestId, current.text);
}

/** A refusal read: the next send is a new request. */
export function dismissRoleRefusal(role: PersonalRole) {
  if (readSend(role).phase === 'refused') putSend(role, IDLE);
}

/**
 * An unconfirmed send the role's queue now holds (the event carries its request ID as its key or in its payload):
 * it was accepted; it is not sent again and its draft is cleared. Without such proof it stays unconfirmed.
 */
function reconcileRoleSends(agents: PersonalAgentSnapshot[]) {
  for (const agent of agents) {
    const current = roleSends.get(agent.role) ?? readSend(agent.role);
    if (current.phase !== 'uncertain') continue;
    const held = agent.events.some(event => event.type === 'human-message' && (event.key === current.requestId || event.payload.requestId === current.requestId));
    if (!held) continue;
    if (roleDraft(agent.role).trim() === current.text) setRoleDraft(agent.role, '');
    putSend(agent.role, IDLE);
  }
}
