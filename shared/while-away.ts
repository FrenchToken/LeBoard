export type WhileAwayEventKind = 'agent-run' | 'ticket' | 'inbox' | 'page';

export interface WhileAwayEvent {
  id: string;
  kind: WhileAwayEventKind;
  at: string;
  title: string;
  subtitle?: string | null;
  url: string;
  private: boolean;
}

export interface WhileAwayCounts {
  agentRuns: number;
  tickets: number;
  inbox: number;
  pages: number;
  total: number;
}

export interface WhileAwaySnapshot {
  /** Start of the away window (previousSessionEndAt, or fallback 12h ago on first run). */
  sinceAt: string;
  previousSessionEndAt: string | null;
  lastActiveAt: string | null;
  /** Minutes elapsed between sinceAt and generatedAt. */
  awayMinutes: number;
  /** True when no prior session gap >= 20 min was recorded yet (fell back to 12h). */
  fallbackWindow: boolean;
  counts: WhileAwayCounts;
  items: WhileAwayEvent[];
  generatedAt: string;
}

export interface PresenceHeartbeatResponse {
  lastActiveAt: string;
  previousSessionEndAt: string | null;
  sessionRolledOver: boolean;
}
