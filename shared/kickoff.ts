export const KICKOFF_FINDING_KINDS = ['bug', 'follow-up', 'todo', 'risk'] as const;
export type KickoffFindingKind = typeof KICKOFF_FINDING_KINDS[number];

export const KICKOFF_DISPOSITIONS = ['pending', 'promoted', 'snoozed', 'dismissed'] as const;
export type KickoffDisposition = typeof KICKOFF_DISPOSITIONS[number];

/** One actionable, unresolved discovery harvested from recent sessions. */
export interface KickoffProposal {
  id: string;
  findingKey: string;
  evidenceKey: string;
  editionDate: string;
  kind: KickoffFindingKind;
  title: string;
  summary: string;
  projectRef: string | null;
  targetRef: string | null;
  /** Bounded, redacted excerpt (never raw transcripts or secrets). */
  evidenceSnippet: string;
  sessionId: string;
  sessionTitle: string;
  observedAt: string;
  disposition: KickoffDisposition;
  snoozedUntil: string | null;
  promotedTicketId: string | null;
  promotedUrl: string | null;
  revision: number;
  private: boolean;
}

/** `GET /api/kickoff`: side-effect-free read shared by Today (Morning Kickoff) and Work (Harvest Queue). */
export interface KickoffView {
  revision: number;
  editionDate: string | null;
  generatedAt: string;
  proposals: KickoffProposal[];
  demo: boolean;
}

export interface KickoffActionInput {
  requestId: string;
  expectedRevision: number;
  /** Optional snooze duration in hours (default 24h, max 168h). */
  snoozeHours?: number;
  /** Optional local project ID when promoting to a local task. */
  localProjectId?: string;
}

export interface KickoffActionResult {
  ok: true;
  proposal: KickoffProposal;
  replayed: boolean;
  ticketId?: string;
  workItemUrl?: string;
}

/** W5 read interface: completed daily sessions indexed by local day (YYYY-MM-DD). */
export interface DailyCompletedSessionRecord {
  sessionRef: string;
  projectRef: string | null;
  completedAt: string;
  mode: string | null;
  evidenceRefs: string[];
}
