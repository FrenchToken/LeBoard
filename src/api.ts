import type { AccountKeyTestResponse, AccountKeysResponse, AuthWorkspace, AuthWorkspaceProfile, ByokKeyStatus, ByokProvider, WorkspaceOnboardingInput } from '../shared/auth';
import type { McpConnector, McpConnectorCreateInput, McpConnectorsListResponse, McpConnectorTestResponse, McpConnectorUpdateInput, McpExportConfigResponse } from '../shared/mcp-connectors';
import type { KickoffActionInput, KickoffActionResult, KickoffView } from '../shared/kickoff';
import type { TicketRunInput, TicketRunRecord, TicketRunTargetsSnapshot } from '../shared/ticket-runs';
import type { DocumentBlock } from '../shared/native-documents';
import type { OwnerWords } from '../shared/owner-words';
import type { ProfileResponse } from '../shared/profile';
import type { LibraryAction, LibraryActionResult } from '../shared/library-actions';
import type { InboxSendInput, InboxSendResult } from '../shared/inbox-send';
import { observeBuild } from './lib/clientReliability';
import { isObserver } from './lib/uiTelemetry';
import type { AdaptiveConceptBrief, AdaptiveLearnerProfile, ErrorBookEntry, ErrorBookStatus, FsrsConceptCard, FsrsRating, KnowledgeHealthReport, KnowledgeIndexStats, KnowledgeIngestInput, KnowledgeIngestResult, KnowledgeLayer, RecallResponse } from '../shared/knowledge-os';
const observerMode = () => { try { return isObserver(); } catch { return false; } };
import type { LocalProject, LocalTaskOptions, ProjectCsvTable, ProjectCsvWrite, ProjectFilePreview, ProjectHeader, ProjectHome, ProjectLink, ProjectLinkInput, ProjectPatch, WorkProjects } from '../shared/work-projects';
import type { AreaId } from '../shared/work-areas';
import type { WorkItemPage, WorkItemPatch } from '../shared/work-items';
import type { TodaySnapshot } from '../shared/today';
import type { NightBlockToday, NightBlockAnswerInput, NightBlockAnswerReceipt, NightBlockHistory } from '../shared/night-block';
import type { FeedbackReviewToday } from '../shared/feedback-review';
import type { OutputVoteResponse, VoteKind, VoteValue } from '../shared/output-votes';
import type { FocusSnapshot, FocusStepReceipt, FocusStepUpdate } from '../shared/projects';
import type { AskedSnapshot, BoardRequest, TodoWrite, WorkBoardFilters, WorkBoardSnapshot } from '../shared/work-board';
import type { ArtifactStatusView } from '../shared/artifact-status';
import type { RoomCharterInput, RoomCloseInput, RoomCreateInput, RoomDecisionsInput, RoomDetail, RoomGoalInput, RoomMessage, RoomPostInput, RoomProvider, RoomSpawnMemberInput, RoomSummary } from '../shared/rooms';
export interface TodayVerdictRow { day: string; itemId: string; title: string; verdict: 'agree' | 'disagree'; note?: string; at: string }
import type { MailAccountsView, MailBody, MailListItem, MailProviderKind, MailState } from '../shared/mail';
import type { WorkflowGraph } from '../shared/workflow-graph';
import type { SkillsStatus } from '../shared/skills-check';
import type { RepairIncident } from '../shared/workflow-repair';
import type { WorkflowDiagnoseResponse, WorkflowHealthSnapshot, WorkflowIncident, WorkflowRetryResponse } from '../shared/workflow-supervisor';
import type { CatalogueEntry, CatalogueSearchSnapshot, CatalogueSnapshot, DeletedLibraryItem } from '../shared/catalogue';
import type { LibraryFolderRecord, LibraryMapPayload } from '../shared/library-fs';
import type { KnowledgeGraphPayload, NodeBacklinksPayload, WikilinkNodeKind, WikilinkSuggestion } from '../shared/wikilinks';
import type { SectionInfo } from '../shared/sections';
import type { UiActor, UiUsageReport } from '../shared/ui-usage';
import type { NoteOutboxSnapshot, NoteBatchResult } from '../shared/note-outbox';
import type { NoteAnchor, NoteSelector, PageNote, PageNoteKind, PageNotesSnapshot } from '../shared/page-notes';
import type { LeClickyAskRequest, LeClickyAskResponse, LeClickyAskStreamRequest, LeClickyStreamAction, LeClickyStreamEvent, LeClickyToolName, ClickyExplorableRequest, ClickyExplorableResponse, ClickyPatchCommitRequest, ClickyPatchCommitResponse, ClickyPatchPreviewRequest, ClickyPatchPreviewResponse, LivingPaperRequest, LivingPaperResponse } from '../shared/leclicky';
import type { SourceCaptureReceipt, SourceDetail, SourcesSnapshot } from '../shared/sources';
import type { ThreadChatPreview, ThreadChatReceipt, ThreadChatSend } from '../shared/comment-threads';
import type { ReaderBatchSummary, ReaderBatchTrace } from '../shared/reader-trace';
import type { PersonalAgentSnapshot, PersonalEvent, PersonalRole } from '../shared/personal-agents';
import type { ModelExplorerContext } from '../shared/model-explorer';
/** One Reader job as the board reports it; only what the screen shows. */
export interface ReaderRunView { id: string; trigger: string; status: string; startedAt: string; finishedAt?: string | null; error?: string | null }
import type { ClaudeModel, ModelEffort } from '../shared/model-settings';
import type { WorkflowId, WorkflowSettingsResult, WorkflowSettingsSnapshot, WorkflowSettingsUpdate } from '../shared/workflow-settings';
import type { Note, NoteConsolidateInput, NoteConsolidationReceipt, NoteCreateInput, NoteDeleteInput, NotesSnapshot, NoteUpdateInput } from '../shared/notes';
import type { CalendarConnection, CalendarProviderAccountsView, CalendarProviderConnectInput, CalendarProviderKind, CalendarItemCreate, CalendarItemUpdate, CalendarMatchInput, CalendarMutationReceipt, CalendarSettings, CalendarSettingsUpdate, CalendarSnapshot } from '../shared/calendar';
import type { BriefSourceAdd, BriefSourceChange, BriefSourceRemove, BriefSourceResume, BriefSourceRollback, BriefSourceSuspend, BriefSourcesResult, RoutineDetail, RoutineDocument, RoutineId, RoutineList, EditableRoutineId, RoutineStageSettingsSnapshot, RoutineStageSettingsUpdate, RoutineStageSettingsResult } from '../shared/workflow-details';
import type {
  ActionResult,
  AgentConnection,
  AgentMessage,
  AgentPreferences,
  AgentPreferencesPatch,
  AgentSession,
  ChannelState,
  MessageBoard,
  PublishMessage,
  SendMessageInput,
  SessionDetail,
  ThreadDetail,
  ThreadEvent,
  Ticket,
  TicketMove,
  CloseReason,
  UsageSnapshot,
  WorkspaceSnapshot,
} from '../shared/contracts';
import type { PageDetail, PageSummary } from '../shared/pages';
import type { AnswerInput, AttentionSnapshot, InputRequest, PartDraftInput, PartsDraft, ReviewSourceRef } from '../shared/attention';
import type { PlanCards, PlanNote, PlanPatch, PlanView } from '../shared/project-plan';
import type { NativeActionReceipt } from '../shared/native-actions';
/** What opening a request's typed action did. `opened` is not access granted; `verified` is the server's own check. */
export interface RequestActionReceipt { requestId: string; outcome: 'opened' | 'verified' | 'simulated' | 'uncertain'; at: string }
import type {
  NativeChatAnswerInput, NativeChatAttachment, NativeChatCommand, NativeChatQueueInput, NativeChatOpenInput, NativeChatOpenReceipt, NativeChatSendReceipt, NativeChatTurn, NativePinsReceipt, NativePinsSnapshot,
  NativeProvider, NativeSessionIntegration,
} from '../shared/native-chat';
import type {
  CompanionContext, CompanionContextRef, CompanionConversation, CompanionCreateInput, CompanionDetail, CompanionPageContext, CompanionPageRef, CompanionSendInput,
  CompanionProvider, CompanionSnapshot, CompanionTurn, CompanionTurnUpdate,
} from '../shared/companion';
import type { ContinuationReceipt, ContinueInput } from '../shared/continuation';
import type { MainAgentAddInput, MainAgentOrderInput, MainAgentRemoveInput, MainAgentsSnapshot } from '../shared/main-agents';
import type { CoordinationSnapshot } from '../shared/coordination';
import type { NewsInteraction, NewsInteractionKind, NewsPreferences, NewsRunReceipt, NewsSnapshot, NewsWeeklyReview } from '../shared/news';
import type { WorkBriefReceipt, WorkBriefSnapshot, WorkBriefWake, WorkBriefPreview } from '../shared/work-brief';
import type { WorkNotesDay } from '../shared/work-notes';
import type { EndComment, PageRating, PageRecord, RatingValue, RatingWhere } from '../shared/page-record';
import type { WorkMutation, WorkReceipt, WorkSnapshot } from '../shared/work';
import type { TicketThreadView } from '../shared/ticket-thread';
import { sourcePeekQuery, type SourcePeekRequest, type SourcePeekResponse } from '../shared/source-peek';
import type { LearningSnapshot, PersonalSource, TodayActionReceipt, TodayActionUpdate, WorkflowsSnapshot } from '../shared/personal';
import type { TerminalCapability, TerminalView } from '../shared/terminal';
import type {
  ArtifactAttempt, ArtifactDetail, ArtifactDraft, ArtifactReview, ArtifactSummary, CoursesSnapshot, CourseView, LearningAssistance,
} from '../shared/artifacts';
import type { LibraryPathView, LibraryTopic, LibraryTreeView } from '../shared/library';
import type { KnowledgeActivityPage } from '../shared/knowledge-changes';

/**
 * `fromServer`: the message is the server's own sentence (still French).
 * Otherwise it was built here and the interface shows its translated code
 * (see `failureText` in src/i18n); `message` is then for logs only.
 */
export class ApiFailure extends Error {
  /** `path`: the API path that failed, for a client error report (reduced to a route pattern there). */
  /** `detail`: the server's other fields for this refusal (for example the session a group refused, #279). */
  constructor(message: string, readonly code: string, readonly status: number, readonly fromServer = false, readonly path = '', readonly detail: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiFailure';
  }
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function toFailure(error: unknown): ApiFailure {
  if (error instanceof ApiFailure) return error;
  return new ApiFailure('The local server is not responding.', 'NETWORK', 0);
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** A write the page can close behind: see `fetchOutlivingPage`. */
  outlivesPage?: boolean;
  /** #286: a private read for his own Board (a file preview): it carries the Board's action header, like a write. */
  owner?: boolean;
}

/** How long a bounded read waits for an answer before it is reported as a timeout. */
const READ_DEADLINE_MS = 15_000;

/**
 * A GET that always ends: with the answer, a failure, or after `ms` a `TIMEOUT` failure. Aborting `signal` (leaving
 * the view) still ends it as a silent AbortError. For reads only: a write is never cut off by a timer.
 */
async function readWithin<T>(path: string, signal?: AbortSignal, ms = READ_DEADLINE_MS): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, ms);
  const forward = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', forward, { once: true });
  try {
    return await request<T>(path, { signal: controller.signal });
  } catch (error) {
    if (timedOut && isAbort(error)) throw new ApiFailure('The local server did not answer in time.', 'TIMEOUT', 0);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

/** What all keepalive requests of a page may hold in flight together (Fetch standard). Over it, fetch fails at once and sends nothing. */
const KEEPALIVE_QUOTA_BYTES = 64 * 1024;
let keepaliveBytes = 0;
let plainWrites = 0;
const askBeforeLeaving = (event: Event) => { event.preventDefault(); };

/**
 * A write sent so that the page can close behind it. It uses `keepalive` only when its body fits the quota, because
 * a refusal looks exactly like a dead server. When it does not fit, or the browser refuses or loses it anyway (a
 * page-hide telemetry flush can hold part of the quota), the same body goes as a plain request. The body carries its
 * own identity, so the server saves it once, whichever request arrives. A plain request dies with the page, so the
 * browser asks before the page closes while one is on its way.
 */
async function fetchOutlivingPage(path: string, init: RequestInit): Promise<Response> {
  const bytes = new TextEncoder().encode(String(init.body)).length;
  if (keepaliveBytes + bytes <= KEEPALIVE_QUOTA_BYTES) {
    keepaliveBytes += bytes;
    try {
      return await fetch(path, { ...init, keepalive: true });
    } catch (error) {
      if (isAbort(error)) throw error;
    } finally {
      keepaliveBytes -= bytes;
    }
  }
  plainWrites += 1;
  if (plainWrites === 1) globalThis.addEventListener?.('beforeunload', askBeforeLeaving);
  try {
    return await fetch(path, init);
  } finally {
    plainWrites -= 1;
    if (plainWrites === 0) globalThis.removeEventListener?.('beforeunload', askBeforeLeaving);
  }
}

function isTelemetryWritePath(path: string): boolean {
  const clean = path.split('?')[0];
  return clean === '/api/ui-events'
    || clean === '/api/client-errors'
    || clean === '/api/agents/map-positions'
    || clean === '/api/today/visit'
    || clean === '/api/presence/heartbeat'
    || clean === '/api/catalogue/opened'
    || clean === '/api/mail/list'
    || clean === '/api/mail/message'
    || clean === '/api/mail/accounts'
    || clean.startsWith('/api/companion/sight/');
}

const MAX_ETAG_ENTRIES = 128;
const etagCache = new Map<string, { etag: string; data: unknown }>();
const mutationListeners = new Set<() => void>();
const authExpiredListeners = new Set<() => void>();

/** Registers a callback invoked when an authenticated session expires (HTTP 401 AUTH_REQUIRED). */
export function onAuthExpired(listener: () => void): () => void {
  authExpiredListeners.add(listener);
  return () => { authExpiredListeners.delete(listener); };
}

/** Registers a callback invoked after any successful non-GET API write so client caches revalidate. */
export function onApiMutation(listener: () => void): () => void {
  mutationListeners.add(listener);
  return () => { mutationListeners.delete(listener); };
}

/** Drops cached GET ETag responses (used on writes and in tests). */
export function clearApiReadCache() {
  etagCache.clear();
}

function storeEtag(key: string, etag: string, data: unknown) {
  if (etagCache.has(key)) etagCache.delete(key);
  etagCache.set(key, { etag, data });
  if (etagCache.size > MAX_ETAG_ENTRIES) {
    const oldest = etagCache.keys().next().value;
    if (oldest !== undefined) etagCache.delete(oldest);
  }
}

async function request<T>(path: string, { method = 'GET', body, signal, outlivesPage = false, owner = false }: RequestOptions = {}): Promise<T> {
  // Observer mode (?observer=1) is read-only: a write never leaves the page (the server refuses it too). #398: usage
  // events do not go either (src/lib/uiTelemetry.ts), so an observer sends no request but GET.
  if (method !== 'GET' && observerMode()) throw new ApiFailure('Observer mode is read-only.', 'OBSERVER_READ_ONLY', 403, false, path);
  const headers: Record<string, string> = { Accept: 'application/json' };
  const cacheKey = method === 'GET' ? `${owner ? '1' : '0'}:${path}` : null;
  const cached = cacheKey ? etagCache.get(cacheKey) : undefined;
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-Master-Board-Action'] = 'local';
  } else {
    if (owner) headers['X-Master-Board-Action'] = 'local';
    if (cached) headers['If-None-Match'] = cached.etag;
  }
  let response: Response;
  try {
    const init: RequestInit = {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
    };
    response = await (outlivesPage ? fetchOutlivingPage(path, init) : fetch(path, init));
    observeBuild(response.headers?.get('X-Master-Board-Build') ?? null);
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ApiFailure('The local server is not responding.', 'NETWORK', 0, false, path);
  }
  if (response.status === 304 && cached && cacheKey) {
    storeEtag(cacheKey, cached.etag, cached.data);
    return cached.data as T;
  }
  let payload: unknown = null;
  try {
    const text = await response.text();
    payload = text ? JSON.parse(text) : null;
  } catch (error) {
    if (isAbort(error)) throw error;
    payload = null;
  }
  if (!response.ok) {
    const failure = (payload ?? {}) as { error?: unknown; code?: unknown };
    const code = typeof failure.code === 'string' ? failure.code : `HTTP_${response.status}`;
    if (response.status === 401 && code === 'AUTH_REQUIRED') {
      etagCache.clear();
      for (const listener of authExpiredListeners) listener();
    }
    const own = typeof failure.error === 'string';
    throw new ApiFailure(
      own ? failure.error as string : `The local server answered ${response.status}.`,
      code,
      response.status,
      own,
      path,
      failure as Record<string, unknown>,
    );
  }
  if (payload === null) throw new ApiFailure('Unreadable response from the local server.', 'INVALID_RESPONSE', response.status, false, path);
  if (cacheKey) {
    const etag = response.headers?.get('ETag');
    if (etag) storeEtag(cacheKey, etag, payload);
  } else if (!isTelemetryWritePath(path)) {
    etagCache.clear();
    for (const listener of mutationListeners) listener();
  }
  return payload as T;
}

