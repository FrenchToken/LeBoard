import { agentDisplayText } from '../../shared/agents-team';
import { useEffect, useSyncExternalStore } from 'react';
import { privateName } from './privateName';
import type { AgentSession } from '../../shared/contracts';
import type { MainAgentEntry, MainAgentsSnapshot } from '../../shared/main-agents';
import type { Messages } from '../i18n/en';
import { agentName, rawAgentName } from './agents';
import { agentLabel } from '../../shared/work-areas';

/** A main agent without a session name: its label, never an id (#152 review). */
const entryFallback = (entry: MainAgentEntry) => agentLabel(entry.label.trim(), entry.provider);
import type { PersonalAgentSnapshot, PersonalRole } from '../../shared/personal-agents';
import { ApiFailure, api, toFailure } from '../api';
import { useVisibleInterval } from './hooks';
import {
  ASSISTANT, MAIN_ROLES, onRoleBindingChange, refreshPersonalAgents, roleEntryId, roleSessionId, useKnownPersonalAgents, type Recipient,
} from './personalAgents';
import { requestId as newIdentity } from './uuid';

/*
 * The main agents: the board's list of named pointers to existing conversations (the Coach and the Tutor through
 * their roles, any other chat by its exact session ID), in their own order, apart from pinned chats. Reading it
 * launches nothing; adding lists an existing chat, never creates, forks or starts one. Which native conversation an
 * entry is, is the server's word: the board never builds one here.
 */

interface State {
  snapshot: MainAgentsSnapshot | null;
  failure: ApiFailure | null;
  /** The server has no main-agent list (404): only the two roles, as their own read reports them. */
  unsupported: boolean;
}
let state: State = { snapshot: null, failure: null, unsupported: false };
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;

function put(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach(listener => listener());
}
/*
 * After a failed read, one earlier read (RECOVERY_MS later) rather than waiting for the next periodic one: a passing
 * error then clears within seconds. One per run of failures (a success re-arms it), never two at once, and none once
 * nothing shows the list. Meanwhile the last list read stays shown, with the failure said beside it.
 */
const RECOVERY_MS = 5_000;
let recovery: ReturnType<typeof setTimeout> | null = null;
let recoveryUsed = false;
function cancelRecovery() {
  if (recovery !== null) clearTimeout(recovery);
  recovery = null;
}
function scheduleRecovery() {
  if (recovery !== null || recoveryUsed || listeners.size === 0) return;
  recoveryUsed = true;
  recovery = setTimeout(() => { recovery = null; if (listeners.size > 0) void refreshMainAgents(); }, RECOVERY_MS);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); if (listeners.size === 0) cancelRecovery(); };
};

export const CHECKING_REREAD_MS = 1500;

/** One shared read; the rail, the sidebar, the side panel and the chat menu all use it. */
export function refreshMainAgents(): Promise<void> {
  inflight ??= api.mainAgents()
    .then(snapshot => {
      recoveryUsed = false; cancelRecovery(); put({ snapshot, failure: null, unsupported: false });
      // The server answered before its check of the Desktop list ended: read again soon, while a page shows the list.
      if (snapshot.checking && listeners.size) setTimeout(() => { void refreshMainAgents(); }, CHECKING_REREAD_MS);
    })
    .catch((error: unknown) => {
      const failure = toFailure(error);
      // A route this server does not have, said once: the roles still show, from their own read.
      if (failure.status === 404 && !failure.code.startsWith('MAIN_AGENT')) put({ unsupported: true, failure: null });
      else { put({ failure }); scheduleRecovery(); }
    })
    .finally(() => { inflight = null; });
  return inflight;
}

// A role now bound to another conversation: the list (and every link built from it) is read again at once.
onRoleBindingChange(() => { void refreshMainAgents(); });

export interface MainAgentsView {
  /** The owner's character family from settings, when the list says it. */
  family?: import('../../shared/agents-team').CharacterFamily;
  /** In their order; null while nothing is known yet. */
  entries: MainAgentEntry[] | null;
  /** The list's version, against which a removal or a new order is written; null without a list. */
  version: number | null;
  /** The server has no list yet: the Coach and the Tutor only, and nothing can be added. */
  fallback: boolean;
  /** The last read failed (what is shown, if anything, is the previous read). */
  failure: ApiFailure | null;
}

/** The roles as the server's role read reports them: never a native ID made up here. */
function roleEntries(agents: PersonalAgentSnapshot[]): MainAgentEntry[] {
  return MAIN_ROLES.flatMap((role, order) => {
    const agent = agents.find(item => item.role === role);
    return agent ? [{ id: roleEntryId(role), label: role, backing: { kind: 'role' as const, role }, sessionId: roleSessionId(agent), provider: 'claude' as const, order, removable: false }] : [];
  });
}

const byOrder = (a: MainAgentEntry, b: MainAgentEntry) => a.order - b.order;

export function useMainAgents(): MainAgentsView {
  const current = useSyncExternalStore(subscribe, () => state, () => state);
  const agents = useKnownPersonalAgents();
  useEffect(() => { void refreshMainAgents(); }, []);
  useVisibleInterval(() => { void refreshMainAgents(); }, 60_000);
  // Without a list, the roles come from their own read: started once here if nothing else did.
  const fallback = current.unsupported;
  useEffect(() => { if (fallback && !agents) void refreshPersonalAgents(); }, [fallback, agents]);
  if (current.snapshot) return { entries: [...current.snapshot.entries].sort(byOrder), version: current.snapshot.version, fallback: false, failure: current.failure, family: current.snapshot.family };
  if (fallback) return { entries: agents ? roleEntries(agents) : null, version: null, fallback: true, failure: null };
  return { entries: null, version: null, fallback: false, failure: current.failure };
}

