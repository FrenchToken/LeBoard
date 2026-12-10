import type { AgentMessage } from '../../shared/contracts';
import type { CompanionProvider } from '../../shared/companion';
import type { CoordinationAction, CoordinationAgent, CoordinationSnapshot } from '../../shared/coordination';
import type { Tone } from './agents';

/*
 * The assistant's team, as the board recorded it. Every launch and message
 * shown here is a backend receipt (`CoordinationAction` with a real
 * `messageId`), never something read from the model's text. A worker is an
 * analysis worker: it reasons over the board context it was given, with no
 * file, shell or edit tools. Delivery states are the channel's own; retrieved
 * means fetched, not understood.
 */

export type WorkerStatus = CoordinationAgent['status'];

export const WORKER_TONE: Record<WorkerStatus, Tone> = {
  pending: 'neutral', running: 'ok', idle: 'neutral', failed: 'danger', interrupted: 'warn', external: 'muted',
};

/** A run the board owns is under way: its native conversation has a writer. */
export const isBusy = (agent: CoordinationAgent) => agent.status === 'pending' || agent.status === 'running' || agent.activeRunId !== null;

/** Sent to a worker and not answered yet: the only messages worth polling for. */
function awaitingReply(message: AgentMessage, agents: CoordinationAgent[]): boolean {
  if (message.to.kind !== 'agent') return false;
  const to = message.to.sessionId;
  if (!agents.some(agent => agent.id === to || agent.sessionId === to)) return false;
  const state = message.delivery?.state;
  return state === 'published' || state === 'queued' || state === 'retrieved';
}

/** Something can still change without you doing anything: a run, or a message a worker has not answered. */
export function isLive(snapshot: CoordinationSnapshot | null): boolean {
  if (!snapshot) return false;
  return snapshot.agents.some(isBusy) || snapshot.messages.some(message => awaitingReply(message, snapshot.agents));
}

export interface Party {
  kind: 'human' | 'assistant' | 'worker' | 'broadcast' | 'unknown';
  id: string;
  name: string | null;
  provider: CompanionProvider | null;
  agent: CoordinationAgent | null;
  conversationId: string | null;
}

/** Who a message names, from the snapshots' actors and workers; `name` null when no snapshot knows it. */
export function partyOf(ref: AgentMessage['from'] | AgentMessage['to'], snapshots: readonly CoordinationSnapshot[]): Party {
  if (ref.kind === 'human') return { kind: 'human', id: 'human', name: null, provider: null, agent: null, conversationId: null };
  if (ref.kind === 'broadcast') return { kind: 'broadcast', id: 'broadcast', name: null, provider: null, agent: null, conversationId: null };
  const id = ref.sessionId;
  for (const snapshot of snapshots) {
    const agent = snapshot.agents.find(item => item.id === id || item.sessionId === id) ?? null;
    if (agent) return { kind: 'worker', id, name: agent.name, provider: agent.provider, agent, conversationId: snapshot.conversationId };
    const actor = snapshot.actors.find(item => item.id === id);
    if (actor) {
      const worker = actor.kind === 'worker' ? snapshot.agents.find(item => item.id === actor.id) ?? null : null;
      return { kind: actor.kind, id, name: actor.name, provider: actor.provider, agent: worker, conversationId: snapshot.conversationId };
    }
  }
  return { kind: 'unknown', id, name: null, provider: null, agent: null, conversationId: null };
}

/** Messages to or from this worker, oldest first. */
export function messagesOf(agent: CoordinationAgent, messages: readonly AgentMessage[]): AgentMessage[] {
  const ids = new Set([agent.id, agent.sessionId].filter((value): value is string => Boolean(value)));
  const mine = (ref: AgentMessage['from'] | AgentMessage['to']) => ref.kind === 'agent' && ids.has(ref.sessionId);
  return messages.filter(message => mine(message.from) || mine(message.to)).sort((a, b) => a.seq - b.seq);
}

/** The board's receipts for one assistant turn, in the order they were recorded. */
export function actionsOfTurn(snapshot: CoordinationSnapshot | null, turnId: string): CoordinationAction[] {
  if (!snapshot) return [];
  return snapshot.actions.filter(action => action.turnId === turnId).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** The worker a board session is, across every assistant chat; matched only on recorded IDs. */
export function workerForSession(snapshots: readonly CoordinationSnapshot[], ids: readonly (string | null | undefined)[]): { agent: CoordinationAgent; conversationId: string } | null {
  const wanted = new Set(ids.filter((value): value is string => Boolean(value)));
  if (!wanted.size) return null;
  for (const snapshot of snapshots) {
    const agent = snapshot.agents.find(item => (item.sessionId && wanted.has(item.sessionId)) || (item.nativeId && wanted.has(item.nativeId)));
    if (agent) return { agent, conversationId: snapshot.conversationId };
  }
  return null;
}

/** The assistant chat whose own native conversation this board session is, matched only on recorded native IDs. */
export function assistantForSession(snapshots: readonly CoordinationSnapshot[], ids: readonly (string | null | undefined)[]): string | null {
  const wanted = new Set(ids.filter((value): value is string => Boolean(value)));
  for (const snapshot of snapshots) {
    if (snapshot.actors.some(actor => actor.kind === 'assistant' && actor.nativeId && (wanted.has(actor.nativeId) || [...wanted].some(id => id.endsWith(`:${actor.nativeId}`))))) return snapshot.conversationId;
  }
  return null;
}

/** The whole team of every chat, for name lookups. */
export const allAgents = (snapshots: readonly CoordinationSnapshot[]) => snapshots.flatMap(snapshot => snapshot.agents);