const enc = encodeURIComponent;

/**
 * A URL the server handed back for a terminal view, accepted only as a path on
 * this same origin: never another host, never a protocol-relative address.
 */
export function sameOriginPath(url: string): string {
  if (!url.startsWith('/') || url.startsWith('//') || url.includes('\\')) throw new ApiFailure('Unexpected terminal address.', 'INVALID_RESPONSE', 0);
  const parsed = new URL(url, window.location.origin);
  if (parsed.origin !== window.location.origin) throw new ApiFailure('Unexpected terminal address.', 'INVALID_RESPONSE', 0);
  return parsed.pathname + parsed.search;
}

export interface PersonalAgentsRead { agents: PersonalAgentSnapshot[]; inputs?: unknown; reader?: { runs?: ReaderRunView[] } }

export const api = {
  privateWords: (signal?: AbortSignal) => readWithin<{ rules: import('../shared/private-text').PrivateWords; error: boolean; path: string }>('/api/private-words', signal),
  savePrivateWords: (rules: import('../shared/private-text').PrivateWords) => request<{ rules: import('../shared/private-text').PrivateWords; error: boolean; path: string }>('/api/private-words', { method: 'POST', body: rules }),
  agentsTeam: (signal?: AbortSignal) => request<import('../shared/agents-team').AgentsTeam>('/api/agents/team', { signal }),
  agentsLayout: (signal?: AbortSignal) => request<import('../shared/agents-layout').AgentsLayout>('/api/agents/layout', { signal }),
  saveAgentsLayout: (input: import('../shared/agents-layout').AgentsLayoutInput) => request<import('../shared/agents-layout').AgentsLayout>('/api/agents/layout', { method: 'POST', body: input }),
  mapPositions: (signal?: AbortSignal) => request<import('../shared/agents-layout').MapPositions>('/api/agents/map-positions', { signal }),
  saveMapPositions: (input: import('../shared/agents-layout').MapPositionsInput) => request<import('../shared/agents-layout').MapPositions>('/api/agents/map-positions', { method: 'POST', body: input }),
  agentPins: (signal?: AbortSignal) => request<import('../shared/agents-layout').AgentPins>('/api/agents/pins', { signal }),
  pinAgent: (input: import('../shared/agents-layout').AgentPinInput) => request<import('../shared/agents-layout').AgentPins>('/api/agents/pins', { method: 'POST', body: input }),
  railHidden: (signal?: AbortSignal) => request<import('../shared/agents-layout').RailHidden>('/api/agents/hidden', { signal }),
  setRailHidden: (input: import('../shared/agents-layout').RailHiddenInput) => request<import('../shared/agents-layout').RailHidden>('/api/agents/hidden', { method: 'POST', body: input }),
  agentsReplay: (from: string, to: string, signal?: AbortSignal) => request<import('../shared/agents-team').AgentsReplay>(`/api/agents/replay?from=${enc(from)}&to=${enc(to)}`, { signal }),
  agentAppearance: (id: string, input: import('../shared/agents-team').AgentAppearance & { label: string; expectedVersion: number; requestId: string }) => request<MainAgentsSnapshot>(`/api/main-agents/${enc(id)}/appearance`, { method: 'POST', body: input }),
  characterFamily: (input: { family: import('../shared/agents-team').CharacterFamily; expectedVersion: number; requestId: string }) => request<MainAgentsSnapshot>('/api/agents/characters', { method: 'POST', body: input }),
  agentInterventions: (id: string, signal?: AbortSignal) => request<{notes: import('../shared/agents-team').AgentIntervention[]}>(`/api/agents/${enc(id)}/interventions`, { signal }),
  agentStepIn: (id: string, input: import('../shared/native-chat').NativeChatQueueInput) => request<import('../shared/agents-team').InterventionResult>(`/api/agents/${enc(id)}/step-in`, { method: 'POST', body: input }),
  rooms: (signal?: AbortSignal) => request<{ rooms: RoomSummary[] }>('/api/rooms', { signal }),
  /** `after`: only the messages after that seq (the 2 s poll); without it, the latest 200. */
  room: (id: string, signal?: AbortSignal, after?: number) => request<RoomDetail>(`/api/rooms/${enc(id)}${after === undefined ? '' : `?after=${after}`}`, { signal }),
  createRoom: (input: RoomCreateInput) => request<RoomDetail>('/api/rooms', { method: 'POST', body: input }),
  postRoom: (id: string, input: RoomPostInput) => request<RoomMessage>(`/api/rooms/${enc(id)}/messages`, { method: 'POST', body: input }),
  addRoomMember: (
    id: string,
    sessionId: string,
    join?: 'fork' | 'direct',
    extra?: { role?: string | null; name?: string | null; provider?: RoomProvider | null; model?: string | null },
  ) => request<RoomDetail>(`/api/rooms/${enc(id)}/members`, { method: 'POST', body: { sessionId, ...(join ? { join } : {}), ...(extra ?? {}) } }),
  spawnRoomMember: (id: string, input: RoomSpawnMemberInput) => request<RoomDetail>(`/api/rooms/${enc(id)}/spawn-member`, { method: 'POST', body: input }),
  removeRoomMember: (id: string, sessionId: string) => request<RoomDetail>(`/api/rooms/${enc(id)}/members/${enc(sessionId)}`, { method: 'DELETE' }),
  setRoomGoal: (id: string, input: RoomGoalInput) => request<RoomDetail>(`/api/rooms/${enc(id)}/goal`, { method: 'PUT', body: input }),
  setRoomCharter: (id: string, input: RoomCharterInput) => request<RoomDetail>(`/api/rooms/${enc(id)}/charter`, { method: 'PUT', body: input }),
  setRoomDecisions: (id: string, input: RoomDecisionsInput) => request<RoomDetail>(`/api/rooms/${enc(id)}/decisions`, { method: 'PUT', body: input }),
  closeRoom: (id: string, input: RoomCloseInput) => request<RoomDetail>(`/api/rooms/${enc(id)}/close`, { method: 'POST', body: input }),
  continueRoom: (id: string) => request<RoomDetail>(`/api/rooms/${enc(id)}/continue`, { method: 'POST', body: {} }),
  pauseRoom: (id: string) => request<RoomDetail>(`/api/rooms/${enc(id)}/pause`, { method: 'POST', body: {} }),
  nextRoomSpeaker: (id: string) => request<RoomDetail>(`/api/rooms/${enc(id)}/next`, { method: 'POST', body: {} }),
  setRoomMode: (id: string, mode: 'free' | 'round') => request<RoomDetail>(`/api/rooms/${enc(id)}/mode`, { method: 'PUT', body: { mode } }),
  setRoomOrder: (id: string, sessionIds: string[]) => request<RoomDetail>(`/api/rooms/${enc(id)}/order`, { method: 'PUT', body: { sessionIds } }),
  setRoomMember: (id: string, sessionId: string, input: { muted?: boolean; role?: string | null }) => request<RoomDetail>(`/api/rooms/${enc(id)}/members/${enc(sessionId)}`, { method: 'PUT', body: input }),
  stopRoomMember: (id: string, sessionId: string) => request<RoomDetail>(`/api/rooms/${enc(id)}/members/${enc(sessionId)}/stop`, { method: 'POST', body: {} }),
  retryRoomMember: (id: string, sessionId: string) => request<RoomDetail>(`/api/rooms/${enc(id)}/members/${enc(sessionId)}/retry`, { method: 'POST', body: {} }),
  /** `known` names the sections held, so the server leaves out unchanged ones (shared/sections.ts). */
  workspace: (refresh: boolean, signal?: AbortSignal, known = '') =>
    request<Partial<WorkspaceSnapshot> & SectionInfo>(`/api/workspace?${new URLSearchParams({ ...(refresh ? { refresh: '1' } : {}), ...(known ? { known } : {}) })}`, { signal }),
  createTask: (title: string, body: string, options?: LocalTaskOptions) =>
    request<Ticket>('/api/tasks', { method: 'POST', body: { title, body, ...options } }),
  workProjects: (signal?: AbortSignal) => request<WorkProjects>('/api/work/projects', { signal }),
  createWorkProject: (title: string) => request<LocalProject>('/api/work/projects', { method: 'POST', body: { title } }),
  workProjectVisibility: (id: string, hidden: boolean) => request<WorkProjects>(`/api/work/projects/${enc(id)}`, { method: 'PATCH', body: { hidden } }),
  workProjectArea: (id: string, area: AreaId | null) => request<WorkProjects>(`/api/work/projects/${enc(id)}`, { method: 'PATCH', body: { area } }),
  /** #193: a local project's home, by id or slug. */
  workProjectHome: (ref: string, signal?: AbortSignal) => request<ProjectHome>(`/api/work/projects/${enc(ref)}/home`, { signal }),
  /** #193: title, description or private, with the revision read. A stale save is 409 `PROJECT_STALE`. */
  editWorkProject: (id: string, patch: Omit<ProjectPatch, 'hidden'> & { expectedRevision: number }) =>
    request<{ project: ProjectHeader }>(`/api/work/projects/${enc(id)}`, { method: 'PATCH', body: patch }),
  linkWorkProject: (id: string, input: ProjectLinkInput) => request<ProjectLink>(`/api/work/projects/${enc(id)}/links`, { method: 'POST', body: input }),
  /** #275: a page's six sections. `ref`: a project id or slug, or `@learning`. */
  plan: (ref: string, signal?: AbortSignal) => request<PlanView>(`/api/plans/${enc(ref)}`, { signal }),
  /** Today's cards: one per project with a goal of the week, then Learning. */
  planCards: (signal?: AbortSignal) => request<PlanCards>('/api/plans', { signal }),
  /** #449: Today's « Ce qu'il te reste » and « Reprendre où tu t'es arrêté ». */
  /** #478: `owner`: his own page reads his private titles (the page masks them under his switch). */
  todayLeft: (signal?: AbortSignal) => request<import('../shared/today-left').TodayLeft>('/api/today/left', { signal, owner: !observerMode() }),
  todayQcm: (signal?: AbortSignal) =>
    request<{ qcm: { id: string; title: string; summary: string | null; url: string; at: string; topics: string[] } | null }>('/api/today/qcm', { signal }),
  editPlan: (ref: string, patch: PlanPatch) => request<PlanView>(`/api/plans/${enc(ref)}`, { method: 'PATCH', body: patch }),
  startPlanNow: (ref: string, requestId: string) =>
    request<{ taskId: string; state: string; link: string | null; view: PlanView }>(`/api/plans/${enc(ref)}/start`, { method: 'POST', body: { requestId } }),
  finishPlanNow: (ref: string) => request<PlanView>(`/api/plans/${enc(ref)}/done`, { method: 'POST', body: {} }),
  addPlanNote: (ref: string, text: string, requestId: string) => request<PlanNote>(`/api/plans/${enc(ref)}/notes`, { method: 'POST', body: { text, requestId } }),
  removePlanNote: (ref: string, id: string) => request<{ removed: string }>(`/api/plans/${enc(ref)}/notes/${enc(id)}`, { method: 'DELETE', body: {} }),
  /** A file or a photo from the add bar: base64 in JSON, at most 10 MB. */
  uploadToProject: (id: string, input: { kind: 'file' | 'photo'; name: string; mediaType: string; data: string; title?: string; requestId: string }) =>
    request<ProjectLink>(`/api/work/projects/${enc(id)}/uploads`, { method: 'POST', body: input }),
  /** #286: a linked file's preview (owner only) and Reveal in Finder (`open -R`). Only a path the project links. */
  projectFilePreview: (id: string, linkId: string, signal?: AbortSignal) =>
    request<ProjectFilePreview>(`/api/work/projects/${enc(id)}/files/preview?link=${enc(linkId)}`, { signal, owner: true }),
  /** Lot 2 Source Peek: one cited object (file lines, JSONL rows, conversation turns, document section), owner only. */
  sourcePeek: (req: SourcePeekRequest, signal?: AbortSignal) =>
    request<SourcePeekResponse>(`/api/source-peek?${sourcePeekQuery(req)}`, { signal, owner: true }),
  projectCsvTable: (id: string, linkId: string, signal?: AbortSignal) =>
    request<ProjectCsvTable>(`/api/work/projects/${enc(id)}/files/table?link=${enc(linkId)}`, { signal, owner: true }),
  writeProjectCsv: (id: string, body: ProjectCsvWrite) => request<ProjectCsvTable>(`/api/work/projects/${enc(id)}/files/table`, { method: 'POST', body }),
  revealProjectFile: (id: string, linkId: string) => request<{ revealed: boolean; linkId: string }>(`/api/work/projects/${enc(id)}/files/reveal`, { method: 'POST', body: { linkId } }),
  unlinkWorkProject: (id: string, linkId: string) => request<{ removed: boolean }>(`/api/work/projects/${enc(id)}/links/${enc(linkId)}`, { method: 'DELETE', body: {} }),
  /** 15/11: a Work item as a page: its title, Markdown body, body revision and links. */
  workItemPage: (id: string, signal?: AbortSignal) => request<WorkItemPage>(`/api/work/items/${enc(id)}/page`, { signal }),
  /** #374: the ticket thread of a work item, in time order. */
  workItemThread: (id: string, signal?: AbortSignal) => request<TicketThreadView>(`/api/work/items/${enc(id)}/thread`, { signal }),
  /** A rename names the title it replaces; a body save the revision it started from. Stale: 409 `WORK_ITEM_STALE`. */
  editWorkItem: (id: string, patch: WorkItemPatch) => request<WorkItemPage>(`/api/work/items/${enc(id)}`, { method: 'PATCH', body: patch }),
  linkWorkItem: (id: string, input: ProjectLinkInput) => request<ProjectLink>(`/api/work/items/${enc(id)}/links`, { method: 'POST', body: input }),
  unlinkWorkItem: (id: string, linkId: string) => request<{ removed: string }>(`/api/work/items/${enc(id)}/links/${enc(linkId)}`, { method: 'DELETE', body: {} }),
  updateTask: (id: string, changes: { title?: string; body?: string; status?: string }) =>
    request<Ticket>(`/api/tasks/${enc(id)}`, { method: 'PATCH', body: changes }),
  /** #598: owner-only soft delete and restore for a to-do (todo:*) or local project task (local:*). */
  deleteTask: (id: string, input: { requestId?: string; expectedRevision?: number } = {}) =>
    request<{ id: string; revision?: number; state?: string; status?: string }>(`/api/tasks/${enc(id)}/delete`, { method: 'POST', body: input }),
  restoreTask: (id: string, input: { requestId?: string; expectedRevision?: number } = {}) =>
    request<{ id: string; revision?: number; state?: string; status?: string }>(`/api/tasks/${enc(id)}/restore`, { method: 'POST', body: input }),
  /** With `requestId`, a repeated send returns the thread already created (#425); reuse it on retry. */
  createThread: (title: string, ticketIds: string[], sessionIds: string[], requestId?: string) =>
    request<ThreadDetail>('/api/threads', { method: 'POST', body: requestId ? { title, ticketIds, sessionIds, requestId } : { title, ticketIds, sessionIds } }),
  thread: (id: string, signal?: AbortSignal) => request<ThreadDetail>(`/api/threads/${enc(id)}`, { signal }),
  addNote: (threadId: string, text: string) =>
    request<ThreadEvent>(`/api/threads/${enc(threadId)}/notes`, { method: 'POST', body: { text } }),
  linkSession: (threadId: string, sessionId: string) =>
    request<ThreadDetail>(`/api/threads/${enc(threadId)}/sessions`, { method: 'POST', body: { sessionId } }),
  session: (id: string, signal?: AbortSignal, before?: string) => request<SessionDetail>(`/api/sessions/${enc(id)}${before ? `?before=${enc(before)}` : ''}`, { signal }),
  send: (sessionId: string, input: SendMessageInput) =>
    request<ActionResult>(`/api/sessions/${enc(sessionId)}/messages`, { method: 'POST', body: input }),
  attach: (sessionId: string) => request<ActionResult>(`/api/sessions/${enc(sessionId)}/attach`, { method: 'POST', body: {} }),
  resume: (sessionId: string) => request<ActionResult>(`/api/sessions/${enc(sessionId)}/resume`, { method: 'POST', body: {} }),
  /** Focus, show or resume the exact native conversation. The server re-checks ownership; `requestId` is reused on retry. */
  openNative: (sessionId: string, requestId: string) =>
    request<NativeActionReceipt>(`/api/sessions/${enc(sessionId)}/open`, { method: 'POST', body: { requestId } }),
  /** A new conversation of the same provider, from saved history, in the same folder. */
  forkNative: (sessionId: string, requestId: string) =>
    request<NativeActionReceipt>(`/api/sessions/${enc(sessionId)}/fork`, { method: 'POST', body: { requestId } }),
  /**
   * A new native conversation from this one, in the mode you chose: `native-fork` keeps provider history,
   * `context-copy` starts fresh with a labelled copy of recent visible messages. Never falls back silently.
   */
  continueNative: (sessionId: string, input: ContinueInput) =>
    request<ContinuationReceipt>(`/api/sessions/${enc(sessionId)}/continue`, { method: 'POST', body: input }),
  /** The same continuation, read again while it is prepared or unconfirmed; never a new attempt. */
  continuation: (requestId: string, signal?: AbortSignal) => request<ContinuationReceipt>(`/api/native-continuations/${enc(requestId)}`, { signal }),

  /** Pins and stars the native apps hold, matched to exact native IDs. A read: nothing is copied. */
  nativePins: (signal?: AbortSignal) => request<NativePinsSnapshot>('/api/native/pins', { signal }),
  /** Copies those pins to the board. Idempotent per `requestId`; never unpins, never unarchives. */
  importNativePins: (requestId: string, providers?: NativeProvider[]) =>
    request<NativePinsReceipt>('/api/native/pins/import', { method: 'POST', body: providers ? { requestId, providers } : { requestId } }),
  /** Where this exact native conversation runs and what can be done with it here. A read: no process starts. */
  /** A read that always ends: after the deadline it fails as `TIMEOUT`, so a status never waits forever. */
  nativeChat: (sessionId: string, signal?: AbortSignal) =>
    readWithin<NativeSessionIntegration>(`/api/sessions/${enc(sessionId)}/native`, signal),
  /** The same snapshot as a stream (`state` events), while the conversation is continued here. */
  nativeChatEventsUrl: (sessionId: string) => `/api/sessions/${enc(sessionId)}/native/events`,
  /** #530: one T3 Code thread, read only. The answer says « not connected » in its own field, never as an HTTP error. */
  t3Thread: (threadId: string, signal?: AbortSignal) => request<import('../shared/t3-chat').T3ThreadView>(`/api/t3/threads/${enc(threadId)}`, { signal }),
  t3ThreadEventsUrl: (threadId: string) => `/api/t3/threads/${enc(threadId)}/events`,
  /** #729: unified headless agent engine status (observer-safe). */
  engineStatus: (refresh = false, signal?: AbortSignal) =>
    request<import('../shared/agent-engine').AgentEngineStatusView>(refresh ? '/api/engine/status?refresh=1' : '/api/engine/status', { signal }),
  /** #530: T3 Code Studio overview (projects, threads, multi-provider catalog, scopes). */
  t3Overview: (refresh = false, signal?: AbortSignal) =>
    request<import('../shared/t3-chat').T3OverviewView>(refresh ? '/api/t3/overview?refresh=1' : '/api/t3/overview', { signal }),
  /** Observer-safe T3 Code version & daily sync baseline status. */
  t3SyncStatus: (refresh = false, signal?: AbortSignal) =>
    request<import('../shared/t3-chat').T3SyncStatusView>(refresh ? '/api/t3/sync-status?refresh=1' : '/api/t3/sync-status', { signal }),
  t3Reconnect: () => request<import('../shared/t3-chat').T3OverviewView>('/api/t3/reconnect', { method: 'POST' }),
  t3RefreshProviders: () =>
    request<import('../shared/t3-chat').T3ProviderRefreshResult>('/api/t3/providers/refresh', { method: 'POST' }),
  t3ProviderInstallation: (id: string, action: 'start' | 'state') =>
    request<{phase:string}>(`/api/t3/providers/${enc(id)}/install/${action}`, {method:'POST'}),
  t3ProviderAuthSnapshot: (instanceId: string) =>
    request<import('../shared/t3-chat').T3ProviderAuthState>(`/api/t3/providers/${enc(instanceId)}/auth/state`, { method: 'POST' }),
  t3StartProviderAuth: (instanceId: string, body: import('../shared/t3-chat').T3ProviderAuthStartInput = {}) =>
    request<import('../shared/t3-chat').T3ProviderAuthState>(`/api/t3/providers/${enc(instanceId)}/auth/start`, { method: 'POST', body }),
  t3RespondProviderAuth: (instanceId: string, body: import('../shared/t3-chat').T3ProviderAuthRespondInput) =>
    request<import('../shared/t3-chat').T3ProviderAuthState>(`/api/t3/providers/${enc(instanceId)}/auth/respond`, { method: 'POST', body }),
  t3CompleteProviderAuth: (instanceId: string, body: import('../shared/t3-chat').T3ProviderAuthCompleteInput) =>
    request<import('../shared/t3-chat').T3ProviderAuthState>(`/api/t3/providers/${enc(instanceId)}/auth/complete`, { method: 'POST', body }),
  t3CancelProviderAuth: (instanceId: string, body: import('../shared/t3-chat').T3ProviderAuthCancelInput) =>
    request<import('../shared/t3-chat').T3ProviderAuthState>(`/api/t3/providers/${enc(instanceId)}/auth/cancel`, { method: 'POST', body }),
  t3LogoutProviderAuth: (instanceId: string) =>
    request<import('../shared/t3-chat').T3ProviderAuthState>(`/api/t3/providers/${enc(instanceId)}/auth/logout`, { method: 'POST' }),
  t3CreateThread: (body: import('../shared/t3-chat').T3CreateThreadInput) =>
    request<import('../shared/t3-chat').T3CreateThreadResult>('/api/t3/threads', { method: 'POST', body }),
  t3SendMessage: (threadId: string, body: import('../shared/t3-chat').T3SendMessageInput) =>
    request<import('../shared/t3-chat').T3SendMessageResult>(`/api/t3/threads/${enc(threadId)}/send`, { method: 'POST', body }),
  t3StopThread: (threadId: string) =>
    request<import('../shared/t3-chat').T3StopThreadResult>(`/api/t3/threads/${enc(threadId)}/stop`, { method: 'POST' }),
  t3RespondApproval: (threadId: string, requestId: string, body: import('../shared/t3-chat').T3RespondApprovalInput) =>
    request<import('../shared/t3-chat').T3RespondApprovalResult>(`/api/t3/threads/${enc(threadId)}/approvals/${enc(requestId)}`, { method: 'POST', body }),
  t3Prefs: (signal?: AbortSignal) =>
    request<import('../shared/t3-chat').T3ThreadPrefsView>('/api/t3/prefs', { signal }),
  t3PatchPref: (body: import('../shared/t3-chat').T3ThreadPrefPatch) =>
    request<{ pref: import('../shared/t3-chat').T3ThreadPref; prefs: Record<string, import('../shared/t3-chat').T3ThreadPref> }>('/api/t3/prefs', { method: 'POST', body }),
  /** Your explicit consent to continue this same conversation here. Sends nothing. */
  nativeChatActivate: (sessionId: string, requestId: string) =>
    request<NativeSessionIntegration>(`/api/sessions/${enc(sessionId)}/native/activate`, { method: 'POST', body: { requestId } }),
  /** One message. Accepted means it is on disk and goes by itself; a retry sends the same `requestId`. */
  nativeChatSend: (sessionId: string, input: NativeChatQueueInput): Promise<NativeChatSendReceipt> => {
    const { intervention, ...body } = input;
    return intervention
      ? request<import('../shared/agents-team').InterventionResult>(`/api/agents/${enc(sessionId)}/step-in`, { method: 'POST', body }).then(result => result.send)
      : request<NativeChatSendReceipt>(`/api/sessions/${enc(sessionId)}/native/send`, { method: 'POST', body });
  },
  /** Files of this conversation's own folder that match what follows an @. */
  nativeChatFiles: (sessionId: string, query: string, signal?: AbortSignal) =>
    request<{ files: string[] }>(`/api/sessions/${enc(sessionId)}/native/files?q=${enc(query)}`, { signal }),
  /** The commands this conversation can run, for what follows a /. */
  nativeChatCommands: (sessionId: string, signal?: AbortSignal) =>
    request<{ commands: NativeChatCommand[] }>(`/api/sessions/${enc(sessionId)}/native/commands`, { signal }),
  /** Stores a pasted image until the message it belongs to is sent. */
  nativeChatAttach: (sessionId: string, input: { mediaType: string; data: string }) =>
    request<NativeChatAttachment>(`/api/sessions/${enc(sessionId)}/native/attachments`, { method: 'POST', body: input }),
  /** Opens a file this chat names. Refused outside the conversation's own folder. */
  nativeChatOpenFile: (sessionId: string, path: string) =>
    request<{ opened: string }>(`/api/sessions/${enc(sessionId)}/native/file`, { method: 'POST', body: { path } }),
  /** A message for after this reply. The same `requestId` again changes nothing. */
  nativeChatQueue: (sessionId: string, input: NativeChatQueueInput) =>
    request<NativeSessionIntegration>(`/api/sessions/${enc(sessionId)}/native/queue`, { method: 'POST', body: input }),
  nativeChatQueueRemove: (sessionId: string, itemId: string, editing = false) =>
    request<NativeSessionIntegration>(`/api/sessions/${enc(sessionId)}/native/queue/${enc(itemId)}/remove`, { method: 'POST', body: editing?{editing:true}:{} }),
  nativeChatQueueSend: (sessionId: string, itemId: string) =>
    request<NativeSessionIntegration>(`/api/sessions/${enc(sessionId)}/native/queue/${enc(itemId)}/send`, { method: 'POST', body: {} }),
  /** Interrupts only the board-owned turn named. */
  nativeChatStop: (sessionId: string, requestId: string, turnId: string) =>
    request<NativeSessionIntegration>(`/api/sessions/${enc(sessionId)}/native/stop`, { method: 'POST', body: { requestId, turnId } }),
  /** Your answer to one prompt of one turn, exactly as chosen. */
  nativeChatAnswer: (sessionId: string, input: NativeChatAnswerInput) =>
    request<NativeSessionIntegration>(`/api/sessions/${enc(sessionId)}/native/answer`, { method: 'POST', body: input }),
  /** Shows or opens the same conversation in iTerm2 or the provider's app; `when` says what happens to a board turn. */
  nativeChatOpen: (sessionId: string, input: NativeChatOpenInput) =>
    request<NativeChatOpenReceipt>(`/api/sessions/${enc(sessionId)}/native/open`, { method: 'POST', body: input }),
  /** Renames the native conversation itself. Only when the snapshot says its title is native and enabled. */
  nativeChatTitle: (sessionId: string, requestId: string, title: string) =>
    request<{ title: string; nativeId: string }>(`/api/sessions/${enc(sessionId)}/native/title`, { method: 'POST', body: { requestId, title } }),

  /** The board assistant: its own native conversations, read-only, never an author's. */
  companion: (signal?: AbortSignal) => request<CompanionSnapshot>('/api/companion', { signal }),
  companionConversation: (id: string, before?: string | null, signal?: AbortSignal) =>
    request<CompanionDetail>(`/api/companion/conversations/${enc(id)}${before ? `?before=${enc(before)}` : ''}`, { signal }),
  /** Creates the chat with its first turn: no empty chat is ever stored. */
  companionCreate: (input: CompanionCreateInput) =>
    request<{ conversation: CompanionConversation; turn: CompanionTurn; created: boolean }>('/api/companion/conversations', { method: 'POST', body: input }),
  companionSend: (id: string, input: CompanionSendInput) =>
    request<{ turn: CompanionTurn; created: boolean }>(`/api/companion/conversations/${enc(id)}/messages`, { method: 'POST', body: input }),
  companionRename: (id: string, title: string) =>
    request<CompanionConversation>(`/api/companion/conversations/${enc(id)}`, { method: 'PATCH', body: { title } }),
  /** `delta` starts at `from`; `reset` replaces the reply. */
  companionTurn: (turnId: string, from: number, signal?: AbortSignal) =>
    request<CompanionTurnUpdate>(`/api/companion/turns/${enc(turnId)}?from=${from}`, { signal }),
  companionStop: (id: string, turnId: string) =>
    request<CompanionTurn>(`/api/companion/conversations/${enc(id)}/stop`, { method: 'POST', body: { turnId } }),
  /** What a send would attach now; the send captures its own receipt. A story or topic names its exact edition. */
  companionContext: (ref: CompanionContextRef, signal?: AbortSignal) => {
    const params = new URLSearchParams({ kind: ref.kind, id: ref.id });
    if (ref.kind === 'story' || ref.kind === 'topic') params.set('editionId', ref.editionId);
    if (ref.kind === 'story' && ref.editionAttempt !== undefined) params.set('editionAttempt', String(ref.editionAttempt));
    if (ref.kind === 'topic' && ref.editionVersion !== undefined) params.set('editionVersion', ref.editionVersion);
    if (ref.kind === 'artifact' && ref.questionId !== undefined) params.set('questionId', ref.questionId);
    if (ref.kind === 'artifact' && ref.revision !== undefined) params.set('revision', ref.revision);
    return request<CompanionContext>(`/api/companion/context?${params.toString()}`, { signal });
  },
  /** What the page line would send now. A board read: never a model call. */
  companionPagePreview: (page: CompanionPageRef, signal?: AbortSignal) =>
    request<CompanionPageContext>('/api/companion/page-preview', { method: 'POST', body: { page }, signal }),
  /** Opens a fork of the assistant's current native conversation; refused while it answers. */
  companionExport: (id: string, requestId: string) =>
    request<NativeActionReceipt>(`/api/companion/conversations/${enc(id)}/export`, { method: 'POST', body: { requestId } }),

  /** The assistant's team for one chat: workers, the board's receipts for each launch and message, and the messages themselves. */
  coordination: (conversationId: string, signal?: AbortSignal) =>
    request<CoordinationSnapshot>(`/api/companion/conversations/${enc(conversationId)}/coordination`, { signal }),
  /** The same, for every assistant chat. */
  coordinationAll: (signal?: AbortSignal) => request<{ conversations: CoordinationSnapshot[] }>('/api/coordination', { signal }),
  /**
   * A message from you to one board-owned worker. Any 2xx is that exact message, saved (a same-ID retry included);
   * it says nothing about a run starting. The snapshot carries the worker's real state. `requestId` is reused on retry.
   */
  coordinationMessage: (agentId: string, text: string, requestId: string) =>
    request<AgentMessage>(`/api/coordination/agents/${enc(agentId)}/messages`, { method: 'POST', body: { text, requestId } }),
  /** Stops only this worker's board-owned run. */
  coordinationStop: (agentId: string) => request<unknown>(`/api/coordination/agents/${enc(agentId)}/stop`, { method: 'POST', body: {} }),

  /**
   * `projectId` names the project whose status changes; required for GitHub, absent for local tasks. `closeReason`
   * (#364): a move into Done closes the GitHub issue as `not_planned` instead of completed.
   */
  moveTicket: (id: string, to: string, expectedFrom: string, requestId: string, projectId?: string, closeReason?: CloseReason) =>
    request<TicketMove>(`/api/tickets/${enc(id)}/status`, { method: 'POST', body: { to, expectedFrom, requestId, ...(projectId ? { projectId } : {}), ...(closeReason ? { closeReason } : {}) } }),

  board: (signal?: AbortSignal) => request<MessageBoard>('/api/messages?after=0', { signal }),
  publish: (input: PublishMessage) => request<AgentMessage>('/api/messages', { method: 'POST', body: input }),
  pauseChain: (id: string, paused: boolean) => request<ChannelState>(`/api/messages/${enc(id)}/pause`, { method: 'POST', body: { paused } }),
  updateChannel: (changes: { paused?: boolean; pausedRootIds?: string[]; bounds?: ChannelState['bounds'] }) =>
    request<ChannelState>('/api/channel', { method: 'PATCH', body: changes }),

  connectAgent: (id: string, name?: string) =>
    request<AgentConnection>(`/api/agents/${enc(id)}/connect`, { method: 'POST', body: name ? { name } : {} }),
  updateAgent: (id: string, changes: { doNotDisturb: boolean }) =>
    request<AgentSession>(`/api/agents/${enc(id)}`, { method: 'PATCH', body: changes }),
  /** Board organisation only: the native process and conversation are untouched. */
  archiveAgent: (id: string, archived: boolean) =>
    request<{ archived: { at: string } | null }>(`/api/agents/${enc(id)}/archive`, { method: 'POST', body: { archived } }),
  /**
   * Board display name, pin and promotion; never empty. `titleOverride: null` brings back the native name.
   * `canonicalId` names the chat the server stored it under, which may differ from the alias asked for.
   */
  agentPreferences: (id: string, change: AgentPreferencesPatch) =>
    request<{ preferences: AgentPreferences; canonicalId: string }>(`/api/agents/${enc(id)}/preferences`, { method: 'PATCH', body: change }),

  /** Explicit input requests: questions, permissions and reported decisions. */
  requests: (signal?: AbortSignal) => request<AttentionSnapshot>('/api/requests', { signal }),
  inputRequest: (id: string, signal?: AbortSignal) => request<InputRequest>(`/api/requests/${enc(id)}`, { signal }),
  partsDraft: (id: string) => request<PartsDraft>(`/api/requests/${enc(id)}/draft`),
  savePartsDraft: (id: string, input: PartDraftInput) => request<PartsDraft>(`/api/requests/${enc(id)}/draft`, { method: 'POST', body: input, outlivesPage: true }),
  /** `input.requestId` is the answer identity: a retry after an uncertain outcome sends the same one. */
  sendInbox: (input: InboxSendInput) => request<InboxSendResult>('/api/inbox/send', { method: 'POST', body: input, outlivesPage: true }),
  answerRequest: (id: string, input: AnswerInput) =>
    // The page moves on when he clicks Send, and he can close it right after.
    request<InputRequest>(`/api/requests/${enc(id)}/answer`, { method: 'POST', body: input, outlivesPage: true }),
  /**
   * Sends a saved answer again, after a send that did not arrive (blocked, or Claude Desktop held the chat). `requestId`
   * is the answer's own: the same answer, never another. The server looks in the chat first and never sends it twice.
   */
  retryAnswerDelivery: (id: string, requestId: string) =>
    request<InputRequest>(`/api/requests/${enc(id)}/deliver`, { method: 'POST', body: { requestId } }),
  /** A dismissal, never an answer: the waiting tool receives `dismissed`. */
  closeRequest: (id: string, input: { revision: number; contentHash: string }) =>
    request<InputRequest>(`/api/requests/${enc(id)}/close`, { method: 'POST', body: input }),
  /**
   * Opens the one fixed destination of a typed action (macOS Privacy & Security › Calendars). It grants nothing and proves
   * nothing. The same `requestId` replays its receipt, never a second launch.
   */
  openRequestAction: (id: string, input: { revision: number; contentHash: string; requestId: string }) =>
    request<RequestActionReceipt>(`/api/requests/${enc(id)}/action/open`, { method: 'POST', body: input }),

  /**
   * Refuse: a "no" the asking agent receives (closed `user-refused`), never an answer or an approval.
   * Delete: hidden on this board only, reversible with `restore`; it answers nothing and cancels no native permission.
   */
  /** #605: 👍/👎 + one word on any output; observer gets counts only. */
  votes: (query: { kind?: VoteKind; id?: string; version?: string }, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (query.kind) params.set('kind', query.kind);
    if (query.id) params.set('id', query.id);
    if (query.version) params.set('version', query.version);
    const qs = params.toString();
    return request<OutputVoteResponse>(`/api/votes${qs ? `?${qs}` : ''}`, { signal });
  },
  voteOutput: (input: { kind: VoteKind; id: string; version: string; vote: VoteValue | null; word?: string }) =>
    request<OutputVoteResponse>('/api/votes', { method: 'POST', body: input }),
  clarifyRequest: (id: string, input: { requestId:string; revision:number; contentHash:string; text:string }) => request<InputRequest>(`/api/requests/${enc(id)}/clarify`, { method:'POST', body:input }),
  questionRevisions: (id: string, signal?: AbortSignal) => request<{revision:number;document:InputRequest['document']}[]>(`/api/requests/${enc(id)}/revisions`, { signal }),
  requestDisposition: (id: string, input: { revision: number; contentHash: string; action: 'refuse' | 'delete' | 'restore'; reason?: string }) =>
    request<InputRequest>(`/api/requests/${enc(id)}/disposition`, { method: 'POST', body: input }),
  /** #598: owner-only card delete (closes as user-deleted for the asking agent) and undo restore. */
  deleteRequest: (id: string, input: { revision: number; contentHash: string }) =>
    request<InputRequest>(`/api/requests/${enc(id)}/delete`, { method: 'POST', body: input }),
  restoreRequest: (id: string, input: { revision: number; contentHash: string }) =>
    request<InputRequest>(`/api/requests/${enc(id)}/restore`, { method: 'POST', body: input }),

  /** Registered documents: courses, explanations, strategies, research, demos. A read. */
  pages: (signal?: AbortSignal) => request<{ pages: PageSummary[] }>('/api/pages', { signal }),
  page: (id: string, signal?: AbortSignal) => request<PageDetail>(`/api/pages/${enc(id)}`, { signal }),
  deletePage: (id: string, reason?: string) =>
    request<{ page: PageSummary; deletedAt: string; deletedBy: string; reason: string | null; alreadyDeleted: boolean }>(`/api/pages/${enc(id)}/delete`, { method: 'POST', body: reason ? { reason } : {} }),
  restorePage: (id: string, reason?: string) =>
    request<{ page: PageSummary; restoredAt: string; restoredBy: string; reason: string | null; alreadyActive: boolean }>(`/api/pages/${enc(id)}/restore`, { method: 'POST', body: reason ? { reason } : {} }),
  /** #350: when he last saw each Board link (a recall chip's page), or null. */
  practiceLastSeen: (refs: string[], signal?: AbortSignal) => request<{ lastSeen: Record<string, string | null> }>(`/api/practice/last-seen?${refs.map(ref => `ref=${enc(ref)}`).join('&')}`, { signal }),
  markPageRead: (id: string, version: number) => request<PageSummary>(`/api/pages/${enc(id)}/read`, { method: 'POST', body: { version } }),
  /** #450: he reached the end of the page: the « Nouveau depuis ta lecture » marks go from the next opening. */
  pageCaughtUp: (id: string, version: number) => request<{ since: { version: number; at: string | null } | null }>(`/api/pages/${enc(id)}/caught-up`, { method: 'POST', body: { version } }),
  /** What Owner views and clicks, or what the simulated users did (`tester`). */
  uiUsage: (days: number, actor: UiActor, signal?: AbortSignal) => request<UiUsageReport>(`/api/ui-usage?days=${days}&actor=${actor}`, { signal }),
  /** An answer to a figure's prediction on a page: one evidence event for the Tutor, recorded once. */
  recordPractice: (pageId: string, version: number, practice: Record<string, unknown>) =>
    request<{ recorded: boolean; reason?: string; eventId?: string }>(`/api/pages/${enc(pageId)}/practice`, { method: 'POST', body: { version, ...practice } }),
  /** Notes on a page: highlights, comments and threads with its agent. */
  noteOutbox: (signal?: AbortSignal) => request<NoteOutboxSnapshot>('/api/note-outbox', { signal }),
  sendNoteOutbox: (requestId: string) => request<NoteBatchResult>('/api/note-outbox/send', { method: 'POST', body: { requestId } }),
  retryNoteBatch: (id: string, destinationId?: string) => request<NoteBatchResult>(`/api/note-outbox/${enc(id)}/retry`, { method: 'POST', body: { destinationId } }),
  pageNotes: (id: string, signal?: AbortSignal) => request<PageNotesSnapshot>(`/api/pages/${enc(id)}/notes`, { signal }),
  /** #483: his feedback on how pages were made, by output kind; counts only for an observer. */
  pageFeedback: (signal?: AbortSignal) => request<import('../shared/page-notes').FeedbackSnapshot>('/api/page-feedback', { signal }),
  noteComments: (id: string, signal?: AbortSignal) => request<PageNotesSnapshot>(`/api/notes/${enc(id)}/comments`, { signal }),
  addNoteComment: (id: string, input: { requestId: string; pageVersion: number; kind: PageNoteKind; text: string; anchor?: NoteAnchor | null; replyTo?: string | null; askAgent?: boolean }) =>
    request<PageNote>(`/api/notes/${enc(id)}/comments`, { method: 'POST', body: input }),
  threadChatPreview: (id: string, signal?: AbortSignal) => request<ThreadChatPreview>(`/api/page-notes/${enc(id)}/chat`, { signal }),
  threadChatReceipt: (id: string, signal?: AbortSignal) => request<ThreadChatReceipt | null>(`/api/page-notes/${enc(id)}/continued-in-chat`, { signal }),
  continueThreadChat: (id: string, input: ThreadChatSend) => request<ThreadChatReceipt>(`/api/companion/note-threads/${enc(id)}/send`, { method: 'POST', body: input }),
  addPageNote: (pageId: string, input: { requestId: string; pageVersion: number; kind: PageNoteKind; text: string; anchor?: NoteAnchor | null; replyTo?: string | null; askAgent?: boolean; agentTarget?: 'page-agent' | 'creator'; provider?: string; model?: string }) =>
    request<PageNote>(`/api/pages/${enc(pageId)}/notes`, { method: 'POST', body: input }),
  /** The same notes on a Library document, written on the exact revision shown. */
  documentNotes: (id: string, signal?: AbortSignal) => request<PageNotesSnapshot>(`/api/artifacts/${enc(id)}/notes`, { signal }),
  addDocumentNote: (id: string, input: { requestId: string; revision: string; kind: PageNoteKind; text: string; anchor?: NoteAnchor | null; replyTo?: string | null; askAgent?: boolean; agentTarget?: 'page-agent' | 'creator'; provider?: string; model?: string }) =>
    request<PageNote>(`/api/artifacts/${enc(id)}/notes`, { method: 'POST', body: input }),
  setPageNotesAgent: (store: 'page' | 'artifact', id: string, mode: 'page-agent' | 'creator') =>
    request<{ agentRouting: import('../shared/page-notes').PageAgentRouting }>(
      store === 'page' ? `/api/pages/${enc(id)}/notes/agent` : `/api/artifacts/${enc(id)}/notes/agent`,
      { method: 'POST', body: { mode } },
    ),
  /** Raw sources (#157): the list, one source for the reader, his notes on it, and adding one by its link. */
  sources: (signal?: AbortSignal) => request<SourcesSnapshot>('/api/sources', { signal }),
  source: (id: string, signal?: AbortSignal) => request<SourceDetail>(`/api/sources/${enc(id)}`, { signal }),
  sourceNotes: (id: string, signal?: AbortSignal) => request<PageNotesSnapshot>(`/api/sources/${enc(id)}/notes`, { signal }),
  addSourceNote: (id: string, input: { requestId: string; revision: string; kind: PageNoteKind; text: string; anchor?: NoteAnchor | null; replyTo?: string | null; askAgent?: boolean }) =>
    request<PageNote>(`/api/sources/${enc(id)}/notes`, { method: 'POST', body: input }),
  captureSource: (url: string) => request<SourceCaptureReceipt & { url: string }>('/api/sources/capture', { method: 'POST', body: { url } }),
  editPageNote: (id: string, text: string) => request<PageNote>(`/api/page-notes/${enc(id)}`, { method: 'POST', body: { text } }),
  deletePageNote: (id: string) => request<{ id: string; deleted: true; deletedCount: number; rootId: string }>(`/api/page-notes/${enc(id)}`, { method: 'DELETE', body: {} }),
  sendPageNote: (id: string) => request<PageNote>(`/api/page-notes/${enc(id)}/send`, { method: 'POST', body: {} }),
  setPageNoteStatus: (id: string, status: 'open' | 'resolved') => request<PageNote>(`/api/page-notes/${enc(id)}/status`, { method: 'POST', body: { status } }),
  dismissPageNote: (id: string) => request<{ id: string; dismissed: true }>(`/api/page-notes/${enc(id)}/dismiss`, { method: 'POST', body: {} }),
  promotePageNote: (id: string) => request<PageNote>(`/api/page-notes/${enc(id)}/promote`, { method: 'POST', body: {} }),
  /** Every Artifacts entry with its shelf. */
  catalogue: (signal?: AbortSignal) => request<CatalogueSnapshot>('/api/catalogue', { signal }),
  artifactStatus: (key: string, signal?: AbortSignal, refresh = false) => request<ArtifactStatusView>(`/api/catalogue/status?key=${enc(key)}${refresh ? '&refresh=1' : ''}`, { signal }),
  artifactStatusSeen: (key: string, version: number) => request<{ok:boolean}>('/api/catalogue/status/seen', { method: 'POST', body: { key, version } }),
  /** Full text, bodies included. `private` searches the private entries alone. */
  catalogueSearch: (q: string, scope: 'private' | null, signal?: AbortSignal) =>
    request<CatalogueSearchSnapshot>(`/api/catalogue/search?q=${enc(q)}${scope ? `&scope=${scope}` : ''}`, { signal }),
  /** Owner moves a page to a space, or to the old pages. Refused on a private page. */
  editPageTopics: (key: string, topics: string[]) =>
    request<{ entry: CatalogueEntry }>('/api/catalogue/facts', { method: 'POST', body: { key, topics } }),
  refilePage: (key: string, place: 'work' | 'harness' | 'learning' | 'other' | 'old') =>
    request<{ entry: CatalogueEntry }>('/api/catalogue/facts', { method: 'POST', body: { key, place } }),
  /** Notion-style FS & sub-page organization (folderPath, parentKey, project, icon, customTitle, sortOrder). */
  organizeCatalogueItem: (input: {
    key: string;
    folderPath?: string | null;
    parentKey?: string | null;
    project?: string | null;
    localProject?: string | null;
    icon?: string | null;
    customTitle?: string | null;
    sortOrder?: number | null;
  }) =>
    request<{ entry: CatalogueEntry }>('/api/catalogue/facts', { method: 'POST', body: input }),
  /** Batch sibling reorder + optional reparenting inside the Notion workspace tree. */
  reorderLibraryPages: (input: { parentKey: string | null; orderedKeys: string[] }) =>
    request<{ entries: CatalogueEntry[] }>('/api/library/reorder', { method: 'POST', body: input }),
  /** Optional starter templates for new workspace pages. */
  libraryTemplates: (signal?: AbortSignal) =>
    request<{ templates: import('../shared/workspace-templates').WorkspaceTemplateMeta[] }>('/api/library/templates', { signal }),
  /** Create a new native document directly inside a folder or nested under a parent page (/page). */
  createLibraryPage: (input: {
    title: string;
    parentKey?: string | null;
    folderPath?: string | null;
    project?: string | null;
    localProject?: string | null;
    lead?: string;
    markdown?: string;
    lang?: string;
    template?: import('../shared/workspace-templates').WorkspaceTemplateId;
    icon?: string | null;
  }) =>
    request<{ id: string; key: string; title: string; url: string; folderPath: string | null; parentKey: string | null; icon?: string | null; template?: string; revision: string | null; entry: CatalogueEntry | null }>('/api/library/pages', { method: 'POST', body: input }),
  libraryFolders: (signal?: AbortSignal) => request<{ folders: LibraryFolderRecord[] }>('/api/library/folders', { signal }),
  mutateLibraryFolder: (input:
    | { action: 'create'; project?: string | null; path: string }
    | { action: 'rename'; project?: string | null; oldPath: string; newPath: string }
    | { action: 'delete'; project?: string | null; path: string }
  ) => request<{ folders: LibraryFolderRecord[]; folder?: LibraryFolderRecord; updatedEntries?: number }>('/api/library/folders', { method: 'POST', body: input }),
  libraryMap: (includePrivate = false, signal?: AbortSignal) =>
    request<LibraryMapPayload>(`/api/library/map${includePrivate ? '?private=1' : ''}`, { signal }),
  /** Pillar 4: Full or local (1-hop/2-hop) Obsidian-style Knowledge Graph (observer-safe). */
  knowledgeGraph: (
    options: {
      center?: string | null;
      hops?: 1 | 2 | null;
      types?: WikilinkNodeKind[] | null;
      includeOrphans?: boolean;
      includeUnlinked?: boolean;
      includePrivate?: boolean;
      query?: string | null;
      limit?: number;
    } = {},
    signal?: AbortSignal,
  ) => {
    const q = new URLSearchParams();
    if (options.center) q.set('center', options.center);
    if (options.hops) q.set('hops', String(options.hops));
    if (options.types?.length) q.set('types', options.types.join(','));
    if (options.includeOrphans === false) q.set('orphans', '0');
    if (options.includeUnlinked === false) q.set('unlinked', '0');
    if (options.includePrivate && !observerMode()) q.set('private', '1');
    if (options.query) q.set('q', options.query);
    if (options.limit) q.set('limit', String(options.limit));
    const qs = q.toString();
    return request<KnowledgeGraphPayload>(`/api/graph/knowledge${qs ? `?${qs}` : ''}`, { signal });
  },
  /** Bidirectional wikilinks, backlinks, unlinked mentions & local neighborhood for one node. */
  wikilinkNode: (key: string, options: { hops?: 1 | 2; includePrivate?: boolean } = {}, signal?: AbortSignal) => {
    const q = new URLSearchParams({ key });
    if (options.hops) q.set('hops', String(options.hops));
    if (options.includePrivate && !observerMode()) q.set('private', '1');
    return request<NodeBacklinksPayload>(`/api/wikilinks/node?${q.toString()}`, { signal });
  },
  /** Fast fuzzy autocomplete suggestions for `[[` wikilinks. */
  wikilinkSuggest: (query: string, options: { exclude?: string | null; limit?: number; includePrivate?: boolean } = {}, signal?: AbortSignal) => {
    const q = new URLSearchParams({ q: query });
    if (options.exclude) q.set('exclude', options.exclude);
    if (options.limit) q.set('limit', String(options.limit));
    if (options.includePrivate && !observerMode()) q.set('private', '1');
    return request<{ suggestions: WikilinkSuggestion[] }>(`/api/wikilinks/suggest?${q.toString()}`, { signal });
  },
  wikilinkReindex: () => request<{ sourcesIndexed: number; totalLinks: number; nodes: number }>('/api/wikilinks/reindex', { method: 'POST', body: {} }),
  /** He opened a page or a document: one more open for the Artifacts table. */
  libraryAction: (keys: string[], action: LibraryAction, requestId: string) => request<LibraryActionResult>('/api/catalogue/actions', { method: 'POST', body: { keys, action, requestId } }),
  undoLibraryAction: (undoId: string) => request<LibraryActionResult>('/api/catalogue/actions/undo', { method: 'POST', body: { undoId } }),
  catalogueOpened: (key: string) => request<{ key: string; count: number; lastAt: string }>('/api/catalogue/opened', { method: 'POST', body: { key } }),
  /** How he used one page or document: openings, Read, ratings and last comments (shared/page-record.ts). */
  pageRecord: (key: string, signal?: AbortSignal) => request<PageRecord>(`/api/page-record?key=${enc(key)}`, { signal }),
  /** #409: a view event of what teaches (src/lib/conceptViews.ts). `webdriver` lets the server refuse an automated browser. */
  /** #409 D: the read model per concept; evidence ids only for the owner's Board app (the Board marker; the server decides). */
  conceptStates: (ids: string[], signal?: AbortSignal) => request<{ states: Record<string, import('../shared/concept-state').ConceptState> }>(`/api/concepts/state?ids=${ids.map(enc).join(',')}`, { signal, owner: true }),
  /** #497 phase 3: degrees with evidence and his own claim (never for an observer). 1 to 20 topic ids. */
  conceptDegrees: (ids: string[], signal?: AbortSignal) => request<{ concepts: import('../shared/concept-state').ConceptDegreeRead[] }>(`/api/concepts/degrees?ids=${ids.map(enc).join(',')}`, { signal, owner: !observerMode() }),
  /** #497 phase 3: « I know this » / « I do not know this ». A claim, never evidence. Owner only. */
  conceptClaim: (concept: string, claim: import('../shared/concept-state').ClaimKind | null) => request<{ claim: { concept: string; claim: import('../shared/concept-state').ClaimKind | null; at: string } }>('/api/concepts/claim', { method: 'POST', body: { concept, claim } }),
  /** #526: one row per mock round, newest first; a private round is masked for an observer (server/mock-rounds.ts). */
  mockRounds: (signal?: AbortSignal) => request<{ rounds: import('../shared/mock-rounds').MockRoundRow[] }>('/api/mock-rounds', { signal, owner: !observerMode() }),
  conceptDocumentCredits: (id: string, revision: string, signal?: AbortSignal) => request<{ credits: Record<string, { topic: string | null; tree: string | null }> }>(`/api/concepts/document-credits?id=${enc(id)}&revision=${enc(revision)}`, { signal }),
  conceptSeen: (body: Record<string, unknown> & { eventId: string }, outlivesPage = false) => request<{ recorded: boolean }>('/api/concepts/seen', { method: 'POST', body: { ...body, webdriver: navigator.webdriver === true }, outlivesPage }),
  recordOpened: (key: string, version: string) => request<{ key: string; version: string; at: string }>('/api/page-record/opened', { method: 'POST', body: { key, version } }),
  recordRead: (key: string, version: string, read: boolean) => request<{ read: PageRecord['read'] }>('/api/page-record/read', { method: 'POST', body: { key, version, read } }),
  ratePage: (input: { key: string; version: string; value: RatingValue; line?: string | null; where?: RatingWhere | null }) =>
    request<PageRating>('/api/page-record/rating', { method: 'POST', body: input }),
  addEndComment: (input: { key: string; version: string; requestId: string; text: string; send: boolean }) =>
    request<EndComment>('/api/page-record/comments', { method: 'POST', body: input }),
  sendEndComment: (id: string) => request<EndComment>(`/api/page-record/comments/${enc(id)}/send`, { method: 'POST', body: {} }),
  artifacts: (signal?: AbortSignal) => request<{ artifacts: ArtifactSummary[] }>('/api/artifacts', { signal }),
  /** One document with its questions, your drafts and attempts. `revision` pins an older one. */
  artifact: (id: string, revision?: string | null, signal?: AbortSignal) =>
    request<ArtifactDetail>(`/api/artifacts/${enc(id)}${revision ? `?revision=${enc(revision)}` : ''}`, { signal }),
  deleteArtifact: (id: string, reason?: string) =>
    request<{ artifact: ArtifactSummary; deletedAt: string; deletedBy: string; reason: string | null; alreadyDeleted: boolean }>(`/api/artifacts/${enc(id)}/delete`, { method: 'POST', body: reason ? { reason } : {} }),
  restoreArtifact: (id: string, reason?: string) =>
    request<{ artifact: ArtifactSummary; restoredAt: string; restoredBy: string; reason: string | null; alreadyActive: boolean }>(`/api/artifacts/${enc(id)}/restore`, { method: 'POST', body: reason ? { reason } : {} }),
  deletedLibrary: (signal?: AbortSignal) => request<{ items: DeletedLibraryItem[] }>('/api/library/deleted', { signal }),
  /**
   * Your organisation of the library: pin, explicit read, resume markers. Never a learning record.
   * `position`: the question you were on; `pagePosition`: a bridge-aware page's own marker. Both stored per `revision`.
   */
  /** The main agents (Coach, Tutor): state, queue and recent turns. A read. */
  personalAgents: (signal?: AbortSignal, known = '') => readWithin<Partial<PersonalAgentsRead> & SectionInfo>(`/api/personal-agents?view=shell${known ? `&known=${encodeURIComponent(known)}` : ''}`, signal),
  /** Queues your message for a main agent; it runs before automatic events. Accepted means queued, not answered. */
  personalAgentSnapshot: (role: PersonalRole, signal?: AbortSignal) => request<PersonalAgentSnapshot>(`/api/personal-agents/${role}`, { signal }),
  personalAgentMessage: (role: PersonalRole, input: { requestId: string; text: string; model3d?: ModelExplorerContext }) =>
    request<PersonalEvent>(`/api/personal-agents/${role}/messages`, { method: 'POST', body: input }),
  /**
   * Hands the role's conversation back to La Régie (`managed`). The server checks that no outside runtime
   * still owns it; its refusal is the answer. `requestId` is reused when the answer was lost.
   */
  personalAgentMode: (role: PersonalRole, input: { mode: 'managed' | 'manual'; requestId: string }) =>
    request<PersonalAgentSnapshot>(`/api/personal-agents/${role}/mode`, { method: 'POST', body: input }),
  /**
   * Stops the managed role's run named (`activeRunId`), at your explicit request. Never an outside Claude app
   * conversation; the server refuses a run that is not the active one. Returns the role's snapshot.
   */
  personalAgentStop: (role: PersonalRole, input: { runId: string }) =>
    request<PersonalAgentSnapshot>(`/api/personal-agents/${role}/stop`, { method: 'POST', body: input }),
  /**
   * The role's readable history across its registered native conversations, newest page first; `before` follows
   * the same opaque cursor as a session. Display only: each message keeps its native ID and its `segment`.
   */
  personalAgentHistory: (role: PersonalRole, signal?: AbortSignal, before?: string) =>
    request<SessionDetail>(`/api/personal-agents/${role}/history${before ? `?before=${enc(before)}` : ''}`, { signal }),
  /** Records one completed reply as seen, monotonically. Only called while that reply is actually in view. */
  personalAgentSeen: (role: PersonalRole, input: { runId: string }) =>
    request<PersonalAgentSnapshot>(`/api/personal-agents/${role}/seen`, { method: 'POST', body: input }),
  /** The model and effort a main agent uses from its next turn on; never the turn already running. */
  personalAgentSettings: (role: PersonalRole, input: { requestId: string; expectedVersion: number; model: ClaudeModel; effort: ModelEffort | null }) =>
    request<PersonalAgentSnapshot>(`/api/personal-agents/${role}/settings`, { method: 'POST', body: input }),
  /** The main agents: named pointers to existing conversations, in their own order. A read: nothing is launched. */
  mainAgents: (signal?: AbortSignal) => readWithin<MainAgentsSnapshot>('/api/main-agents', signal),
  /** Lists an existing chat as a main agent. Idempotent for a chat already listed; never creates, forks or starts one. */
  mainAgentAdd: (input: MainAgentAddInput) => request<MainAgentsSnapshot>('/api/main-agents', { method: 'POST', body: input }),
  /** Takes an entry off the list; its chat and history stay as they are. The Coach and the Tutor cannot be removed. */
  mainAgentRemove: (id: string, input: MainAgentRemoveInput) =>
    request<MainAgentsSnapshot>(`/api/main-agents/${enc(id)}/remove`, { method: 'POST', body: input }),
  /** The exact new order of every entry, against the version read; a conflict means read again. */
  mainAgentOrder: (input: MainAgentOrderInput) => request<MainAgentsSnapshot>('/api/main-agents/order', { method: 'POST', body: input }),
  /** Settings of the routines and agents that have them (model, effort, schedule, limits). A read. */
  /** Who works on which ticket: explicit assignments, observed signals, questions and linked documents. */
  work: (signal?: AbortSignal) => request<WorkSnapshot>('/api/work', { signal }),
  /** Owner assigns or unassigns an agent on a ticket; the server records him as the actor. */
  /** Inbox → Done: explicit deliveries and his read marks by ticket. */
  inboxDone: (signal?: AbortSignal) => request<import('../shared/inbox-done').InboxDoneSnapshot>('/api/inbox/done', { signal }),
  inboxDoneRead: (ticketId: string, through: string) => request<{ ticketId: string; through: string }>('/api/inbox/done/read', { method: 'POST', body: { ticketId, through } }),
  /** #376: Inbox › Activity, and his seen marks (some rows, or all up to now). */
  nouveau: (signal?: AbortSignal) => request<import('../shared/nouveau').NouveauSnapshot>('/api/nouveau', { signal }),
  practiceDecide: (id: string, input: import('../shared/nouveau').PracticeDecideInput) => request<{ row: { id: string; decision: string } }>(`/api/practice/${encodeURIComponent(id)}/decide`, { method: 'POST', body: input }),
  nouveauSeen: (input: import('../shared/nouveau').NouveauSeenInput) => request<{ through: string | null; ids: string[]; at: string }>('/api/nouveau/seen', { method: 'POST', body: input }),
  workMutate: (input: WorkMutation) => request<WorkReceipt>('/api/work/assignments', { method: 'POST', body: input }),
  workflowSettings: (signal?: AbortSignal) => request<WorkflowSettingsSnapshot>('/api/workflow-settings', { signal }),
  /** Changes one routine's settings from its next run on; a riskier change may come back as a confirmation request. */
  notes: (signal?: AbortSignal) => request<NotesSnapshot>('/api/notes', { signal }),
  noteCreate: (input: NoteCreateInput) => request<Note>('/api/notes', { method: 'POST', body: input }),
  noteUpdate: (id: string, input: NoteUpdateInput) => request<Note>(`/api/notes/${encodeURIComponent(id)}`, { method: 'POST', body: input }),
  noteDelete: (id: string, input: NoteDeleteInput) => request<{ id: string; deleted: true }>(`/api/notes/${encodeURIComponent(id)}/delete`, { method: 'POST', body: input }),
  /** The selected notes become Owner's message to a new assistant conversation. */
  notesConsolidate: (input: NoteConsolidateInput) => request<NoteConsolidationReceipt>('/api/notes/consolidate', { method: 'POST', body: input }),
  /** Owner's calendar between two ISO instants (half-open). */
  calendar: (from: string, to: string, signal?: AbortSignal) =>
    request<CalendarSnapshot>(`/api/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { signal }),
  calendarSettings: (input: CalendarSettingsUpdate) => request<CalendarSettings>('/api/calendar/settings', { method: 'POST', body: input }),
  calendarCreate: (input: CalendarItemCreate) => request<CalendarMutationReceipt>('/api/calendar/items', { method: 'POST', body: input }),
  calendarUpdate: (id: string, input: CalendarItemUpdate) =>
    request<CalendarMutationReceipt>(`/api/calendar/items/${encodeURIComponent(id)}`, { method: 'POST', body: input }),
  mailState: () => request<MailState>('/api/mail/state'),
  today: (signal?: AbortSignal) => request<TodaySnapshot>('/api/today', { signal }),
  presenceHeartbeat: () =>
    request<import('../shared/while-away').PresenceHeartbeatResponse>('/api/presence/heartbeat', { method: 'POST', body: {} }),
  whileAway: (signal?: AbortSignal) =>
    request<import('../shared/while-away').WhileAwaySnapshot>('/api/while-away', { signal }),
  morePages: (signal?: AbortSignal) =>
    request<import('../shared/more-pages').MorePagesResponse>('/api/more-pages', { signal }),
  collections: (signal?: AbortSignal) =>
    request<{ collections: import('../shared/collections').CollectionSummary[]; presets: import('../shared/collections').CollectionPresetTemplate[] }>('/api/collections', { signal }),
  collection: (id: string, signal?: AbortSignal) =>
    request<import('../shared/collections').CollectionDetail>(`/api/collections/${enc(id)}`, { signal }),
  createCollection: (input: {
    title: string;
    description?: string | null;
    preset?: import('../shared/collections').CollectionPreset;
    stageOptions?: string[];
    columns?: import('../shared/collections').CollectionColumn[];
  }) =>
    request<{ collection: import('../shared/collections').Collection }>('/api/collections', { method: 'POST', body: input }),
  updateCollection: (id: string, patch: Partial<import('../shared/collections').Collection>) =>
    request<{ collection: import('../shared/collections').Collection }>(`/api/collections/${enc(id)}`, { method: 'PATCH', body: patch }),
  deleteCollection: (id: string) =>
    request<{ deleted: boolean }>(`/api/collections/${enc(id)}`, { method: 'DELETE' }),
  addCollectionColumn: (id: string, col: { name: string; type?: import('../shared/collections').CollectionColumnType; visibleInTable?: boolean; options?: string[]; currency?: string }) =>
    request<{ collection: import('../shared/collections').Collection }>(`/api/collections/${enc(id)}/columns`, { method: 'POST', body: col }),
  updateCollectionColumn: (id: string, colId: string, patch: Partial<import('../shared/collections').CollectionColumn>) =>
    request<{ collection: import('../shared/collections').Collection }>(`/api/collections/${enc(id)}/columns/${enc(colId)}`, { method: 'PATCH', body: patch }),
  removeCollectionColumn: (id: string, colId: string) =>
    request<{ collection: import('../shared/collections').Collection }>(`/api/collections/${enc(id)}/columns/${enc(colId)}`, { method: 'DELETE' }),
  upsertCollectionRecords: (id: string, records: Array<{ id?: string; title: string; stage?: string | null; done?: boolean; fields?: Record<string, unknown>; notes?: string }>) =>
    request<{ records: import('../shared/collections').CollectionRecord[]; record: import('../shared/collections').CollectionRecord }>(`/api/collections/${enc(id)}/records`, { method: 'POST', body: { records } }),
  updateCollectionRecord: (
    id: string,
    recordId: string,
    patch: {
      title?: string;
      done?: boolean;
      stage?: string | null;
      fields?: Record<string, unknown>;
      notes?: string;
      archived?: boolean;
      activity?: { actor?: 'user' | 'agent'; kind?: 'note' | 'message' | 'status' | 'enrichment'; text: string };
    },
  ) =>
    request<{ record: import('../shared/collections').CollectionRecord }>(`/api/collections/${enc(id)}/records/${enc(recordId)}`, { method: 'PATCH', body: patch }),
  deleteCollectionRecord: (id: string, recordId: string) =>
    request<{ deleted: boolean }>(`/api/collections/${enc(id)}/records/${enc(recordId)}`, { method: 'DELETE' }),
  createMorePage: (input: import('../shared/more-pages').MorePageCreateInput) =>
    request<{ page: import('../shared/more-pages').MorePage }>('/api/more-pages', { method: 'POST', body: input }),
  updateMorePage: (id: string, input: import('../shared/more-pages').MorePageUpdateInput) =>
    request<{ page: import('../shared/more-pages').MorePage }>(`/api/more-pages/${enc(id)}`, { method: 'PATCH', body: input }),
  reorderMorePages: (ids: string[]) =>
    request<import('../shared/more-pages').MorePagesResponse>('/api/more-pages/reorder', { method: 'POST', body: { ids } }),
  deleteMorePage: (id: string) =>
    request<{ ok: true }>(`/api/more-pages/${enc(id)}`, { method: 'DELETE' }),
  nightBlock: (signal?: AbortSignal) => request<NightBlockToday>('/api/night-block/today', { signal }),
  feedbackReview: (signal?: AbortSignal) => request<{ review: FeedbackReviewToday | null }>('/api/feedback-review/today', { signal }),
  nightHistory: (signal?: AbortSignal) => request<NightBlockHistory>('/api/night-block/history', { signal }),
  nightAnswer: (id: string, body: NightBlockAnswerInput) => request<NightBlockAnswerReceipt>(`/api/night-block/${encodeURIComponent(id)}/answer`, { method: 'POST', body }),
  workBoard: (filters: WorkBoardFilters = {}, signal?: AbortSignal) => request<WorkBoardSnapshot>(`/api/work-board?${new URLSearchParams(Object.entries(filters).filter(([, value]) => !!value))}`, { signal }),
  workBoardTodo: (input: TodoWrite) => request<BoardRequest>('/api/work-board/todos', { method: 'POST', body: input }),
  /** #337: Work › Asked: every task he gave an agent, newest first. */
  workAsked: (signal?: AbortSignal) => request<AskedSnapshot>('/api/work-board/asked', { signal }),
  workBoardReadNote: (id: string) => request<{ id: string; read: true }>(`/api/work-board/notes/${enc(id)}/read`, { method: 'POST', body: {} }),
  /** Focus (#156): the Coach's projects.json, with what is missed derived now. */
  focus: (signal?: AbortSignal) => request<FocusSnapshot>('/api/focus', { signal }),
  /** His own click on one of his steps: through the Coach's lock, against the displayed revision. */
  focusStep: (stepId: string, input: FocusStepUpdate) => request<FocusStepReceipt>(`/api/focus/steps/${enc(stepId)}`, { method: 'POST', body: input }),
  todayVisit: (through: string) => request<{ visitedAt: string }>('/api/today/visit', { method: 'POST', body: { through } }),
  todayVerdicts: (day: string, signal?: AbortSignal) => request<{ verdicts: TodayVerdictRow[] }>(`/api/today/verdicts?day=${enc(day)}`, { signal }),
  todayVerdict: (input: Omit<TodayVerdictRow, 'at'>) => request<TodayVerdictRow>('/api/today/verdict', { method: 'POST', body: input }),
  mailList: (limit: number) => request<{ messages: MailListItem[] }>('/api/mail/list', { method: 'POST', body: { limit } }),
  mailBody: (id: string) => request<MailBody>('/api/mail/message', { method: 'POST', body: { id } }),
  mailRead: (id: string) => request<{ ok: true }>('/api/mail/read', { method: 'POST', body: { id } }),
  mailAccounts: () => request<MailAccountsView>('/api/mail/accounts', { method: 'POST', body: {} }),
  mailConnect: (input: { provider: MailProviderKind; expectedEmail?: string; clientId?: string; clientSecret?: string; tenant?: string }) => request<{ url: string }>('/api/mail/connect', { method: 'POST', body: input }),
  mailRetryFilter: (id: string) => request<{ ok: true }>('/api/mail/retry-filter', { method: 'POST', body: { id } }),
  mailRemove: (id: string) => request<{ ok: true }>('/api/mail/remove', { method: 'POST', body: { id } }),
  mailFilter: (id: string, mode: 'none' | 'claude') => request<{ ok: true }>('/api/mail/filter', { method: 'POST', body: { id, mode } }),
  mailStyle: (style: string) => request<{ ok: true }>('/api/mail/style', { method: 'POST', body: { style } }),
  mailVip: (entry: string, on: boolean) => request<{ vip: string[] }>('/api/mail/vip', { method: 'POST', body: { entry, on } }),
  mailAsk: (id: string, role: 'Coach' | 'Tutor', question: string) => request<{ answer: string }>('/api/mail/ask', { method: 'POST', body: { id, role, question } }),
  calendarConnect: () => request<CalendarConnection>('/api/calendar/connect', { method: 'POST', body: {} }),
  /** Google and Microsoft accounts: read-only, signed in by Owner in a new tab. */
  calendarProviderAccounts: () => request<CalendarProviderAccountsView>('/api/calendar/providers/accounts', { method: 'POST', body: {} }),
  calendarProviderConnect: (input: CalendarProviderConnectInput & { provider: CalendarProviderKind }) =>
    request<{ url: string }>('/api/calendar/providers/connect', { method: 'POST', body: input }),
  calendarProviderRemove: (id: string) => request<{ ok: true }>('/api/calendar/providers/remove', { method: 'POST', body: { id } }),
  calendarProviderRefresh: () => request<{ ok: true }>('/api/calendar/providers/refresh', { method: 'POST', body: {} }),
  /** Owner's answer to "is it the same as …?": same adds provenance to the target, distinct keeps the proposal. */
  calendarMatch: (id: string, input: CalendarMatchInput) =>
    request<CalendarMutationReceipt>(`/api/calendar/items/${encodeURIComponent(id)}/match`, { method: 'POST', body: input }),
  updateWorkflowSettings: (id: WorkflowId, input: WorkflowSettingsUpdate) =>
    request<WorkflowSettingsResult>(`/api/workflow-settings/${id}`, { method: 'POST', body: input }),
  /** One routine: state, runs, instructions, sources and settings capabilities. */
  routineDetail: (id: RoutineId, signal?: AbortSignal) => request<RoutineDetail>(`/api/workflows/${id}/detail`, { signal }),
  readerBatches: (signal?: AbortSignal) => request<{ batches: ReaderBatchSummary[] }>('/api/workflows/reader/batches', { signal }),
  readerBatchTrace: (batchId: string, signal?: AbortSignal) => request<ReaderBatchTrace>(`/api/workflows/reader/batches/${encodeURIComponent(batchId)}/trace`, { signal }),
  stageSettings: (id: EditableRoutineId, signal?: AbortSignal) => request<RoutineStageSettingsSnapshot>(`/api/workflows/${id}/stage-settings`, { signal }),
  updateStageSettings: (id: EditableRoutineId, input: RoutineStageSettingsUpdate) =>
    request<RoutineStageSettingsResult>(`/api/workflows/${id}/stage-settings`, { method: 'POST', body: input }),
  routineDocument: (id: RoutineId, documentId: string, signal?: AbortSignal) =>
    request<RoutineDocument>(`/api/workflows/${id}/documents/${encodeURIComponent(documentId)}`, { signal }),
  briefSourceAdd: (input: BriefSourceAdd) => request<BriefSourcesResult>('/api/workflows/morning-brief/sources', { method: 'POST', body: input }),
  briefSourceRemove: (input: BriefSourceRemove) => request<BriefSourcesResult>('/api/workflows/morning-brief/sources/remove', { method: 'POST', body: input }),
  briefSourceSuspend: (input: BriefSourceSuspend) => request<BriefSourcesResult>('/api/workflows/morning-brief/sources/suspend', { method: 'POST', body: input }),
  briefSourceResume: (input: BriefSourceResume) => request<BriefSourcesResult>('/api/workflows/morning-brief/sources/resume', { method: 'POST', body: input }),
  briefSourceHistory: (signal?: AbortSignal) => request<{ changes: BriefSourceChange[] }>('/api/workflows/morning-brief/sources/history', { signal }),
  briefSourceRollback: (input: BriefSourceRollback) => request<BriefSourcesResult>('/api/workflows/morning-brief/sources/rollback', { method: 'POST', body: input }),
  /** Clears a turn the board could not confirm: run its events again, or mark them handled. */
  personalAgentResolve: (role: PersonalRole, input: { runId: string; requestId: string; action: 'retry' | 'confirm'; note: string }) =>
    request<PersonalAgentSnapshot>(`/api/personal-agents/${role}/resolve`, { method: 'POST', body: input }),
  /** Opens a question's solution now, at your explicit request; the server records it as help. */
  artifactExplainAid: (id: string, input: { questionId: string; revision: string; expectedVersion: number; requestId: string }) =>
    request<ArtifactDetail>(`/api/artifacts/${enc(id)}/aids/explain`, { method: 'POST', body: input }),
  /** #608: his text in a native document, as its whole list of blocks, from the revision he started from; 409 DOCUMENT_STALE when an agent wrote since. */
  artifactText: (id: string, input: { blocks: DocumentBlock[]; expectedRevision: string; draftVersion: string | null }) =>
    request<{ id: string; base: string; revision: string; saved: boolean; pending: boolean; draftVersion: string | null }>(`/api/artifacts/${enc(id)}/text`, { method: 'POST', body: input }),
  /** #608: put back his words an agent removed, or forget them. */
  artifactWords: (id: string, input: { wordsId: string; action: 'restore' | 'dismiss' }) =>
    request<{ id: string; revision: string; removedWords: OwnerWords[] }>(`/api/artifacts/${enc(id)}/words`, { method: 'POST', body: input }),
  artifactPreferences: (id: string, changes: { pinned?: boolean; read?: boolean; position?: string | null; pagePosition?: string | null; revision?: string }) =>
    request<ArtifactSummary>(`/api/artifacts/${enc(id)}/preferences`, { method: 'POST', body: changes }),
  /** A versioned draft write; 409 when another tab saved first. `requestId` is reused on retry. */
  artifactDraft: (id: string, input: { questionId: string; revision: string; expectedVersion: number; text: string; requestId: string }) =>
    request<ArtifactDraft>(`/api/artifacts/${enc(id)}/drafts`, { method: 'POST', body: input }),
  /**
   * Your answer, exactly as displayed, bound to the draft version and question
   * revision. The server saves it, then sends it where the question says (its
   * author, a separate review, or nowhere for a decision). The client never asks
   * for a review after this: the returned attempt carries the route and its receipts.
   */
  artifactAttempt: (id: string, input: { questionId: string; revision: string; draftVersion: number; text: string; assistance: LearningAssistance; requestId: string }) =>
    request<ArtifactAttempt>(`/api/artifacts/${enc(id)}/attempts`, { method: 'POST', body: input }),
  /**
   * An explicit review of a saved answer, on your request only. No provider: the
   * server's default reviewer, which the returned review names. `intent:
   * 'assessment'` is required for an answer that went to its author. Accepted
   * means started; the result arrives on the attempt later.
   */
  artifactReview: (id: string, input: { attemptId: string; requestId: string; intent?: 'assessment' }) =>
    request<ArtifactReview>(`/api/artifacts/${enc(id)}/reviews`, { method: 'POST', body: input }),
  /** Sends a saved answer that was not delivered (blocked) to its author. The server keeps one operation per answer: never a second writer. */
  artifactDeliver: (id: string, input: { attemptId: string; requestId: string }) =>
    request<ArtifactAttempt>(`/api/artifacts/${enc(id)}/deliver`, { method: 'POST', body: input }),
  /** Records one review you accepted into the learning repository's evidence. */
  artifactRecord: (id: string, input: { attemptId: string; reviewId: string; requestId: string }) =>
    request<ArtifactAttempt>(`/api/artifacts/${enc(id)}/record`, { method: 'POST', body: input }),
  courses: (signal?: AbortSignal) => request<CoursesSnapshot>('/api/courses', { signal }),
  /** The Tutor's accepted theme tree: axes, topics and old concept aliases. A read. */
  knowledgeActivity: (before: number | null, signal?: AbortSignal) => request<KnowledgeActivityPage>(`/api/knowledge/changes?limit=15${before !== null ? `&before=${before}` : ''}`, { signal }),
  libraryTree: (signal?: AbortSignal) => request<LibraryTreeView>('/api/library/tree', { signal }),
  /** One topic by its ID or an old concept alias. A read. */
  libraryTopic: (id: string, signal?: AbortSignal) => request<{ topic: LibraryTopic }>(`/api/library/topics/${enc(id)}`, { signal }),
  /** Every accepted path: id, title, revision and next step. A read. */
  libraryPaths: (signal?: AbortSignal) => request<{ paths: { id: string; title: string; revision: string; next: string | null }[] }>('/api/library/paths', { signal }),
  /** One path with its steps in order and each step's done state. A read. */
  libraryPath: (id: string, signal?: AbortSignal) => request<LibraryPathView>(`/api/library/paths/${enc(id)}`, { signal }),
  course: (id: string, signal?: AbortSignal) => request<CourseView>(`/api/courses/${enc(id)}`, { signal }),

  usage: (days: number, signal?: AbortSignal) => request<UsageSnapshot>(`/api/usage?days=${days}`, { signal }),
  usageSpend: (days: number, resolution: import('../shared/usage-spend').SpendResolution, signal?: AbortSignal) =>
    request<import('../shared/usage-spend').SpendView>(`/api/usage/spend?days=${days}&resolution=${resolution}`, { signal }),

  /** Without a date: today's edition, plus the last good one when today has none. */
  briefing: (date: string | null, signal?: AbortSignal, story?:string) =>
    request<NewsSnapshot>(`/api/briefing?${[date?`date=${enc(date)}`:'',story?`story=${enc(story)}`:''].filter(Boolean).join('&')}`, { signal }),
  /** `id` is the request identity: a retry sends the same one so the server can deduplicate. */
  briefingEvent: (input: { id: string; editionId: string; targetId: string; kind: NewsInteractionKind }) =>
    request<NewsInteraction>('/api/briefing/events', { method: 'POST', body: input }),
  /** `mainProject` (#276): the local project (id or slug) the brief ties each headline to; null: the latest updated one. */
  briefingPreferences: (changes: { enabled?: boolean; includeConversations?: boolean; readingMinutes?: number; mainProject?: string | null }) =>
    request<NewsPreferences>('/api/briefing/preferences', { method: 'PATCH', body: changes }),
  /** Accepted means queued, never completed. */
  briefingRun: (requestId: string, trigger: 'manual' | 'catch-up') =>
    request<NewsRunReceipt>('/api/briefing/run', { method: 'POST', body: { requestId, trigger } }),
  revertWeekly: (id: string, requestId: string) =>
    request<NewsWeeklyReview>(`/api/briefing/weekly/${enc(id)}/revert`, { method: 'POST', body: { requestId } }),

  /** Without a date: this morning's recall, plus the last good one when it has none. */
  workBrief: (date: string | null, signal?: AbortSignal) =>
    request<WorkBriefSnapshot>(`/api/work-brief${date ? `?date=${enc(date)}` : ''}`, { signal }),
  workBriefStatus: (signal?: AbortSignal) => request<WorkBriefWake>('/api/work-brief/status', { signal }),
  workBriefPreview: (signal?: AbortSignal) => request<WorkBriefPreview>('/api/work-brief/preview', { signal }),
  /** Idempotent per edition date; `requestId` is reused on retry. Accepted means queued, never completed. */
  workBriefRun: (requestId: string, trigger: 'manual' | 'catch-up') =>
    request<WorkBriefReceipt>('/api/work-brief/run', { method: 'POST', body: { requestId, trigger } }),
  /** The work notes of one Paris day (`work-notes-YYYY-MM-DD`) and every Learn addition dated that day. Read-only. */
  workNotes: (date: string, signal?: AbortSignal) =>
    request<WorkNotesDay>(`/api/work-notes?date=${enc(date)}`, { signal }),
  workBriefPreferences: (changes: { enabled: boolean }) =>
    request<{ enabled: boolean }>('/api/work-brief/preferences', { method: 'PATCH', body: changes }),
  /**
   * Your own reading of one topic of the edition of `date`. `viewed` never means read; `read: true` is idempotent.
   * `viewedAt` is when the view was made: the server keeps the newest one for the bookmark, whatever order requests arrive in.
   */
  workBriefReading: (input: { date: string; topicId: string; read?: boolean; viewed?: boolean; viewedAt?: string }) =>
    request<{ topicId: string; readAt: string | null; viewedAt: string | null }>('/api/work-brief/reading', { method: 'POST', body: input }),

  /** Read-only projections of the existing learning and scheduling systems. Never a write. */
  learning: (signal?: AbortSignal) => request<LearningSnapshot>('/api/learning', { signal }),
  /** #460: the user's standing principles, read from the profile document (`profile: null` when it is missing). */
  profile: (signal?: AbortSignal) => request<ProfileResponse>('/api/profile', { signal }),
  /** #566: he keeps an agent's proposed principle (keep: true) or removes it from agents (false). */
  keepPrinciple: (sectionId: string, keep: boolean) => request<{ profile: ProfileResponse['profile'] }>('/api/profile/keep', { method: 'POST', body: { sectionId, keep } }),
  /**
   * Marks one dated reminder done or open again, in its own source file. The one write here:
   * refused with `TODAY_ACTION_CONFLICT` when the source changed since `expectedRevision`.
   */
  todayAction: (id: string, input: TodayActionUpdate) =>
    request<TodayActionReceipt>(`/api/learning/today/${enc(id)}`, { method: 'PATCH', body: input }),
  workflows: (signal?: AbortSignal) => request<RoutineList>('/api/workflows', { signal }),
  /** #378: the skills check line. A read; nothing is relinked. */
  skillsCheck: (refresh: boolean, signal?: AbortSignal) => request<SkillsStatus>(`/api/skills-check${refresh ? '?refresh=1' : ''}`, { signal }),
  installHold: (signal?: AbortSignal) => request<{ blocked: { pid: number; host: string; action: string; since: string } | null }>('/api/install/hold', { signal }),
  workflowGraph: (refresh: boolean, signal?: AbortSignal) => request<WorkflowGraph>(`/api/workflow-graph${refresh ? '?refresh=1' : ''}`, { signal }),
  /** Repair incidents, open and closed, newest first. A read: nothing re-runs. */
  workflowRepairs: (signal?: AbortSignal) => request<{ incidents: RepairIncident[] }>('/api/workflow-repairs', { signal }),
  /** Supervisor health snapshot: real persisted run states, MTTR, success rates, active leases and incidents. */
  workflowHealth: (options?: { workflowId?: string; refresh?: boolean }, signal?: AbortSignal) => {
    const sp = new URLSearchParams();
    if (options?.workflowId) sp.set('workflowId', options.workflowId);
    if (options?.refresh) sp.set('refresh', '1');
    const qs = sp.toString();
    return request<WorkflowHealthSnapshot>(`/api/workflows/health${qs ? `?${qs}` : ''}`, { signal });
  },
  /** Triggers bounded read-only auto-diagnosis (never mutates main). */
  workflowDiagnose: (workflowId: string, body?: { reason?: string; stage?: string; command?: string }) =>
    request<WorkflowDiagnoseResponse>(`/api/workflows/${enc(workflowId)}/diagnose`, { method: 'POST', body: body ?? {} }),
  /** Reaps stale locks and triggers a supervised workflow retry. */
  workflowRetry: (workflowId: string) =>
    request<WorkflowRetryResponse>(`/api/workflows/${enc(workflowId)}/retry`, { method: 'POST', body: {} }),
  /** Marks a supervisor incident resolved and computes MTTR. */
  workflowResolveIncident: (incidentId: string, note?: string) =>
    request<{ incident: WorkflowIncident }>(`/api/workflows/incidents/${enc(incidentId)}/resolve`, { method: 'POST', body: note ? { note } : {} }),
  /** `id` always comes from a snapshot's source list; no path is ever built here. */
  personalSource: (id: string, signal?: AbortSignal) =>
    request<{ source: PersonalSource; text: string; truncated: boolean }>(`/api/personal/sources/${enc(id)}`, { signal }),

  /** Whether this exact native session can be mirrored here, attached or resumed. A read: nothing starts. */
  terminalCapability: (sessionId: string, signal?: AbortSignal) =>
    request<TerminalCapability>(`/api/sessions/${enc(sessionId)}/terminal`, { signal }),
  /** A browser view of the shared native terminal; `requestId` is reused when the same open is retried. */
  openTerminal: (sessionId: string, requestId: string, signal?: AbortSignal) =>
    request<TerminalView>(`/api/sessions/${enc(sessionId)}/terminal`, { method: 'POST', body: { requestId }, signal }),
  /** Keystrokes, in order. Replaying the same `sequence` is idempotent; a new one is never used for an uncertain send. */
  terminalInput: (inputUrl: string, sequence: number, data: string) =>
    request<{ accepted: true; sequence: number }>(sameOriginPath(inputUrl), { method: 'POST', body: { sequence, data } }),
  terminalResize: (resizeUrl: string, cols: number, rows: number) =>
    request<{ ok: true }>(sameOriginPath(resizeUrl), { method: 'POST', body: { cols, rows } }),

  /** Hybrid BM25 + HippoRAG-2 PPR recall across Wiki, Sources, Claims, Notes, Memory, Goals & Sessions. */
  knowledgeRecall: (params: { q: string; limit?: number; layers?: KnowledgeLayer[]; seenOnly?: boolean; includeProfile?: boolean; includeSuperseded?: boolean }, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ q: params.q });
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.layers?.length) sp.set('layers', params.layers.join(','));
    if (params.seenOnly) sp.set('seenOnly', '1');
    if (params.includeProfile) sp.set('includeProfile', '1');
    if (params.includeSuperseded) sp.set('includeSuperseded', '1');
    return request<RecallResponse & { adaptiveBriefs?: AdaptiveConceptBrief[] }>(`/api/knowledge/recall?${sp.toString()}`, { signal });
  },
  knowledgeIngest: (input: KnowledgeIngestInput) =>
    request<KnowledgeIngestResult>('/api/knowledge/ingest', { method: 'POST', body: input }),
  knowledgeSetSeen: (id: string, seen: boolean) =>
    request<{ id: string; seenByOwner: boolean }>(`/api/knowledge/items/${enc(id)}/seen`, { method: 'POST', body: { seen } }),
  knowledgeHealth: (reindex = false, signal?: AbortSignal) =>
    request<KnowledgeHealthReport>(`/api/knowledge/health${reindex ? '?reindex=1' : ''}`, { signal }),
  knowledgeReindex: () =>
    request<KnowledgeIndexStats>('/api/knowledge/reindex', { method: 'POST', body: {} }),
  learningFsrs: (signal?: AbortSignal) =>
    request<{ cards: FsrsConceptCard[]; dueQueue: FsrsConceptCard[] }>('/api/learning/fsrs', { signal }),
  learningFsrsReview: (input: { conceptId: string; rating: FsrsRating; source?: string; note?: string }) =>
    request<{ card: FsrsConceptCard }>('/api/learning/fsrs/review', { method: 'POST', body: input }),
  learningErrorBook: (status?: ErrorBookStatus | 'open', signal?: AbortSignal) =>
    request<{ entries: ErrorBookEntry[] }>(`/api/learning/error-book${status ? `?status=${enc(status)}` : ''}`, { signal }),
  learningErrorBookUpdate: (id: string, patch: { status?: ErrorBookStatus }) =>
    request<{ entry: ErrorBookEntry }>(`/api/learning/error-book/${enc(id)}`, { method: 'PATCH', body: patch }),
  learningAdaptiveProfile: (params?: { concepts?: string[]; q?: string; limit?: number }, signal?: AbortSignal) => {
    const sp = new URLSearchParams();
    if (params?.concepts?.length) sp.set('concepts', params.concepts.join(','));
    if (params?.q) sp.set('q', params.q);
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return request<AdaptiveLearnerProfile>(`/api/learning/adaptive-profile${qs ? `?${qs}` : ''}`, { signal });
  },
  kickoff: (signal?: AbortSignal) =>
    request<KickoffView>('/api/kickoff', { signal }),
  kickoffPromote: (id: string, input: KickoffActionInput) =>
    request<KickoffActionResult>(`/api/kickoff/proposals/${enc(id)}/promote`, { method: 'POST', body: input }),
  kickoffSnooze: (id: string, input: KickoffActionInput) =>
    request<KickoffActionResult>(`/api/kickoff/proposals/${enc(id)}/snooze`, { method: 'POST', body: input }),
  kickoffDismiss: (id: string, input: KickoffActionInput) =>
    request<KickoffActionResult>(`/api/kickoff/proposals/${enc(id)}/dismiss`, { method: 'POST', body: input }),
  ticketRuns: (params?: { ticketId?: string; activeOnly?: boolean; limit?: number }, signal?: AbortSignal) => {
    const sp = new URLSearchParams();
    if (params?.ticketId) sp.set('ticketId', params.ticketId);
    if (params?.activeOnly) sp.set('active', '1');
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return request<{ runs: TicketRunRecord[] }>(`/api/ticket-runs${qs ? `?${qs}` : ''}`, { signal });
  },
  ticketRunTargets: (signal?: AbortSignal, ticketId?: string | null) =>
    request<TicketRunTargetsSnapshot>('/api/ticket-runs/targets' + (ticketId ? '?ticketId=' + enc(ticketId) : ''), { signal }),
  runTicket: (ticketId: string, input: TicketRunInput) =>
    request<{ ok: true; run: TicketRunRecord; replayed: boolean }>(`/api/tickets/${enc(ticketId)}/run`, { method: 'POST', body: input }),
  runTicketNow: (runId: string) =>
    request<{ ok: true; run: TicketRunRecord }>(`/api/ticket-runs/${enc(runId)}/run-now`, { method: 'POST', body: {} }),
  cancelTicketRun: (runId: string) =>
    request<{ ok: true; run: TicketRunRecord }>(`/api/ticket-runs/${enc(runId)}/cancel`, { method: 'POST', body: {} }),
  leclickyModels: (signal?: AbortSignal) =>
    request<Record<string, unknown>>('/api/leclicky/models', { signal }),
  leclickyAsk: (input: LeClickyAskRequest, signal?: AbortSignal) =>
    request<LeClickyAskResponse>('/api/leclicky/ask', { method: 'POST', body: input, signal }),
  leclickyAskStream: async (
    input: LeClickyAskStreamRequest,
    onEvent: (event: LeClickyStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<LeClickyAskResponse | null> => {
    const res = await fetch('/api/leclicky/ask/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-master-board-action': 'local',
      },
      body: JSON.stringify(input),
      signal,
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errBody = (await res.json()) as { error?: string; message?: string };
        if (errBody?.error || errBody?.message) msg = errBody.error || errBody.message || msg;
      } catch {
        // Ignore parse failure
      }
      throw new Error(msg);
    }
    if (!res.body) return null;
    return consumeLeClickySseStream(res.body, onEvent);
  },
  leclickyTool: (name: LeClickyToolName, args: Record<string, unknown> = {}, signal?: AbortSignal) =>
    request<Record<string, unknown>>('/api/leclicky/tool', { method: 'POST', body: { name, args }, signal }),
  leclickyContext: (route: string, signal?: AbortSignal) =>
    request<{ ok: boolean; route: string; title: string | null; kind: string; context: string; content: string }>(
      `/api/leclicky/context?route=${encodeURIComponent(route)}`,
      { signal },
    ),
  leclickyExplorable: (input: ClickyExplorableRequest, signal?: AbortSignal) =>
    request<ClickyExplorableResponse>('/api/leclicky/explorable', { method: 'POST', body: input, signal }),
  leclickyLivingPaper: (input: LivingPaperRequest, signal?: AbortSignal) =>
    request<LivingPaperResponse>('/api/leclicky/living-paper', { method: 'POST', body: input, signal }),
  leclickyPhotoSearch: (query: string, signal?: AbortSignal) =>
    request<{ ok: boolean; id: string; imageUrl: string; credit: string; title: string }>(`/api/leclicky/photo/search?q=${encodeURIComponent(query)}`, { signal }),
  leclickyPatchElement: (input: ClickyPatchPreviewRequest, signal?: AbortSignal) =>
    request<ClickyPatchPreviewResponse>('/api/leclicky/patch-element', { method: 'POST', body: input, signal }),
  leclickyPatchCommit: (input: ClickyPatchCommitRequest, signal?: AbortSignal) =>
    request<ClickyPatchCommitResponse>('/api/leclicky/patch-commit', { method: 'POST', body: input, signal }),
  // #697: 100x Artifact Interaction — shared T3 <-> Board probes, snapshot reruns & atomic coupled recompose/revert.
  artifactProbes: (artifactId: string, signal?: AbortSignal) =>
    request<{ artifactId: string; probes: import('../shared/artifact-probes').ArtifactProbe[] }>(
      `/api/artifacts/${enc(artifactId)}/probes`,
      { signal },
    ),
  createArtifactProbe: (
    artifactId: string,
    input: {
      intent?: import('../shared/artifact-probes').ProbeIntent;
      epistemic?: import('../shared/artifact-probes').EpistemicKind;
      epistemicSource?: string;
      dataVersion?: string | null;
      anchor?: import('../shared/artifact-probes').ProbeAnchor;
      selectedIds?: string[];
      observations?: import('../shared/artifact-probes').SemanticObservation[];
      querySpec?: Record<string, unknown>;
      asyncDelayMs?: number;
    },
  ) =>
    request<{ probe: import('../shared/artifact-probes').ArtifactProbe }>(
      `/api/artifacts/${enc(artifactId)}/probes`,
      { method: 'POST', body: input },
    ),
  getArtifactProbe: (probeIdOrUri: string, signal?: AbortSignal) =>
    request<{ probe: import('../shared/artifact-probes').ArtifactProbe }>(
      `/api/probes/${enc(probeIdOrUri)}`,
      { signal },
    ),
  updateArtifactProbeUi: (probeId: string, uiState: import('../shared/artifact-probes').ProbeUiState) =>
    request<{ probe: import('../shared/artifact-probes').ArtifactProbe }>(
      `/api/probes/${enc(probeId)}`,
      { method: 'PATCH', body: { uiState } },
    ),
  rerunArtifactProbe: (probeId: string) =>
    request<{ probe: import('../shared/artifact-probes').ArtifactProbe }>(
      `/api/probes/${enc(probeId)}/rerun`,
      { method: 'POST', body: {} },
    ),
  recomposeArtifact: (
    artifactId: string,
    input: {
      expectedRevision: string;
      probeId?: string;
      summary?: string;
      patches: Array<{ blockId: string; field: 'markdown' | 'caption'; afterText: string }>;
    },
  ) =>
    request<{ revision: string; previousRevision: string; changedBlockIds: string[] }>(
      `/api/artifacts/${enc(artifactId)}/recompose`,
      { method: 'POST', body: input },
    ),
  revertArtifact: (
    artifactId: string,
    input: { expectedRevision: string; targetRevision: string },
  ) =>
    request<{ revision: string; previousRevision: string; restoredFromRevision: string }>(
      `/api/artifacts/${enc(artifactId)}/revert`,
      { method: 'POST', body: input },
    ),
  artifactRewrites: (artifactId: string, signal?: AbortSignal) =>
    request<{ artifactId: string; traces: import('../shared/artifact-probes').RewriteTrace[] }>(
      `/api/artifacts/${enc(artifactId)}/rewrites`,
      { signal },
    ),
  applyArtifactRewrite: (
    artifactId: string,
    input: { expectedRevision: string; blockId: string; field?: 'markdown' | 'caption'; afterText: string; feedback: string },
  ) =>
    request<{ revision: string; previousRevision: string; trace: import('../shared/artifact-probes').RewriteTrace }>(
      `/api/artifacts/${enc(artifactId)}/rewrites`,
      { method: 'POST', body: input },
    ),
  resolveRewriteTrace: (
    traceId: string,
    input: { action: 'accept' | 'revert'; expectedRevision?: string },
  ) =>
    request<{ trace: import('../shared/artifact-probes').RewriteTrace; revision?: string }>(
      `/api/rewrites/${enc(traceId)}/resolve`,
      { method: 'POST', body: input },
    ),
  feedbackRewrites: (limit = 50, signal?: AbortSignal) =>
    request<{ traces: import('../shared/artifact-probes').RewriteTrace[] }>(
      `/api/feedback/rewrites?limit=${limit}`,
      { signal },
    ),
  insertArtifactImage: (
    artifactId: string,
    input:
      | {
          mode: 'upload';
          filename: string;
          mimeType: string;
          dataBase64: string;
          alt?: string;
          caption?: string;
          width?: number;
          height?: number;
          afterBlockId?: string | null;
          expectedRevision?: string | null;
        }
      | {
          mode: 'generate';
          prompt: string;
          style?: 'diagram' | 'illustration';
          alt?: string;
          caption?: string;
          afterBlockId?: string | null;
          expectedRevision?: string | null;
        },
  ) =>
    request<{ ok: boolean; id: string; revision: string; blockId: string; src: string; generatedBy: string }>(
      `/api/artifacts/${enc(artifactId)}/insert-image`,
      { method: 'POST', body: input },
    ),
  accountKeys: (signal?: AbortSignal) =>
    request<AccountKeysResponse>('/api/auth/account/keys', { owner: true, signal }),
  saveAccountKey: (provider: ByokProvider, apiKey: string) =>
    request<{ ok: true; key: ByokKeyStatus; keys: ByokKeyStatus[] }>('/api/auth/account/keys', {
      method: 'PUT',
      body: { provider, apiKey },
    }),
  deleteAccountKey: (provider: ByokProvider) =>
    request<{ ok: true; key: ByokKeyStatus; keys: ByokKeyStatus[] }>(`/api/auth/account/keys/${enc(provider)}`, {
      method: 'DELETE',
    }),
  testAccountKey: (provider: ByokProvider) =>
    request<AccountKeyTestResponse>(`/api/auth/account/keys/${enc(provider)}/test`, {
      method: 'POST',
      body: {},
    }),
  updateWorkspaceOnboarding: (input: WorkspaceOnboardingInput) =>
    request<{ ok: true; workspace: AuthWorkspace; profile: AuthWorkspaceProfile }>('/api/auth/workspace', {
      method: 'PATCH',
      body: input,
    }),
  accountExportUrl: () => '/api/auth/account/export',
  mcpConnectors: (signal?: AbortSignal) =>
    request<McpConnectorsListResponse>('/api/mcp/connectors', { owner: true, signal }),
  mcpExportConfig: (signal?: AbortSignal) =>
    request<McpExportConfigResponse>('/api/mcp/export-config', { owner: true, signal }),
  mcpCreateConnector: (input: McpConnectorCreateInput) =>
    request<{ ok: true; connector: McpConnector }>('/api/mcp/connectors', {
      method: 'POST',
      body: input,
    }),
  mcpUpdateConnector: (id: string, input: McpConnectorUpdateInput) =>
    request<{ ok: true; connector: McpConnector }>(`/api/mcp/connectors/${enc(id)}`, {
      method: 'PATCH',
      body: input,
    }),
  mcpDeleteConnector: (id: string) =>
    request<{ ok: true; id: string }>(`/api/mcp/connectors/${enc(id)}`, {
      method: 'DELETE',
    }),
  mcpTestConnector: (id: string) =>
    request<McpConnectorTestResponse>(`/api/mcp/connectors/${enc(id)}/test`, {
      method: 'POST',
      body: {},
    }),
};

/**
 * Parses a single raw SSE frame from `/api/leclicky/ask/stream` into a normalized `LeClickyStreamEvent`.
 * Supports both legacy (`status`, `action`, `delta`, `done` with `{ response }`, `error`) and
 * agentic Pro events (`tool_start`, `tool_result`, flat `done`, `error.message`, and `event:` headers).
 */
export function parseLeClickyStreamEvent(rawFrame: string): LeClickyStreamEvent | null {
  const lines = rawFrame.replace(/\r\n?/g, '\n').split('\n');
  let eventHeader = '';
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith('event:')) {
      eventHeader = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(dataLines.join('\n')) as unknown;
    if (!raw || typeof raw !== 'object') return null;
    parsed = raw as Record<string, unknown>;
  } catch {
    return null;
  }

  const kind = typeof parsed.type === 'string' && parsed.type ? parsed.type : eventHeader;
  if (!kind) return null;

  if (kind === 'status') {
    const label = typeof parsed.label === 'string' ? parsed.label : '';
    const stage =
      parsed.stage === 'context' || parsed.stage === 'thinking' || parsed.stage === 'acting'
        ? parsed.stage
        : undefined;
    return {
      type: 'status',
      ...(stage ? { stage } : {}),
      ...(typeof parsed.phase === 'string' ? { phase: parsed.phase } : {}),
      label,
      ...(typeof parsed.route === 'string' ? { route: parsed.route } : {}),
      ...(typeof parsed.model === 'string' ? { model: parsed.model } : {}),
    };
  }

  if (kind === 'tool_start') {
    const callId = typeof parsed.callId === 'string' && parsed.callId ? parsed.callId : `call-${Date.now()}`;
    const tool = typeof parsed.tool === 'string' ? parsed.tool : 'tool';
    const toolKind = parsed.kind === 'client' || parsed.kind === 'server' ? parsed.kind : undefined;
    const args = parsed.args && typeof parsed.args === 'object' ? (parsed.args as Record<string, unknown>) : undefined;
    return {
      type: 'tool_start',
      callId,
      tool,
      ...(args ? { args } : {}),
      ...(toolKind ? { kind: toolKind } : {}),
      ...(typeof parsed.label === 'string' ? { label: parsed.label } : {}),
    };
  }

  if (kind === 'tool_result') {
    const callId = typeof parsed.callId === 'string' && parsed.callId ? parsed.callId : `call-${Date.now()}`;
    const tool = typeof parsed.tool === 'string' ? parsed.tool : 'tool';
    const route = typeof parsed.route === 'string' ? parsed.route : typeof parsed.url === 'string' ? parsed.url : undefined;
    return {
      type: 'tool_result',
      callId,
      tool,
      ok: parsed.ok !== false,
      ...(typeof parsed.summary === 'string' ? { summary: parsed.summary } : {}),
      ...(route ? { route, url: route } : {}),
      ...(parsed.data !== undefined ? { data: parsed.data } : {}),
      ...(typeof parsed.durationMs === 'number' && Number.isFinite(parsed.durationMs) ? { durationMs: parsed.durationMs } : {}),
      ...(typeof parsed.error === 'string' ? { error: parsed.error } : {}),
    };
  }

  if (kind === 'action') {
    const nested = parsed.action && typeof parsed.action === 'object' ? (parsed.action as Record<string, unknown>) : parsed;
    const tool = typeof nested.tool === 'string' ? nested.tool : 'action';
    const id = typeof nested.id === 'string' && nested.id ? nested.id : typeof nested.callId === 'string' ? nested.callId : `${tool}-${Date.now()}`;
    const statusRaw = nested.status;
    const status: LeClickyStreamAction['status'] =
      statusRaw === 'pending' || statusRaw === 'running' || statusRaw === 'done' || statusRaw === 'error' || statusRaw === 'client'
        ? statusRaw
        : 'client';
    const route = typeof nested.route === 'string' ? nested.route : typeof nested.url === 'string' ? nested.url : undefined;
    const action: LeClickyStreamAction = {
      id,
      tool,
      status,
      label: typeof nested.label === 'string' && nested.label ? nested.label : tool,
      ...(nested.kind === 'server' || nested.kind === 'client' ? { kind: nested.kind } : {}),
      ...(nested.args && typeof nested.args === 'object' ? { args: nested.args as Record<string, unknown> } : {}),
      ...(nested.result && typeof nested.result === 'object' ? { result: nested.result as Record<string, unknown> } : {}),
      ...(typeof nested.summary === 'string' ? { summary: nested.summary } : {}),
      ...(route ? { route, url: route } : {}),
      ...(typeof nested.durationMs === 'number' && Number.isFinite(nested.durationMs) ? { durationMs: nested.durationMs } : {}),
      ...(typeof nested.error === 'string' ? { error: nested.error } : {}),
    };
    return { type: 'action', action };
  }

  if (kind === 'delta') {
    return { type: 'delta', text: typeof parsed.text === 'string' ? parsed.text : '' };
  }

  if (kind === 'error') {
    const msg =
      (typeof parsed.error === 'string' && parsed.error) ||
      (typeof parsed.message === 'string' && parsed.message) ||
      'Stream error';
    return {
      type: 'error',
      error: msg,
      message: msg,
      ...(typeof parsed.code === 'string' ? { code: parsed.code } : {}),
    };
  }

  if (kind === 'done') {
    const actions = Array.isArray(parsed.actions) ? (parsed.actions as LeClickyStreamAction[]) : [];
    const existingResp =
      parsed.response && typeof parsed.response === 'object' ? (parsed.response as LeClickyAskResponse) : null;
    const response: LeClickyAskResponse = existingResp ?? {
      ok: true,
      answer: typeof parsed.text === 'string' ? parsed.text : '',
      draw: null,
      whiteboard: null,
      sources: [],
      provider: typeof parsed.provider === 'string' ? parsed.provider : 'openai',
      model: typeof parsed.model === 'string' ? parsed.model : '',
      timingMs: typeof parsed.totalMs === 'number' ? parsed.totalMs : 0,
      savedReply: null,
    };
    return {
      type: 'done',
      response,
      actions,
      ...(typeof parsed.text === 'string' ? { text: parsed.text } : {}),
      ...(typeof parsed.model === 'string' ? { model: parsed.model } : {}),
      ...(typeof parsed.provider === 'string' ? { provider: parsed.provider } : {}),
      ...(typeof parsed.ttftMs === 'number' || parsed.ttftMs === null ? { ttftMs: parsed.ttftMs } : {}),
      ...(typeof parsed.totalMs === 'number' ? { totalMs: parsed.totalMs } : {}),
      ...(typeof parsed.turns === 'number' ? { turns: parsed.turns } : {}),
      ...(Array.isArray(parsed.toolCalls) ? { toolCalls: parsed.toolCalls } : {}),
    };
  }

  return null;
}

/** Reads an SSE `ReadableStream<Uint8Array>` from `/api/leclicky/ask/stream`, splitting across arbitrary chunks. */
export async function consumeLeClickySseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: LeClickyStreamEvent) => void,
): Promise<LeClickyAskResponse | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResponse: LeClickyAskResponse | null = null;
  const emitFrame = (rawFrame: string) => {
    const ev = parseLeClickyStreamEvent(rawFrame);
    if (!ev) return;
    if (ev.type === 'done') finalResponse = ev.response;
    onEvent(ev);
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let sep = buffer.indexOf('\n\n');
      while (sep !== -1) {
        emitFrame(buffer.slice(0, sep));
        buffer = buffer.slice(sep + 2);
        sep = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode().replace(/\r\n/g, '\n');
    if (buffer.trim()) emitFrame(buffer);
  } finally {
    reader.releaseLock();
  }
  return finalResponse;
}
