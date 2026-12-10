/** GET /api/work-notes?date=YYYY-MM-DD: current registry entries for one Paris day. */
export type { WorkNotesDay, WorkNotesAddition } from './work-notes';

/** The agent providers a Board tool call can come from (page creator, catalogue lead and priority author, input-api caller). */
export const CALLER_PROVIDERS = ['claude', 'codex', 'gemini'] as const;
export type Provider = 'codex' | 'claude' | 'gemini' | 'other';
export type SessionState = 'working' | 'waiting' | 'idle' | 'stopped' | 'unknown';

export interface Ticket {
  id: string;
  externalId: string | null;
  number: number | null;
  title: string;
  body: string;
  status: string;
  source: 'github' | 'local';
  url: string | null;
  repository: string | null;
  labels: string[];
  assignees: string[];
  updatedAt: string | null;
  threadIds: string[];
  movable?: boolean;
  moveReason?: string | null;
  /** Canonical repository issues retain aliases for earlier project-item links. */
  aliases?: string[];
  issueState?: 'open' | 'closed' | 'draft';
  projects?: { projectId: string; itemId: string; status: string; sync?: BoardSync }[];
  /** Present only on a ticket projected into one project's board. */
  projectId?: string;
  /** Board-owned column of a GitHub issue outside every GitHub project. */
  boardStatus?: string;
  /** On a projected ticket: the GitHub write that follows a Board move, while it is pending or after it failed. */
  sync?: BoardSync;
  /** Board-owned metadata, absent on legacy tasks and GitHub issues. */
  localProjectId?: string | null;
  due?: string | null;
  revision?: number;
  /** W4: private local ticket (e.g. promoted from a private Kickoff finding). Hidden from observers. */
  private?: boolean;
  createdAt?: string;
  doneAt?: string | null;
}

/** #364: why a ticket moved into Done closes its GitHub issue: `completed` (Close) or `not_planned` (Close as not planned). */
export type CloseReason = 'completed' | 'not_planned';

/** A GitHub project write that follows a Board move. The Board keeps the move whatever happens. */
export interface BoardSync {
  state: 'pending' | 'failed';
  message: string | null;
  at: string;
}

export interface TicketProject {
  id: string;
  title: string;
  number: number;
  url: string;
  statuses: string[];
  available: boolean;
  /**
   * The Board's own GitHub project (config `github.project`). It mirrors the repository's tickets: they keep their
   * repository's configured Work project (area, chip), as before the mirror existed.
   */
  mirror?: boolean;
}

/** Read coverage for one configured repository, independent of other repositories. */
export interface TicketRepository {
  repository: string;
  url: string;
  stale: boolean;
  complete: boolean;
  projectsComplete: boolean;
  total: number;
  warning: string | null;
  fetchedAt: string;
  syncedAt: string | null;
}

/** Personal board organisation. Native titles, ownership and execution stay with the provider. */
export interface AgentPreferences {
  titleOverride: string | null;
  pinned: boolean;
  pinnedAt: string | null;
  promoted: boolean;
  updatedAt: string | null;
  revision: number;
}
export type AgentPreferencesPatch = Partial<Pick<AgentPreferences, 'titleOverride' | 'pinned' | 'promoted'>>;