/** The last read, without starting one: for a menu that may wait for the next read. */
export function useKnownMainAgents(): MainAgentEntry[] | null {
  return useSyncExternalStore(subscribe, () => state, () => state).snapshot?.entries ?? null;
}

/**
 * The Inbox "Manager" mark (#111, Owner 12/11): a card asked by ANY main agent (the Coach, the Tutor, the Board
 * manager or any other agent in the main list), whatever its name. Null while the list is not known: no mark.
 */
export function isMainAgentSession(entries: readonly MainAgentEntry[] | null | undefined, sessionId: string | null | undefined): boolean {
  if (!entries || !sessionId) return false;
  return entries.some(entry => entry.sessionId === sessionId || (entry.backing.kind === 'session' && entry.backing.sessionId === sessionId));
}

export const entryRole = (entry: MainAgentEntry): PersonalRole | null => (entry.backing.kind === 'role' ? entry.backing.role : null);

/**
 * The name a main agent is shown under, the same in the rail, the sidebar, the side panel and its page: a name given
 * to it in the list (`customLabel`); else a role's own name; else the chat's current visible name, so renaming the
 * chat renames it here too; else the list's label. The native title and IDs are unchanged and stay in its details.
 */
/** The main agent's name before the name gate: for privacy decisions, never to render. */
export function mainAgentNameRaw(entry: MainAgentEntry, t: Messages, session?: AgentSession | null): string {
  const label = entry.label.trim();
  if (entry.customLabel && label) return label;
  const role = entryRole(entry);
  if (role) return t.mainAgents.role[role];
  return (session ? rawAgentName(session) : '') || entryFallback(entry);
}
export function mainAgentName(entry: MainAgentEntry, t: Messages, session?: AgentSession | null): string {
  const label = entry.label.trim();
  if (entry.customLabel && label) return privateName(agentDisplayText(label));
  const role = entryRole(entry);
  if (role) return t.mainAgents.role[role];
  return (session ? agentName(session) : '') || privateName(entryFallback(entry));
}
export const entryOfSession = (entries: MainAgentEntry[] | null, sessionId: string | null | undefined) =>
  (sessionId && entries ? entries.find(entry => entry.sessionId === sessionId) ?? null : null);

/* ───────────── Changes: each one your explicit action, answered by the server's list ───────────── */

export type MainAgentOutcome = { ok: true } | { ok: false; failure: ApiFailure };

async function change(run: () => Promise<MainAgentsSnapshot>): Promise<MainAgentOutcome> {
  try {
    put({ snapshot: await run(), failure: null, unsupported: false });
    return { ok: true };
  } catch (error) {
    const failure = toFailure(error);
    // Whatever happened (a conflict, a lost answer), the list shown is read again rather than guessed.
    void refreshMainAgents();
    return { ok: false, failure };
  }
}

const notRead = (): MainAgentOutcome => ({ ok: false, failure: new ApiFailure('Main agents not read yet.', 'INVALID_RESPONSE', 0) });

/** Lists this existing chat. Already listed: the server answers with the same list. */
export const addMainAgent = (sessionId: string) => change(() => api.mainAgentAdd({ requestId: newIdentity(), sessionId }));

export function removeMainAgent(id: string): Promise<MainAgentOutcome> {
  const version = state.snapshot?.version;
  if (version === undefined) return Promise.resolve(notRead());
  return change(() => api.mainAgentRemove(id, { requestId: newIdentity(), expectedVersion: version }));
}

/** One step up or down, written as the exact new order against the version read. */
export function moveMainAgent(id: string, offset: -1 | 1): Promise<MainAgentOutcome> {
  const snapshot = state.snapshot;
  if (!snapshot) return Promise.resolve(notRead());
  const ids = [...snapshot.entries].sort(byOrder).map(entry => entry.id);
  const at = ids.indexOf(id);
  const to = at + offset;
  if (at < 0 || to < 0 || to >= ids.length) return Promise.resolve({ ok: true });
  [ids[at], ids[to]] = [ids[to], ids[at]];
  return change(() => api.mainAgentOrder({ requestId: newIdentity(), expectedVersion: snapshot.version, ids }));
}

/* ───────────── Who the side panel talks to ───────────── */

export type RecipientView =
  | { kind: 'assistant' }
  | { kind: 'agent'; entry: MainAgentEntry }
  /** Still chosen, no longer listed: said, never replaced on its own. */
  | { kind: 'missing'; id: string }
  | { kind: 'pending' };

/** Nothing chosen yet: the first main agent. A choice is never changed here. */
export function resolveRecipient(recipient: Recipient | null, entries: MainAgentEntry[] | null): RecipientView {
  if (recipient === ASSISTANT) return { kind: 'assistant' };
  if (!entries) return { kind: 'pending' };
  if (recipient === null) return entries[0] ? { kind: 'agent', entry: entries[0] } : { kind: 'assistant' };
  const entry = entries.find(item => item.id === recipient);
  return entry ? { kind: 'agent', entry } : { kind: 'missing', id: recipient };
}
