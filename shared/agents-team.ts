import type { MainAgentEntry } from './main-agents';
import type { NativeChatSendReceipt } from './native-chat';

export type TeamState = 'working' | 'waiting' | 'ready' | 'elsewhere' | 'off' | 'finished' | 'failed';
export type CharacterFamily = 'tiles' | 'drops';
export type CharacterAccessory = 'headset' | 'book' | 'whistle' | 'none';
export type CharacterColour = 'rose' | 'blue' | 'oat' | 'lilac' | 'clay';
export interface AgentAppearance { colour: CharacterColour; accessory: CharacterAccessory }
export interface TeamPresence {
  state: TeamState;
  /** Ready with no evidence means a readable conversation, not confirmed native availability. */
  evidence: string | null; observedAt: string | null; since: string | null;
  location: 'desktop' | 'terminal' | 'background' | null; application?: 'Claude Desktop' | 'Codex';
  detail: string | null;
}
export interface TeamNode {
  sessionId: string; name: string; task: string | null; mainId: string | null;
  parentId: string | null; ownerId: string | null; depth: number;
  /** Unknown creation times remain null. First observed activity is not a creation timestamp. */
  assignmentActive?: boolean;
  createdAt: string | null; presence: TeamPresence; appearance: AgentAppearance;
  cardIds: string[]; familyCardIds: string[]; taskOnly: boolean; background: boolean;
  /** The ticket of the current or last assignment: its work name, number and GitHub Projects status as written there. */
  ticket?: { id: string; title: string; number: number | null; status: string | null } | null;
  /** The project the conversation's folder belongs to, when the catalogue knows it. */
  project?: string | null;
  /** The newest native activity of this conversation or of its earlier sessions. */
  lastActivityAt?: string | null;
  /**
   * Earlier sessions of the same conversation, folded into this node: Desktop continuations, provider aliases
   * and a role's own earlier sessions. They are never listed as separate agents.
   */
  earlierSessionIds?: string[];
}
export interface AgentsTeam {
  observedAt: string; directory: { version: number; entries: MainAgentEntry[] };
  family: CharacterFamily; nodes: TeamNode[]; warnings: string[];
}
export interface AgentSpan {
  id: string; sessionId: string; startedAt: string; endedAt: string;
  kind: 'turn' | 'declared'; label: string; source: string;
}
export type AgentEventKind = 'created' | 'card' | 'answer' | 'received' | 'pr' | 'failure' | 'finish' | 'message';
export interface AgentEvent {
  id: string; sessionId: string; at: string; kind: AgentEventKind; label: string;
  source: string; targetId?: string; cardId?: string;
}
export interface AgentWait { sessionId: string; targetId: string; startedAt: string; endedAt: string | null }
export interface AgentsReplay {
  from: string; to: string; spans: AgentSpan[]; events: AgentEvent[]; waits: AgentWait[];
  /** Gaps are explicit; absence of a recorded span never proves idleness. */
  coverage: string[]; truncated: boolean;
}
export interface AgentIntervention {
  requestId: string; sessionId: string; parentId: string | null; acceptedAt: string;
  notification: 'unavailable';
}
export interface InterventionResult { send: NativeChatSendReceipt; note: AgentIntervention | null }

/** IDs and paths are addresses, never display names or disambiguators. Transcript content is not rewritten. */
export function agentDisplayText(value: string | null | undefined, fallback = 'Conversation'): string {
  const text = (value ?? '').replace(/\b(?:claude|codex):[^\s,;)]+/gi, '')
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '')
    .replace(/\b[0-9a-f]{8,}\b/gi, '')
    .replace(/(^|[\s(])(?:~?\/)[^\s]+/g, '$1')
    .replace(/\s+/g, ' ').replace(/^[\s·:–-]+|[\s·:–-]+$/g, '').trim();
  return text || fallback;
}

export function defaultAppearance(entry?: MainAgentEntry): AgentAppearance {
  const role = entry?.backing.kind === 'role' ? entry.backing.role : null;
  if (role === 'coach') return { colour: 'rose', accessory: 'whistle' };
  if (role === 'tutor') return { colour: 'blue', accessory: 'book' };
  if (role === 'editor') return { colour: 'lilac', accessory: 'none' };
  return { colour: 'oat', accessory: 'headset' };
}