export interface AgentSession {
  id: string;
  nativeId: string | null;
  bridgeId: string | null;
  provider: Provider;
  title: string;
  state: SessionState;
  nativeName?: string | null;
  nativeTitle?: string | null;
  lastInteractionAt?: { at: string; source: string } | null;
  project?: { id: string; name: string; root: string | null; source: 'git-common-dir' | 'git-remote' | 'cwd' } | null;
  spawnedBy?: { parentSessionId: string; parentNativeId: string; childRef: string; address: 'conversation' | 'task-only'; source: string; relation?: 'spawn' | 'parent-conversation' } | null;
  /** Claude Code sub-agent only: its sidecar model, else the last model its transcript answered with. Null when unknown. */
  model?: string | null;
  archived?: { at: string } | null;
  preferences?: AgentPreferences;
  observation: 'live' | 'history' | 'unknown';
  observedAt: string;
  lastActivityAt: string | null;
  directory: string | null;
  branch: string | null;
  source: 'happier' | 'codex' | 'claude';
  controllable: boolean;
  controlReason: string | null;
  capabilities: { send: boolean; attach: boolean; resume: boolean; switchProvider: boolean };
  threadIds: string[];
  identity?: { nativeId: string | null; nativeIdSource: 'provider' | 'bridge-metadata' | null; bridgeId: string | null; aliases: string[] };
  nativeSignal?: { value: string; source: string; observedAt: string } | null;
  kind?: 'interactive' | 'background' | null;
  registration?: { name: string; registeredAt: string; doNotDisturb?: boolean } | null;
  canConnect?: boolean;
  connectionReason?: string | null;
  presence?: { status: 'open' | 'unconfirmed'; source: string; observedAt: string; pid: number | null; startedAt: string | null; surface: 'terminal' | 'desktop' | 'background' };
  historyAccess?: 'configured-root' | 'on-demand';
  nativeActions?: import('./native-actions').NativeSessionActions;
  nativeAttachId?: string | null;
  /** Provider-declared logical desktop conversation; native run/history IDs remain distinct. */
  desktopConversation?: {
    id:string; currentSessionId:string; previousSessionIds:string[]; source:string;
    parent?:{sessionId:string;relation:'spawn'|'fork'};
  };
  /**
   * A Board job run, never one of Owner's conversations: a native receipt saved by the job (`receipt`, the default),
   * a folder under a Board job root of the data directory (`directory`, #278), or a first-line tag the Board writes
   * (`title`). Never from a folder name or a title alone.
   */
  worker?: { workflow: 'work-recall' | 'morning-news' | 'course-consolidation' | 'reader' | 'mail-triage' | 'wake-filter' | 'workflow-repair' | 'cold-reader'; role: string; observedAt: string | null; source?: 'receipt' | 'directory' | 'title' };
  reachability?: { status: 'reachable' | 'wake-unavailable' | 'do-not-disturb' | 'paused' | 'not-registered'; reason: string | null; route: string | null };
}

export interface WorkThread {
  id: string;
  title: string;
  ticketIds: string[];
  sessionIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ThreadEvent {
  id: string;
  threadId: string;
  type: 'created' | 'note' | 'session-linked' | 'message-sent' | 'message-failed';
  text: string;
  sessionId: string | null;
  createdAt: string;
}

export interface TranscriptMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  createdAt: string | null;
  /** Native runtime event, never presented as a human-authored message. */
  activity?: { type: 'task' | 'tool' | 'system'; title: string; taskId?: string; status?: string; /** Claude Code's compaction summary: its own folded line, never merged into a run. */ compaction?: true;
    /** #321: a message another session sent to this chat (its sender). What follows it answers that peer, not Owner. */ peer?: string };
  /** #321: an agent message that answers a peer, not Owner: the peer's name (set by the reader's projection). */
  replyTo?: string;
  contentTruncated?: boolean;
  /** A verified Board continuation, projected from its accepted chat packet. */
  fromNote?: import('./page-notes').FromNote;
  chatTurnId?: string;
  /** Display provenance across registered role conversations, never a merged native context. */
  segment?: { sessionId: string; nativeId: string; provider: 'claude' | 'codex'; nativeMessageId?: string; startedAt: string | null; retiredAt: string | null; reason: string | null };
}

export interface ConnectorStatus {
  id: 'github' | 'happier' | 'local-sessions';
  name: string;
  state: 'connected' | 'unavailable' | 'error';
  detail: string;
  checkedAt: string;
}

export interface WorkspaceSnapshot {
  project: { title: string; url: string | null; repository: string | null };
  tickets: Ticket[];
  sessions: AgentSession[];
  threads: WorkThread[];
  statuses: string[];
  connectors: ConnectorStatus[];
  fetchedAt: string;
  stale: boolean;
  warnings: string[];
  demo: boolean;
  /** Read-only canvas replay bench only. Production does not emit this marker. */
  replay?: { kind: 'real-data-snapshot'; observedAt: string };
  /** Optional read-only binding evidence, including the canvas replay's separate API captures. */
  mainAgents?: import('./main-agents').MainAgentsSnapshot;
  personalAgents?: Pick<import('./personal-agents').PersonalAgentSnapshot, 'role' | 'nativeId' | 'desktopId'>[];
  projects?: TicketProject[];
  repositoryCoverage?: { complete: boolean; projectsComplete: boolean; total: number; warning: string | null };
  repositories?: TicketRepository[];
  /** GitHub source times, independent of the local workspace response time. */
  githubSync?: {
    intervalMs: number;
    checkedAt: string | null;
    syncedAt: string | null;
    nextCheckAt: string | null;
  };
  presenceSources?: { provider: Provider; available: boolean; checkedAt: string; error: string | null }[];
  inputRequests?: import('./attention').InputRequest[];
  inputSources?: import('./attention').InputSource[];
  /** No completed native catalogue is available yet; views can render other local data while it is read. */
  discoveryPending?: boolean;
}

