import type { PersonalRole } from './personal-agents';

/** A main agent is a named pointer to one existing native conversation. It does not own another runtime. */
export interface MainAgentEntry {
  appearance?: import('./agents-team').AgentAppearance;
  id: string;
  label: string;
  backing: { kind: 'role'; role: PersonalRole } | { kind: 'session'; sessionId: string; desktopId?: string };
  sessionId: string;
  provider: 'claude' | 'codex';
  order: number;
  removable: boolean;
  customLabel?: boolean;
  unavailableReason?: string | null;
}
export interface MainAgentsSnapshot { family?: import('./agents-team').CharacterFamily; version: number; entries: MainAgentEntry[];
  /** A check of the Desktop list still runs: read again soon, an entry may have moved to a new conversation. */
  checking?: boolean }
export interface MainAgentAddInput { requestId: string; sessionId: string; label?: string }
export interface MainAgentRemoveInput { requestId: string; expectedVersion: number }
export interface MainAgentRenameInput extends MainAgentRemoveInput { label: string }
export interface MainAgentOrderInput { requestId: string; expectedVersion: number; ids: string[] }