export interface ThreadDetail { thread: WorkThread; events: ThreadEvent[] }
export interface SessionDetail {
  session: AgentSession;
  messages: TranscriptMessage[];
  truncated: boolean;
  history?: {
    /** Version captured before reading this page. Only a latest-page read establishes the send baseline. */
    revision?: string;
    /** Opaque cursor for the preceding page; append-only growth does not invalidate it. */
    before: string | null;
    hasMore: boolean;
    limitation: 'bridge-window' | 'large-record' | null;
  };
}
export interface ApiError { error: string; code: string }

export interface SendMessageInput { text: string; requestId: string; threadId?: string }
export interface ActionResult { ok: boolean; message: string; receiptId?: string; deliveredTo?: string; route?: import('./attention').AnswerRouteKind }

export interface TicketMove {
  outcome: 'confirmed' | 'conflict-before-write' | 'changed-after-write' | 'uncertain' | 'failed';
  ticket: Ticket | null;
  observedStatus: string | null;
  writtenAt: string | null;
  readAt: string | null;
  message: string;
}
export interface AgentMessage {
  id: string; seq: number;
  from: { kind: 'agent'; sessionId: string } | { kind: 'human' };
  to: { kind: 'agent'; sessionId: string } | { kind: 'broadcast' } | { kind: 'human' };
  text: string; ticketId: string | null;
  inReplyTo: string | null; rootId: string; depth: number;
  createdAt: string; attestation: 'transport' | 'human';
  delivery: { state: 'published' | 'queued' | 'retrieved' | 'replied' | 'uncertain' | 'wake-unavailable' | 'held' | 'paused' | 'refused' | 'failed'; at: string; reason: string | null; nativeRef: string | null } | null;
}
export interface ChannelState { paused: boolean; pausedRootIds: string[]; bounds: { maxDepth: number; perHour: number } }
export interface MessageBoard { messages: AgentMessage[]; channel: ChannelState; lastSeq: number; truncated: boolean; routingEnabled?: boolean }
export interface PublishMessage { to: AgentMessage['to']; text: string; ticketId?: string; inReplyTo?: string; requestId: string }
export interface AgentConnection { session: AgentSession; instructions: string }

// Disjoint input classes. Reasoning is a subset of output, never an extra total.
export interface TokenCounts { inputUncached: number | null; cacheRead: number | null; cacheWrite: number | null; output: number | null; reasoningIncludedInOutput: number | null; inputTotal?: number | null; missing?: string[] }
export interface UsageDay { date: string; provider: Provider; model: string | null; tokens: TokenCounts; discontinuities: number }
export interface UsageAgent { sessionId: string; provider: Provider; model: string | null; date: string; tokens: TokenCounts; lastObservedAt: string; outputPerSecond: number | null; windowSeconds: number | null; discontinuities?: number }
export interface UsageLimit { provider: Provider; window: string; usedPercent: number | null; resetsAt: string | null; observedAt: string | null; availability: 'observed' | 'unavailable'; reason: string | null; source?: 'account' | 'journal'; refreshError?: string | null; refreshEveryMs?: number }
export interface UsageSnapshot {
  generatedAt: string; timezone: string;
  coverage: string[]; days: UsageDay[]; agents: UsageAgent[];
  rhythm: { windowSeconds: number; from: string; to: string; tokens: TokenCounts; outputPerSecond: number | null };
  limits: UsageLimit[]; limitHistory: UsageLimit[];
  presenceHistory?: { at: string; provider: Provider; interactive: number | null; background: number | null }[];
  diagnostics?: UsageDiagnosticDay[];
  diagnosticCoverage?: { files: number; pending: number; skipped: number; sampleCap: number };
}

/** Native runtime observations, not task-quality scores or attestations of hidden model versions. */
export interface UsageDiagnosticDay {
  date: string; sessionId: string; provider: Provider; model: string | null;
  finishedTurns: number; reportedErrors: number; retries: number; interruptions: number;
  turnDurationsMs: number[]; durationSamples: number;
  firstTokenMs?: number[]; firstTokenSamples?: number;
  intervalRates: number[]; intervalSamples: number;
  errorCategories: { rateLimit: number; authentication: number; network: number; provider: number; other: number };
  lastObservedAt: string;
}
