import type { PagePatchBroadcast } from '../shared/leclicky';
import { isProjectManager, noteOwnerName } from '../shared/project-settings';
import { activeHold } from './install-hold';
import { DisplayPreferences } from './display-preferences';
import { WorkProjectError } from './work-projects';
import { isLocalOnlyPage, isPrivateEntry, privateByFacts } from '../shared/catalogue';
import { configuredLearningRoot, configuredMemoryRoot, configuredWikiRoot } from './config';
import { configureLibraryDomains } from '../shared/artifact-library';
import { backfillLibrary, configuredCatalogueTags, localCatalogueTags } from './catalogue-migration';
import { leadOf, leadResolver } from './catalogue-lead';
import { pageAuthor, pageCreator } from '../shared/pages';
import { FileTargetSchema, linkedFile, previewFile, revealInFinder } from './project-files';
import { readCsvTable, writeCsvCells } from './project-csv';
import { MailService } from './mail';
import { TodayVerdicts } from './today-verdicts';
import { TodayService } from './today';
import { WorkBoardStore } from './work-board';
import { LOCAL_STATUSES, workColumn } from '../shared/work-projects';
import type { WorkBoardFilters } from '../shared/work-board';
import { parisDayOf } from '../shared/work-board';
import { newsJobOutcome } from './news-health';
import { workBriefJobOutcome } from './work-brief-health';
import { createHash, randomBytes } from 'node:crypto';
import { DesktopRoleBindings } from './desktop-role-bindings';
import { CatalogueFacts } from './catalogue-facts';
import { CatalogueOpens } from './catalogue-opens';
import { Catalogue, buildEntries } from './catalogue';
import { ArtifactStatusSource, ArtifactStatusStore, type StatusTarget } from './artifact-status';
import { ghGraph, githubStatusReader } from './github-links';
import { CatalogueNeeds, CatalogueRankSchema } from './catalogue-needs';
import type { CatalogueNeed } from '../shared/catalogue';
import type { PageSource } from '../shared/pages';
import { MainAgents, MainAgentError, MainAgentAddSchema } from './main-agents';
import { WorkflowGraphService } from './workflow-graph';
import { createSleepReader, type SleepTracker } from './workflow-sleep';
import { workDate } from './work-brief-source';
import type { AgentSession, CloseReason, Ticket, WorkspaceSnapshot, SessionDetail, ThreadDetail, SendMessageInput, ActionResult, TicketMove, PublishMessage, TranscriptMessage } from '../shared/contracts';
import type { Runtime } from './config';
import { configuredRepositories } from './config';
import { publicBoardSettings, legacyDisplayDefaults } from './board-display-settings';
import { setBoardSettings } from '../shared/board-settings';
import { markMirrorProject } from '../shared/work-areas';
import { ticketLabel } from '../shared/ticket-repositories';
import { GithubSource } from './github';
import { HappierBridge } from './bridge';
import { NativeSessions } from './native-sessions';
import { BoardStore, domainChanges } from './store';
import { demoSnapshot, demoDetail, seedDemoChannel, demoUsage } from './demo';
import { safeError } from './commands';
import { AgentChannel, ChannelError } from './channel';
import { AgentRooms, RoomCreateSchema, RoomError, type RoomMemberMeta } from './rooms';
import { nativeRoomTransport, RoomToolConnections } from './room-native';
import { compositeRoomTransport, isT3RoomSessionId, T3RoomTransport, t3ThreadIdFromRoomSession } from './room-t3';
import type { T3ThreadHub } from './t3-threads';
import { wrapHubAsAgentEngine, type AgentEngine } from './agent-engine';
import type { RoomProvider, RoomSpawnMemberInput } from '../shared/rooms';
import { DesktopInbox, inboxRoomTransport, readClaudeInboxes, usableSocketPath } from './desktop-inbox';
import { createRoomConclusions, createRoomForks } from './room-forks';
import { UsageSource } from './usage';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { NewsStore } from './news-store';
import { NewsJobs } from './news-jobs';
import { seedDemoNews } from './news-demo';
import { NativeActions } from './native-actions';
import { NativeTerminal } from './native-terminal';
import { PersonalProjection, decorateWorkers } from './personal';
import { boardJobDirectory, boardJobOf } from './board-jobs';
import { roleHistory } from './role-history';
import { PayloadCache } from './payload-cache';
import { AttentionError, AttentionStore, InputCredential, assertReviseAllowed, type Caller } from './attention';
import { CardOwners, ownsCard } from './card-owner';
import { findHumanMessage, mainTranscript, NativeInputs, type ToolIdentity } from './native-inputs';
import { InputDelivery, type InputOperation } from './input-delivery';
import { ticketDocument } from '../scripts/ticket-question.mjs';
import { WorkStore, WorkError, WorkMutationSchema, resolveWorkTicket, type WorkValidate } from './work-store';
import { BOARD_TOOLS_VERSION } from '../scripts/board-tools-version.mjs';
import { confirmCaller } from './native-inputs';
import { WorkDelivery, parseWorkCall } from './work-delivery';
import { TicketThread, threadCommentBody, type ThreadComment } from './ticket-thread';
import type { TicketThreadView, ThreadMessage } from '../shared/ticket-thread';
import type { WorkSnapshot } from '../shared/work';
import { repositoryState } from '../shared/ticket-repositories';
import { InboxDoneReads } from './inbox-done';
import { Nouveau, nouveauFingerprint } from './nouveau';
import { NOUVEAU_FIRST_DAYS } from '../shared/nouveau';
import { BoardTicketStatus } from './board-ticket-status';
import { GithubProjectSync } from './github-project-sync';
import { WorkStatusSync } from './work-status';
import { holdsDelivery, TicketSync } from './work-ticket-sync';
import { desktopTurnRunning, presenceObservations, readClaudePresence, watchClaudePresence } from './claude-presence';
import { freeDesktopThread, transcriptFolderName } from './native-release';
import { classifyWithClaude, newSignals, overdueActions, type WorkStateRow } from './wake-filter';
import { planUsage } from './plan-usage';
import { brieflyWait } from './scan-pace';
import { LEARNING_PLAN, PlanError } from './project-plans';
import { planSeedPath, seedPlans } from './project-plans-seed';
import { planCards, planOwner, planView, type PlanViewDeps } from './plan-view';
import { todayLeft } from './today-left';
import { saveProjectUpload, projectUploadDir } from './project-uploads';
import { readThreadState } from './role-compaction';
import { hasBackgroundWork } from './native-release';
import { WORK_OBSERVATION_MAX_AGE_MS } from './work-activity';
import {WorkReconciler} from './work-reconciler';
import {OutsideTicketStore} from './work-outside-ticket';
import {WorkflowRepair,managerBusy,handoffDeliveryIn} from './workflow-repair';
import {WorkflowSupervisor} from './workflow-supervisor';
import {createT3RepairDispatcher,readLocalWorkflowLogTail} from './workflow-repair-routes';
import type {WorkflowProviderHealth} from '../shared/workflow-supervisor';
import {ClientErrors} from './client-errors';
import {clientBuildId} from './client-build';
import {WorkspaceView} from './workspace-view';
import {diagnoseWithClaude,repairFiles,runRepairWorker,reconcileRepairWorker} from './workflow-repair-native';
import {loadPrivateRoutineRules,workflowRetryAllowed} from './workflow-safe';
import { requestTicketReferences } from './ticket-references';
import type { WorkActor, WorkMutation } from '../shared/work';
import {claimKey, projectWork} from './work-projection';
import {indexWork} from './work-index';
import {CodexActivity} from './codex-activity';
import {codexDelegation,claudeDelegation,claudeSubagentDelegation,isClaudeSubagent} from './work-delegation';
import { RequestActions } from './request-actions';
import { demoRoster, seedAttentionDemo } from './attention-demo';
import { WorkBriefStore } from './work-brief-store';
import { WorkBriefJobs } from './work-brief-jobs';
import { WorkBriefActivity } from './work-brief-activity';
import { seedDemoWorkBrief } from './work-brief-demo';
import { CompanionStore, CompanionError, ownedCompanionIds } from './companion-store';
import { CompanionService } from './companion';
import { NativeContinuations } from './native-continuations';
import type { CompanionProvider } from '../shared/companion';
import { ArtifactStore } from './artifacts';
import { NativeDocumentError, NativeDocumentTool } from './native-document-tool';
import { ArtifactProbeStore } from './artifact-probes';
import { RewriteTraceStore, rewriteReviewId } from './rewrite-traces';
import type { ProbeBroadcastEvent, RewriteTraceStatus } from '../shared/artifact-probes';
import { PROFILE_DOCUMENT_ID, PROFILE_MAX_PRINCIPLES, profileAgentText, profilePath, profilePrinciples, type ProfilePrinciple, type ProfileView } from '../shared/profile';
import { PageStore } from './page-store';
import { ArtifactService } from './artifact-service';
import { CoordinationService } from './coordination';
import { NativeApps } from './native-apps';
import { NativeOwnership } from './native-ownership';
import { NativeChat } from './native-chat';
import { PersonalAgentRuntime, PersonalAgentError } from './personal-agent-runtime';
import { PersonalAgentInputs } from './personal-agent-inputs';
import { FeedbackReviewRoutine, FeedbackReviewStore, feedbackReviewItem, feedbackReviewRatingItem, feedbackReviewRewriteItem } from './feedback-review';
import { ExamplesQuerySchema, OutputVotesStore, VotesQuerySchema, ratingReviewId, resolveVoteTarget, toOutputExample, type ResolvedVoteTarget } from './output-votes';
import type { OutputExamplesResult, OutputVoteResponse } from '../shared/output-votes';
import type { FeedbackReviewItem } from '../shared/feedback-review';
import { NightBlockRoutine, NightBlockStore, hasStubBlock, nightArtifacts, nightObservations, nightRecords, readIngestMeta, sourceSummary } from './night-block';
import { PersonalAgentAnswers } from './personal-agent-answers';
import { QuestionAnswers, sendIdOf, type AnswerSendResult } from './question-answers';
import { findAnswerInChat, type AnswerLookup } from './answer-relay';
import { linkedPageIds } from '../shared/page-questions';
/** #443: how often « Nouveau » reads again while a page listens. Under 5 s: a new item shows within 5 s. */
export const NOUVEAU_POLL_MS=3_000;
/** #111: how long a decision page may wait for its card before the safety net asks for his go. */
export const PAGE_GO_AFTER_MS=5*60_000;
/** When the safety net first ran on the installed Board. An install that already has safety-net cards starts here. */
export const PAGE_GO_FIRST_RUN='2026-11-12T16:27:00.000Z';
import { queueCodexAnswer } from './codex-answer-queue';
import type { InputRequest } from '../shared/attention';
import { ManagedInput } from './managed-input';
import { runPersonalAgent, personalAgentPrompt, machinePrompt } from './personal-agent-native';
import { LiveRoleHost, selectRoleDriver } from './personal-agent-live';
import { PersonalReader } from './personal-reader';
import { nativeReaderModel } from './reader-native';
import { WorkflowSettingsRegistry } from './workflow-settings';
import { WorkflowDetails } from './workflow-details';
import { RoutineStageSettings } from './routine-stage-settings';
import { COLD_READER_REFUSED, ColdReader, ColdReaderRefusalError, collectLinkedDocs, htmlToPlainText, sanitizeCardForColdReader, shouldColdRead, type CardLike, type ColdReaderRefusalPayload, type LinkedDocResolver } from './cold-reader';
import { underNodeTest } from '../scripts/test-location-guard.mjs';
import { workflowDefaults } from './workflow-defaults';
import { z } from 'zod';
import { CLAUDE_MODELS, MODEL_EFFORTS } from '../shared/model-settings';
import { PersonalReaderJobs } from './personal-reader-jobs';
import { readerEventPolicy } from './reader-policy';
import { readFileSync, existsSync } from 'node:fs';
import { allowRoleSkills, linkRoleSettings } from './role-settings';
import { defaultModelSettings, personalDefaultEffort } from './model-settings';
import { CalendarService } from './calendar';
import { NotesStore } from './notes';
import { CalendarError, calendarHash } from './calendar-validation';
import { CalendarMessages } from './calendar-messages';
import { KnowledgeChangeStore, KnowledgeChangeError, KnowledgeWriteSchema } from './knowledge-changes';
import { KnowledgeWriteDelivery } from './knowledge-delivery';
import type { KnowledgeActor } from '../shared/knowledge-changes';
import { LibraryStore, LIBRARY_ENTITY_KINDS } from './library';
import { conceptTopicsOf, conceptTree } from './question-concepts';
import { teachesTree } from './concept-teaches';
import { installPageGuard } from './page-guard';
import { ConceptViews, wikiHomesOf } from './concept-views';
import { ConceptStates } from './concept-state';
import { ConceptEvidenceStore } from './concept-evidence';
import { MockRoundStore } from './mock-rounds';
import { ConceptClaimStore } from './concept-claims';
import { regionHeading } from './page-outline';
import { answeredAt } from './attention';
import { LibraryCommandSchema } from './library-schema';
import type { LibraryCommand, LibraryResult } from '../shared/library';
import { AgentNotesSchema, ChangeSettleSchema, DocumentNoteSchema, FeedbackSettleSchema, NoteCreateSchema, PageAgentModeSchema, PageNotes, PageNotesError, type ChangeSeed, type ChangeTarget, type FeedbackMeta } from './page-notes';
import { figureHtml } from './change-capture';
import { SourceLibrary, versionNumber } from './sources';
import { WikiFolder } from './wiki-folder';
import { KnowledgeIndex } from './knowledge-index';
import { KnowledgeRecall } from './knowledge-recall';
import { FsrsStore } from './fsrs';
import { ErrorBookStore } from './error-book';
import { AdaptiveQuestioning } from './adaptive-questioning';
import { KnowledgeIngest } from './knowledge-ingest';
import { KnowledgeHealth } from './knowledge-health';
import { SourceService } from './source-service';
import { SourcePractice } from './source-practice';
import { SourceCaptureSchema, captureNote, runIngest } from './source-capture';
import { sourcePath, type SourceCaptureReceipt } from '../shared/sources';
import { projectManagerAmong, routeNote, type NoteRoute, type NoteTarget } from './note-routing';
import { noteMessage, NOTE_GONE } from './note-message';
import { videoAnchor } from './video-notes';
import { NoteOutbox } from './note-outbox';
import { isCareerText, privateFields, setPrivateWordsReader } from '../shared/private-text';
import { PrivateWordsFile } from './private-words';
import { readProfileAliases } from './profile-aliases';
import { catalogueKey } from '../shared/catalogue';
import { UiEvents } from './ui-events';
import { PageRecords, PageRecordError, OpenedInputSchema } from './page-record';
import type { EndComment, PageRecord } from '../shared/page-record';
import { RoleInbox } from './role-inbox';
import { PageSight } from './page-sight';
import type { FeedbackItem, FeedbackSnapshot, NoteAuthor, NoteDelivery, NoteOwner, NoteStore, PageNote } from '../shared/page-notes';
import type { T3ModelSelection } from '../shared/t3-chat';
import { documentOutputKind, isFixedChange, isOpenFeedback, outputKindOwner, pageOutputKind } from '../shared/page-notes';
import { PERSONAL_ROLES, PERSONAL_ROLE_LABEL, type PersonalRole } from '../shared/personal-agents';
import { CommentChat } from './comment-chat';
import { KickoffStore } from './kickoff-store';
import { TicketRunsStore, TicketRunDispatcher } from './ticket-runs';
import { WorkItemStore, type WorkItemDeps } from './work-items';
import { commentSection, nativeCommentSection } from './comment-section';
import { BacklinkIndex, projectHidden, type BacklinkTarget } from './backlinks';
import { WikilinkIndex } from './wikilinks';
import { McpConnectorStore } from './mcp-connectors';

export class ServiceError extends Error {
  constructor(public code: string, message: string, public status: 400 | 403 | 404 | 409 = 400) { super(message); }
}

const WAKE_AFTER_REPLY_MS=50;
/** A note cut off by a stop goes after a restart within this time. Later it says it did not go. */
const NOTE_RESUME_MS=24*60*60*1000;

/** The refusal detail for cancelling a card that holds an answer: what the answer says and when it was given. */
export function alreadyAnsweredHint(held:{kind:'sent'|'chat'|'draft';text:string;at:string|null}){
  const text=held.text.replace(/\s+/g,' ').trim(),shown=text.length>200?`${text.slice(0,199)}…`:text;
  const what={sent:'a sent answer',chat:'an answer linked from chat',draft:'a saved draft answer'}[held.kind];
  const next=held.kind==='draft'?'The owner is answering: wait with board_await_answer, then settle the answer with board_mailbox.'
    :'Read it with board_mailbox (or board_await_answer) and settle it instead.';
  return `this card holds ${what} (${held.at?`at ${held.at}`:'time unknown'}): "${shown}". Cancelling would lose it. ${next} The owner can still dismiss the card on the Board.`;
}

/** #460: what an observer reads in place of a private principle, as /api/focus and /api/sources mask theirs. */
const PROFILE_PRIVATE='Private';

export class BoardService {
  /** #286 "Reveal in Finder": `open -R` on a linked path. A test or the bench replaces it. */
  revealPath:(path:string)=>Promise<void>=revealInFinder;
  readonly displayPreferences: DisplayPreferences;
  readonly privateWords: PrivateWordsFile;
  readonly github: GithubSource;
  readonly bridge: HappierBridge;
  readonly native: NativeSessions;
  readonly codexActivity:CodexActivity;
  readonly channel: AgentChannel;
  readonly rooms: AgentRooms;
  private agentEngineGetter: (() => AgentEngine) | null = null;
  private t3HubGetter: (() => T3ThreadHub) | null = null;
  private t3RoomTransport: T3RoomTransport | null = null;
  /** #729: attach the single headless AgentEngine (e.g. T3HeadlessAgentEngine). */
  attachAgentEngine(getEngine: () => AgentEngine) { this.agentEngineGetter = getEngine; }
  attachT3Hub(getHub: () => T3ThreadHub) {
    this.t3HubGetter = getHub;
    if (!this.agentEngineGetter) {
      let cached: AgentEngine | null = null;
      this.agentEngineGetter = () => (cached ??= wrapHubAsAgentEngine(getHub()));
    }
  }
  /** Active headless agent engine, or null when unattached. */
  agentEngine(): AgentEngine | null { return this.agentEngineGetter?.() ?? null; }
  readonly desktopInbox: DesktopInbox;
  private roomTools: RoomToolConnections;
  readonly usage: UsageSource;
  readonly news: NewsStore;
  readonly newsJobs: NewsJobs;
  readonly nativeActions: NativeActions;
  readonly terminal: NativeTerminal;
  readonly personal: PersonalProjection;
  readonly attention: AttentionStore;
  readonly inputCredential: InputCredential;
  readonly inputDelivery: InputDelivery;
  readonly work:WorkStore;
  /** One reminder to a session observed working without a ticket. */
  readonly outsideTicket:OutsideTicketStore;
  readonly inboxDone:InboxDoneReads;
  /** #443: « Nouveau », everything that arrives, and his seen marks (the #376 Activity marks carry over). */
  readonly nouveau:Nouveau;
  readonly workStatus:WorkStatusSync;
  readonly boardStatus:BoardTicketStatus;
  readonly githubProjectSync:GithubProjectSync;
  /** GitHub writes that follow Board moves; tests wait for them. */
  readonly boardSyncs=new Set<Promise<void>>();
  readonly ticketSync:TicketSync;
  /** #374: one thread per ticket; GitHub tickets mirror each entry as one comment. */
  readonly thread:TicketThread;
  readonly workReconciler:WorkReconciler;
  readonly workflowRepair:WorkflowRepair;
  readonly workflowSupervisor:WorkflowSupervisor;
  readonly clientErrors:ClientErrors;
  /** Includes commits by other SQLite connections, not only this process's writes. */
  viewVersion=()=>JSON.stringify([this.runtime.config,this.privateWords.current(),domainChanges(this.store.db),
    this.store.db.prepare('PRAGMA data_version').get()!.data_version]);
  readonly payloads=new PayloadCache(()=>this.viewVersion());
  readonly workspaceView=new WorkspaceView(refresh=>this.snapshot(refresh,true),()=>this.viewVersion());
  /** Shared read-only work activity cache so concurrent /api/work, /api/today, /api/nouveau, /api/work-board share one projection. */
  private workActivityView=new WorkspaceView(()=>this.buildWorkActivitySnapshot(true),()=>this.viewVersion());
  /** Keep the source deadline with each work result while other requests refresh the workspace. */
  private workSourceDeadlines=new WeakMap<object,number>();
  readonly workView=new WorkspaceView(()=>this.buildWorkSnapshot(),()=>this.viewVersion(),()=>Date.now(),value=>this.workSourceDeadlines.get(value)??0);
  invalidateViews(){this.workspaceView.invalidate();this.workActivityView.invalidate();this.workView.invalidate();}
  /** Stops background delivery loops and timers owned by this service (used on tenant LRU eviction). */
  dispose() {
    this.inputDelivery.stop();
    this.workDelivery.stop();
    this.channel.stop();
    this.github.stop();
    this.artifactStatus.stop();
    this.workStatus.stop();
    this.ticketSync.stop();
    this.workflowSettings.stop();
    this.workflowSupervisor.stop();
    this.calendar.stop();
    this.sight.stop();
  }
  readonly workDelivery:WorkDelivery;
  readonly requestActions: RequestActions;
  readonly nativeInputs: NativeInputs;
  readonly workBrief: WorkBriefStore;
  readonly workBriefJobs: WorkBriefJobs;
  readonly workBriefActivity: WorkBriefActivity;
  readonly companionStore: CompanionStore;
  readonly companion: CompanionService;
  /** The side assistant's eyes on the open Board tab. */
  readonly sight = new PageSight();
  readonly continuations: NativeContinuations;
  readonly coordination:CoordinationService;
  readonly artifacts:ArtifactStore;
  /** board_document (#314): native documents written by agents through MCP, and the owner's section edits. */
  readonly nativeDocuments:NativeDocumentTool;
  /** Shared T3 <-> Board addressable probes (`artifact://<id>/probe/<probeId>`) & coupled recompose. */
  readonly artifactProbes:ArtifactProbeStore;
  /** Permanent `(before, feedback, after)` LLM rewrite traces shown inline with strikethrough and fed to future instruction reviews. */
  readonly rewriteTraces:RewriteTraceStore;
  /** #465: the wiki as a git folder of Markdown entries, registered as native documents. */
  readonly wiki:WikiFolder;
  readonly knowledgeIndex:KnowledgeIndex;
  readonly knowledgeRecall:KnowledgeRecall;
  readonly fsrs:FsrsStore;
  readonly errorBook:ErrorBookStore;
  readonly adaptiveQuestioning:AdaptiveQuestioning;
  readonly knowledgeIngest:KnowledgeIngest;
  readonly knowledgeHealth:KnowledgeHealth;
  readonly knowledge:KnowledgeChangeStore;
  readonly knowledgeDelivery:KnowledgeWriteDelivery;
  readonly library:LibraryStore;
  /** #409: what he has seen: view events of the owner's Board app on what teaches (server/concept-views.ts). */
  readonly conceptViews:ConceptViews;
  readonly conceptStates:ConceptStates;
  readonly libraryDelivery:KnowledgeWriteDelivery<LibraryCommand,LibraryResult>;
  /** Artifacts section: agent HTML pages with their versions. */
  readonly pages:PageStore;
  readonly catalogueFacts:CatalogueFacts;
  readonly catalogueOpens:CatalogueOpens;
  /** Artifacts: every entry of both stores with its shelf, and full text search. */
  readonly catalogue:Catalogue;
  /** First-class Obsidian [[wikilink]] index, SQLite `page_links` store, backlinks, unlinked mentions & Knowledge Graph. */
  readonly wikilinks:WikilinkIndex;
  readonly artifactStatusStore:ArtifactStatusStore;
  readonly artifactStatus:ArtifactStatusSource;
  readonly catalogueNeeds:CatalogueNeeds;
  readonly pageNotes:PageNotes;
  /** Raw sources (#157): read from the learning repository, his notes in the Board's notes store. */
  readonly sourceLibrary:SourceLibrary;
  readonly sources:SourceService;
  /** #445: practice rows from trusted sources, their search and his decision on each. */
  readonly practice:SourcePractice;
  readonly commentChat:CommentChat;
  readonly noteOutbox:NoteOutbox;
  /** How he used each page and document: openings, Read, ratings, last comments (shared/page-record.ts). */
  readonly pageRecords:PageRecords;
  private endCommentDeliveries=new Map<string,Promise<EndComment>>();
  readonly uiEvents:UiEvents;
  readonly roleInbox:RoleInbox;
  readonly artifactService:ArtifactService;
  readonly nativeApps:NativeApps;
  readonly cardOwners:CardOwners;
  readonly nativeChat:NativeChat;
  private readonly nativeOwnership:NativeOwnership;
  readonly personalAgents:PersonalAgentRuntime;
  readonly mainAgents:MainAgents;
  readonly desktopRoleBindings:DesktopRoleBindings;
  readonly personalReader:PersonalReader;
  readonly personalReaderJobs:PersonalReaderJobs;
  /** The Tutor's nightly review block (#158): its store and the 23:00 routine that queues the Tutor's event. */
  readonly nightBlocks:NightBlockStore;
  /** #497 phase 2: the Tutor's mock-interview records (server/concept-evidence.ts). */
  readonly conceptEvidence:ConceptEvidenceStore;
  /** #526: the Tutor's summary per mock round and the read that lists the rounds (server/mock-rounds.ts). Created after `conceptEvidence`: the read joins its table. */
  readonly mockRounds:MockRoundStore;
  /** #497 phase 3: what he said himself about a concept (server/concept-claims.ts). Never evidence. */
  readonly conceptClaims:ConceptClaimStore;
  readonly nightBlockRoutine:NightBlockRoutine;
  /** #605: 👍/👎 + one word ratings on any output, with versioned snapshot resolution. */
  readonly outputVotes:OutputVotesStore;
  /** #607: the Skills editor's evening review of his passage feedback and ratings. */
  readonly feedbackReviews:FeedbackReviewStore;
  readonly feedbackReviewRoutine:FeedbackReviewRoutine;
  readonly personalAgentInputs:PersonalAgentInputs;
  readonly personalAgentAnswers:PersonalAgentAnswers;
  readonly questionAnswers:QuestionAnswers;
  readonly managedInput:ManagedInput;
  readonly workflowSettings:WorkflowSettingsRegistry;
  readonly workflows:WorkflowDetails;
  readonly workflowGraph:WorkflowGraphService;
  readonly workflowSleep:SleepTracker|null;
  readonly calendar: CalendarService;
  readonly mail: MailService;
  readonly todayVerdicts: TodayVerdicts;
  readonly today: TodayService;
  readonly notes: NotesStore;
  readonly workBoard: WorkBoardStore;
  /** 15/11: a to-do's page body and every Work item's links. */
  readonly workItems: WorkItemStore;
  readonly kickoff: KickoffStore;
  readonly ticketRuns: TicketRunsStore;
  readonly ticketRunDispatcher: TicketRunDispatcher;
  readonly mcpConnectors: McpConnectorStore;
  readonly calendarMessages: CalendarMessages;
  readonly routineStageSettings:RoutineStageSettings;
  readonly coldReader:ColdReader;
  private actionRetention=new Map<string,number>();
  private directorySync:Promise<void>|null=null;
  private directoryCheckedAt=0;
  constructor(readonly runtime: Runtime, readonly store: BoardStore) {
    this.displayPreferences = new DisplayPreferences(store.db);
    this.privateWords = new PrivateWordsFile(runtime.home);
    // #435: the private routine themes are local words in the data dir, never in code. The owner's Board (private
    // projects) without a valid file fails safe: the Workflows graph shows public routines only.
    if (!runtime.tenant) {
      loadPrivateRoutineRules(runtime.dataDir,(runtime.config.projects??[]).some(p=>'private' in p&&p.private===true));
      setPrivateWordsReader(() => this.privateWords.current());
      const displaySettings = publicBoardSettings(runtime.config);
      setBoardSettings(displaySettings);
      configureLibraryDomains(displaySettings.learningAxes!);
    }
    this.github = new GithubSource(runtime);
    this.bridge = new HappierBridge(runtime);
    this.native = new NativeSessions({ ...runtime, config: { ...runtime.config, sessionRoots: [...runtime.config.sessionRoots, join(runtime.dataDir, 'newsroom'), join(runtime.dataDir, 'work-brief'),join(runtime.dataDir,'companion','owned'),join(runtime.dataDir,'coordination','workers'),join(runtime.dataDir,'artifacts','evening')] } });
    this.channel = new AgentChannel(store, runtime, this.bridge);
    this.codexActivity=new CodexActivity(runtime.home,()=>this.native.codexPresence(),id=>this.native.reference(id));
    this.usage = new UsageSource(store, this.native);
    this.news = new NewsStore(store.db, legacyDisplayDefaults(runtime.config), runtime.dataDir);
    this.newsJobs = new NewsJobs(runtime, this.news);
    this.nativeActions = new NativeActions(store.db, async()=>{this.syncNativeRetention();return {sessions:await this.native.list(true),sources:this.native.sources};},undefined,runtime.demo,(provider,id)=>this.native.launchSettings(provider,id));
    this.terminal = new NativeTerminal(store.db,async()=>{this.syncNativeRetention();return {sessions:await this.native.list(true),sources:this.native.sources};},this.nativeActions,undefined,undefined,runtime.demo);
    this.personal = new PersonalProjection(runtime,store.db);
    this.work=new WorkStore(store.db);
    this.outsideTicket=new OutsideTicketStore(store.db);
    this.inboxDone=new InboxDoneReads(store.db,()=>this.work.deliveries());
    this.nouveau=new Nouveau(store.db);
    this.boardStatus=new BoardTicketStatus(store.db);
    this.githubProjectSync=new GithubProjectSync(store.db,()=>this.github.runner(),
      ()=>runtime.config.github?.project?{owner:runtime.config.github.owner,number:runtime.config.github.project}:null,
      ()=>this.boardStatus.rows(),id=>this.boardStatus.forgetLocal(id));
    if(!runtime.demo)this.github.afterRead=data=>this.githubProjectSync.pass(data).then(r=>{if(r.added||r.statuses||r.closed||r.reopened){this.workspaceView.invalidate();this.payloads.invalidate();}return r;});
    this.workStatus=new WorkStatusSync(store.db,()=>this.workActivitySnapshot(),(id,input)=>this.moveTicket(id,input),id=>{try{return this.work.get(id);}catch{return null;}});
    this.ticketSync=new TicketSync(store.db,()=>this.workActivitySnapshot(),id=>this.work.deliveries(id),(id,input)=>this.moveTicket(id,input),this.github,undefined,runtime.config.github?.project?{owner:runtime.config.github.owner,number:runtime.config.github.project}:null,`http://127.0.0.1:${runtime.port}/inbox`,()=>this.workReconciler?.moves()??[]);
    this.thread=new TicketThread(store.db);
    this.ticketSync.threadPass=(snapshot,work)=>this.mirrorThreads(snapshot,work);
    this.attention = new AttentionStore(store.db,{
      // #374: the card path and the answer path copy a card that names a ticket, and his answer, to its thread.
      askedInTransaction:r=>this.thread.asked(r),
      savedInTransaction:r=>{this.thread.changed(r);this.personalAgentAnswers.enqueueInTransaction(r);this.questionAnswers.enqueueInTransaction(r);this.workflowSettings.answerInTransaction(r);},
      // The answer is committed and each wake sits in a durable outbox. They start after the HTTP reply has left, so he never waits for an agent.
      // Not setImmediate: the reply goes through gzip on the thread pool, and an immediate runs before it comes back.
      committed:r=>{setTimeout(()=>{for(const wake of [()=>this.personalAgentAnswers.notify(r),()=>this.questionAnswers.notify(r),()=>this.workflowSettings.flushNotices()]){try{wake();}catch{/* The outbox keeps it: the next start or tick retries. */}}},WAKE_AFTER_REPLY_MS).unref();},
      collectedInTransaction:r=>{this.personalAgentAnswers.collectedInTransaction(r);this.withdrawAnswer(r,true);},
      closedInTransaction:r=>{this.thread.changed(r);this.workflowSettings.closeInTransaction(r);this.withdrawAnswer(r,false);},
    },(sessionId,reference)=>this.work.questionLink(sessionId,reference),caller=>this.managedInput.admit(caller),id=>this.catalogueNeeds?.get(id));
    this.inputCredential = new InputCredential(runtime);
    // A proof can arrive after the gate: each background sweep asks this again just before it writes.
    const held=(identity:ToolIdentity)=>this.managedInput.holdsThread(identity);
    this.inputDelivery = new InputDelivery(runtime.home, this.attention, {held,qualify:caller=>this.cardOwners.qualify(caller),
      applyOperation:(action,input,caller,ready)=>this.applyInputOperation(action,input,caller,ready),
      beforeAsk:async(_caller,input)=>{
        const refused=await this.coldReadCard({action:'ask',questionId:`input:${input.requestId}`,input:input as CardLike});
        if(refused)throw new ColdReaderRefusalError(refused);
      }});
    this.workDelivery=new WorkDelivery(store.db,runtime.home,(caller,input,ready)=>this.applyNativeWorkCall(caller,input,ready),undefined,undefined,undefined,held);
    this.nativeInputs = new NativeInputs(this.native, this.attention);
    this.workBrief = new WorkBriefStore(store.db, legacyDisplayDefaults(runtime.config));
    this.workBriefJobs = new WorkBriefJobs(runtime, this.workBrief);
    this.workBriefActivity = new WorkBriefActivity(runtime,()=>ownedCompanionIds(store.db));
    this.workBoard=new WorkBoardStore(store.db,()=>new Date(),role=>{
      if(role!=='coach'&&role!=='tutor')return null;
      const agent=this.personalAgents.all().find(agent=>agent.role===role);
      return agent?{id:`claude:${agent.nativeId}`,name:PERSONAL_ROLE_LABEL[role]}:null;
    },(role,row)=>{
      if(role==='coach'||role==='tutor'){
        this.personalAgents.enqueueInTransaction(role,{type:'agent-message',source:'work-board',key:row.id,
          payload:{text:`Owner assigned a request from his note: ${row.title}\nRequest: ${row.id}\nDue: ${row.due}\nDeclare work with board_work using this request ID as the ticket. Completion needs proof.`,requestId:row.id}});
        // Admission shares the note transaction. Notify only after its synchronous commit.
        if(!runtime.demo&&!process.env.MASTER_BOARD_NO_JOBS)queueMicrotask(()=>this.personalAgents.notify(role));
      }
    });
    this.workItems=new WorkItemStore(store.db);
    this.mcpConnectors = new McpConnectorStore(store.db, runtime);
    this.kickoff=new KickoffStore(store);
    this.ticketRuns=new TicketRunsStore(store.db);
    this.ticketRunDispatcher=new TicketRunDispatcher(
      this,
      this.ticketRuns,
      ()=>this.t3HubGetter?.()??null,
      ()=>`http://127.0.0.1:${runtime.port}`,
    );
    if(!runtime.demo&&!runtime.tenant&&!process.env.MASTER_BOARD_NO_JOBS){
      setInterval(()=>{void this.ticketRunDispatcher.drainDueScheduled().catch(()=>undefined);},30_000).unref();
    }
    this.notes=new NotesStore(store.db,()=>new Date(),note=>{this.workBoard.syncNote(note);});
    this.companionStore=new CompanionStore(store.db,provider=>defaultModelSettings(runtime.home,provider));
    this.artifacts=new ArtifactStore(store.db,runtime);
    this.nativeDocuments=new NativeDocumentTool(this.artifacts);
    this.artifactProbes=new ArtifactProbeStore(store.db,this.artifacts,this.nativeDocuments,(_event,payload)=>this.emitProbeUpdate(payload));
    this.rewriteTraces=new RewriteTraceStore(store.db,this.artifacts,this.nativeDocuments,(_event,payload)=>this.emitRewriteTrace(payload));
    this.knowledge=new KnowledgeChangeStore(store.db,this.artifacts.learningRoot,{validateSource:source=>{this.artifacts.resolveCitation(source.artifactId,source.sha256);}});
    this.pages=new PageStore(runtime.dataDir, undefined, runtime.config.projects);
    this.catalogueFacts=new CatalogueFacts(store.db);
    backfillLibrary(store.db,this.pages.list(),this.artifacts.list(),configuredCatalogueTags(runtime.config.projects,localCatalogueTags(runtime.dataDir)));
    this.catalogueNeeds=new CatalogueNeeds(store.db);
    this.catalogueOpens=new CatalogueOpens(store.db);
    this.artifactStatusStore=new ArtifactStatusStore(store.db);
    this.artifactStatus=new ArtifactStatusSource(this.artifactStatusStore,
      runtime.demo||process.env.MASTER_BOARD_NO_JOBS?null:githubStatusReader(ghGraph),()=>this.statusTargets(),()=>{
        const owners=new Map<string,string>();
        const github=runtime.config.github;
        if(github)for(const repo of [github.repository,...(github.repositories??[])]){
          const parts=repo.split('/');owners.set(parts.at(-1)!.toLowerCase(),parts[0]);
        }
        return owners;
      },async notice=>{
        if(runtime.demo||process.env.MASTER_BOARD_NO_JOBS)return false;
        const [kind,...parts]=notice.key.split(':'),id=parts.join(':');
        const target=await this.statusTarget(notice.key).catch(()=>null);
        if(!target||target.private||target.owner!==notice.by)return false;
        const url=`http://127.0.0.1:${runtime.port}/${kind==='page'?'artifacts':'bibliotheque'}/${encodeURIComponent(id)}`;
        const result=await this.sendQuestionAnswer(notice.by,
          `Code changed since your page was checked: ${url}\n${notice.code.repository}: ${notice.code.sha} → ${notice.code.head}\nCited files: ${notice.code.changed.join(', ')}. Review the page.`,notice.id,null);
        return result.state!=='blocked';
      });
    this.pageNotes=new PageNotes(store.db);
    this.commentChat=new CommentChat(store.db,this.pageNotes,{
      place:(root,entries)=>this.commentChatPlace(root,entries),
      send:(to,input)=>this.nativeChat.accept(to,input),
    });
    this.noteOutbox=new NoteOutbox(store.db,this.pageNotes,{
      retryAnswer:id=>{const request=this.attention.get(id);if(request.answer)this.questionAnswers.retry(id,request.answer.requestId);},
      resolve:async note=>{
        const target=await this.noteTarget(note.store,note.pageId,note.revision??undefined);
        if(target.space==='private'||target.project==='career'||isCareerText(target.title)||this.threadPrivate(note))return null;
        let route=await this.routeNote(target);
        // A batch resolves all destinations before dispatch. A missing native creator uses the existing owner route.
        if(route.to&&route.via!=='owner'&&route.owner&&!(await this.native.reference(route.to).catch(()=>null)))route=await this.routeNote({...target,creator:null});
        const session=route.to?(await this.native.reference(route.to).catch(()=>null))?.session:null;
        const recipientName=route.to?(route.via==='owner'&&route.owner?noteOwnerName(route.owner):session?.nativeName??session?.title??'The page’s agent'):null;
        if(isCareerText(recipientName))return null;
        return {target,route,recipientName};
      },
      send:(to,text,id,at)=>this.sendQuestionAnswer(to,text,id,at),
      status:(to,id)=>{
        const row=store.db.prepare('SELECT payload FROM native_chat_turns WHERE request_id=?').get(id) as {payload:string}|undefined;
        const turn=row?JSON.parse(row.payload):null;
        if(turn?.status==='completed')return {state:'delivered',code:null,at:turn.finishedAt};
        if(turn&&['failed','uncertain','cancelled','interrupted'].includes(turn.status))return {state:'uncertain',code:turn.error??'NOTE_SEND_UNCONFIRMED',at:turn.finishedAt};
        return turn||this.nativeChat.knows(to,id)?{state:'queued',code:this.nativeChat.waitingCode(to,id)}:null;
      },
    },()=>`http://127.0.0.1:${runtime.port}`);
    this.sourceLibrary=new SourceLibrary(()=>this.artifacts.learningRoot);
    this.practice=new SourcePractice(store.db);
    this.sources=new SourceService({library:this.sourceLibrary,notes:this.pageNotes,
      catalogue:async()=>(await this.catalogue.read(undefined,{warm:false})).entries,
      stamps:()=>new Map<string,string>([...this.pages.list().map(page=>[`page:${page.id}`,String(page.latest.version)] as const),...this.artifacts.list().map(a=>[`artifact:${a.id}`,a.revision] as const)]),
      text:(entry,stamp)=>{
        if(entry.store==='page')return this.pages.html(entry.id,Number(stamp)).toString('utf8');
        const read=this.artifacts.searchText(entry.id,stamp),summary=this.artifacts.summary(entry.id,stamp);
        return [...read.fields.map(field=>field.text),read.html??'',JSON.stringify(summary.links)].join('\n');
      }});
    this.pageRecords=new PageRecords(store.db);
    this.uiEvents=new UiEvents(store.db);
    this.roleInbox=new RoleInbox(store.db);
    this.library=new LibraryStore(this.knowledge,this.artifacts,this.pages);
    // #409: a card stores the topic each of its concept ids names when it is posted or revised.
    this.attention.conceptTopics=(document,previous)=>conceptTopicsOf(document,conceptTree(this.library.tree()),previous);
    // #409: every page version and document revision records what its teaches ids name, from this tree read.
    installPageGuard(this.pages,this.library);
    this.nativeDocuments.teachesTree=()=>teachesTree(this.library.tree());
    this.conceptViews=new ConceptViews(store.db,{
      page:(id,version)=>{try{return this.pages.get(id).versions.find(v=>v.version===version)??null;}catch{return null;}},
      document:(id,revision)=>this.nativeDocuments.documentAt(id,revision),
      currentRevision:documentId=>{try{return this.artifacts.revision(documentId).revision;}catch{return null;}},
      // A wiki entry is a topic's `savoir` home; a transitional home is not one.
      wikiHomes:()=>{const view=this.library.tree();return {revision:view.revision,homes:wikiHomesOf(view.tree)};},
    });
    this.library.beforeTreeChange=(old,revision)=>this.conceptViews.keepHomes({revision,homes:wikiHomesOf(old)});
    this.nativeDocuments.beforeRevision=(id,revision)=>this.conceptViews.keepRevision(id,revision);
    this.wiki=new WikiFolder({root:()=>configuredWikiRoot(runtime),store:this.artifacts,tool:this.nativeDocuments,
      project:()=>!runtime.config.projects||runtime.config.projects.some(project=>project.id==='learning')?'learning':'none',
      topics:(id,topics)=>{if(topics.length)this.catalogueFacts.merge(catalogueKey('artifact',id),{topics,source:'publish'});}});
    // The folder is read at start and then once a minute; an edited file becomes a new revision of the same document.
    try{this.wiki.sync();}catch{/* A wiki that cannot be read never stops the Board. */}
    if(!runtime.demo&&!runtime.tenant&&!process.env.MASTER_BOARD_NO_JOBS)setInterval(()=>{try{this.wiki.sync();}catch{/* Read again next minute. */}},60_000).unref();
    this.knowledgeIndex=new KnowledgeIndex({db:this.store.db,learningRoot:()=>configuredLearningRoot(runtime),wikiRoot:()=>configuredWikiRoot(runtime),memoryRoot:()=>configuredMemoryRoot(runtime),libraryTree:()=>this.library.tree()});
    this.knowledgeRecall=new KnowledgeRecall(this.knowledgeIndex);
    if(!runtime.demo&&!runtime.tenant&&!process.env.MASTER_BOARD_NO_JOBS)setTimeout(()=>{try{this.knowledgeIndex.sync();}catch{/* Never block startup. */}},1_500).unref();
    // #409 D: the read model, recomputed from these stores on every read.
    this.conceptStates=new ConceptStates({
      tree:()=>this.library.tree(),
      readState:topic=>this.conceptViews.readState(topic),
      region:(store,id,step)=>{
        if(store==='document'){try{return {title:this.artifacts.summary(id).title,heading:null};}catch{return {title:null,heading:null};}}
        const page=this.pages.list().find(item=>item.id===id);if(!page)return {title:null,heading:null};
        let heading:string|null=null;if(step)try{heading=regionHeading(this.pages.html(id,page.latest.version).toString('utf8'),step);}catch{/* Unreadable version: no heading. */}
        return {title:page.title,heading};
      },
      documents:()=>this.artifacts.list().map(item=>({id:item.id,read:this.artifacts.readMark(item.id),revisions:this.artifacts.revisionMarks(item.id)})),
      // Read only: GET /api/concepts/state never reconciles a delivery or a review (artifacts.readAttempts).
      attempts:id=>{try{return this.artifacts.readAttempts(id);}catch{return [];}},
      aidStages:(id,questionId)=>this.artifacts.aidStages(id,questionId),
      pages:()=>this.pages.readMarks(),
      records:key=>this.pageRecords.marks(key),
      coursePrerequisites:()=>this.artifacts.coursePrerequisites(),
      practiceAnswers:()=>this.attention.list().flatMap(request=>{
        const assesses=request.document?.practice?.assesses,at=answeredAt(request);
        return assesses&&at?[{id:request.id,topic:request.conceptTopics?.[assesses]?.topic??null,kind:request.document!.practice!.kind,at}]:[];
      }),
      // #467: each night-block answer on a concept, written with the answer (server/night-block.ts).
      nightAnswers:()=>this.nightBlocks?.attempts()??[],
      mockEvidence:()=>this.conceptEvidence?.latest()??new Map(),
      claims:()=>this.conceptClaims?.all()??new Map(),
    });
    this.fsrs=new FsrsStore({db:this.store.db,libraryTree:()=>this.library.tree()});
    this.errorBook=new ErrorBookStore(this.store.db);
    this.adaptiveQuestioning=new AdaptiveQuestioning({
      degrees:ids=>this.conceptStates.degrees(ids),
      fsrs:this.fsrs,
      errorBook:this.errorBook,
      activeGoals:()=>this.knowledgeIndex.activeGoals(),
      matchConcepts:q=>this.knowledgeIndex.matchConcepts(q),
    });
    this.knowledgeIngest=new KnowledgeIngest({index:this.knowledgeIndex,recall:this.knowledgeRecall,fsrs:this.fsrs,errorBook:this.errorBook,fetchFn:(...args)=>this.sourceFetch(...args)});
    this.knowledgeHealth=new KnowledgeHealth({index:this.knowledgeIndex,fsrs:this.fsrs,errorBook:this.errorBook});
    this.catalogue=new Catalogue({
      leads:async()=>{
        // The catalogued metadata, never a scan: a catalogue read must not wait for discovery. New pages carry their lead as a fact.
        const sessions=this.native.forView();
        const resolveLead=leadResolver(sessions,this.mainAgents?.snapshot().entries??[]);
        return new Map(sessions.flatMap(session=>{
          if(session.provider!=='claude'&&session.provider!=='codex')return [];
          const lead=resolveLead({provider:session.provider,sessionId:session.id});
          return lead?[[session.id,lead] as const]:[];
        }));
      },
      pages:()=>this.pages.list(),artifacts:()=>this.artifacts.list(),paths:()=>this.library.paths(),requests:()=>this.attention.list(),
      tickets:async()=>[...this.store.tasks(),...(this.runtime.demo?demoSnapshot().tickets:(await this.github.forView()).tickets)],
      names:async()=>new Map((await this.snapshot(false,true)).sessions.map(session=>{
        const role=session.provider==='claude'&&session.nativeId?this.personalAgents.roleOf(session.nativeId):null;
        return [session.id,role?PERSONAL_ROLE_LABEL[role]:session.preferences?.titleOverride?.trim()||session.nativeName?.trim()||session.nativeTitle?.trim()||session.title];
      })),
      pageHtml:(id,version)=>this.pages.html(id,version).toString('utf8'),documentText:(id,revision)=>this.artifacts.searchText(id,revision),
      origin:()=>`http://127.0.0.1:${runtime.port}`,
    },this.catalogueFacts,this.catalogueOpens,{
      version:()=>`${this.viewVersion()}|${this.pages.stamp()}`,
      priorities:()=>this.catalogueNeeds.priorities(),
      // #193: the local projects that link each page. A link is a Board fact, never part of the page.
      localProjects:()=>this.store.workProjects.pageProjects(),
      // The latest rating of each entry, no words; the version shown now decides `current`.
      ratings:()=>{
        const current=new Map<string,string>([...this.pages.list().map(page=>[`page:${page.id}`,String(page.latest.version)] as const),...this.artifacts.list().map(a=>[`artifact:${a.id}`,a.revision] as const)]);
        return this.pageRecords.summaries(key=>current.get(key)??null);
      },
    });
    this.wikilinks=new WikilinkIndex({
      db:store.db,
      port:runtime.port,
      documents:()=>{
        const wikiIds=new Set((this.wiki.snapshot().entries??[]).map(e=>e.id));
        const linked=this.store.workProjects.pageProjects();
        return this.artifacts.list().map(a=>{
          const key=catalogueKey('artifact',a.id);
          const fact=this.catalogueFacts.get(key);
          const localProjects=linked.get(key)??[];
          const priv=fact?.space==='private'||fact?.private===true||localProjects.some(lp=>lp.private===true)||a.project==='career';
          return {
            id:a.id,
            title:a.title,
            revision:a.revision,
            url:`/bibliotheque/${encodeURIComponent(a.id)}?read=1`,
            isWiki:wikiIds.has(a.id),
            project:a.project??a.courseId??null,
            tags:[...new Set([...(fact?.topics??[]),...(a.conceptIds??[])])],
            parentKey:fact?.parentKey??null,
            private:priv,
            readText:()=>{
              try{
                const text=this.artifacts.searchText(a.id,a.revision);
                return text.fields.map(f=>f.text).join('\n\n');
              }catch{return a.summary||'';}
            },
          };
        });
      },
      pages:()=>{
        const linked=this.store.workProjects.pageProjects(),declared=this.pages.declaredLocalOnlyCheck(),hidden=new Set<string>();
        for(const project of this.store.workProjects.snapshot().projects)if(project.private)
          for(const id of [this.store.workProjects.homePage(project.id),this.store.workProjects.auditPage(project.id)])if(id)hidden.add(id);
        return this.pages.list().map(p=>{
          const key=catalogueKey('page',p.id);
          const fact=this.catalogueFacts.get(key);
          const priv=hidden.has(p.id)||isLocalOnlyPage({project:p.project,localOnly:declared(p.id)},fact,linked.get(key));
          return {
            id:p.id,
            title:p.title,
            sha256:p.latest.sha256,
            url:`/artifacts/${encodeURIComponent(p.id)}`,
            project:p.project??null,
            tags:[...(p.topics??[]),...(fact?.topics??[])],
            parentKey:fact?.parentKey??null,
            private:priv,
            readHtml:()=>{try{return this.pages.blob(p.latest.sha256).toString('utf8');}catch{return '';}},
          };
        });
      },
      sources:()=>this.sourceLibrary.list().metas.map(meta=>({
        id:meta.id,
        title:meta.title,
        url:`/sources/${encodeURIComponent(meta.id)}`,
        author:meta.author??null,
        topics:[],
        private:false,
      })),
      projects:()=>{
        const snap=this.store.workProjects.snapshot();
        const links=this.store.workProjects.links();
        const linksByProject=new Map<string,Set<string>>();
        for(const link of links){
          if(link.kind==='page'){
            const set=linksByProject.get(link.projectId)??new Set<string>();
            set.add(`page:${link.ref}`);
            linksByProject.set(link.projectId,set);
          }
        }
        return snap.projects.map(project=>{
          const set=linksByProject.get(project.id)??new Set<string>();
          for(const slot of [this.store.workProjects.homePage(project.id),this.store.workProjects.auditPage(project.id)]){
            if(slot)set.add(`page:${slot}`);
          }
          const plan=this.store.plans.get(project.id);
          if(plan){
            for(const res of plan.resources)if(res.kind==='page')set.add(`page:${res.ref}`);
          }
          return {
            id:project.id,
            slug:project.slug,
            title:project.title,
            url:`/projects/${encodeURIComponent(project.private?project.id:project.slug)}`,
            parentId:project.parentId??null,
            private:project.private,
            linkedKeys:[...set],
          };
        });
      },
      notes:()=>this.notes.snapshot().notes.map(note=>{
        const firstLine=note.text.split('\n')[0]?.trim()||'';
        return {
          id:note.id,
          title:firstLine.slice(0,120)||'Untitled note',
          revision:note.revision,
          text:note.text,
          url:`/notes/${encodeURIComponent(note.id)}`,
          private:false,
        };
      }),
      tickets:async()=>{
        const local=this.store.tasks();
        const gh=this.runtime.demo?demoSnapshot().tickets:(await this.github.forView()).tickets;
        const hiddenProjects=new Set(this.store.workProjects.snapshot().projects.filter(p=>p.private).map(p=>p.id));
        return [...local,...gh].map(t=>({
          id:t.id,
          number:t.number,
          repository:t.repository,
          title:t.title,
          body:t.body??'',
          status:t.status,
          url:`/work/item/${encodeURIComponent(t.id)}`,
          private:Boolean(t.private)||(t.localProjectId?hiddenProjects.has(t.localProjectId):false),
        }));
      },
    });
    this.knowledgeDelivery=new KnowledgeWriteDelivery({db:store.db,recorded:id=>this.knowledge.recorded(id),write:(actor,raw)=>this.writeKnowledge(actor,raw)},runtime.home,caller=>this.knowledgeActor(caller));
    this.libraryDelivery=new KnowledgeWriteDelivery<LibraryCommand,LibraryResult>(this.library,runtime.home,caller=>this.knowledgeActor(caller),undefined,undefined,
      {namespace:'library',parse:raw=>LibraryCommandSchema.parse(raw),actor:result=>result.actor});
    this.companion=new CompanionService(runtime,this.companionStore,{snapshot:()=>this.snapshot(),session:id=>this.session(id),question:id=>this.attention.get(id),thread:id=>this.store.detail(id),
      newsEdition:(id,attempt)=>this.news.contextEdition(id,attempt),workEdition:id=>this.workBrief.contextEdition(id),activity:()=>this.workBriefActivity.peek(),
      usage:async()=>runtime.demo?demoUsage():this.usage.snapshot(30),messages:()=>this.channel.board().messages,learning:()=>this.personal.learning(),workflows:()=>this.personal.workflows(),
      artifact:(id,revision)=>this.artifacts.detail(id,revision),course:id=>this.artifacts.course(id)},
      (provider,id)=>this.assertCompanionUnowned(provider,id));
    this.coordination=new CoordinationService(runtime,store.db,this.channel,(provider,id)=>this.assertCompanionUnowned(provider,id),undefined,id=>{
      try{return ['preparing','running'].includes(this.companionStore.turn(id).status);}catch{return false;}
    });
    this.companion.setCoordination(this.coordination);
    this.artifactService=new ArtifactService(this.artifacts,this.companion,this.companionStore,{
      send:async(target,text,requestId,humanAt)=>{
        if(runtime.demo)return {state:'blocked',transport:null,code:'ARTIFACT_DEMO'};
        const taken=this.takenBy(`${target.provider}:${target.nativeId}`,requestId);if(taken)return taken;
        // Only an already-qualified bridge may address an existing running owner.
        const bridges=(await this.sessions()).filter(s=>s.source==='happier'&&s.provider===target.provider&&s.nativeId===target.nativeId&&s.capabilities.send);
        if(bridges.length>1)return {state:'blocked',transport:null,code:'NATIVE_OWNER_UNVERIFIED'};
        if(bridges.length===1){
          const bridge=bridges[0];
          if(await this.bridge.identity(bridge.id)!==target.nativeId)return {state:'blocked',transport:null,code:'NATIVE_IDENTITY_CHANGED'};
          const claim=store.claimSend(requestId,bridge.id,text);
          if(claim.conflict)return {state:'blocked',transport:null,code:'NATIVE_REQUEST_CONFLICT'};
          if(!claim.claimed)return {state:claim.result?.ok?'delivered':'uncertain',transport:'bridge',receiptId:claim.result?.receiptId??requestId,code:claim.result?.ok?null:'SEND_PENDING'};
          const result=await this.bridge.send(bridge.id,text,requestId);
          store.finishSend(requestId,result);
          return {state:result.ok?'delivered':'uncertain',transport:'bridge',receiptId:result.receiptId,code:result.ok?null:'ARTIFACT_DELIVERY_UNCONFIRMED'};
        }
        const id=`${target.provider}:${target.nativeId}`;
        try{
          await this.nativeChat.acceptAnswer(id,{requestId,text},humanAt);
          return {state:'queued',transport:'native-chat',receiptId:requestId};
        }catch(error){
          if(error instanceof Error&&'code' in error)return {state:'blocked',transport:null,code:String(error.code)};
          throw error;
        }
      },
    });
    const ownership=this.nativeOwnership=new NativeOwnership(()=>this.native.ownership());
    const learningRoot=configuredLearningRoot(runtime);
    // The Skills editor is a role only once its folder holds a session id. Without one, no row, no run: the Board is as before.
    const roles=PERSONAL_ROLES.filter(role=>role!=='editor'||existsSync(join(learningRoot,role,'.session-id'))).map(role=>{
      const directory=join(learningRoot,role);let nativeId:string|undefined;
      try{linkRoleSettings(directory);}catch{/* A convenience for sessions opened by hand; Board turns and chats pass the role file anyway. */}
      // #357: Board turns load skills only when the role file allows the Skill tool. Once per role.
      try{allowRoleSkills(store.db,role,directory);}catch(error){console.error('role skill migration failed',role,error instanceof Error?error.message:error);}
      try{const value=readFileSync(join(directory,'.session-id'),'utf8').trim();if(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value))nativeId=value;}catch{/* New roles get a native identity on first registration. */}
      const settings=runtime.config.personal?.agentSettings?.[role];
      return {role,directory,nativeId,resume:Boolean(nativeId&&existsSync(join(directory,'.started'))),model:settings?.model??'claude-opus-5-5' as const,effort:settings?.effort!==undefined?settings.effort:personalDefaultEffort(runtime.home,directory)};
    });
    this.workflowSettings=new WorkflowSettingsRegistry(store.db,workflowDefaults(store.db,runtime,roles),this.attention,(actor,id,text)=>{this.channel.settingsNotice(actor.id,id,text);});
    this.managedInput=new ManagedInput(runtime,store.db,{turnStarted:runId=>liveHost.started(runId)});
    // The switch for persistent roles. Removing a role from personal.liveRoles restores one process per turn.
    // Off (1/11): a warm process holds the thread between turns, and Desktop then forks it. One process per turn keeps one thread.
    const liveRoles=new Set<import('../shared/personal-agents').PersonalRole>();
    const liveHost=new LiveRoleHost({stateDir:join(runtime.dataDir,'live-roles'),
      onPeerTurn:(role,turn)=>this.personalAgents.recordPeerTurn(role,turn),boardUrl:`http://127.0.0.1:${runtime.port}`,
      // A process that exits (crash, budget stop, release) comes back idle once the role may run again.
      onExit:role=>{setTimeout(()=>{void this.personalAgents.warmLive(role);},5000).unref();}});
    const roleDriver=selectRoleDriver(liveRoles,liveHost,runPersonalAgent);
    this.personalAgents=new PersonalAgentRuntime(store.db,roles,async input => {
      // #460: his principles, only when the profile changed since this conversation last got them (never in a compaction).
      const wake=input.events[0]?.type==='compact'?null:this.principlesForWake(input.nativeId);
      try{return await roleDriver({...input,principles:wake?.text??null,onPrompt:(prompt:string)=>{
        if(input.events[0]?.type!=='human-message')return;
        this.personalAgents.recordHumanPrompt(input.role,input.events[0].id,input.nativeId,prompt);
        this.calendarMessages.recordPersonalPrompt(input.events[0],input.role,input.nativeId,prompt);
      }});}
      catch(error){if(wake)this.forgetProfileWake(input.nativeId,wake.revision);throw error;}
    },{enabled:!runtime.demo,oneThread:!runtime.demo,held:()=>Boolean(activeHold(store.db)),
      releaseDesktop:async(id,dropPrompt,closeUntil)=>{const state=await ownership.inspect('claude',id,new Set());if(state.owner==='none'||state.owner==='board')return true;if(state.owner!=='desktop')return false;
        const role=this.personalAgents.historicalRoleOf(id),directory=roles.find(r=>r.role===role)?.directory;
        return !await freeDesktopThread(runtime.home,id,state.pids,dropPrompt,{directory,transcript:directory?join(runtime.home,'.claude','projects',transcriptFolderName(directory),`${id}.jsonl`):null},closeUntil);},
      desktopBusy:id=>desktopTurnRunning(runtime.home,id),
      wakeFilter:process.env.MASTER_BOARD_NO_JOBS?undefined:(role,events,agent)=>classifyWithClaude(runtime.dataDir,role,events,agent),
      usageHold:()=>planUsage.hold(Date.now()),
      compaction:process.env.MASTER_BOARD_NO_JOBS?undefined:{thread:(directory,id)=>readThreadState(directory,id,Date.now()),waits:async id=>{
        // A card it asked waits for his answer. A job it started waits to report back.
        if(this.attention.list().some(request=>request.asker.sessionId===`claude:${id}`&&!request.closed&&!request.answer&&!request.chatAnswer&&!request.conversationAnswer))return true;
        const state=await ownership.inspect('claude',id,liveHost.pids(id));
        if(state.owner!=='none'&&state.owner!=='board'&&state.owner!=='desktop')return true;
        return hasBackgroundWork([...state.pids,...liveHost.pids(id)]);
      }},
      live:{enabled:role=>liveRoles.has(role),active:runId=>liveHost.active(runId),started:runId=>liveHost.started(runId),preempt:role=>liveHost.preempt(role),
        release:role=>liveHost.release(role),pids:id=>liveHost.pids(id),shutdown:()=>liveHost.shutdown(),warm:(spec,eligible)=>liveHost.warm(spec,eligible)},eventPolicy:readerEventPolicy(join(runtime.dataDir,'personal-reader')),settings:role=>this.workflowSettings.get(role),updateSettings:(role,raw)=>{
      const input=z.object({requestId:z.string().uuid(),expectedVersion:z.number().int().positive(),model:z.enum(CLAUDE_MODELS),effort:z.enum(MODEL_EFFORTS).nullable()}).strict().parse(raw),entry=this.workflowSettings.get(role);
      this.workflowSettings.update(role,{requestId:input.requestId,expectedVersion:input.expectedVersion,settings:{...entry.settings,model:input.model,effort:input.effort},reason:'Réglage du modèle depuis le panneau de l’agent.'},{kind:'human',id:'Owner'});
    },
      prepareInput:(run,maxTimeMs)=>this.managedInput.prepare(run,maxTimeMs),assertUnowned:async id=>{
      // The Board's own live role process is not another owner.
      const state=await ownership.inspect('claude',id,liveHost.pids(id));
      if(state.owner!=='none'&&state.owner!=='board'){const held=new PersonalAgentError(state.reason??'NATIVE_OWNED_ELSEWHERE');held.owner=state.owner;throw held;}
      const coordinated=this.coordination.byNative('claude',id);
      if(this.companionStore.nativeSessions().some(s=>s.provider==='claude'&&s.id===id)||coordinated&&coordinated.status!=='external')throw new PersonalAgentError('NATIVE_MANAGED_ELSEWHERE');
    }});
    this.mainAgents=new MainAgents(store.db,()=>this.personalAgents.all());
    this.todayVerdicts=new TodayVerdicts(store.db,event=>{this.personalAgents.enqueueInTransaction('coach',{type:'decision-answer',source:'today-plan',...event});},()=>this.personalAgents.notify('coach'));
    this.personalAgentInputs=new PersonalAgentInputs(store.db,this.personalAgents,()=>this.personal.learning());
    this.personalAgentAnswers=new PersonalAgentAnswers(store.db,this.personalAgents);
    this.questionAnswers=new QuestionAnswers(store.db,this.attention,{
      bundleAllowed:id=>this.noteOutbox.answerAllowed(id),
      updated:(id,delivery)=>this.noteOutbox.settleAnswer(id,delivery),
      home:runtime.home,
      managed:r=>r.asker.sessionId.startsWith('claude:')&&Boolean(this.personalAgents.historicalRoleOf(r.asker.sessionId.slice(7))),
      resolveTarget:(asker,target,questionId)=>this.cardOwners.currentSessionId(asker,target,questionId),
      send:(target,text,requestId,humanAt,beforeQueue)=>this.sendQuestionAnswer(target,text,requestId,humanAt,beforeQueue),
      discover:()=>this.native.rediscover(),
      waitingCode:(target,requestId)=>this.nativeChat?.waitingCode(target,requestId)??null,
      withdraw:(target,requestId)=>this.nativeChat?.withdraw(target,requestId),
      reached:async(target,input)=>this.unambiguous(target,input.questionId,input.whole,await findAnswerInChat(this.runtime.home,target,input)),
    });
    const readerDirectory=boardJobDirectory(runtime.dataDir,'personal-reader');
    this.personalReader=new PersonalReader(store.db,this.personalAgents,nativeReaderModel(readerDirectory),{allowExecution:!runtime.demo,settings:()=>this.workflowSettings.get('reader'),
      validateQuestion:ref=>{try{return this.artifacts.question(ref.artifactId,ref.revision,ref.questionId).q!==undefined;}catch{return false;}}});
    this.personalReaderJobs=new PersonalReaderJobs(store.db,this.personalReader,{enabled:runtime.config.personal?.reader?.enabled===true&&!runtime.demo,allowed:!runtime.demo,
      sourceRoot:runtime.config.personal?.reader?.sourceRoot??join(configuredMemoryRoot(runtime),'reader'),dataDirectory:readerDirectory,dataRoot:runtime.dataDir,
      since:runtime.config.personal?.reader?.since??new Date(Date.now()-24*60*60*1000).toISOString()},()=>this.workflowSettings.get('reader'));
    const night=runtime.config.personal?.nightBlock;
    this.conceptEvidence=new ConceptEvidenceStore(store.db);
    this.mockRounds=new MockRoundStore(store.db);
    this.conceptClaims=new ConceptClaimStore(store.db);
    this.nightBlocks=new NightBlockStore(store.db,Date.now,undefined,night?.firstUseDay??null);
    // #467: a block item's concept is a tree topic, and its origin a Board path that names something.
    this.nightBlocks.links={
      concepts:()=>{
        const view=this.library.tree(),topics=new Map((view.tree?.topics??[]).map(topic=>[topic.id,topic]));
        return {loaded:view.tree!==null,revision:view.revision,
          resolve:id=>{const topic=topics.get(id)??topics.get(view.aliases[id]??'')??[...topics.values()].find(item=>item.aliases.includes(id));return topic?{id:topic.id,kind:topic.kind,title:topic.title}:null;},
          topics:[...topics.values()].filter(topic=>topic.kind==='topic').map(topic=>({id:topic.id,title:topic.title,aliases:topic.aliases}))};
      },
      origin:ref=>this.nightOrigin(ref),
    };
    this.nightBlockRoutine=new NightBlockRoutine(this.nightBlocks,{time:()=>night?.time??'23:00',notify:()=>this.personalAgents.notify('tutor'),
      // The Tutor runs on Claude in its own session; this routine only queues its event. Never Sol: this is reading work.
      enabled:()=>!runtime.demo&&night?.enabled!==false&&this.personalAgents.enabled&&this.personalAgents.snapshot('tutor').enabled,
      inputs:async day=>this.nightBlockInputs(day)});
    const review=runtime.config.personal?.feedbackReview;
    this.outputVotes=new OutputVotesStore(store.db);
    this.feedbackReviews=new FeedbackReviewStore(store.db);
    this.feedbackReviewRoutine=new FeedbackReviewRoutine(this.feedbackReviews,{time:()=>review?.time??'23:30',notify:()=>this.personalAgents.notify('editor'),
      // The editor runs on Claude in its own session; this routine only queues its event and calls no model.
      // Off until the Skills editor role exists; a role whose session is off gives « Pas relu hier soir » (editorReady).
      enabled:()=>!runtime.demo&&review?.enabled!==false&&this.personalAgents.enabled&&this.personalAgents.hasRole('editor'),
      editorReady:()=>this.personalAgents.hasRole('editor')&&this.personalAgents.snapshot('editor').enabled,
      items:include=>this.feedbackReviewItems(include)});
    this.routineStageSettings=new RoutineStageSettings(store.db);
    const coldReaderEnabled=!runtime.demo&&!underNodeTest()&&process.env.MASTER_BOARD_COLD_READER!=='off'&&process.env.MASTER_BOARD_COLD_READER!=='0';
    this.coldReader=new ColdReader(store.db,{dataDir:runtime.dataDir,enabled:coldReaderEnabled});
    this.workflows=new WorkflowDetails(runtime,store.db,this.workflowSettings,this.personalAgents,this.news,this.workBrief,this.routineStageSettings);
    this.personal.setWorkflowReader(()=>this.workflows.list());
    this.workflows.setFeedbackReview({enabled:()=>this.feedbackReviewRoutine.enabled(),time:()=>this.feedbackReviewRoutine.time(),runs:()=>this.feedbackReviews.routineRuns()});
    this.workflowSleep=runtime.demo||process.env.MASTER_BOARD_NO_JOBS?null:createSleepReader({db:store.db});
    this.workflowGraph=new WorkflowGraphService({home:runtime.home,registryOptional:!legacyDisplayDefaults(runtime.config)&&!runtime.config.personal?.workflowRegistry,
      sleepPeriods:this.workflowSleep??undefined,
      registryDir:runtime.config.personal?.workflowRegistry??join(configuredLearningRoot(runtime),'workflows'),
      routines:async()=>(await this.workflows.list()).routines,settings:id=>{try{return this.workflowSettings.get(id).settings;}catch{return null;}},
      agents:()=>this.personalAgents.all(),
      outputs:async()=>{
        const today=workDate(),news=this.news.edition(today),weekly=this.news.latestWeekly(),work=this.workBrief.get(today);
        return {today,newsEdition:news?{date:news.date,status:newsJobOutcome(news)}:null,newsWeekly:weekly?{createdAt:weekly.createdAt}:null,
          workRecall:work?{date:work.date,status:workBriefJobOutcome(work),topics:work.topics.length,error:work.error??null,warnings:work.coverage.warnings}:null};
      }});
    this.mail = new MailService({ dataDir: runtime.dataDir, ping: (key, note) => this.personalAgents.enqueue('coach', { type: 'mail-waiting', source: 'mail', key, payload: { note } }) });
    this.calendar = new CalendarService(runtime, store.db, { learning: () => this.personal.learning(),
      routines: async () => { const night = this.nightBlockRoutine.schedule(); return [...await this.workflows.calendarSchedules(), ...(night ? [night] : [])]; },
      routineRuns: () => this.routineRuns(), setTodayAction: (id, input) => this.personal.setTodayAction(id, input), github: () => this.github.get() });
    this.today = new TodayService(store.db, {
      requests: () => this.attention.list(), calendar: range => this.calendar.snapshot(range, { refresh: false }),
      catalogue: () => this.catalogue.read(undefined, { warm: false }), moves: () => this.workReconciler.moves(),
      comments: (since, through) => this.pageNotes.answeredComments(since, through),
      news: (since, through) => this.news.resultsSince(since, through),
      recall: (since, through) => this.workBrief.resultsSince(since, through),
      workBoard: () => this.workBoardSnapshot(),
      agentWork: since => ({ events: this.work.eventsSince(since), inactivity: this.workReconciler?.observations() ?? [] }),
      privateProjectRows: () => this.privateProjectRowIds(),
    });
    const calendarMessages = this.calendarMessages = new CalendarMessages(this.calendar.store, this.companionStore, id => this.native.reference(id));
    this.calendar.setMessages(calendarMessages);
    this.calendar.setBlockWake(event => this.personalAgents.enqueue('coach', event));
    this.companion.setCalendarPromptRecorder((turn, prompt) => calendarMessages.recordPrompt(turn, prompt));
    this.personalReader.setCalendar({ has: source => Boolean(this.calendar.extractions.find(source)), propose: async (message, events) => {
      if (message.author !== 'owner' || message.role !== 'user') throw new CalendarError('CALENDAR_HUMAN_SOURCE_REQUIRED', 403);
      // Only the private, pinned export loader registers these v2 messages. The model supplies no authorship or text.
      this.calendar.extractions.extract({ ...message, conversationId: `${message.provider}:${message.sessionId}`, author: 'user', contentHash: calendarHash(message.text) }, message.text, events, 'reader');
    } });
    this.continuations=new NativeContinuations(store.db,runtime,this.companion.contexts,{session:id=>this.session(id),action:(session,action,requestId)=>this.nativeActions.act(session,action,requestId),
      created:async(provider,id,title)=>{
        this.actionRetention.set(`${provider}:${id}`,Date.now()+60_000);this.syncNativeRetention();
        const detail=await this.native.detail(`${provider}:${id}`);
        if(detail)this.attention.updatePreferences(detail.session,{titleOverride:title.slice(0,180)});
        return detail?.session??null;
      }});
    this.nativeApps=new NativeApps(runtime.home,runtime.demo);
    this.cardOwners=new CardOwners(()=>this.nativeApps.claudeForOwnership(),id=>Boolean(this.personalAgents.historicalRoleOf(id)),{
      cards:()=>this.attention.list(),indexed:()=>this.native.conversationReferences(),
      transcript:async id=>{
        const known=await this.native.reference(id);if(known)return known;
        const main=await mainTranscript(runtime.home,id);
        return main&&!main.child?{path:main.path,session:{id,provider:main.provider} as AgentSession}:null;
      },
    },{sessions:()=>this.personalAgents.roleSessions(),holderOf:id=>this.personalAgents.holderOf(id),historicalRoleOf:id=>this.personalAgents.historicalRoleOf(id),directories:roles});
    this.desktopRoleBindings=new DesktopRoleBindings(this.personalAgents,()=>this.nativeApps.claude());
    this.nativeChat=new NativeChat(store.db,runtime,this.nativeApps,{
      roomTools:id=>this.roomTools.config(id),
      // #279: what he sends on the page of a chat open in Claude Desktop goes to that open chat, not to a second process.
      ...(runtime.demo?{}:{desktopInbox:{
        held:async id=>{if(await this.isBoardJob(id).catch(()=>true))return false;const holder=await this.desktopInbox.holder(id);return Boolean(holder&&holder.surface==='claude-desktop'&&usableSocketPath(holder.socket));},
        post:(id,text)=>this.desktopInbox.post(id,text),
      }}),
      reference:async id=>{
        const known=this.native.known(id);
        if(known){void this.syncAgentDirectory().catch(()=>undefined);return known;}
        await this.syncAgentDirectory();return this.native.reference(id);
      },settings:(provider,id)=>this.native.launchSettings(provider,id),
      owner:(provider,id,pids)=>ownership.inspect(provider,id,pids),
      ownedPids:(provider,id)=>provider==='claude'?this.personalAgents.ownedNativePids(id):new Set(),
      yieldRole:async(provider,id)=>provider==='claude'?this.personalAgents.yieldToHuman(id):undefined,
      turnEnded:(provider,id)=>{if(provider==='claude')this.personalAgents.threadFreed(id);},
      arbitrateQueued:(id,requestId)=>this.questionAnswers?.arbitrateQueuedCopy(id,requestId)??Promise.resolve('send' as const),
      roleSettings:(provider,id)=>{const role=provider==='claude'?this.personalAgents.roleOf(id):null,directory=roles.find(r=>r.role===role)?.directory;return directory?join(directory,'settings.json'):null;},
      openTerminal:(session,requestId)=>this.nativeActions.act(session,'open',requestId),
      prepareOpen:async(provider,nativeId,requestId)=>{
        const role=provider==='claude'?this.personalAgents.roleOf(nativeId):null;
        if(role)await this.personalAgents.prepareOpen(role,nativeId,requestId);
        this.coordination.releaseNative(provider,nativeId);
      },
      retained:()=>this.syncNativeRetention(),
      blocked:(provider,id)=>this.mainAgents.unverified(`${provider}:${id}`)||this.mainAgents.retired(`${provider}:${id}`)||provider==='claude'&&this.personalAgents.isRetiredConversation(id)||this.companionStore.nativeSessions().some(s=>s.provider===provider&&s.id===id)||Boolean(this.coordination.byNative(provider,id)&&this.coordination.byNative(provider,id)?.status!=='external'),
      openBlockReason:(provider,id)=>{
        if(this.mainAgents.unverified(`${provider}:${id}`))return 'MAIN_AGENT_DESKTOP_UNAVAILABLE';
        if(this.mainAgents.retired(`${provider}:${id}`))return 'NATIVE_HISTORY_RETIRED';
        if(provider==='claude'&&this.personalAgents.isRetiredConversation(id))return 'NATIVE_HISTORY_RETIRED';
        if(this.artifacts.privateReviewNativeIds().has(`${provider}:${id}`))return 'NATIVE_MANAGED_ELSEWHERE';
        const worker=this.coordination.byNative(provider,id);
        if(worker?.activeRunId)return 'COORDINATION_WORKER_BUSY';
        return this.nativeChat.execution.companionConflict(provider,id);
      },
    });
    // #279: a member that a live Claude process holds (an open Claude Desktop chat) gets each group message in its
    // inbox; a conversation no process holds gets a Board turn, as before.
    this.desktopInbox=new DesktopInbox(readClaudeInboxes(runtime.home));
    const legacyRoomTransport=runtime.demo?nativeRoomTransport(this.nativeChat,true):inboxRoomTransport(nativeRoomTransport(this.nativeChat),this.desktopInbox,store.db,Date.now,id=>this.isBoardJob(id));
    this.t3RoomTransport=new T3RoomTransport({getHub:()=>this.t3HubGetter?.()??null,onUpdate:()=>{void this.rooms.drain().catch(()=>undefined);},demo:runtime.demo});
    const roomTransport=compositeRoomTransport(legacyRoomTransport,this.t3RoomTransport);
    this.rooms=new AgentRooms(store.db,roomTransport,Date.now,{changed:()=>this.syncNativeRetention(),
      // A hand-raise in a group (#220) is an Inbox card from the same store as board_ask_human, asked as the member.
      cards:{
        ask:input=>this.attention.ask({sessionId:input.sessionId,parent:input.sessionId.split(':')[1]??input.sessionId,toolUseId:`room-needs-you:${input.requestId}`,attribution:'connection'},
          {requestId:input.requestId,question:input.question,context:`${input.name} asks in the group “${input.title}”. The group waits for your answer. You can also answer in the group: ${input.link}`}).id,
        open:id=>{const r=this.attention.get(id);return !r.closed&&!r.answer&&!r.chatAnswer&&!r.disposition?.deletedAt;},
        close:id=>{const r=this.attention.get(id);if(!r.closed)this.attention.close(r.id,r.revision,r.contentHash,'source-resolved');},
      },
      // Demo mode keeps the safe defaults: no real fork, conclusions stay pending.
      ...(runtime.demo?{}:{
        forks:createRoomForks({
          parent:async id=>{const ref=await this.native.reference(id);const s=ref?.session;
            return s&&s.nativeId&&(s.provider==='claude'||s.provider==='codex')&&s.spawnedBy?.address!=='task-only'?{provider:s.provider,nativeId:s.nativeId,directory:s.directory??null}:null;},
          resolve:async id=>Boolean(await this.native.reference(id)),
        }),
        conclusions:(()=>{
          const legacyConclusions=createRoomConclusions({accept:(id,input)=>this.nativeChat.acceptRoom(id,input),knows:(id,requestId)=>this.nativeChat.knows(id,requestId),base:`http://127.0.0.1:${runtime.port}`});
          return {
            send:async input=>{
              if(!isT3RoomSessionId(input.mainSessionId))return legacyConclusions.send(input);
              const hub=this.t3HubGetter?.();
              if(!hub)return 'not-delivered';
              const body=[`[Group "${input.title}" closed]`,input.conclusion,...(input.decisions.length?['Decisions:',...input.decisions.map(d=>`- ${d}`)]:[]),`Link: http://127.0.0.1:${runtime.port}${input.link}`].join('\n');
              try{await hub.sendMessage(t3ThreadIdFromRoomSession(input.mainSessionId),{text:body,dispatchMode:'queue_after_active'});return 'sent';}
              catch{return 'not-delivered';}
            },
          };
        })(),
      })});
    this.roomTools=new RoomToolConnections(runtime,this.channel,this.rooms);
    // Before any native queue resumes (index.ts): an answer whose send died mid-way may not start while its chat is read.
    this.questionAnswers.parkResumed();
    this.requestActions=new RequestActions(this.attention,()=>this.calendar.eventKit.connection(),runtime.demo);
    if (runtime.demo) { seedDemoChannel(store); seedDemoNews(this.news); seedAttentionDemo(this.attention); seedDemoWorkBrief(this.workBrief); }
    this.personalAgentAnswers.recover(this.attention.list());
    this.workReconciler=new WorkReconciler(this.work,this.attention,{observe:()=>this.workActivitySnapshot(),prs:(ticket,expected)=>this.github.ticketPrFacts(ticket,expected),
      move:(id,input,guard)=>this.moveTicket(id,input,guard),project:runtime.config.github?.project?{owner:runtime.config.github.owner,number:runtime.config.github.project}:null,changed:()=>this.ticketSync.trigger(),
      // Coach and Tutor runs are Board-driven routines, not ticket work.
      outside:{store:this.outsideTicket,exempt:id=>id.startsWith('claude:')&&this.personalAgents.roleOf(id.slice(7))!==null}});
    const boardRoot=dirname(dirname(fileURLToPath(import.meta.url)));
    this.workflowRepair=new WorkflowRepair(store.db,this.attention,{graph:()=>this.workflowGraph.get(true),clientErrors:()=>this.clientErrors.list(),clientBuildId:()=>this.clientErrors.buildId,
      retry:source=>this.retryWorkflowJob(source),diagnose:(i,w,steps)=>diagnoseWithClaude(i,w,steps,{boardRoot,dataDir:runtime.dataDir}),
      ...(!runtime.demo&&process.env.MASTER_BOARD_NO_JOBS!=='1'?{worker:{allowedFiles:repairFiles,
        run:(i:import('../shared/workflow-repair').RepairIncident,w:import('../shared/workflow-repair').RepairWorker,started:(r:NonNullable<import('../shared/workflow-repair').RepairWorker['startReceipt']>)=>void)=>runRepairWorker(i,w,{boardRoot,dataDir:runtime.dataDir},started),
        reconcile:(w:import('../shared/workflow-repair').RepairWorker)=>reconcileRepairWorker(w,{boardRoot,dataDir:runtime.dataDir})}}:{}),
      handOff:async(text,requestId)=>{
        const managerId=this.boardManagerSession();
        if(!managerId)return {state:'blocked',code:'NO_BOARD_MANAGER'};
        const busy=managerBusy((await readClaudePresence(this.runtime.home))?.get(managerId)?.status);
        if(busy)return {state:'blocked',code:busy};
        // A worker's hand-off, not his act: it waits for the thread and closes nothing.
        const r=await this.sendQuestionAnswer(managerId,text,requestId,null);return {state:r.state,code:r.code,sessionId:managerId};
      },delivery:async h=>handoffDeliveryIn(this.store.db,this.nativeChat,this.boardManagerSession(),h),changed:()=>undefined});
    this.workflowSupervisor=new WorkflowSupervisor(store.db,{
      autoRepairDisabled:Boolean(runtime.tenant||runtime.demo),
      repairAgentDispatcher:runtime.tenant||runtime.demo?undefined:createT3RepairDispatcher(()=>this.t3HubGetter?.()??null),
      logReader:runtime.tenant||runtime.demo?undefined:(workflowId,maxLines)=>readLocalWorkflowLogTail(runtime.dataDir,workflowId,maxLines),
      retryLauncher:async workflowId=>{
        if(workflowId==='work-recall'||workflowId==='morning-work-recall'){
          const r=this.workBriefJobs.launch({requestId:randomUUID(),trigger:'manual'});
          return {ok:r.accepted,outcome:r.accepted?'Started work-recall run.':`Refused: ${r.reason}`,error:r.accepted?undefined:r.reason};
        }
        if(workflowId==='morning-brief'||workflowId==='morning-intelligence-daily-edition'){
          const r=this.newsJobs.launch('manual');
          return {ok:r.accepted,outcome:r.accepted?'Started morning-brief run.':`Refused: ${r.reason}`,error:r.accepted?undefined:r.reason};
        }
        if(workflowId==='evening-course'||workflowId==='master-board-cours-du-soir'){
          if(runtime.demo||process.env.MASTER_BOARD_NO_JOBS)return {ok:false,outcome:'Jobs are disabled in this mode.',error:'JOBS_DISABLED'};
          this.workflowSupervisor.leases.reapStale({workflowId:'evening-course'});
          const child=spawn(process.execPath,['--import','tsx',join(boardRoot,'scripts/course-evening.ts'),'--retry'],{cwd:boardRoot,env:{...process.env,MASTER_BOARD_DATA_DIR:runtime.dataDir},stdio:'ignore',detached:true});
          child.unref();
          return {ok:true,outcome:'Started evening-course consolidation retry.'};
        }
        const graph=await this.workflowGraph.get(false).catch(()=>null);
        const wf=graph?.workflows.find(w=>w.id===workflowId||w.routineId===workflowId);
        const step=wf?graph?.steps.find(s=>wf.stepIds.includes(s.id)&&s.source):null;
        if(step?.source){
          const receipt=await this.retryWorkflowJob(step.source);
          if(receipt==='started')return {ok:true,outcome:`Started ${workflowId} via ${step.source.kind}:${step.source.nativeId}.`};
          if(receipt)return {ok:false,outcome:receipt,error:receipt};
        }
        return {ok:false,outcome:`No automated retry launcher is registered for "${workflowId}".`,error:'NO_SAFE_RETRY'};
      },
      providerProbe:async()=>{
        const providers:WorkflowProviderHealth[]=[];
        const hub=this.t3HubGetter?.();
        if(hub){
          try{
            const ov=await hub.overview();
            const connected=ov.engine.state==='connected';
            providers.push({
              provider:'t3-headless',
              model:ov.providers.find(p=>p.enabled)?.provider??null,
              state:connected&&ov.canOperate?'healthy':'degraded',
              reason:connected?null:(ov.engine.state==='not-connected'?ov.engine.message:'T3 engine degraded'),
              cooldownUntil:null,lastFailureAt:null,lastSuccessAt:connected?new Date().toISOString():null,
            });
          }catch{
            providers.push({provider:'t3-headless',model:null,state:'unhealthy',reason:'T3 headless unreachable',cooldownUntil:null,lastFailureAt:new Date().toISOString(),lastSuccessAt:null});
          }
        }
        return providers;
      },
    });
    this.clientErrors=new ClientErrors(store.db,errors=>this.workflowRepair.reportClientErrors(errors),undefined,{buildId:clientBuildId()});
    // #275, #435: a local plan seed in the data dir, once, on the Board that has its project. Nothing in git.
    try{seedPlans(store.plans,{find:ref=>store.workProjects.find(ref),rename:(id,title,revision)=>{store.workProjects.edit(id,{title},revision);},
      link:(id,input,addedBy)=>{store.workProjects.addLink(id,input,addedBy);}},existsSync(configuredLearningRoot(runtime))?configuredLearningRoot(runtime):null,planSeedPath(runtime.dataDir));}
    catch(error){console.error('plan seed failed',error instanceof Error?error.message:error);}
  }
  /** The session of the main agent labelled "Board manager", when there is one. */
  private boardManagerSession():string|null{
    return this.mainAgents.snapshot().entries.find(e=>/^board ?manager$/i.test(e.label.trim()))?.sessionId??null;
  }
  /** Local classification keeps this reader independent of Tickets coverage. */
  async statusTargets():Promise<StatusTarget[]>{
    const pages=this.pages.list(),artifacts=this.artifacts.list();
    const entries=buildEntries({pages,artifacts,paths:[],requests:[],tickets:[],facts:this.catalogueFacts.list()});
    return entries.filter(entry=>entry.store!=='course').map(entry=>{
      const page=entry.store==='page'?pages.find(page=>page.id===entry.id):null;
      const artifact=entry.store==='artifact'?artifacts.find(artifact=>artifact.id===entry.id):null;
      const linked=artifact?.links.filter(link=>link.kind==='ticket'||link.kind==='pull-request')??[];
      return {key:entry.key,private:entry.space==='private',declaration:page?.status??artifact?.status??null,
        by:page?.status ? page.statusBy??null : entry.creator?.sessionId??null,
        owner:entry.creator?.sessionId??null,declaredAt:page?.statusAt??page?.updatedAt??artifact?.registeredAt,
        refs:[...(page?.ticket?[page.ticket.ref]:[]),...linked.map(link=>link.url??link.id),...(entry.ticket?[entry.ticket.url??entry.ticket.ref]:[])],
        urls:linked.flatMap(link=>link.url?[link.url]:[])};
    });
  }
  async statusTarget(key:string):Promise<StatusTarget>{
    const target=(await this.statusTargets()).find(target=>target.key===key);
    if(!target)throw new ServiceError('ARTIFACT_STATUS_NOT_FOUND','This page is not available.',404);
    return target;
  }
  /** One safe re-run through the job's own launcher. Null: this job has no re-run that cannot lose data. */
  private async retryWorkflowJob(source:{kind:string;nativeId:string}):Promise<string|null>{
    if(!workflowRetryAllowed(source))return null;
    const transient=['running','cooldown','locked'];
    if(source.kind==='board'&&source.nativeId==='work-recall'){
      const r=this.workBriefJobs.launch({requestId:randomUUID(),trigger:'manual'});
      return r.accepted?'started':transient.includes(r.reason)?`refused: ${r.reason}`:null;
    }
    if(source.kind==='board'&&source.nativeId==='morning-brief'){
      // A partial edition is refused by the launcher: re-running it would erase the articles already saved.
      const r=this.newsJobs.launch('manual');
      return r.accepted?'started':transient.includes(r.reason)?`refused: ${r.reason}`:null;
    }
    return null;
  }
  calendarTurn(actorId: string) {
    const actor = this.coordination.actor(actorId);
    if (actor.role !== 'assistant') throw new CalendarError('CALENDAR_COORDINATOR_REQUIRED', 403);
    const turn = this.companionStore.turn(actor.turn_id), conversation = this.companionStore.get(actor.scope_id);
    return { conversationId: actor.scope_id, turnId: turn.id, messageId: turn.id,
      human: !turn.origin && Boolean(actor.allow_launch), active: conversation.activeTurnId === turn.id && !turn.error && ['preparing', 'running'].includes(turn.status) };
  }
  async snapshot(refresh = false, readOnlyView=false): Promise<WorkspaceSnapshot> {
    await (readOnlyView?this.desktopRoleBindings.freshen():this.desktopRoleBindings.sync());
    this.syncNativeRetention(readOnlyView?await this.artifacts.listForView():undefined);
    let base: WorkspaceSnapshot;
    if (this.runtime.demo) {
      base = demoSnapshot();
      base.tickets = base.tickets.map(t => ({ ...t, projects: t.projects?.map(p => ({ ...p, status: (this.store.db.prepare('SELECT status FROM demo_status WHERE id=?').get(`${t.id}:${p.projectId}`) as any)?.status ?? p.status })) }));
    }
    else {
      const [github, bridgeSessions, nativeSessions] = await Promise.all(readOnlyView
        ?[this.github.forView(refresh),this.bridge.forView(refresh),this.native.forView(refresh)]
        :[this.github.get(refresh), this.bridge.list(refresh), this.native.list(refresh)]);
      const now = new Date().toISOString();
      base = {
        project: github.project, tickets: github.tickets, sessions: [...bridgeSessions, ...nativeSessions], threads: [], statuses: github.statuses,
        projects: markMirrorProject(github.projects, this.runtime.config.github), repositoryCoverage: github.repositoryCoverage, repositories: github.repositories, githubSync: github.sync, presenceSources: this.native.sources,
        connectors: [
          { id: 'github', name: 'GitHub Projects', state: github.stale || github.repositoryCoverage?.projectsComplete === false || github.repositories?.some(r=>r.stale||!r.projectsComplete) ? 'error' : this.runtime.config.github ? 'connected' : 'unavailable', detail: github.warning ?? github.repositories?.find(r=>r.warning)?.warning ?? `${github.tickets.length} tickets avec leurs statuts source.`, checkedAt: github.sync?.checkedAt ?? github.fetchedAt },
          this.bridge.status,
          { id: 'local-sessions', name: 'Sessions natives', state: this.native.sources.every(s => s.available) ? 'connected' : 'error', detail: `${nativeSessions.filter(s => s.presence?.status === 'open').length} présences natives. Historiques bornés aux dossiers configurés ; autres conversations lues individuellement au clic.`, checkedAt: now },
        ],
        fetchedAt: github.fetchedAt, stale: github.stale, warnings: [...(github.warning?[github.warning]:[]),...github.repositories?.slice(1).filter(r=>r.warning).map(r=>`${r.repository}: ${r.warning}`)??[]], demo: false,
      };
    }
    const threads = this.store.threads();
    // Views show the Board column of each GitHub issue; automations read GitHub as it is.
    const read = readOnlyView && !this.runtime.demo ? this.boardStatus.decorate(base.tickets) : base.tickets;
    const tickets = [...this.store.tasks(), ...read].map(ticket => ({ ...ticket, threadIds: threads.filter(t => t.ticketIds.some(id => id === ticket.id || ticket.aliases?.includes(id))).map(t => t.id) }));
    this.work.observeTickets(tickets);
    const { sessions, displayed } = await this.decorateSessions(base.sessions,readOnlyView);
    if (!this.runtime.demo) this.usage.recordPresence(sessions, base.presenceSources);
    const attention = await this.requests(readOnlyView);
    return { ...base, tickets, sessions:displayed, inputRequests:attention.requests,inputSources:attention.sources, threads, statuses: [...new Set(['Backlog', 'En cours', 'Terminé', ...tickets.filter(t=>t.source==='local').map(t=>t.status)])],...(readOnlyView&&!this.runtime.demo?{discoveryPending:this.native.discoveryPending}:{}) };
  }
  /** The native chat path must not wait for a repository sync or unrelated Inbox scans. */
  async sessions(): Promise<AgentSession[]> {
    this.syncNativeRetention();
    if (this.runtime.demo) return (await this.decorateSessions(demoSnapshot().sessions)).displayed;
    const [bridge, native] = await Promise.all([this.bridge.list(), this.native.list()]);
    return (await this.decorateSessions([...bridge, ...native])).displayed;
  }
  private async decorateSessions(source: AgentSession[],readOnlyView=false): Promise<{ sessions: AgentSession[]; displayed: AgentSession[] }> {
    // Runs of the chat bench's temporary Board are test data, never Owner's conversations.
    source=source.filter(session=>!/\/T\/chat-bench-/.test(session.directory??''));
    const privateReviews=this.artifacts.privateReviewNativeIds();
    const threads = this.store.threads();
    const connected = this.channel.decorate(await decorateWorkers(this.store.db,source,this.runtime.dataDir));
    // Build the synthetic family after registration has resolved each parent's native ID.
    const sessions = this.attention.decorate(this.runtime.demo ? demoRoster(connected) : connected).map(session => ({ ...session, threadIds: threads.filter(t => t.sessionIds.includes(session.id) || session.identity?.aliases.some(a => t.sessionIds.includes(a))).map(t => t.id) }));
    const managed=new Set(this.companionStore.nativeSessions().map(s=>`${s.provider}:${s.id}`));
    const parents=this.coordination.visibleParentIds();
    const displayed=this.coordination.decorate(this.continuations.decorate(await this.nativeActions.decorate(sessions,readOnlyView)),this.companionStore.list()).filter(s=>
      parents.has(`${s.provider}:${s.nativeId}`)||!managed.has(`${s.provider}:${s.nativeId}`)&&!(s.directory===this.companion.directory&&!s.nativeActions?.forkedFrom&&!s.nativeActions?.continuedFrom));
    return { sessions, displayed:displayed.filter(s=>!privateReviews.has(`${s.provider}:${s.nativeId}`)) };
  }
  private syncNativeRetention(artifacts?:ReturnType<ArtifactStore['list']>){
    for(const [id,until] of this.actionRetention)if(until<Date.now())this.actionRetention.delete(id);
    this.native.pinQuestions([...this.attention?.retainedIds()??[],...this.attention?.list().filter(r=>!r.closed&&!r.answer).map(r=>r.asker.sessionId)??[],
      ...this.work?.list().filter(a=>a.lifecycle==='active').map(a=>a.sessionId)??[],
      ...this.companionStore?.nativeSessions().map(s=>`${s.provider}:${s.id}`)??[],
      ...this.continuations?.retainedIds()??[],...this.coordination?.nativeIds()??[],...this.nativeActions?.retainedIds()??[],...this.actionRetention.keys(),...this.runtime.config.trackedSessions??[],
      ...this.store.threads().flatMap(thread=>thread.sessionIds),
      ...this.rooms?.memberIds()??[],
      ...(artifacts??this.artifacts?.list())?.flatMap(a=>a.creator?[`${a.creator.provider}:${a.creator.nativeId}`]:[])??[],...this.nativeChat?.retainedIds()??[],...this.mainAgents?.retainedIds()??[],...this.personalAgents?.nativeIds().map(id=>`claude:${id}`)??[]]);
  }
  /** For a page: the first answer waits for the first check. After that it waits briefly, and a slow check runs behind it. A chat that Desktop continued shows at once. */
  freshenAgentDirectory():Promise<void>{
    if(!this.directoryCheckedAt)return this.syncAgentDirectory();
    return brieflyWait(this.syncAgentDirectory());
  }
  get agentDirectoryChecking(){return this.directorySync!==null;}
  /** The Inbox of a page: never waits for a new read of the conversations once one has finished. */
  requestsForPage(){return this.requests(this.nativeInputs.ready);}
  async syncAgentDirectory(force=false):Promise<void>{
    if(this.directorySync)return this.directorySync;
    if(!force&&Date.now()-this.directoryCheckedAt<15_000)return;
    this.directorySync=(async()=>{
      await this.desktopRoleBindings.sync(force);
      if(this.mainAgents.hasDesktopBindings()){
        const rows=await this.nativeApps.claude().catch(()=>null);this.mainAgents.followDesktop(rows);
      }
    })().finally(()=>{this.directoryCheckedAt=Date.now();this.directorySync=null;});return this.directorySync;
  }
  async addMainAgent(raw:unknown) {
    const input=MainAgentAddSchema.parse(raw);
    await this.syncAgentDirectory();
    const denied=this.artifacts.privateReviewNativeIds();
    if(denied.has(input.sessionId)||input.sessionId.startsWith('claude:')&&this.personalAgents.isPurgedSession(input.sessionId.slice(7)))throw new MainAgentError('MAIN_AGENT_SESSION_UNAVAILABLE',404);
    const session=this.runtime.demo?demoSnapshot().sessions.find(s=>s.id===input.sessionId):(await this.native.reference(input.sessionId))?.session;
    if(!session)throw new MainAgentError('MAIN_AGENT_SESSION_UNAVAILABLE',404);
    if(session.desktopConversation&&session.desktopConversation.currentSessionId!==session.id)throw new MainAgentError('MAIN_AGENT_SESSION_CONTINUED',409);
    if(session.provider==='claude'&&session.nativeId&&this.personalAgents.historicalRoleOf(session.nativeId)&&!this.personalAgents.roleOf(session.nativeId))throw new MainAgentError('MAIN_AGENT_ROLE_HISTORY',400);
    const result=this.mainAgents.add(input,session);this.syncNativeRetention();return result;
  }
  private async assertCompanionUnowned(provider:CompanionProvider,id:string){
    if(this.nativeChat.execution.nativeConflict(`${provider}:${id}`,true))throw new CompanionError('COMPANION_NATIVE_BUSY');
    const state=await this.nativeOwnership.inspect(provider,id);
    if(state.owner==='unknown')throw new CompanionError('COMPANION_OWNERSHIP_UNAVAILABLE');
    if(state.owner!=='none')throw new CompanionError('COMPANION_NATIVE_BUSY');
  }
  async exportCompanion(id:string,requestId:string){
    const chat=this.companionStore.get(id);
    if(chat.activeTurnId)throw new CompanionError('COMPANION_BUSY');
    if(!chat.nativeId)throw new CompanionError('COMPANION_NATIVE_NOT_STARTED');
    const sessionId=`${chat.provider}:${chat.nativeId}`;
    this.actionRetention.set(sessionId,Date.now()+60_000);this.syncNativeRetention();
    const detail=await this.native.detail(sessionId);
    if(!detail)throw new CompanionError('COMPANION_NATIVE_HISTORY_UNAVAILABLE');
    return this.nativeActions.act(detail.session,'fork',requestId);
  }
  decorateAnswer(request:InputRequest) { return this.questionAnswers.decorate(this.personalAgentAnswers.decorate(request)); }
  /** A page's or a document's notes. One that waits in its agent's chat says what holds it. */
  notesFor(store:NoteStore,pageId:string):PageNote[]{
    // A note imported from his annotations on a source says what it came from (#157).
    const imports=store==='source'?this.pageNotes.imports(pageId):null;
    return this.pageNotes.list(pageId,store).map(raw=>{
      const note=imports?.has(raw.id)?{...raw,imported:imports.get(raw.id)!}:raw;
      const delivery=note.delivery,code=delivery?.state==='queued'?this.nativeChat.waitingCode(delivery.to,note.id):null;
      return code?{...note,delivery:{...delivery!,code}}:note;
    });
  }
  /** His notes on a raw source; none for an observer when the source is private. */
  sourceNotesFor(id:string,observer:boolean):PageNote[]{
    this.sourceLibrary.meta(id);
    return this.sources.hidden(id,observer)?[]:this.sources.guard(this.notesFor('source',id),observer);
  }
  /** His highlight, comment or question on a raw source, on the exact version he reads. Asked, it goes to the Tutor. */
  async addSourceNote(id:string,raw:unknown):Promise<PageNote>{
    const {revision,...input}=DocumentNoteSchema.parse(raw);
    if(input.anchor&&'video' in input.anchor)throw new PageNotesError('NOTE_VIDEO_NOT_FOUND',400);
    const meta=this.sourceLibrary.meta(id);
    if(!meta.versions.some(version=>version.sha256===revision))throw new PageNotesError('NOTE_REVISION_NOT_FOUND',404);
    const note=this.pageNotes.create(id,{...input,pageVersion:versionNumber(meta,revision)},{kind:'owner'},{store:'source',revision});
    if(!note.askAgent||note.delivery)return note;
    return this.deliverNote(note,note.askedAt??note.createdAt);
  }
  /** Tests replace it; the Board fetches a pasted link with it. */
  sourceFetch:typeof fetch=(...args)=>fetch(...args);
  /** A source added by its link (or by the text an agent gives): ingest.py saves it and tells the Tutor. */
  async captureSource(raw:unknown):Promise<SourceCaptureReceipt&{url:string}>{
    const input=SourceCaptureSchema.parse(raw);
    const note=await captureNote(input,this.sourceFetch);
    const receipt=await runIngest(this.artifacts.learningRoot,note);
    return {...receipt,url:sourcePath(receipt.id)};
  }
  pageNotesFor(pageId:string):PageNote[]{return this.notesFor('page',pageId);}
  private boardNote(id:string){
    const note=this.notes.snapshot().notes.find(note=>note.id===id);
    if(!note)throw new PageNotesError('NOTE_NOT_FOUND',404);
    return note;
  }
  async addBoardNoteComment(id:string,raw:unknown):Promise<PageNote>{
    const page=this.boardNote(id);
    const input=NoteCreateSchema.parse(raw);
    if(input.pageVersion!==page.revision)throw new PageNotesError('NOTE_REVISION_CONFLICT');
    const note=this.pageNotes.create(id,input,{kind:'owner'},{store:'note',revision:null});
    return note.askAgent&&!note.delivery?this.deliverNote(note,note.askedAt??note.createdAt):note;
  }
  private async commentChatPlace(root:PageNote,entries:PageNote[]){
    const target=await this.noteTarget(root.store,root.pageId,root.revision??undefined);
    // A public page may contain a private, unsent correction. It never travels through a public agent.
    if(target.space==='private'||target.project==='career'||isCareerText(target.title)||entries.some(entry=>isCareerText(entry.text)))
      throw new PageNotesError('NOTE_THREAD_PRIVATE',403);
    const asked=[...this.pageNotes.thread(root.id)].reverse().find(note=>note.askAgent&&note.delivery?.to&&note.delivery.state!=='blocked');
    const routed=await this.routeNote({...target,creator:asked?.delivery?.to??target.creator});
    if(!routed.to)throw new PageNotesError('NOTE_OWNER_NOT_FOUND');
    if(!/^(claude|codex):[a-f0-9-]{36}$/i.test(routed.to))throw new PageNotesError('NOTE_OWNER_NOT_FOUND');
    const listed=this.mainAgents.snapshot().entries.find(entry=>entry.sessionId===routed.to);
    const author=[...entries].reverse().find(entry=>entry.author.kind==='agent');
    let section=target.title;
    if(root.store==='page')section=commentSection(this.pages.html(root.pageId,root.pageVersion).toString('utf8'),root.anchor?.selector,target.title);
    else if(root.store==='artifact'){
      const document=this.artifacts.detail(root.pageId,root.revision??undefined).document;
      if(document)section=nativeCommentSection(document,root.anchor?.selector,target.title);
      section=root.anchor?.video?.beat?.chapter??section;
    }
    if(isCareerText(section))throw new PageNotesError('NOTE_THREAD_PRIVATE',403);
    return {title:target.title,section,target:{sessionId:routed.to,name:listed?.label??(author?.author.kind==='agent'?author.author.name:'The page’s agent')}};
  }
  /**
   * Owner's highlight, comment or reply on an Artifacts page. When he asks the
   * page's agent, the note goes to the session that created the page, like an
   * Inbox answer; the agent answers in the thread with board_page_notes.
   */
  async addPageNote(pageId:string,raw:unknown):Promise<PageNote>{
    const page=this.pages.get(pageId);
    if((raw as {anchor?:{video?:unknown}})?.anchor?.video)throw new PageNotesError('NOTE_VIDEO_NOT_FOUND',400);
    const targetChoice=(raw as {agentTarget?:unknown})?.agentTarget;
    const note=this.pageNotes.create(pageId,raw,{kind:'owner'},undefined,this.feedbackMeta(pageOutputKind(page),page.creator?`${page.creator.provider}:${page.creator.sessionId}`:null),this.changeSeed(pageId,raw));
    if(note.askAgent&&(targetChoice==='page-agent'||targetChoice==='creator'))this.pageNotes.setPageAgentMode('page',pageId,targetChoice);
    if(!note.askAgent||note.delivery)return note;
    return this.deliverNote(note,note.askedAt??note.createdAt);
  }
  /** The same on a Library document, on the exact revision he reads (Owner, 05/11: comments on documents too). */
  async addDocumentNote(id:string,raw:unknown):Promise<PageNote>{
    const {revision,...input}=DocumentNoteSchema.parse(raw);
    const pageVersion=this.documentVersion(id,revision);
    if(input.anchor && 'video' in input.anchor)input.anchor={video:videoAnchor(this.artifacts,id,revision,{...input.anchor.video,correctionRound:undefined})};
    const summary=this.artifacts.summary(id,revision);
    const note=this.pageNotes.create(id,{...input,pageVersion},{kind:'owner'},{store:'artifact',revision},
      this.feedbackMeta(documentOutputKind(summary.kind,this.nativeDocuments.documentAt(id,summary.revision)),summary.creator?`${summary.creator.provider}:${summary.creator.nativeId}`:null));
    if(note.askAgent&&(input.agentTarget==='page-agent'||input.agentTarget==='creator'))this.pageNotes.setPageAgentMode('artifact',id,input.agentTarget);
    if(!note.askAgent||note.delivery)return note;
    return this.deliverNote(note,note.askedAt??note.createdAt);
  }
  /** #724: per-page agent preference (default: dedicated page agent reused across all comments & Ask vs original creator). */
  pageAgentRouting(store:'page'|'artifact',id:string):import('../shared/page-notes').PageAgentRouting{
    const pref=this.pageNotes.getPageAgent(store,id);
    let creatorAvailable=false;
    let isPrivate=false;
    try{
      if(store==='page'){
        const p=this.pages.get(id);
        creatorAvailable=Boolean(p.creator);
        isPrivate=p.project==='career'||isCareerText(p.title)||privateByFacts(p.project,this.catalogueFacts.get(catalogueKey('page',id)))||Boolean(this.store.workProjects.pageProjects().get(`page:${id}`)?.some(pr=>pr.private));
      }else{
        const a=this.artifacts.summary(id);
        creatorAvailable=Boolean(a.creator);
        isPrivate=a.project==='career'||isCareerText(a.title)||this.artifacts.privateReviewConversation(id)||privateByFacts(a.project??null,this.catalogueFacts.get(catalogueKey('artifact',id)));
      }
    }catch{creatorAvailable=false;}
    if(isPrivate)return {mode:'creator',pageAgentSessionId:null,creatorAvailable};
    return {mode:pref.mode,pageAgentSessionId:pref.sessionId,creatorAvailable};
  }
  setPageAgentMode(store:'page'|'artifact',id:string,raw:unknown):import('../shared/page-notes').PageAgentRouting{
    if(store==='page')this.pages.get(id);else this.artifacts.summary(id);
    const {mode}=PageAgentModeSchema.parse(raw);
    this.pageNotes.setPageAgentMode(store,id,mode);
    return this.pageAgentRouting(store,id);
  }
  /**
   * #491: the passage as the page has it now, kept in the thread when he sends « Change it now ». A text passage is its quote; a figure on a
   * page is its sanitized HTML, read from the version he asked on. Never throws: a figure that is not found keeps only its label.
   */
  private changeSeed(pageId:string,raw:unknown):ChangeSeed|undefined{
    const input=raw as {change?:unknown;pageVersion?:unknown;anchor?:{figure?:import('../shared/page-notes').FigureAnchor}}|null;
    if(!input?.change)return undefined;
    const figure=input.anchor?.figure;
    let oldHtml:string|null=null;
    try{if(figure&&typeof input.pageVersion==='number')oldHtml=figureHtml(this.pages.html(pageId,input.pageVersion).toString('utf8'),figure);}catch{/* A figure that is gone keeps its label. */}
    return {fromRevision:null,oldText:null,oldHtml};
  }
  /** #483: what feedback records of its page: the output kind, the agent that made it, and who settles it. */
  private feedbackMeta(outputKind:ReturnType<typeof pageOutputKind>,madeBy:string|null):FeedbackMeta{
    return {outputKind,madeBy,owner:outputKindOwner(outputKind,this.personalAgents.hasRole('editor'))};
  }
  /**
   * #483: his feedback by output kind, for the Library list. Each item names its page. An observer gets the counts only,
   * never his words, the page titles or the settle lines.
   */
  feedbackSnapshot(observer:boolean):FeedbackSnapshot{
    const kinds=this.pageNotes.feedbackCounts();
    if(observer)return {kinds,items:[],observer:true};
    return {kinds,items:this.pageNotes.feedback({state:'all'}).map(note=>this.feedbackItem(note)).reverse(),observer:false};
  }
  private async coldReaderPagePrivate(id:string):Promise<boolean>{
    try{
      if(this.pages.declaredLocalOnly(id))return true;
      const detail=this.pages.get(id);
      if(detail.project==='career'||isCareerText(detail.title))return true;
      const linked=this.store.workProjects.pageProjects().get(`page:${id}`);
      if(isLocalOnlyPage({project:detail.project,localOnly:false},this.catalogueFacts.get(catalogueKey('page',id)),linked))return true;
      for(const project of this.store.workProjects.snapshot().projects){
        if(projectHidden(project)&&(this.store.workProjects.homePage(project.id)===id||this.store.workProjects.auditPage(project.id)===id))return true;
      }
      const entry=await this.catalogue.entry(catalogueKey('page',id));
      return Boolean(entry&&(isPrivateEntry(entry)||entry.project==='career'||isCareerText(entry.title)));
    }catch{return true;}
  }
  private async coldReaderArtifactPrivate(id:string):Promise<boolean>{
    try{
      if(this.artifacts.privateReviewConversation(id))return true;
      const detail=this.artifacts.detail(id);
      const project=detail.artifact.project??null;
      if(project==='career'||isCareerText(detail.artifact.title))return true;
      if(isLocalOnlyPage({project},this.catalogueFacts.get(catalogueKey('artifact',id))))return true;
      const entry=await this.catalogue.entry(catalogueKey('artifact',id));
      return Boolean(entry&&(isPrivateEntry(entry)||entry.project==='career'||isCareerText(entry.title)));
    }catch{return true;}
  }
  private coldReaderProjectFilePrivate(projectRef:string,linkId:string):boolean{
    const project=this.store.workProjects.find(projectRef);
    if(!project||projectHidden(project))return true;
    const link=this.store.workProjects.links(project.id).find(item=>item.kind==='file'&&item.linkId===linkId);
    return !link||isCareerText(link.title)||isCareerText(link.ref);
  }
  private coldReaderCardPrivate(input:CardLike,existing?:InputRequest|null):boolean{
    if(input.document?.ticket?.private===true||existing?.document?.ticket?.private===true)return true;
    if(privateFields([input.question,input.context,input.document]))return true;
    const ticketRef=input.document?.ticket?.ticket??existing?.ticketId??null;
    if(ticketRef){
      if(this.privateProjectRowIds().has(ticketRef))return true;
      const project=this.store.workProjects.find(ticketRef)??this.store.workProjects.find(ticketRef.split('#')[0]!);
      if(project&&projectHidden(project))return true;
    }
    return false;
  }
  /** #609: runs the cold reader for a non-screen, non-practice, non-private card after auth and revision checks. */
  async coldReadCard(params:{action:'ask'|'revise';questionId:string|null;input:CardLike;existing?:InputRequest|null}):Promise<ColdReaderRefusalPayload|null>{
    if(!this.coldReader.isEnabled()||!shouldColdRead(params.input))return null;
    if(this.coldReaderCardPrivate(params.input,params.existing))return null;
    const resolver:LinkedDocResolver={
      page:async(id,version)=>{
        if(await this.coldReaderPagePrivate(id))return null;
        try{const detail=this.pages.get(id);return {title:detail.title,html:this.pages.served(id,version??detail.latest.version)};}catch{return null;}
      },
      artifact:async id=>{
        if(await this.coldReaderArtifactPrivate(id))return null;
        try{const detail=this.artifacts.detail(id),search=this.artifacts.searchText(id,detail.artifact.revision);
          const text=search.fields.map(field=>field.text).filter(Boolean).join('\n\n')||(search.html?htmlToPlainText(search.html):'');
          return {title:detail.artifact.title,text};}catch{return null;}
      },
      file:(project,link,from,to)=>{
        if(this.coldReaderProjectFilePrivate(project,link))return null;
        try{const preview=this.previewProjectFile(project,link) as {text?:string};
          return typeof preview.text==='string'?{text:preview.text.split('\n').slice(Math.max(0,from-1),to).join('\n')}:null;}catch{return null;}
      },
      rows:(project,link,row)=>{
        if(this.coldReaderProjectFilePrivate(project,link))return null;
        try{const table=this.projectCsvTable(project,link),record=table.rows[row-1];
          return record?{text:JSON.stringify(Object.fromEntries(table.columns.map((col,i)=>[col,record.cells[i]??''])))}:null;}catch{return null;}
      },
    };
    const linkedDocs=await collectLinkedDocs(params.input,resolver);
    const subject=typeof params.input.document?.subject==='string'?params.input.document.subject:null;
    const cold=await this.coldReader.check({action:params.action,questionId:params.questionId,subject,card:sanitizeCardForColdReader(params.input),linkedDocs});
    if(cold.outcome==='fail'){
      return {error:cold.error,code:COLD_READER_REFUSED,guessed:cold.verdict.guessed,contextServes:cold.verdict.contextServes,reason:cold.verdict.reason};
    }
    return null;
  }
  /** A page or document the Board files as private (its space, its project, a private local project, or career words in its title). Unknown: private. */
  private async feedbackPrivate(note:PageNote):Promise<boolean>{
    try{
      const target=await this.noteTarget(note.store,note.pageId,note.revision??undefined);
      if(target.space==='private'||target.project==='career'||isCareerText(target.title))return true;
      const entry=note.store==='page'||note.store==='artifact'?await this.catalogue.entry(catalogueKey(note.store,note.pageId)):null;
      return Boolean(entry&&isPrivateEntry(entry));
    }catch{return true;}
  }
  /** The session that made the page, or one that holds the role that made it. */
  private ownsFeedbackPage(note:PageNote,author:NoteAuthor):boolean{
    const made=note.feedback?.madeBy;if(!made||author.kind!=='agent')return false;
    if(made===author.sessionId)return true;
    return author.provider==='claude'&&this.cardOwners.roleGrant(author.sessionId.slice('claude:'.length)).role?.sessionIds.includes(made)===true;
  }
  /** Who settles: the owning session, its role, the Tutor for a learning kind, the Board manager for the rest. */
  private async mayHandleFeedback(note:PageNote,author:NoteAuthor):Promise<boolean>{
    const owner=note.feedback?.owner;if(!owner||author.kind!=='agent')return false;
    if(this.ownsFeedbackPage(note,author))return true;
    const held=author.provider==='claude'?this.cardOwners.roleGrant(author.sessionId.slice('claude:'.length)).role?.name:undefined;
    if(owner==='tutor'&&held==='tutor')return true;
    // The fallback: with no editor session, the Tutor was told about an editor feedback and may settle it.
    if(owner==='editor'&&held==='tutor'&&!this.roleSession('editor'))return true;
    if(owner==='editor'&&held==='editor')return true;
    // #607: the evening review sends every open feedback to the Skills editor, which settles each one.
    if(held==='editor'&&note.kind==='feedback'&&this.feedbackReviews.queued(note.id))return true;
    return owner==='board-manager'&&(await this.noteOwnerSession('board'))===author.sessionId;
  }
  /** #491: the page's agent handles a change request: the session it was sent to, the dedicated page agent cryptographically bound to its T3 thread, or whoever may handle feedback on this page. */
  private async mayHandleChange(note:PageNote,author:NoteAuthor):Promise<boolean>{
    if(author.kind!=='agent')return false;
    if(note.delivery?.to===author.sessionId)return true;
    if(note.delivery?.via==='page-agent'&&note.delivery.to.startsWith('t3:')&&!(await this.feedbackPrivate(note))){
      const pref=this.pageNotes.getPageAgent(note.store,note.pageId);
      if(pref.sessionId===note.delivery.to&&pref.agentSessionId===author.sessionId)return true;
    }
    const meta=this.changeMeta(note);
    return this.mayHandleFeedback({...note,feedback:{reasons:[],outputKind:meta.outputKind,madeBy:meta.madeBy,owner:meta.owner,settle:null}},author);
  }
  private changeMeta(note:PageNote):FeedbackMeta{
    if(note.store==='page'){const page=this.pages.get(note.pageId);return this.feedbackMeta(pageOutputKind(page),page.creator?`${page.creator.provider}:${page.creator.sessionId}`:null);}
    const summary=this.artifacts.summary(note.pageId);
    return this.feedbackMeta(documentOutputKind(summary.kind,this.nativeDocuments.documentAt(note.pageId,summary.revision)),summary.creator?`${summary.creator.provider}:${summary.creator.nativeId}`:null);
  }
  /** #491: the version an agent says it published, as the Board numbers it. A page needs `toVersion`, a document `toRevision`; one that does not exist is refused. */
  private changeTarget(note:PageNote,settle:{toVersion?:number;toRevision?:string}):ChangeTarget{
    if(note.store==='page'){
      if(settle.toVersion===undefined)throw new PageNotesError('CHANGE_VERSION_REQUIRED',400);
      if(!this.pages.get(note.pageId).versions.some(item=>item.version===settle.toVersion))throw new PageNotesError('CHANGE_VERSION_NOT_FOUND',404);
      return {toVersion:settle.toVersion,toRevision:null};
    }
    if(!settle.toRevision)throw new PageNotesError('CHANGE_VERSION_REQUIRED',400);
    let revisions:{revision:string}[];
    try{revisions=this.artifacts.detail(note.pageId,settle.toRevision).revisions??[];}catch{throw new PageNotesError('CHANGE_VERSION_NOT_FOUND',404);}
    if(!revisions.some(item=>item.revision===settle.toRevision))throw new PageNotesError('CHANGE_VERSION_NOT_FOUND',404);
    return {toVersion:this.documentVersion(note.pageId,settle.toRevision),toRevision:settle.toRevision};
  }
  /**
   * #607: the open passage feedback for the evening review, oldest first. A private page's feedback stays for its own
   * maker (the `feedback` action) and never goes into the editor's event.
   */
  private async feedbackReviewItems(include:string[]=[]):Promise<FeedbackReviewItem[]>{
    // #607: `include` names items of a night that was never reviewed; they go again even once settled.
    const out:FeedbackReviewItem[]=[],again=new Set(include);
    for(const note of this.pageNotes.feedback({state:again.size?'all':'open'})){
      if(!isOpenFeedback(note)&&!again.has(note.id))continue;
      if(note.kind!=='feedback'||note.replyTo||(note.store!=='page'&&note.store!=='artifact'))continue;
      if(await this.feedbackPrivate(note))continue;
      const item=this.feedbackItem(note),anchor=note.anchor;
      const fig=anchor&&'figure' in anchor?anchor.figure:undefined,figure=fig?[fig.label,fig.part?.text].filter(Boolean).join(' › ')||fig.tag:null;
      out.push(feedbackReviewItem({noteId:note.id,page:{id:note.pageId,store:note.store,title:item.page.title,url:item.page.url},
        version:{number:note.pageVersion,revision:note.revision},quote:anchor&&'selector' in anchor?anchor.selector?.exact??null:null,figure,
        words:note.text,reasons:note.feedback?.reasons??[],outputKind:note.feedback?.outputKind??'other',madeBy:note.feedback?.madeBy??null,at:note.createdAt}));
    }
    // #605: 👍/👎 output ratings join the same evening review as kind: 'rating'.
    const deps=this.voteDeps();
    for(const vote of this.outputVotes.chronological()){
      const resolved=resolveVoteTarget(vote,deps);
      if(await this.voteTargetPrivate(resolved))continue;
      out.push(feedbackReviewRatingItem({noteId:ratingReviewId(vote),outputKind:vote.kind,id:vote.id,version:vote.version,
        vote:vote.vote,word:vote.word,title:resolved.title,url:resolved.url,at:vote.at}));
    }
    // #697: permanent LLM rewrite traces (beforeText, feedback, afterText) join the evening review.
    for(const trace of this.rewriteTraces.listRecentForReview(50)){
      try{
        const entry=await this.catalogue.entry(catalogueKey('artifact',trace.artifactId));
        if(entry&&isPrivateEntry(entry))continue;
        const baseUrl=`http://127.0.0.1:${this.runtime.port}`;
        const url=`${baseUrl}${entry?.url??`/bibliotheque/${encodeURIComponent(trace.artifactId)}`}`;
        out.push(feedbackReviewRewriteItem({
          noteId:rewriteReviewId(trace),
          traceId:trace.id,
          artifactId:trace.artifactId,
          blockId:trace.blockId,
          status:trace.status,
          beforeText:trace.beforeText,
          afterText:trace.afterText,
          feedback:trace.feedback,
          title:entry?.title??null,
          url,
          at:trace.resolvedAt??trace.createdAt,
        }));
      }catch{continue;}
    }
    out.sort((a,b)=>a.at.localeCompare(b.at));
    return out;
  }
  private voteDeps(){return {db:this.store.db,pages:this.pages,artifacts:this.artifacts,baseUrl:`http://127.0.0.1:${this.runtime.port}`};}
  private async voteTargetPrivate(resolved:ResolvedVoteTarget):Promise<boolean>{
    if(resolved.private)return true;
    if(resolved.project==='career'||(resolved.title&&isCareerText(resolved.title)))return true;
    if(resolved.project&&this.runtime.config.projects?.some(project=>project.id===resolved.project&&('private' in project&&project.private===true)))return true;
    if(resolved.store==='page'||resolved.store==='artifact'){
      try{
        const entry=await this.catalogue.entry(catalogueKey(resolved.store,resolved.rawId));
        if(entry&&isPrivateEntry(entry))return true;
      }catch{return true;}
    }
    return false;
  }
  async votesView(rawQuery:Record<string,string|undefined>,observer:boolean):Promise<OutputVoteResponse>{
    const q=VotesQuerySchema.parse(rawQuery);
    if(q.kind&&q.id&&q.version){
      if(observer){
        const resolved=resolveVoteTarget({kind:q.kind,id:q.id,version:q.version},this.voteDeps());
        if(await this.voteTargetPrivate(resolved))return {observer:true,vote:null,counts:{up:0,down:0}};
        return {observer:true,vote:null,counts:this.outputVotes.counts({kind:q.kind,id:q.id,version:q.version})};
      }
      return {observer:false,vote:this.outputVotes.get(q.kind,q.id,q.version),counts:this.outputVotes.counts({kind:q.kind,id:q.id,version:q.version})};
    }
    const counts=this.outputVotes.counts({kind:q.kind,id:q.id,version:q.version});
    if(observer)return {observer:true,vote:null,counts,items:[]};
    return {observer:false,vote:null,counts,items:this.outputVotes.list(q)};
  }
  async examples(raw:unknown):Promise<OutputExamplesResult>{
    const q=ExamplesQuerySchema.parse(raw),deps=this.voteDeps();
    const limit=q.limit??20;
    const votes=this.outputVotes.list({kind:q.kind,vote:q.vote,limit:Math.max(limit*4,200)});
    const examples=[];
    for(const vote of votes){
      const resolved=resolveVoteTarget(vote,deps);
      if(await this.voteTargetPrivate(resolved))continue;
      examples.push(toOutputExample(vote,resolved));
      if(examples.length>=limit)break;
    }
    return {kind:q.kind,counts:this.outputVotes.counts({kind:q.kind}),examples};
  }
  /**
   * #607: Today's « Hier soir ». When the routine is on and last evening has no run (the Mac slept past the catch-up
   * window), the items that wait make it read « not reviewed ».
   */
  async feedbackReviewToday():Promise<import('../shared/feedback-review').FeedbackReviewToday|null>{
    const review=this.feedbackReviews.today();
    if(review||!this.feedbackReviewRoutine.enabled())return review;
    const taken=this.feedbackReviews.taken();
    const waiting=(await this.feedbackReviewItems(this.feedbackReviews.carried())).filter(item=>!taken.has(item.noteId)).length;
    return this.feedbackReviews.today(waiting);
  }
  private feedbackItem(note:PageNote):FeedbackItem{
    const base=`http://127.0.0.1:${this.runtime.port}`;
    let title=note.pageId;
    try{title=note.store==='page'?this.pages.get(note.pageId).title:this.artifacts.summary(note.pageId,note.revision??undefined).title;}catch{/* A page that is gone keeps its id. */}
    const path=note.store==='page'?`/artifacts/${encodeURIComponent(note.pageId)}`:`/bibliotheque/${encodeURIComponent(note.pageId)}`;
    const change=note.change;
    return {note,page:{id:note.pageId,store:note.store,title,url:`${base}${path}#note-${note.id}`},state:isFixedChange(note)?'fixed':isOpenFeedback(note)?'open':'settled',
      ...(change?.state==='changed'&&change.toVersion?{fixed:{fromVersion:change.fromVersion,toVersion:change.toVersion}}:{})};
  }
  /** A document revision's place in its list of revisions, 1 first. An unknown revision is refused. */
  private documentVersion(id:string,revision:string):number{
    const revisions=this.artifacts.detail(id,revision).revisions??[];
    const at=revisions.findIndex(item=>item.revision===revision);
    return at<0?1:revisions.length-at;
  }
   
  async sendPageNote(id:string):Promise<PageNote>{
    const note=this.pageNotes.askAgentLater(id,{kind:'owner'});
    if(note.delivery)return note;
    return this.deliverNote(note,note.askedAt??note.createdAt);
  }
  /** What routing and the message need of a note's page or document. Throws when it is gone. */
  private async noteTarget(store:NoteStore,id:string,revision?:string){
    if(store==='source'){
      // A raw source has no maker in the Board: the Tutor, who keeps the sources, answers. A private one goes nowhere.
      const {meta,private:hidden}=this.sources.target(id);
      return {store,id,title:meta.title,url:`http://127.0.0.1:${this.runtime.port}${sourcePath(id)}`,latest:meta.current??'',
        space:hidden?'private' as const:null,ticketRef:null,creator:null,project:hidden?'career':'learning',fallbackOwner:'learning' as const};
    }
    if(store==='note'){
      const note=this.boardNote(id),title=note.text.split('\n').find(line=>line.trim())??'Untitled note';
      const privateNote=isCareerText(note.text);
      return {store,id,title,url:`http://127.0.0.1:${this.runtime.port}/notes/${encodeURIComponent(id)}`,latest:String(note.revision),
        space:privateNote?'private' as const:null,ticketRef:null,creator:null,project:privateNote?'career':'master-board',fallbackOwner:'board' as const};
    }
    // A failed classification may hide a private filing. Do not send its text through an assumed public owner.
    const entry=await this.catalogue.entry(catalogueKey(store,id));
    const base=`http://127.0.0.1:${this.runtime.port}`;
    const shared={space:entry?.space??null,ticketRef:entry?.ticket?.ref??null};
    // The library's project (a migration or Owner's refile included) names the owner for a note. The manifest is the fallback (Sol, PR 117).
    const filed=entry&&!entry.private?entry.project:null;
    if(store==='page'){
      const page=this.pages.get(id);
      return {...shared,store,id,title:page.title,url:`${base}${entry?.url??`/artifacts/${encodeURIComponent(id)}`}`,latest:String(page.latest.version),
        creator:page.creator?`${page.creator.provider}:${page.creator.sessionId}`:null,project:page.project==='career'?'career':filed??page.project??null};
    }
    // The note's revision gives its title. The latest revision gives the owner: a page re-filed to a project routes there.
    // A career tag on either revision keeps the note private.
    const artifact=this.artifacts.summary(id,revision),current=this.artifacts.summary(id),careerRevision=artifact.project==='career';
    const owner=careerRevision?artifact.creator:current.creator??artifact.creator;
    const project=careerRevision?'career':filed??current.project??artifact.project??null;
    return {...shared,store,id,title:artifact.title,url:`${base}${entry?.url??`/bibliotheque/${encodeURIComponent(id)}`}`,latest:current.revision,
      creator:owner?`${owner.provider}:${owner.nativeId}`:null,project};
  }
  /**
   * #460: the user's standing principles, read from the native document `user-profile` at each call (never copied into code).
   * A Board that kept them under another id lists it in the local `profile-aliases.json` (server/profile-aliases.ts):
   * that document is read when `user-profile` does not exist.
   * Null when the document is missing, is not native, or has no level-2 section. At most 12 principles (`more` counts
   * the rest), each title and first sentence clipped to 120 characters. Each principle says who last wrote it (the
   * section record): him, the Coach, or another agent (a proposal, never sent to agents).
   * `observer`: a private title or sentence (the Board's private words) is masked, and `agentText` stays out (app.ts).
   */
  profile({observer=false}:{observer?:boolean}={}):ProfileView|null{
    let read;
    for(const id of this.profileIds()){
      try{read=this.nativeDocuments.get(id);break;}
      catch(error){if(error instanceof NativeDocumentError&&['DOCUMENT_NOT_FOUND','DOCUMENT_NOT_NATIVE'].includes(error.code))continue;throw error;}
    }
    if(!read)return null;
    const parsed=profilePrinciples(read.document);
    if(!parsed.length)return null;
    const edits=this.nativeDocuments.sectionEdits(read.id),manager=this.boardManagerSession();
    const principles=parsed.slice(0,PROFILE_MAX_PRINCIPLES).map((principle,index):ProfilePrinciple=>{
      const edit=edits[principle.id];
      // Allowed authors: him, and any conversation the Board binds to a main-agent role (Coach, Tutor, Skills editor), or the Board manager, by role, never by name.
      const sessionId=edit?.by?`${edit.by.provider}:${edit.by.sessionId.replace(/^(?:claude|codex):/,'')}`:null;
      const role=edit?.by?this.personalAgents.historicalRoleOf(edit.by.sessionId.replace(/^(?:claude|codex):/,'')):null;
      const author:ProfilePrinciple['author']=edit?.owner?'owner':role==='coach'||role==='tutor'||role==='editor'?role:sessionId&&sessionId===manager?'manager':'agent';
      const shown={...principle,author,validatedBy:author==='agent'&&edit?.validatedBy==='owner'?'owner':null,proposedBy:author==='agent'?edit?.by??null:null} as ProfilePrinciple;
      // A section id is often a slug of its title: a masked section gets a neutral id too (the JSON and the band's link).
      return observer&&(isCareerText(shown.id)||isCareerText(shown.title)||isCareerText(shown.summary))?{...shown,id:`private-${index+1}`,title:PROFILE_PRIVATE,summary:null}:shown;
    });
    const title=observer&&isCareerText(read.title)?PROFILE_PRIVATE:read.title;
    return {id:read.id,title,revision:read.revision,path:profilePath(read.id),principles,more:parsed.length-principles.length};
  }
  /** #566: he keeps an agent's proposed principle (or stops keeping it). The text and the author stay as they are. */
  /** The profile document's id: `user-profile`, else the first alias of the local file that names a native document. */
  private profileIds():string[]{return [PROFILE_DOCUMENT_ID,...readProfileAliases(this.runtime.home)];}
  private resolvedProfileId():string{
    for(const id of this.profileIds()){try{this.nativeDocuments.get(id);return id;}catch{/* Not this one. */}}
    return PROFILE_DOCUMENT_ID;
  }
  keepPrinciple(sectionId:string,keep:boolean){
    return this.nativeDocuments.validateSection(this.resolvedProfileId(),sectionId,keep);
  }
  /**
   * #460: the principles' short form for one Coach or Tutor conversation's wake, only when the document changed since
   * that conversation last got them (`profile_wake_revisions`). Null: nothing new, nothing for agents, or a failed read.
   * The caller forgets the record when the turn fails, so the next turn sends them again.
   */
  principlesForWake(nativeId:string):{text:string;revision:string}|null{
    try{
      const profile=this.profile(),text=profileAgentText(profile);
      if(!profile||!text)return null;
      this.store.db.exec('CREATE TABLE IF NOT EXISTS profile_wake_revisions(native_id TEXT PRIMARY KEY,revision TEXT NOT NULL,at TEXT NOT NULL)');
      const last=this.store.db.prepare('SELECT revision FROM profile_wake_revisions WHERE native_id=?').get(nativeId) as {revision:string}|undefined;
      if(last?.revision===profile.revision)return null;
      this.store.db.prepare('INSERT INTO profile_wake_revisions VALUES(?,?,?) ON CONFLICT(native_id) DO UPDATE SET revision=excluded.revision,at=excluded.at').run(nativeId,profile.revision,new Date().toISOString());
      return {text,revision:profile.revision};
    }catch{return null;}
  }
  /** #460: a wake that carried the principles failed: its conversation gets them again at the next turn. */
  forgetProfileWake(nativeId:string,revision:string){
    try{this.store.db.prepare('DELETE FROM profile_wake_revisions WHERE native_id=? AND revision=?').run(nativeId,revision);}catch{/* Nothing recorded. */}
  }
  /** The session a main-agent role holds now, or null when the role has none or its session is unavailable. */
  private roleSession(role:PersonalRole):string|null{
    return this.mainAgents.snapshot().entries.find(entry=>!entry.unavailableReason&&entry.backing.kind==='role'&&entry.backing.role===role)?.sessionId??null;
  }
  /** The configured owner's session. Null when none is found. */
  private async noteOwnerSession(owner:NoteOwner):Promise<string|null>{
    const all=this.mainAgents.snapshot().entries,entries=all.filter(entry=>!entry.unavailableReason);
    if(owner==='board')return entries.find(entry=>/^board ?manager$/i.test(entry.label.trim()))?.sessionId??null;
    if(owner==='learning')return this.roleSession('tutor');
    const labelled=entries.find(entry=>isProjectManager(entry.label,owner))?.sessionId;
    if(labelled)return labelled;
    const unavailable=new Set(all.filter(entry=>entry.unavailableReason).map(entry=>entry.sessionId));
    return projectManagerAmong((await this.native.references().catch(()=>[])).map(reference=>reference.session).filter(session=>!unavailable.has(session.id)),owner);
  }
  /**
   * One message to the route's session. When the page's own agent cannot take it (its conversation is gone), the
   * project's owner gets it instead, said in the message. `text` is written for the route it goes to.
   */
  private async sendNoteMessage(first:NoteRoute&{to:string},text:(route:NoteRoute&{to:string})=>string,requestId:string,humanAt:string,resuming=false,modelSelection?:T3ModelSelection):Promise<{route:NoteRoute;result:{state:NoteDelivery['state'];code:string|null}}>{
    // Whatever happens to the send, the note says it: never "sending" with nothing on its way.
    // A Codex owner is no safer to replay than a Codex creator. Its queue cannot confirm a previous request.
    const saved=this.pageNotes.sendAttempt(requestId);
    if(saved)first={to:saved.to,via:saved.via,owner:saved.owner};
    const send=(route:NoteRoute&{to:string})=>{
      const previous=this.pageNotes.sendAttempt(requestId);
      const sel=previous?.modelSelection??modelSelection??null;
      const attempt=previous?.to===route.to?previous:{...route,text:text(route),humanAt,...(sel?{modelSelection:sel}:{})};
      this.pageNotes.setSendAttempt(requestId,attempt);
      if(resuming&&route.to.startsWith('codex:'))return Promise.resolve({state:'uncertain' as const,code:'NOTE_SEND_INTERRUPTED'});
      return this.sendQuestionAnswer(attempt.to,attempt.text,requestId,attempt.humanAt,undefined,attempt.modelSelection??modelSelection)
        .then(result=>({state:result.state,code:result.code??null}),()=>({state:'uncertain' as const,code:'NOTE_SEND_UNCONFIRMED'}));
    };
    const result=await send(first);
    if(result.state!=='blocked'||first.via==='owner'||!NOTE_GONE.has(result.code??''))return {route:first,result};
    if(!first.owner)return {route:{to:null,code:'PAGE_CREATOR_GONE',owner:null},result:{state:'blocked',code:'PAGE_CREATOR_GONE'}};
    const to=await this.noteOwnerSession(first.owner).catch(()=>null);
    if(!to)return {route:{to:null,code:'NOTE_OWNER_NOT_FOUND',owner:first.owner},result:{state:'blocked',code:'NOTE_OWNER_NOT_FOUND'}};
    const route={to,via:'owner' as const,owner:first.owner};
    return {route,result:await send(route)};
  }
  /** True when any note of the thread is private: career words, or written on a revision filed as career. Unknown revision: private. */
  private threadPrivate(note:PageNote):boolean{
    return this.pageNotes.thread(note.id).some(n=>{
      if(isCareerText(n.text))return true;
      if(n.store!=='artifact'||!n.revision)return false;
      try{const at=this.artifacts.summary(n.pageId,n.revision);return at.project==='career'||isCareerText(at.title);}catch{return true;}
    });
  }
  private routeNote(target:NoteTarget){
    return routeNote(target,{session:async id=>(await this.native.reference(id))?.session??null,owner:owner=>this.noteOwnerSession(owner)});
  }
  private pageAgentLocks=new Map<string,Promise<void>>();
  private async resolveT3ProjectId(projectHint:string|null):Promise<string|null>{
    const hub=this.t3HubGetter?.();
    if(!hub)return null;
    const overview=await hub.overview().catch(()=>null);
    const projects=(overview?.projects??[]).filter(p=>!p.archived);
    if(!projects.length)return null;
    if(projectHint&&projectHint!=='none'){
      const norm=projectHint.toLowerCase();
      const hit=projects.find(p=>p.id.toLowerCase()===norm||p.title.toLowerCase()===norm);
      if(hit)return hit.id;
    }
    const board=projects.find(p=>/master.?board/i.test(p.title));
    return (board??projects[0]).id;
  }
  private async resolveT3ModelSelection(
    hub: NonNullable<ReturnType<NonNullable<BoardService['t3HubGetter']>>>,
    requested?: { provider?: string | null; model?: string | null } | null,
  ): Promise<T3ModelSelection | undefined> {
    const model=requested?.model?.trim();
    if(!model)return undefined;
    const rawProvider=requested?.provider?.trim()||'';
    const overview=await hub.overview().catch(()=>null);
    const providers=overview?.providers??[];
    const exact=providers.find(p=>p.enabled&&(p.id===rawProvider||p.provider===rawProvider)&&p.models.some(m=>m.slug===model));
    if(exact)return {provider:exact.provider,instanceId:exact.id,model};
    const byModel=providers.find(p=>p.enabled&&p.models.some(m=>m.slug===model));
    if(byModel)return {provider:byModel.provider,instanceId:byModel.id,model};
    const byProvider=providers.find(p=>p.enabled&&(p.id===rawProvider||p.provider===rawProvider));
    if(byProvider)return {provider:byProvider.provider,instanceId:byProvider.id,model};
    const inferred=rawProvider||(/claude/i.test(model)?'claude':/gemini/i.test(model)?'gemini':/gpt|codex|o[134]/i.test(model)?'codex':'');
    return inferred?{provider:inferred,model}:undefined;
  }
  private async deliverToPageAgent(note:PageNote,target:Awaited<ReturnType<BoardService['noteTarget']>>,humanAt:string,resuming:boolean):Promise<PageNote|null>{
    if(note.store!=='page'&&note.store!=='artifact')return null;
    // Private/career pages stay strictly on their creator path and never spawn a T3 thread in another project.
    if(target.space==='private'||target.project==='career'||isCareerText(target.title)||this.threadPrivate(note))return null;
    try{
      const entry=await this.catalogue.entry(catalogueKey(note.store,note.pageId));
      if(entry&&isPrivateEntry(entry))return null;
    }catch{return null;}
    const lockKey=`${note.store}:${note.pageId}`;
    while(this.pageAgentLocks.has(lockKey))await this.pageAgentLocks.get(lockKey);
    const pref=this.pageNotes.getPageAgent(note.store,note.pageId);
    if(pref.mode!=='page-agent')return null;
    const hub=this.t3HubGetter?.()??null;
    if(!pref.sessionId&&!hub){
      // Headless / test environment without T3 attached: keep creator fallback unless explicitly forced.
      if(!pref.explicit)return null;
      return this.pageNotes.setDelivery(note.id,{to:'',state:'blocked',code:'T3_UNAVAILABLE',via:'page-agent',owner:null});
    }
    const modelSelection=hub&&note.authorModel?await this.resolveT3ModelSelection(hub,{provider:note.authorProvider,model:note.authorModel}):undefined;
    let staleSessionId:string|null=null;
    if(pref.sessionId){
      const first={to:pref.sessionId,via:'page-agent' as const,owner:null};
      const tokenForPrompt=pref.agentSessionId?null:pref.claimToken;
      const {route,result}=await this.sendNoteMessage(first,r=>noteMessage(target,note,this.pageNotes.thread(note.id),r,humanAt,tokenForPrompt),note.id,humanAt,resuming,modelSelection);
      if(resuming||result.state!=='blocked'||result.code!=='T3_SEND_FAILED'){
        if(modelSelection&&result.state!=='blocked')this.pageNotes.setPageAgentModel(note.store,note.pageId,modelSelection.provider,modelSelection.model);
        return this.pageNotes.setDelivery(note.id,route.to
          ?{to:route.to,state:result.state,code:result.code,via:route.via,owner:route.owner}
          :{to:'',state:'blocked',code:result.code,via:'page-agent',owner:null});
      }
      staleSessionId=pref.sessionId;
    }
    // Serialize spawn/respawn so concurrent comments on one page create at most ONE dedicated T3 thread.
    while(this.pageAgentLocks.has(lockKey))await this.pageAgentLocks.get(lockKey);
    const recheck=this.pageNotes.getPageAgent(note.store,note.pageId);
    if(recheck.mode!=='page-agent')return null;
    if(recheck.sessionId&&recheck.sessionId!==staleSessionId){
      if(staleSessionId)this.pageNotes.clearSendAttempt(note.id);
      const first={to:recheck.sessionId,via:'page-agent' as const,owner:null};
      const tokenForPrompt=recheck.agentSessionId?null:recheck.claimToken;
      const {route,result}=await this.sendNoteMessage(first,r=>noteMessage(target,note,this.pageNotes.thread(note.id),r,humanAt,tokenForPrompt),note.id,humanAt,resuming,modelSelection);
      if(modelSelection&&result.state!=='blocked')this.pageNotes.setPageAgentModel(note.store,note.pageId,modelSelection.provider,modelSelection.model);
      return this.pageNotes.setDelivery(note.id,route.to
        ?{to:route.to,state:result.state,code:result.code,via:route.via,owner:route.owner}
        :{to:'',state:'blocked',code:result.code,via:'page-agent',owner:null});
    }
    let release!: ()=>void;
    const lock=new Promise<void>(resolve=>{release=resolve;});
    this.pageAgentLocks.set(lockKey,lock);
    try{
      if(!hub)return this.pageNotes.setDelivery(note.id,{to:staleSessionId??'',state:'blocked',code:'T3_UNAVAILABLE',via:'page-agent',owner:null});
      if(staleSessionId){
        // Confirm T3 is connected AND the pinned thread is truly deleted or archived before respawning; transient outages keep the pin.
        const overview=await hub.overview().catch(()=>null);
        const t3Connected=overview?.engine?.state==='connected';
        const threadId=staleSessionId.slice(3);
        const stillAlive=Boolean(overview?.threads?.some(t=>t.id===threadId&&!t.archived));
        if(!t3Connected||stillAlive){
          return this.pageNotes.setDelivery(note.id,{to:staleSessionId,state:'blocked',code:t3Connected?'T3_SEND_FAILED':'T3_UNAVAILABLE',via:'page-agent',owner:null});
        }
      }
      const projectId=await this.resolveT3ProjectId(target.project);
      if(!projectId){
        return this.pageNotes.setDelivery(note.id,{to:staleSessionId??'',state:'blocked',code:'T3_UNAVAILABLE',via:'page-agent',owner:null});
      }
      const claimToken=randomBytes(16).toString('hex');
      const placeholderRoute={to:'t3:pending',via:'page-agent' as const,owner:null};
      const prompt=noteMessage(target,note,this.pageNotes.thread(note.id),placeholderRoute,humanAt,claimToken);
      const created=await hub.createThread({
        projectId,
        title:`Page · ${target.title}`.slice(0,120),
        prompt,
        runtimeMode:'full-access',
        ...(modelSelection?{modelSelection}:{}),
      });
      const sessionId=`t3:${created.threadId}`;
      if(staleSessionId)this.pageNotes.clearSendAttempt(note.id);
      this.pageNotes.setPageAgentSession(note.store,note.pageId,sessionId,claimToken);
      if(modelSelection)this.pageNotes.setPageAgentModel(note.store,note.pageId,modelSelection.provider,modelSelection.model);
      this.pageNotes.setSendAttempt(note.id,{to:sessionId,via:'page-agent',owner:null,text:prompt,humanAt,...(modelSelection?{modelSelection}:{})});
      return this.pageNotes.setDelivery(note.id,{to:sessionId,state:'queued',code:null,via:'page-agent',owner:null});
    }catch{
      return this.pageNotes.setDelivery(note.id,{to:staleSessionId??'',state:'blocked',code:'T3_SPAWN_FAILED',via:'page-agent',owner:null});
    }finally{
      if(this.pageAgentLocks.get(lockKey)===lock)this.pageAgentLocks.delete(lockKey);
      release();
    }
  }
  private async deliverNote(note:PageNote,humanAt:string,resuming=false):Promise<PageNote>{
    const saved=this.pageNotes.sendAttempt(note.id);
    let target:Awaited<ReturnType<BoardService['noteTarget']>>;
    try{target=await this.noteTarget(note.store,note.pageId,note.revision??undefined);}
    catch{return this.pageNotes.setDelivery(note.id,{to:saved?.to??'',state:saved?'uncertain':'blocked',code:'NOTE_PAGE_GONE',owner:saved?.owner});}
    if(!saved&&target.space!=='private'&&target.project!=='career'&&this.threadPrivate(note))return this.pageNotes.setDelivery(note.id,{to:'',state:'blocked',code:'NOTE_THREAD_PRIVATE',owner:null});
    if(!saved&&(note.store==='page'||note.store==='artifact')){
      const handled=await this.deliverToPageAgent(note,target,humanAt,resuming);
      if(handled)return handled;
    }
    const first=saved?{to:saved.to,via:saved.via,owner:saved.owner}:await this.routeNote(target);
    if(first.to===null)return this.pageNotes.setDelivery(note.id,{to:'',state:'blocked',code:first.code,owner:first.owner});
    const {route,result}=await this.sendNoteMessage(first,route=>noteMessage(target,note,this.pageNotes.thread(note.id),route,humanAt),note.id,humanAt,resuming);
    return this.pageNotes.setDelivery(note.id,route.to
      ?{to:route.to,state:result.state,code:result.code,via:route.via,owner:route.owner}
      :{to:'',state:'blocked',code:result.code,owner:route.owner});
  }
  /**
   * After a restart, a note he asked the agent about that a stop cut off. Within a day it goes now, under its own request, so it
   * runs once, and his act keeps its old time. Older, it says it did not go, so he can ask the agent himself. A Codex queue has no
   * memory of a request, so an unknown outcome is said there and not replayed.
   */
  async resumePageNotes(){
    await this.noteOutbox.resume();
    const since=Date.now()-NOTE_RESUME_MS;
    for(const note of this.pageNotes.undelivered()){
      try{
        const attempt=this.pageNotes.sendAttempt(note.id);
        const target=await this.noteTarget(note.store,note.pageId,note.revision??undefined),to=attempt?.to??target.creator??'';
        const humanAt=note.askedAt??note.createdAt;
        if(to.startsWith('codex:'))this.pageNotes.setDelivery(note.id,{to,state:'uncertain',code:'NOTE_SEND_INTERRUPTED',via:attempt?.via,owner:attempt?.owner});
        else if(!Number.isFinite(Date.parse(humanAt))||Date.parse(humanAt)<since)this.pageNotes.setDelivery(note.id,{to,state:attempt?'uncertain':'blocked',code:'NOTE_SEND_INTERRUPTED',via:attempt?.via,owner:attempt?.owner});
        else await this.deliverNote(note,humanAt,true);
      }catch{
        // Its page is gone, for example. It still says what happened.
        try{const attempt=this.pageNotes.sendAttempt(note.id);this.pageNotes.setDelivery(note.id,{to:attempt?.to??'',state:attempt?'uncertain':'blocked',code:'NOTE_SEND_INTERRUPTED',via:attempt?.via,owner:attempt?.owner});}catch{/* A restart tries again. */}
      }
    }
  }
  /** The page or document a record key names; a key for nothing is refused. */
  private recordEntry(key:string):{kind:'page';page:ReturnType<BoardService['pages']['get']>}|{kind:'artifact';artifact:ReturnType<ArtifactStore['summary']>}{
    const [store,...rest]=key.split(':'),id=rest.join(':');
    try{
      if(store==='page')return {kind:'page',page:this.pages.get(id)};
      if(store==='artifact')return {kind:'artifact',artifact:this.artifacts.summary(id)};
    }catch{/* Unknown below. */}
    throw new PageRecordError('RECORD_ENTRY_NOT_FOUND',404);
  }
  /** How he used one page or document. A page's notes by him are counted with it. */
  pageRecord(key:string):PageRecord{
    const entry=this.recordEntry(key);
    const mine=entry.kind==='page'?this.pageNotes.list(entry.page.id).filter(note=>note.author.kind==='owner'):null;
    return {...this.pageRecords.record(key),notes:mine?{comments:mine.filter(note=>note.kind==='comment'||note.kind==='reply').length,highlights:mine.filter(note=>note.kind==='highlight').length,lastAt:mine.map(note=>note.createdAt).sort().at(-1)??null}:null};
  }
  /** An act at the end of a page: the entry must exist. */
  recordAct<T>(raw:unknown,act:(raw:unknown)=>T):T{
    const {key,version}=OpenedInputSchema.strip().parse(raw);
    const entry=this.recordEntry(key);
    if(entry.kind==='page'){
      if(!entry.page.versions.some(item=>String(item.version)===version))throw new PageRecordError('RECORD_VERSION_NOT_FOUND',404);
    }else{
      try{this.artifacts.revision(entry.artifact.id,version);}catch{throw new PageRecordError('RECORD_VERSION_NOT_FOUND',404);}
    }
    return act(raw);
  }
  /** His last comment on a document. Sent: it goes to the session that registered the document, like a page note. */
  async addEndComment(raw:unknown):Promise<EndComment>{
    const comment=this.recordAct(raw,input=>this.pageRecords.addComment(input));
    return comment.send&&!comment.delivery?this.deliverEndComment(comment):comment;
  }
  async sendEndComment(id:string):Promise<EndComment>{
    const comment=this.pageRecords.sendLater(id);
    return comment.delivery?comment:this.deliverEndComment(comment);
  }
  private deliverEndComment(comment:EndComment):Promise<EndComment>{
    const pending=this.endCommentDeliveries.get(comment.id);
    if(pending)return pending;
    const delivery=this.dispatchEndComment(comment,new Date().toISOString()).finally(()=>this.endCommentDeliveries.delete(comment.id));
    this.endCommentDeliveries.set(comment.id,delivery);
    return delivery;
  }
  private async dispatchEndComment(comment:EndComment,humanAt:string):Promise<EndComment>{
    const entry=this.recordEntry(comment.key);
    if(entry.kind!=='artifact')return this.pageRecords.setDelivery(comment.id,{to:'',state:'blocked',code:'END_COMMENT_DOCUMENT_ONLY'});
    // Same rule as comments in the margin: private words never leave through a public document. A failed filing read fails closed.
    const filed=await this.noteTarget('artifact',entry.artifact.id,comment.version).catch(()=>null);
    const privateDoc=!filed||filed.space==='private'||filed.project==='career'||isCareerText(filed.title);
    if(!filed||(!privateDoc&&isCareerText(comment.text)))return this.pageRecords.setDelivery(comment.id,{to:'',state:'blocked',code:'END_COMMENT_PRIVATE'});
    // The recipient and title are the ones margin comments use: the latest owner, the commented version's title.
    const to=filed.creator;
    if(!to)return this.pageRecords.setDelivery(comment.id,{to:'',state:'blocked',code:'DOCUMENT_CREATOR_UNKNOWN'});
    const text=[`Owner left a last comment on your document "${filed.title}" (http://127.0.0.1:${this.runtime.port}/bibliotheque/${encodeURIComponent(entry.artifact.id)}?read=1), revision ${comment.version}.`,
      `Owner: ${comment.text}`,
      'Answer him first in one short sentence, in this chat: a document has no comment thread on the Board yet. Fix the document when the comment shows a gap.'].join('\n');
    const result=await this.sendQuestionAnswer(to,text,comment.id,humanAt).catch(()=>({state:'uncertain' as const,code:'END_COMMENT_SEND_UNCONFIRMED'}));
    return this.pageRecords.setDelivery(comment.id,{to,state:result.state,code:result.code??null});
  }
  /** After a restart, a last comment a stop cut off: it says so, and is not sent twice. */
  resumeEndComments(){
    for(const comment of this.pageRecords.undelivered()){
      try{this.pageRecords.setDelivery(comment.id,{to:'',state:'uncertain',code:'END_COMMENT_SEND_INTERRUPTED'});}catch{/* A restart tries again. */}
    }
  }
  /** The agent's name on its notes: its role, else its session's name. */
  private async noteAgent(provider:'claude'|'codex'|'gemini',nativeId:string):Promise<NoteAuthor>{
    const sessionId=`${provider}:${nativeId}`;
    const role=provider==='claude'?this.personalAgents.roleOf(nativeId):null;
    const native=role?null:await this.native.reference(sessionId).catch(()=>null);
    const name=role?PERSONAL_ROLE_LABEL[role]:native?.session.registration?.name??native?.session.nativeName??native?.session.title??(provider==='codex'?'Codex':provider==='gemini'?'Gemini':'Claude');
    return {kind:'agent',provider,sessionId,name:name.slice(0,120)};
  }
  private async resolveAgentReplyModel(
    author: Extract<NoteAuthor, { kind: 'agent' }>,
    store: NoteStore,
    pageId: string,
    rootId: string | null,
    explicitModel?: string | null,
  ): Promise<{ provider: string; model: string | null }> {
    const provider=author.provider;
    if(explicitModel?.trim())return {provider,model:explicitModel.trim()};
    const native=await this.native.reference(author.sessionId).catch(()=>null);
    if(native?.session.model)return {provider,model:native.session.model};
    if(store==='page'||store==='artifact'){
      const pref=this.pageNotes.getPageAgent(store,pageId);
      const isPageAgent=Boolean(pref.sessionId&&(pref.agentSessionId===author.sessionId||!pref.agentSessionId));
      if(isPageAgent&&pref.sessionId?.startsWith('t3:')){
        const hub=this.t3HubGetter?.();
        if(hub){
          const overview=await hub.overview().catch(()=>null);
          const thread=overview?.threads?.find(t=>t.id===pref.sessionId!.slice(3));
          if(thread?.model)return {provider:thread.provider||provider,model:thread.model};
        }
      }
      if(isPageAgent&&pref.model)return {provider:pref.provider||provider,model:pref.model};
    }
    if(rootId){
      const latestHuman=[...this.pageNotes.thread(rootId)].reverse().find(n=>n.author.kind==='owner'&&n.authorModel);
      if(latestHuman?.authorModel)return {provider:latestHuman.authorProvider||provider,model:latestHuman.authorModel};
    }
    return {provider,model:null};
  }
  /** board_page_notes: read the threads of a page or a document, or the ones waiting for this agent; reply, write a note, or edit one's own. */
  async agentPageNotes(source:{provider:'claude'|'codex'|'gemini'|'cli';sessionId:string|null},raw:unknown){
    if(source.provider==='cli'||!source.sessionId)throw new PageNotesError('NOTE_AGENT_SESSION_REQUIRED',403);
    const author=await this.noteAgent(source.provider,source.sessionId);
    const input=AgentNotesSchema.parse(raw);
    if('pageAgentToken' in input&&input.pageAgentToken&&author.kind==='agent'){
      this.pageNotes.bindPageAgentByToken(input.pageAgentToken,author.sessionId);
    }
    const base=`http://127.0.0.1:${this.runtime.port}`;
    // Without a store: a page when one has this id, else a document (an agent that wrote a document may give its id alone).
    const storeOf=(id:string,store?:NoteStore):NoteStore=>store??(this.pages.list().some(page=>page.id===id)?'page':this.artifacts.list().some(item=>item.id===id)?'artifact':'page');
    const placeOf=(id:string,store:NoteStore)=>{
      if(store==='note'){const note=this.boardNote(id);return {view:{id,store,title:note.text.split('\n')[0]||'Untitled note',version:note.revision,url:`${base}/notes/${encodeURIComponent(id)}`},version:note.revision,revision:null};}
      if(store==='source'){const meta=this.sourceLibrary.meta(id),current=meta.current??null,version=versionNumber(meta,current);return {view:{id,store,title:meta.title,version,revision:current,url:`${base}${sourcePath(id)}`},version,revision:current};}
      if(store==='page'){const page=this.pages.get(id);return {view:{id:page.id,store,title:page.title,version:page.latest.version,url:`${base}/artifacts/${encodeURIComponent(page.id)}`},version:page.latest.version,revision:null};}
      const artifact=this.artifacts.summary(id),version=this.documentVersion(id,artifact.revision);
      return {view:{id,store,title:artifact.title,version,revision:artifact.revision,url:`${base}/bibliotheque/${encodeURIComponent(id)}`},version,revision:artifact.revision};
    };
    if(input.action==='waiting')return {threads:this.pageNotes.awaiting(author.kind==='agent'?author.sessionId:'').map(thread=>({page:placeOf(thread[0].pageId,thread[0].store).view,thread}))};
    if(input.action==='read'){
      const store=storeOf(input.pageId,input.store),page=placeOf(input.pageId,store).view,notes:PageNote[]=[];
      // Feedback on a private page is read only by its maker and owner.
      for(const note of this.pageNotes.list(input.pageId,store)){
        if((note.kind==='feedback'||note.change)&&await this.feedbackPrivate(note)&&!(await this.mayHandleChange(note,author))&&!(await this.mayHandleFeedback(note,author)))continue;
        notes.push(note);
      }
      return {page,notes};
    }
    if(input.action==='reply'){
      const root=this.pageNotes.thread(input.noteId)[0],place=placeOf(root.pageId,root.store);
      const modelMeta=author.kind==='agent'?await this.resolveAgentReplyModel(author,root.store,root.pageId,root.id,input.model):undefined;
      return this.pageNotes.create(root.pageId,{requestId:input.requestId,pageVersion:place.version,kind:'reply',text:input.text,replyTo:root.id},author,{store:root.store,revision:place.revision},undefined,undefined,modelMeta);
    }
    if(input.action==='edit')return this.pageNotes.edit(input.noteId,{text:input.text},author);
    // #483: his open feedback by output kind, read before a new output of that kind; then one settle per feedback.
    if(input.action==='feedback'){
      // A private page's feedback is for its own maker and its owner only.
      const items:FeedbackItem[]=[];
      // #491: a change he asked for and the agent made (state fixed) is a lesson for the next output, never work to do: it comes with the open ones.
      const wanted=input.state??'open';
      const found=this.pageNotes.feedback({outputKind:input.outputKind,state:wanted==='open'?'all':wanted});
      for(const note of found){
        if(wanted==='open'&&!isOpenFeedback(note)&&!isFixedChange(note))continue;
        if(await this.feedbackPrivate(note)&&!(await this.mayHandleFeedback(note,author))&&!(await this.mayHandleChange(note,author)))continue;
        items.push(this.feedbackItem(note));
      }
      return {
      instruction:'Before you write a new output of this kind, read this feedback. Fix the skill or rule that made the fault, then settle each one once: action settle, settle {outcome: changed, text, rule, file} or {outcome: no-change, text: the reason}. He sees your line under his feedback. An item with state "fixed" is a change he asked for that an agent already made on that page (old and new version in `fixed`): it is a lesson for this output, not work to do. Do not settle it.',
      feedback:items,
      };
    }
    if(input.action==='settle'){
      // Only the owner of the output kind, the page's own maker, or its role settles; any other agent gets a refusal.
      const target=this.pageNotes.get(input.noteId);
      // #491: on a « Change it now » thread, `changed` with a version, or `declined`, settles the request; the rest settles feedback as before.
      const body=input.settle as {outcome?:unknown;rule?:unknown};
      if(target.change&&!target.replyTo&&(body.outcome==='declined'||(body.outcome==='changed'&&body.rule===undefined))){
        if(!(await this.mayHandleChange(target,author)))throw new PageNotesError('CHANGE_NOT_YOURS',403);
        const settle=ChangeSettleSchema.parse(input.settle);
        return this.pageNotes.settleChange(input.noteId,settle,settle.outcome==='changed'?this.changeTarget(target,settle):null,author,this.changeMeta(target));
      }
      if((target.kind==='feedback'||target.change)&&!(await this.mayHandleFeedback(target,author))&&!(target.change&&await this.mayHandleChange(target,author)))throw new PageNotesError('FEEDBACK_NOT_YOURS',403);
      return this.pageNotes.settleFeedback(input.noteId,FeedbackSettleSchema.parse(input.settle),author);
    }
    // #607: the Skills editor writes the evening review's summary, one line per cause; Today shows it under « Hier soir ».
    if(input.action==='review'){
      const held=author.kind==='agent'&&author.provider==='claude'?this.cardOwners.roleGrant(author.sessionId.slice('claude:'.length)).role?.name:undefined;
      if(held!=='editor')throw new PageNotesError('FEEDBACK_REVIEW_NOT_YOURS',403,'Only the Skills editor writes the evening review.');
      const run=this.feedbackReviews.writeSummary({day:input.day,causes:input.causes},id=>{try{return isOpenFeedback(this.pageNotes.get(id));}catch{return false;}});
      return {day:run.day,outcome:run.outcome,causes:run.summary};
    }
    // #491: the agent claims a change request. Only the page's agent, or whoever may handle feedback on it.
    if(input.action==='working'){
      const target=this.pageNotes.get(input.noteId);
      // #483: a feedback is claimed by whoever may settle it, with one line; the feedback stays open.
      if(target.kind==='feedback'&&!target.replyTo){
        if(!(await this.mayHandleFeedback(target,author)))throw new PageNotesError('FEEDBACK_NOT_YOURS',403);
        return this.pageNotes.startFeedback(input.noteId,author,input.text);
      }
      if(!target.change||target.replyTo)throw new PageNotesError('CHANGE_NOT_FOUND',404);
      if(!(await this.mayHandleChange(target,author)))throw new PageNotesError('CHANGE_NOT_YOURS',403);
      return this.pageNotes.startChange(input.noteId,author);
    }
    const store=storeOf(input.pageId,input.store),place=placeOf(input.pageId,store);
    const revision=store==='artifact'||store==='source'?(input.revision??place.revision!):null;
    if(input.video&&store!=='artifact')throw new PageNotesError('NOTE_VIDEO_NOT_FOUND',400);
    const anchor=input.video?{video:videoAnchor(this.artifacts,place.view.id,revision!,input.video)}:input.quote?{selector:input.quote}:null;
    const pageVersion=store==='source'?versionNumber(this.sourceLibrary.meta(place.view.id),revision):revision?this.documentVersion(place.view.id,revision):place.version;
    const modelMeta=author.kind==='agent'?await this.resolveAgentReplyModel(author,store,place.view.id,null,input.model):undefined;
    return this.pageNotes.create(place.view.id,{requestId:input.requestId,pageVersion,kind:input.kind,text:input.text,anchor,links:input.links},author,{store,revision},undefined,undefined,modelMeta);
  }
  /**
   * A repeat after a crash: the transport that took this request keeps it, whatever is available now. A bridge that took it and
   * left no receipt may have sent it, so it stays uncertain, and the native chat never sends it a second time. The same the other way.
   */
  private takenBy(target:string,requestId:string){
    const claim=this.store.sendClaim(requestId);
    if(claim)return {state:claim.result?.ok?'delivered' as const:'uncertain' as const,transport:'bridge' as const,receiptId:claim.result?.receiptId??requestId,code:claim.result?.ok?null:'SEND_PENDING'};
    return this.nativeChat.knows(target,requestId)?{state:'queued' as const,transport:'native-chat' as const,receiptId:requestId,code:null}:null;
  }
  /** An answer that waits for its thread has nothing left to do once it was read or its card closed. */
  private withdrawAnswer(request:InputRequest,collected:boolean){
    if(!request.answer || this.questionAnswers?.isBundled(request.id))return;
    const delivery=this.questionAnswers?.read(request.id);
    this.nativeChat?.withdraw(delivery?.target??request.asker.sessionId,delivery?sendIdOf(delivery):request.answer.requestId);
    // Same transaction: the row no longer says "queued" once its copy left the queue (6 November 2026).
    this.questionAnswers?.settleWithdrawn(request.id,collected);
  }
  /**
   * An agent relayed Owner's answer by hand (a peer message) because the Board could not send it. The Board marks it
   * delivered only when the asking chat's own record holds that relay after his answer, with his exact words and the question.
   */
  /**
   * His own paste names no card. It counts for this answer only if no other answer of his to the same chat has the same
   * words, and no other delivery already holds that row as its receipt. Otherwise the answer stays not delivered.
   */
  private unambiguous(target:string,questionId:string,whole:string,seen:AnswerLookup):AnswerLookup{
    if(!('found' in seen)||seen.found?.via!=='human')return seen;
    const receipt=seen.found.receiptId,words=whole.trim();
    const shared=this.attention.list().some(r=>r.id!==questionId&&r.asker.sessionId===target&&r.answer&&(r.answer.rendered.trim()===words||this.questionAnswers.read(r.id)?.receiptId===receipt));
    return shared?{unknown:'ANSWER_CHAT_AMBIGUOUS'}:seen;
  }
  async markAnswerDelivered(caller:Caller,id:string,input:{revision:number;quote:string},beforeWrite?:()=>void){
    const r=this.attention.get(id),answer=r.answer;
    if(!answer)throw new AttentionError('ANSWER_NOT_FOUND',404);
    if(answer.revision!==input.revision)throw new AttentionError('STALE_QUESTION',409);
    const quote=input.quote.trim(),rendered=answer.rendered.trim();
    // His exact words, long enough not to match by chance: eight characters, or the whole answer.
    if(!quote||!rendered.includes(quote)||quote.length<8&&quote!==rendered)throw new AttentionError('ANSWER_QUOTE_MISMATCH',400);
    const delivery=this.questionAnswers.read(id);
    if(!delivery)throw new AttentionError('ANSWER_DELIVERY_NOT_FOUND',404);
    if(delivery.state==='delivered')return this.decorateAnswer(r);
    const seen=this.unambiguous(delivery.target,id,rendered,await findAnswerInChat(this.runtime.home,delivery.target,{questionId:id,revision:answer.revision,quote,whole:rendered,after:answer.savedAt}));
    if('unknown' in seen)throw new AttentionError(seen.unknown,409);
    if(!seen.found)throw new AttentionError('ANSWER_RELAY_NOT_FOUND',404);
    beforeWrite?.();
    this.questionAnswers.markRelayed(id,{by:caller.sessionId,at:seen.found.at,quote,via:seen.found.via},seen.found.receiptId);
    return this.decorateAnswer(this.attention.get(id));
  }
  /** `humanAt`: when he last acted on this message. Null: it is not his act. A close of a Desktop process needs a recent one. */
  private async sendQuestionAnswer(target:string,text:string,requestId:string,humanAt:string|null,beforeQueue?:()=>boolean,modelSelection?:T3ModelSelection):Promise<AnswerSendResult> {
    const blocked=(code:string):AnswerSendResult=>({state:'blocked',transport:null,receiptId:null,code});
    if(this.runtime.demo)return blocked('ANSWER_DEMO');
    if(target.startsWith('t3:')){
      const hub=this.t3HubGetter?.();
      if(!hub)return blocked('T3_UNAVAILABLE');
      const threadId=target.slice(3).trim();
      if(!threadId)return blocked('NATIVE_ID_MISSING');
      try{
        await hub.sendMessage(threadId,{text,dispatchMode:'start_immediately',...(modelSelection?{modelSelection}:{})},requestId);
        return {state:'queued',transport:'native-chat',receiptId:requestId,code:null};
      }catch{return blocked('T3_SEND_FAILED');}
    }
    const identity=/^(codex|claude):([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(target);
    if(!identity)return blocked('NATIVE_ID_MISSING');
    // This only enqueues through the provider API. Its existing engine owns execution,
    // including delivery after an active turn and dispatch after a later native resume.
    if(identity[1]==='codex')return queueCodexAnswer(this.runtime.home,target,text,requestId);
    const taken=this.takenBy(target,requestId);if(taken)return taken;
    this.actionRetention.set(target,Date.now()+60_000);this.syncNativeRetention();
    const bridges=(await this.sessions()).filter(s=>s.source==='happier'&&s.provider===identity[1]&&s.nativeId===identity[2]&&s.capabilities.send);
    if(beforeQueue&&!beforeQueue())return blocked('ANSWER_ALREADY_COLLECTED');
    if(bridges.length>1)return blocked('NATIVE_OWNER_UNVERIFIED');
    if(bridges.length===1){
      const bridge=bridges[0];
      if(await this.bridge.identity(bridge.id)!==identity[2])return blocked('NATIVE_IDENTITY_CHANGED');
      if(beforeQueue&&!beforeQueue())return blocked('ANSWER_ALREADY_COLLECTED');
      const claim=this.store.claimSend(requestId,bridge.id,text);
      if(claim.conflict)return blocked('NATIVE_REQUEST_CONFLICT');
      if(!claim.claimed)return {state:claim.result?.ok?'delivered':'uncertain',transport:'bridge',receiptId:claim.result?.receiptId??requestId,code:claim.result?.ok?null:'SEND_PENDING'};
      const result=await this.bridge.send(bridge.id,text,requestId);this.store.finishSend(requestId,result);
      return {state:result.ok?'delivered':'uncertain',transport:'bridge',receiptId:result.receiptId??null,code:result.ok?null:'ANSWER_SEND_UNCONFIRMED'};
    }
    try{
      await this.nativeChat.acceptAnswer(target,{requestId,text},humanAt===null?null:Date.parse(humanAt),beforeQueue);
      return {state:'queued',transport:'native-chat',receiptId:requestId,code:null};
    }catch(error){
      if(error instanceof Error&&'code' in error)return blocked(String(error.code));
      throw error;
    }
  }
  async requests(readOnlyView=false) {
    const sources = this.runtime.demo ? [] : readOnlyView?this.nativeInputs.forView():await this.nativeInputs.read();
    return {requests:this.requestActions.reconcile(this.attention.list()).map(r=>({...this.decorateAnswer(r),waitingClient:r.waitingClient?{...r.waitingClient,connected:r.waitingClient.connected&&Date.now()-Date.parse(r.waitingClient.seenAt)<15000}:null})),
      incidents:this.inputDelivery.undelivered(),resolvedIncidents:this.inputDelivery.incidents(true).filter(incident=>incident.resolution),sources:[...sources,{provider:'board' as const,available:true,checkedAt:new Date().toISOString(),error:null}]};
  }
  async stampPageLead(id:string) {
    const key=catalogueKey('page',id);
    if(this.catalogueFacts.get(key)?.lead)return;
    const creator=pageCreator(this.pages.get(id));
    const sessions=await this.native.list().catch(()=>[]);
    const lead=leadOf(creator,sessions,this.mainAgents.snapshot().entries);
    if(lead)this.catalogueFacts.merge(key,{lead,source:'publish'});
  }

  /**
   * A card (not the safety net), open or answered, links this page: Owner sees it in the Inbox (#111). A link is an
   * `/artifacts/<id>` address anywhere in the card, or the page id in the card's `ticket.page` field (#443).
   */
  pageHasCard(pageId:string):boolean{
    return this.attention.list().some(r=>{
      if(r.pageGo)return false;
      const page=r.document?.ticket?.page;
      return linkedPageIds(r).includes(pageId)||page===pageId||!!page&&page.split(/[?#]/)[0]?.endsWith(`/artifacts/${pageId}`);
    });
  }
  /**
   * #111 safety net: a decision page published by an agent, with no card 5 minutes after its first version, shows in the
   * Inbox as « Ton go sur une page ». It runs each minute with the Board's jobs; tests call it directly.
   */
  sweepPageGo(now=Date.now()):string[]{
    const asked:string[]=[],since=Date.parse(this.pageGoStart());
    for(const page of this.pages.list()){
      // Only pages first published after the safety net started: an old decision never floods the Inbox.
      const first=Date.parse(page.createdAt);
      if(page.purpose!=='decide'||!page.creator||!(first>=since)||now-first<PAGE_GO_AFTER_MS||this.pageHasCard(page.id))continue;
      // #443: a page published to put a question in context waits for its own card; a replaced page is no longer asked.
      if(page.reason==='question'||this.catalogueFacts.get(catalogueKey('page',page.id))?.replacedBy)continue;
      const role=page.creator.provider==='claude'?this.personalAgents.roleOf(page.creator.sessionId):null;
      const card=this.attention.askPageGo({page:{id:page.id,title:page.title,version:page.latest.version},creator:`${page.creator.provider}:${page.creator.sessionId}`,observedAt:new Date(now).toISOString(),owner:role?PERSONAL_ROLE_LABEL[role]:page.project&&page.project!=='none'?page.project:null});
      if(card)asked.push(card.id);
    }
    return asked;
  }
  /**
   * The safety net's start, written once and kept. A database that already holds safety-net cards is the install where it
   * first ran: it starts at PAGE_GO_FIRST_RUN. Any other database starts at its first sweep.
   */
  pageGoStart(now=Date.now()):string{
    const db=this.store.db;
    db.exec('CREATE TABLE IF NOT EXISTS page_go_state(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    const row=db.prepare("SELECT value FROM page_go_state WHERE key='start'").get() as {value:string}|undefined;
    if(row)return row.value;
    const ran=this.attention.list().some(r=>r.pageGo);
    const start=ran?PAGE_GO_FIRST_RUN:new Date(now).toISOString();
    db.prepare("INSERT OR IGNORE INTO page_go_state VALUES('start',?)").run(start);
    return (db.prepare("SELECT value FROM page_go_state WHERE key='start'").get() as {value:string}).value;
  }
  /**
   * One-time cleanup at startup: removes the unanswered safety-net cards whose page was first published before the start.
   * An answered, closed or deleted card and every normal card stay. It records that it ran and does nothing again.
   */
  cleanupStalePageGo(now=Date.now()):string[]{
    const since=Date.parse(this.pageGoStart()),db=this.store.db;
    if(db.prepare("SELECT 1 FROM page_go_state WHERE key='cleanup-1'").get())return [];
    const stale=this.attention.list().filter(card=>{
      if(!card.pageGo)return false;
      try{return Date.parse(this.pages.get(card.pageGo.pageId).createdAt)<since;}catch{return false;}
    });
    // All deletes and the marker commit together, or nothing changes and the next start tries again (Sol, PR 207).
    const removed:string[]=[];
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare("SELECT 1 FROM page_go_state WHERE key='cleanup-1'").get()){db.exec('ROLLBACK');return [];}
      for(const card of stale)if(this.attention.removeOpenPageGo(card.id))removed.push(card.id);
      db.prepare("INSERT INTO page_go_state VALUES('cleanup-1',?)").run(JSON.stringify({at:new Date(now).toISOString(),removed:removed.length}));
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return removed;
  }
  startPageGoSweep(){
    try{this.cleanupStalePageGo();}catch{/* The next start tries again. */}
    if(this.runtime.demo||process.env.MASTER_BOARD_NO_JOBS)return;
    const sweep=()=>{try{this.sweepPageGo();}catch{/* The next minute reads again. */}};
    sweep();setInterval(sweep,60_000).unref();
  }
  publishCatalogueNeed(id:string,needs:CatalogueNeed|undefined){
    const key=catalogueKey('page',id),current=this.catalogueFacts.get(key)?.needs??null;
    if(needs===undefined&&current!==null)return undefined;
    const attention=this.catalogueNeeds.admit(key,needs??'nothing',current);
    const stored=this.catalogueFacts.merge(key,{needs:attention.needs,source:'publish'});
    return {...attention,needs:stored.needs??attention.needs};
  }
  /** The publishing credential gives access; the configured native role gives attribution and permission to rank. */
  async rankCatalogue(source:Pick<PageSource,'provider'|'sessionId'>,raw:unknown,recheck?:()=>void){
    if(source.provider!=='claude'||!source.sessionId||this.personalAgents.roleOf(source.sessionId)!=='coach'){
      throw new ServiceError('CATALOGUE_COACH_REQUIRED','Only the current Coach can order the reading list.',403);
    }
    const input=CatalogueRankSchema.parse(raw);
    const card=input.key.startsWith('input:')?this.attention.get(input.key):null;
    const entry=card?null:await this.catalogue.entry(input.key);
    if(!entry&&!card)throw new ServiceError('CATALOGUE_ENTRY_NOT_FOUND','This page is no longer listed.',404);
    if(entry?.space==='private')throw new ServiceError('CATALOGUE_ENTRY_PRIVATE','Private pages keep their own order.',403);
    // A role can change while catalogue sources are read. Check it again immediately before writing.
    if(this.personalAgents.roleOf(source.sessionId)!=='coach')throw new ServiceError('CATALOGUE_COACH_REQUIRED','The Coach conversation changed. Try from its current conversation.',403);
    try{recheck?.();}catch{throw new ServiceError('CATALOGUE_COACH_REQUIRED','The Coach turn ended. Try again from its next turn.',403);}
    const priority=this.catalogueNeeds.rank(input,{provider:source.provider,sessionId:source.sessionId,role:'coach'});
    return {key:input.key,priority};
  }
  /** Only a caller confirmed by native records or a managed-run capability reaches this stamp. */
  async knowledgeActor(caller:Caller):Promise<KnowledgeActor>{
    const match=/^(claude|codex|gemini):(.+)$/.exec(caller.sessionId);
    if(!match||!['confirmed-transcript','connection'].includes(caller.attribution))throw new KnowledgeChangeError('KNOWLEDGE_CALLER_UNCONFIRMED',403);
    const provider=match[1] as 'claude'|'codex'|'gemini',nativeSessionId=match[2];
    const role=provider==='claude'&&caller.sessionId===`claude:${caller.parent}`?this.personalAgents.roleOf(caller.parent):null;
    const native=role?null:await this.native.reference(caller.sessionId);
    const agentName=role?PERSONAL_ROLE_LABEL[role]:native?.session.registration?.name??native?.session.nativeName??native?.session.title??`${provider==='codex'?'Codex':provider==='gemini'?'Gemini':'Claude'} ${nativeSessionId}`;
    // The knowledge log knows the Coach and the Tutor as roles. The Skills editor writes under its name as an agent.
    return {role:role==='coach'||role==='tutor'?role:'agent',agentName:agentName.slice(0,180),provider,nativeSessionId};
  }
  writeKnowledge(actor:KnowledgeActor,raw:unknown){
    const input=KnowledgeWriteSchema.parse(raw);
    if(LIBRARY_ENTITY_KINDS.has(input.entity.kind)&&!this.knowledge.recorded(input.requestId))throw new KnowledgeChangeError('KNOWLEDGE_LIBRARY_COMMAND_REQUIRED',400);
    return this.knowledge.write(actor,input);
  }
  /** `ready` runs just before the write, after every asynchronous read here. It throws to stop a write that must wait. */
  /** The one outside-ticket reminder for a session, or null. A session that now holds an assignment gets nothing. */
  takeOutsideTicketNudge(sessionId:string){return this.runtime.demo?null:this.outsideTicket.take(sessionId,this.work.actives(sessionId).length>0);}
  private roleAnswersTold=new Map<string,Set<string>>();
  /**
   * #464: a Coach or Tutor chat that Claude Desktop holds gets no Board turn, so its role's answers wait. The answers
   * hook tells the role's current session once per answer, after its next tool call, that they are in its mailbox.
   * Cards an earlier session of the role asked are included. The answer text stays in board_mailbox.
   */
  async roleAnswersNotice(caller:Caller):Promise<{questionIds:string[];text:string}|null>{
    if(caller.sessionId!==`claude:${caller.parent}`)return null;
    // Only while Desktop holds the role: a Board turn or a free thread gets the role's wake, never this second notice.
    const role=this.personalAgents.holderOf(caller.parent);if(!role||!this.personalAgents.heldInClaudeDesktop(role))return null;
    const owner=await this.cardOwners.qualify(caller,true);
    const told=this.roleAnswersTold.get(caller.sessionId)??new Set<string>();
    const fresh=this.attention.unread(owner).filter(r=>r.origin==='board-tool'&&!told.has(`${r.id}:${r.answer!.revision}`));
    if(!fresh.length)return null;
    for(const r of fresh)told.add(`${r.id}:${r.answer!.revision}`);
    this.roleAnswersTold.set(caller.sessionId,told);
    const name=PERSONAL_ROLE_LABEL[role],earlier=fresh.filter(r=>r.asker.sessionId!==caller.sessionId).length;
    const lines=fresh.slice(0,10).map(r=>`- ${r.id}: ${(r.document?.title??r.text.split('\n')[0]).slice(0,120)}`);
    return {questionIds:fresh.map(r=>r.id),text:[`Owner answered ${fresh.length} card${fresh.length===1?'':'s'} of your role (${name})`
      +(earlier?`, ${earlier} of them asked by an earlier session of this role`:'')+'. Read them with board_mailbox, then settle each one.',...lines].join('\n')};
  }
  /** One board_work call: a thread comment (#374) or an assignment mutation. */
  async applyNativeWorkCall(caller:Caller,raw:unknown,ready?:()=>void):Promise<unknown>{
    const input=parseWorkCall(raw);
    return input.action==='comment'?this.commentWork(caller,input,ready):input.action==='validate'?this.validateWork(caller,input,ready):this.mutateNativeWork(caller,input,ready);
  }
  /**
   * #508 B: a reviewer or the coordinator records the result of the acceptance checks for a delivery marked `agent`.
   * `pass`: the ticket goes to the project's Done lane exactly as his own validation does (the sync moves it), marked as agent-validated.
   * `fail`: the delivery returns to its builder as a message on the ticket thread; nothing reaches Owner.
   */
  async validateWork(caller:Caller,input:WorkValidate,ready?:()=>void){
    const snapshot=await this.snapshot();
    const ticketId=input.assignmentId?this.work.get(input.assignmentId).ticketId:resolveWorkTicket(input.ticket!,[...snapshot.tickets,...this.workBoard.tickets()]).id;
    ready?.();
    const ticket=[...snapshot.tickets,...this.workBoard.tickets()].find(t=>t.id===ticketId);
    // A pass closes the ticket: it holds to the rules of a delivery (open cards) and to the lane the ticket had at delivery.
    const result=this.work.validate(input,caller.sessionId,ticketId,input.verdict==='pass'?{openCards:await this.openTicketCards(ticketId),lane:this.laneOfTicket(ticket)}:undefined);
    if(result.verdict.verdict==='fail'){
      const github=ticket?.source==='github'&&Boolean(ticket.repository)&&ticket.number!==null;
      const checks=(result.verdict.checks??[]).map(c=>`- ${c.check}: ${c.result}`).join('\n');
      // A message to the builder: it reaches its board_mailbox; the thread shows it with the ticket.
      this.thread.comment({action:'comment',requestId:input.requestId,ticket:ticketId,kind:'message',to:result.delivery.sessionId,
        text:`Returned by an agent. ${result.verdict.summary}${checks?`\n${checks}`:''}\nProof: ${result.verdict.proof.join(', ')}`.slice(0,4000)},caller.sessionId,ticketId,github);
    }
    this.workActivityView.invalidate();this.workView.invalidate();this.workStatus.trigger();this.ticketSync.trigger();
    return {requestId:input.requestId,ticketId,delivery:result.delivery.requestId,verdict:result.verdict.verdict,validatedBy:caller.sessionId,
      next:result.verdict.verdict==='pass'?'The ticket leaves To validate: the Board records it as validated by an agent. Owner can still reject it.':'The delivery returned to its builder; nothing reached Owner.'};
  }
  /**
   * #374: a spec note, a progress line or a message on the ticket thread. Any proven agent may write on a ticket it can
   * see (a local task stays its owner's); a message goes to an agent with an assignment on the ticket, in its mailbox,
   * and also in the role inbox of the Coach or the Tutor.
   */
  async commentWork(caller:Caller,input:ThreadComment,ready?:()=>void){
    const snapshot=await this.snapshot();
    const ticket=resolveWorkTicket(input.ticket,[...snapshot.tickets,...this.workBoard.tickets()]);
    this.workBoard.assertAgentOwner(ticket.id,caller.sessionId);
    let role:'coach'|'tutor'|null=null;
    if(input.to){
      if(input.to===caller.sessionId||!this.work.list().some(a=>a.ticketId===ticket.id&&a.sessionId===input.to))
        throw new WorkError('WORK_THREAD_RECIPIENT',400,'Name another agent with an assignment on this ticket.');
      const native=/^claude:([a-f0-9-]{36})$/i.exec(input.to);
      const found=native?this.personalAgents.roleOf(native[1]):null;
      // Explicit: a message to the Skills editor reaches its mailbox only, not a role inbox copy.
      role=found==='coach'||found==='tutor'?found:null;
    }
    ready?.();
    const github=ticket.source==='github'&&Boolean(ticket.repository)&&ticket.number!==null;
    const link=`http://127.0.0.1:${this.runtime.port}/work/item/${encodeURIComponent(ticket.id)}`;
    const db=this.store.db;db.exec('SAVEPOINT thread_comment');
    let result;
    try{
      result=this.thread.comment(input,caller.sessionId,ticket.id,github);
      if(result.created&&role)this.personalAgents.enqueueInTransaction(role,{type:'agent-message',source:'ticket-thread',key:result.entry.id,
        payload:{text:`A message on the ticket thread of "${ticket.title}" from ${caller.sessionId}:\n${input.text}\nTicket: ${link}\nAnswer on the thread with board_work action comment.`,ticketId:ticket.id}});
      db.exec('RELEASE thread_comment');
    }catch(error){db.exec('ROLLBACK TO thread_comment');db.exec('RELEASE thread_comment');throw error;}
    if(result.created&&role&&!this.runtime.demo&&!process.env.MASTER_BOARD_NO_JOBS){const r=role;queueMicrotask(()=>this.personalAgents.notify(r));}
    this.ticketSync.trigger();
    const entry=result.entry;
    return {entry:{id:entry.id,ticketId:entry.ticket_id,kind:entry.kind,at:entry.at},link,github:github?'mirrored as one issue comment':'Board only',
      ...(input.to?{deliveredTo:role?['board_mailbox','role inbox']:['board_mailbox']}:{})};
  }
  /** Agent names for the thread: the ticket's agents first, then every known conversation. */
  private threadNames(snapshot:WorkspaceSnapshot,work:WorkSnapshot){
    const names=new Map<string,string>();
    for(const s of snapshot.sessions)names.set(s.id,s.preferences?.titleOverride??s.nativeName??s.title??s.id);
    for(const t of work.tickets)for(const a of [...t.agents,...t.endedAgents,...t.returned??[]])names.set(a.sessionId,a.name);
    return (id:string|null)=>id?names.get(id)??'An agent':'Owner';
  }
  /** #374: the thread of one work item, in time order. */
  async ticketThread(ticketId:string):Promise<TicketThreadView>{
    const {snapshot,work}=await this.workActivitySnapshot(true);
    return {ticketId,entries:this.thread.list(ticketId,this.work.list(),this.threadNames(snapshot,work))};
  }
  /** #374: messages written to this session on ticket threads, read once from its mailbox. */
  private async threadMessages(sessionId:string):Promise<()=>ThreadMessage[]>{
    const {snapshot,work}=await this.workActivitySnapshot(true),names=this.threadNames(snapshot,work);
    const tickets=new Map([...snapshot.tickets,...this.workBoard.tickets()].map(t=>[t.id,t]));
    return ()=>this.thread.takeMessages(sessionId,id=>{const t=tickets.get(id);return t?`${t.repository&&t.number!==null?`${t.repository}#${t.number} `:''}${t.title}`:id;},
      id=>`http://127.0.0.1:${this.runtime.port}/work/item/${encodeURIComponent(id)}`,names);
  }
  /** #374: GitHub copies of thread entries, only for a GitHub ticket whose repository the Board reads completely. */
  private async mirrorThreads(snapshot:WorkspaceSnapshot,work:WorkSnapshot){
    const base=`http://127.0.0.1:${this.runtime.port}`;
    for(const id of this.thread.mirrorTickets()){
      const ticket=snapshot.tickets.find(t=>t.id===id);
      if(!ticket||ticket.source!=='github'||!ticket.repository||ticket.number===null)continue;
      const coverage=repositoryState(snapshot,ticket);
      if(coverage.stale||!coverage.complete||!coverage.projectsComplete)continue;
      const entries=this.thread.list(id,this.work.list(),this.threadNames(snapshot,work));
      const links={card:(card:string)=>`${base}/inbox/${encodeURIComponent(card)}`,item:`${base}/work/item/${encodeURIComponent(id)}`};
      await this.thread.mirror(id,ticket.repository,ticket.number,this.github,entry=>threadCommentBody(entry,links),entryId=>entries.find(e=>e.id===entryId));
    }
  }
  async mutateNativeWork(caller:Caller,raw:unknown,ready?:()=>void){
    const input=WorkMutationSchema.parse(raw) as WorkMutation,target=input.action==='start'?input.sessionId??caller.sessionId:this.work.get(input.assignmentId).sessionId;
    let actor:WorkActor={kind:'agent',sessionId:caller.sessionId,ref:caller.toolUseId};
    if(target!==caller.sessionId){
      const proof=isClaudeSubagent(target)?await claudeSubagentDelegation(this.runtime.home,caller.sessionId,target,id=>this.native.reference(id))
        :await (caller.sessionId.startsWith('claude:')?claudeDelegation:codexDelegation)(this.runtime.home,caller.sessionId,target);
      if(input.action==='start'&&!['implementer','reviewer'].includes(input.role??''))throw new WorkError('WORK_DELEGATION_ROLE_REQUIRED',400);
      const previous=input.action==='start'?this.work.active(target):this.work.get(input.assignmentId);
      if(previous&&(previous.source.kind!=='delegation'||previous.source.actorSessionId!==caller.sessionId))throw new WorkError('WORK_OWNER',403);
      actor={kind:'coordinator',sessionId:caller.sessionId,childSessionId:target,ref:caller.toolUseId,delegationEvidence:proof};
    }
    return this.mutateWork(input,actor,ready);
  }
  /** A ticket's Board lane as Inbox › Done reads it: a project status first, then the issue's state and status. */
  private laneOfTicket(ticket:Ticket|undefined):string|null{
    if(!ticket)return null;
    const columns=(ticket.projects??[]).map(item=>workColumn(item.status));
    return columns.includes('review')?'review':columns.length?(columns.every(column=>column==='done')?'done':columns[0])
      :ticket.issueState==='closed'?'done':ticket.status?.trim()&&!/^unknown$/i.test(ticket.status)?workColumn(ticket.status):null;
  }
  /** #508 B: after a delivery, record the ticket's lane; an `agent` delivery tells the coordinator and the active reviewers that it waits. */
  private async afterDelivery(ticketId:string,requestId:string,snapshot:WorkspaceSnapshot){
    const delivery=this.work.deliveries(ticketId).find(d=>d.requestId===requestId);
    if(!delivery)return;
    const ticket=[...snapshot.tickets,...this.workBoard.tickets()].find(t=>t.id===ticketId);
    this.work.noteDeliveryLane(requestId,this.laneOfTicket(ticket));
    if(delivery.validation?.by!=='agent')return;
    const github=ticket?.source==='github'&&Boolean(ticket.repository)&&ticket.number!==null;
    const to=[...new Set(this.work.list().filter(a=>a.ticketId===ticketId&&a.lifecycle==='active'&&(a.role==='coordinator'||a.role==='reviewer')&&a.sessionId!==delivery.sessionId).map(a=>a.sessionId))];
    for(const sessionId of to)this.thread.comment({action:'comment',requestId:`${requestId}:wait:${sessionId}`,ticket:ticketId,kind:'message',to:sessionId,
      text:'An agent delivery waits for validation: run the acceptance checks on the installed Board, then board_work validate.'} as never,delivery.sessionId,ticketId,github);
  }
  async mutateWork(raw:unknown,actor:WorkActor,ready?:()=>void){
    const input=WorkMutationSchema.parse(raw) as WorkMutation;
    const target=input.action==='start'?input.sessionId??actor.sessionId:this.work.get(input.assignmentId).sessionId;
    if(!target)throw new WorkError('WORK_SESSION_REQUIRED',400);
    if(actor.kind!=='human'&&target!==actor.sessionId&&!(actor.kind==='coordinator'&&target===actor.childSessionId))throw new WorkError('WORK_OWNER',403);
    const snapshot=await this.snapshot();
    const known=async(id:string)=>snapshot.sessions.some(s=>s.id===id)||!this.runtime.demo&&Boolean(await this.native.reference(id));
    if(input.action==='start'&&!await known(target))throw new WorkError('WORK_SESSION_NOT_FOUND',404);
    if(input.action==='declare'&&input.waitingOn&&!await known(input.waitingOn.sessionId))throw new WorkError('WORK_WAIT_TARGET',404);
    const delivers=input.action==='deliver'||input.action==='end'&&input.result?.delivered;
    const openCards=delivers?await this.openTicketCards(this.work.get(input.assignmentId).ticketId):[];
    ready?.();
    const ticket=input.action==='start'?resolveWorkTicket(input.ticket,[...snapshot.tickets,...this.workBoard.tickets()]):undefined;
    this.workBoard.assertAgentOwner(ticket?.id??this.work.get(input.assignmentId).ticketId,actor.sessionId);
    const receipt=this.work.mutate(input,actor,ticket,openCards,deviation=>{
      if(actor.kind==='human')throw new WorkError('WORK_OWNER',403);
      const assignment=this.work.get(input.assignmentId);
      const request=this.attention.askInTransaction({sessionId:actor.sessionId!,parent:actor.sessionId!.split(':')[1],toolUseId:actor.ref,attribution:'confirmed-transcript'}, {
        requestId:deviation.id,document:{schema:'board.question/1',format:'choose',purpose:'decision',title:'Ticket scope changed',
          comesFrom:assignment.ticket.title.slice(0,320),standsNow:'An important deviation appeared during implementation.',
          context:[{type:'text',md:`Fact: ${deviation.fact}\n\nChoice: ${deviation.choice}\n\nUndo: ${deviation.undo}`}],
          ask:'Keep this choice, or change the approach?',options:[{id:'keep',label:'Keep this choice'},{id:'change',label:'Change the approach'}],accepts:{text:true},
          ticket:{mode:'design',stakes:'blocker',subject:'Important deviation',ticket:deviation.ticketId,goal:'Resolve a change to the ticket goal.',answerUse:'Resume only the operation that depends on this decision.',competence:'core:system-design'}}});
      return request.id;
    });
    if(delivers)await this.afterDelivery(receipt.assignment.ticketId,input.requestId,snapshot);
    this.workStatus.trigger();this.ticketSync.trigger();return receipt;
  }
  /** Shared application path for synchronous and durably deferred native card operations. */
  async applyInputOperation(action:InputOperation,input:Record<string,unknown>,caller:Caller,ready:()=>void):Promise<unknown>{
    if(input.tokenHash!==undefined){
      const authorized=this.inputDelivery.authorizeOperationToken(String(input.questionId),String(input.tokenHash),caller);
      if(!('sessionId' in authorized))return authorized;
    }
    if(input.token!==undefined){
      // #596: a Gemini caller is itself, not Codex: a wrong provider fails the same-thread test and asks for a Codex transcript that does not exist.
      const provider=caller.sessionId.startsWith('claude:')?'claude' as const:caller.sessionId.startsWith('gemini:')?'gemini' as const:'codex' as const;
      const authorized=await this.inputDelivery.authorize(String(input.questionId),{provider,parentSessionId:caller.parent,toolUseId:caller.toolUseId},String(input.token),{action,input});
      if(!('sessionId' in authorized))return authorized;
      caller=authorized;
    }
    caller=await this.cardOwners.qualify(caller);
    if(action==='mailbox'){
      if(input.feedbackReply!==undefined)throw new AttentionError('FEEDBACK_REPLY_REMOVED',400,'feedbackReply was removed; card feedback and ratings now go to the evening review.');
      if(input.settle===undefined){
        // #374: messages from other agents on a ticket thread arrive here too, with a link to the ticket.
        const take=await this.threadMessages(caller.sessionId);
        ready();
        const mail=this.attention.mailbox(caller),ticketMessages=take();
        return ticketMessages.length?{...mail,ticketMessages,messageInstruction:'Messages from agents on your tickets. Answer on the ticket thread with board_work action comment (kind message, to: the sender).'}:mail;
      }
      ready();
      const v=z.object({questionId:z.string().min(1).max(160),receiptId:z.string().uuid(),state:z.enum(['applied','not-needed','needs-clarification']),note:z.string().max(1000).optional(),effectMatched:z.boolean().optional()}).strict().parse(input.settle);
      const settled=this.attention.settleAnswer(v.questionId,caller,v);
      const noNote=settled.answer?.outcome?.promisedEffect&&v.state==='applied'&&!v.note?.trim();
      return {questionId:settled.id,outcome:settled.answer!.outcome,
        ...(noNote?{warnings:['REVIEW_OUTCOME_NOTE_RECOMMENDED: specify in note what was actually changed so it can be verified against promisedEffect.']}:{})};
    }
    const id=z.string().min(1).max(160).parse(input.questionId);
    if(action==='cancel')return this.cancelQuestion(caller,id,z.string().trim().min(1).max(800).optional().parse(input.reason),ready);
    if(action==='link-answer'){
      const v=z.object({revision:z.number().int().min(1),nativeMessageId:z.string().min(1).max(200).optional(),quote:z.string().trim().min(3).max(2000).optional()}).parse(input);
      if(!v.nativeMessageId===!v.quote)throw new AttentionError('CHAT_MESSAGE_SELECTOR',400);
      return this.linkChatAnswer(caller,id,v,ready);
    }
    const viaTicket=input.ticket!==undefined;
    const document=viaTicket?ticketDocument(input.ticket):input.document;
    const revision=z.number().int().min(1).parse(input.revision);
    const existing=this.attention.assertOwner(id,caller);assertReviseAllowed(existing,revision,document,viaTicket);
    const refused=await this.coldReadCard({action:'revise',questionId:id,input:{...input,document} as CardLike,existing});
    if(refused)throw new ColdReaderRefusalError(refused);
    ready();return this.attention.revise(id,caller,revision,document,viaTicket);
  }
  /** Links your chat message to a card the calling agent asked. The board finds and checks the message in that agent's own conversation. */
  async linkChatAnswer(caller:Caller,id:string,input:{revision:number;nativeMessageId?:string;quote?:string},beforeWrite?:()=>void){
    caller=await this.cardOwners.qualify(caller);
    const r=this.attention.get(id);
    if(!ownsCard(caller,r.asker.sessionId,r.id,r.asker.role))throw new AttentionError('QUESTION_OWNER',403);
    // A sub-agent never receives Owner's messages; only a main conversation can link one.
    const known=await this.native.reference(caller.sessionId),main=known?null:await mainTranscript(this.runtime.home,caller.sessionId);
    const ref=known??(main?{session:{id:caller.sessionId,provider:main.provider,spawnedBy:main.child?{address:'conversation'}:undefined},path:main.path} as any:null);
    if(!ref)throw new AttentionError('CHAT_MESSAGE_NOT_FOUND',404);
    const message=await findHumanMessage(ref,r.revisedAt??r.askedAt,input);
    beforeWrite?.();
    const saved=this.attention.linkChatAnswer(id,caller,{revision:input.revision,message});this.ticketSync.trigger();return saved;
  }
  /** Only the proven owner, or the Board manager with proof that the Desktop conversation ended, may cancel a card. A card that holds an answer is refused (QUESTION_ALREADY_ANSWERED). */
  async cancelQuestion(caller:Caller,id:string,reason?:string,beforeWrite?:()=>void){
    caller=await this.cardOwners.qualify(caller);
    const r=this.attention.get(id);
    if(r.origin!=='board-tool'||r.kind==='permission')throw new AttentionError('QUESTION_OWNER',403);
    const owned=ownsCard(caller,r.asker.sessionId,r.id,r.asker.role);
    if(!owned){
      await this.syncAgentDirectory(true);
      if(this.boardManagerSession()!==caller.sessionId)throw new AttentionError('QUESTION_OWNER',403);
      if(!reason)throw new AttentionError('CANCEL_REASON_REQUIRED',400);
      if(!await this.cardOwners.isGone(r.asker.sessionId))throw new AttentionError('QUESTION_OWNER',403);
    }
    beforeWrite?.();this.managedInput.admit(caller);
    if(!owned&&this.boardManagerSession()!==caller.sessionId)throw new AttentionError('QUESTION_OWNER',403);
    // An agent cancel must never lose an answer. The owner's own Dismiss is a separate route and still closes the card.
    const held=this.attention.heldAnswer(id);
    if(held)throw new AttentionError('QUESTION_ALREADY_ANSWERED',409,alreadyAnsweredHint(held));
    const label=this.mainAgents.snapshot().entries.find(e=>e.sessionId===caller.sessionId)?.label??caller.sessionId;
    return this.attention.close(id,r.revision,r.contentHash,'source-cancelled',{closedBy:{sessionId:caller.sessionId,label},
      ...(owned&&caller.sessionId!==r.asker.sessionId?{continuedFrom:r.asker.sessionId}:{}),...(reason?{reason}:{})});
  }
  /** Cards on this ticket that a delivery must wait for: open decisions, Design and Build. An Understand card never blocks the work. */
  private async openTicketCards(ticketId:string):Promise<string[]>{
    const {snapshot,work}=await this.workActivitySnapshot();
    // A card you deleted is only hidden from the work view; it still counts here.
    const hidden=this.attention.list().filter(r=>r.disposition?.deletedAt&&requestTicketReferences(r,snapshot.tickets).links.some(l=>l.ticketId===ticketId)).map(r=>r.id);
    // A reported decision closed only by your next chat message is not an answer, so it still blocks; close it from the Inbox to lift it.
    return [...new Set([...(work.tickets.find(t=>t.ticket.id===ticketId)?.requests??[]).map(r=>r.id),...hidden])].filter(id=>{
      try{return holdsDelivery(this.attention.get(id));}catch{return true;}
    });
  }
  /** The night block's inputs: Artifacts and sources first added that day (work notes left out), Board-verified records, general-mechanism observations. */
  /**
   * #467: what a night item's `ref` names, in words: a page (and its step's heading), a source, a document, a wiki
   * entry (a tree topic), a course lesson. Null when the path names nothing. `private`: an observer gets neither the
   * path nor the title (#467 round 3): the Board's page rule (shared/catalogue.ts isLocalOnlyPage: career, `private` or
   * private space in its facts, a link from a private local project or its Home or audit, published `localOnly`), a
   * private source, a private document by its facts, or a career word in the title or the path (an id is a slug of a title).
   */
  nightOrigin(ref:string):{title:string;private:boolean}|null{
    let url:URL,parts:string[];
    try{url=new URL(ref,'http://board.local');parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);}catch{return null;}
    const step=url.hash.length>1?(()=>{try{return decodeURIComponent(url.hash.slice(1));}catch{return null;}})():null;
    const career=isCareerText(ref);
    const doc=(id:string|undefined)=>{if(!id)return null;try{const title=this.artifacts.summary(id).title;
      return {title,private:career||isCareerText(title)||privateByFacts(null,this.catalogueFacts.get(catalogueKey('artifact',id)))||!!this.store.workProjects.pageProjects().get(`artifact:${id}`)?.some(project=>project.private)};}catch{return null;}};
    try{
      switch(parts[0]){
        case 'artifacts':{
          const page=parts.length===2?this.pages.list().find(item=>item.id===parts[1]):undefined;if(!page)return null;
          let heading:string|null=null;
          if(step)try{heading=regionHeading(this.pages.html(page.id,page.latest.version).toString('utf8'),step);}catch{/* No heading: the page title alone. */}
          const homes=new Set<string>();
          for(const project of this.store.workProjects.snapshot().projects)if(project.private)
            for(const id of [this.store.workProjects.homePage(project.id),this.store.workProjects.auditPage(project.id)])if(id)homes.add(id);
          const hidden=career||isCareerText(page.title)||homes.has(page.id)||isLocalOnlyPage({project:page.project,localOnly:this.pages.declaredLocalOnlyCheck()(page.id)},
            this.catalogueFacts.get(catalogueKey('page',page.id)),this.store.workProjects.pageProjects().get(`page:${page.id}`));
          return {title:heading?`${page.title} · ${heading}`:page.title,private:hidden};
        }
        case 'sources':{if(parts.length!==2)return null;const meta=this.sourceLibrary.meta(parts[1]);return {title:meta.title,private:career||isCareerText(meta.title)||this.sources.hidden(parts[1],true)};}
        case 'bibliotheque':return parts.length===2?doc(parts[1]):null;
        case 'cours':return parts.length===3?doc(parts[2]):parts.length===2?doc(parts[1]):null;
        case 'apprendre':{
          if(parts[1]==='sources')return parts.length===4?doc(parts[3]):parts.length===3?doc(parts[2]):null;
          if(parts[1]!=='savoir'||parts.length!==3)return null;
          const view=this.library.tree(),topic=view.tree?.topics.find(item=>item.id===parts[2]||item.id===view.aliases[parts[2]]);
          return topic?{title:topic.title,private:career||isCareerText(topic.title)}:null;
        }
        default:return null;
      }
    }catch{return null;}
  }

  private async nightBlockInputs(day:string){
    const unavailable:string[]=[];
    const entries=await this.catalogue.read(undefined,{warm:false}).then(snapshot=>snapshot.entries,()=>{unavailable.push('artifacts');return [];});
    const learningRoot=configuredLearningRoot(this.runtime),ingest=readIngestMeta(learningRoot);
    const runWrite=this.store.db.prepare("SELECT 1 FROM artifact_run_writes w JOIN personal_agent_runs r ON r.id=w.run_id WHERE w.artifact_id=? AND w.revision=? AND r.role='tutor' LIMIT 1");
    const artifacts=nightArtifacts(entries,day,id=>{
      let current;try{current=this.artifacts.revision(id);}catch{return null;}
      if(!current.manifest.source)return null;
      let document:unknown=null;
      if(current.manifest.document)try{document=JSON.parse(this.artifacts.content(id,current.revision,current.manifest.document).bytes.toString('utf8'));}catch{/* No readable document: the ingest record decides. */}
      return {hasTutorSummary:sourceSummary({currentRevision:current.revision,ingest:ingest.get(id)??null,tutorWrote:Boolean(runWrite.get(id,current.revision)),stubBlock:hasStubBlock(document)})};
    });
    let records:ReturnType<typeof nightRecords>=[],observations:ReturnType<typeof nightObservations>=[];
    try{records=nightRecords(this.store.db,day);}catch{unavailable.push('records');}
    try{observations=nightObservations(this.store.db,day);}catch{unavailable.push('observations');}
    return {artifacts,records,observations,unavailable};
  }
  /** Run records of the routines for the Calendar: the Board's adapters, plus each night of the night block. */
  private async routineRuns(){
    const night=this.nightBlocks.runs().map(run=>({routineId:'night-block',name:'Tutor night block',runId:run.day,startedAt:run.queuedAt??run.scheduledAt,
      finishedAt:run.blockCreatedAt,day:run.day,outcome:run.outcome,outputUrl:run.blockId?'/#night-block':null,cause:run.cause,scheduledFor:run.scheduledAt}));
    return [...await this.workflows.calendarRuns(),...night];
  }
  private lastSignals:Map<string,string>|null=null;
  /** Each 5 minutes: what changed at work goes to the Coach's queue, and the filter decides if it wakes. Mail has no connector yet. */
  startWorkSignals(){
    if(this.runtime.demo||process.env.MASTER_BOARD_NO_JOBS)return;
    const look=async()=>{
      try{
        const {work}=await this.workActivitySnapshot(true),rows:WorkStateRow[]=[];
        for(const {ticket,agents,requests} of work.tickets){
          const ref=ticketLabel(ticket,configuredRepositories(this.runtime.config).length>1);
          for(const agent of agents)if(['needs-owner','blocked'].includes(agent.status))rows.push({key:`agent:${agent.assignmentId}`,line:`${ref} ${ticket.title}: ${agent.name} is ${agent.status}${agent.reason?`: ${agent.reason}`:''}`});
          for(const request of requests)if(request.status==='open'&&request.stakes==='blocker')rows.push({key:`card:${request.id}`,line:`${ref}: ${request.authorName} asks Owner: ${request.title}`});
        }
        for(const merge of this.workReconciler.moves())rows.push({key:`merge:${JSON.stringify(merge).slice(0,120)}`,line:`Merged or moved: ${JSON.stringify(merge).slice(0,300)}`});
        const {lines,next}=newSignals(this.lastSignals,rows);this.lastSignals=next;
        if(lines.length)this.personalAgents.enqueue('coach',{type:'work-signal',source:'board-signals',key:createHash('sha256').update(lines.join('\n')).digest('hex').slice(0,32),payload:{changes:lines.slice(0,20)}});
      }catch{/* The next look reads again. */}
      try{
        for(const late of overdueActions((await this.personal.learning()).today,Date.now())){
          try{this.personalAgents.enqueue('coach',{type:'plan-overdue',source:'board-plan',key:late.key,payload:late.payload});}catch{/* A retitled action keeps its first event. */}
        }
      }catch{/* The next look reads again. */}
    };
    const tend=()=>{for(const role of PERSONAL_ROLES)void this.personalAgents.tend(role).catch(()=>undefined);};
    void look();tend();setInterval(()=>{void look();tend();},5*60_000).unref();
  }
  /** #443: the « Nouveau » list, from the reads the Board already has. `ownerView` false: the observer's gate (#337). */
  async nouveauSnapshot(ownerView=true){
    const [{asked,sources},catalogue]=await Promise.all([this.workBoardAskedWith(ownerView),this.catalogue.read(undefined,{warm:false})]);
    const now=new Date(),since=new Date(now.getTime()-NOUVEAU_FIRST_DAYS*86_400_000).toISOString(),through=now.toISOString();
    // A ticket's lane as Inbox › Done reads it: a project status first, then the issue's state and status.
    const lanes=new Map(sources.tickets.map(ticket=>{
      const columns=(ticket.projects??[]).map(item=>workColumn(item.status));
      const lane=columns.includes('review')?'review':columns.length?(columns.every(column=>column==='done')?'done':columns[0])
        :ticket.issueState==='closed'?'done':ticket.status?.trim()&&!/^unknown$/i.test(ticket.status)?workColumn(ticket.status):null;
      return [ticket.id,lane] as const;
    }));
    const quiet=<T,>(read:()=>T,empty:T)=>{try{return read();}catch{return empty;}};
    return this.nouveau.snapshot({asked:asked.rows,cards:this.attention.list(),entries:catalogue.entries,deliveries:this.work.deliveries(),
      doneReads:this.inboxDone.snapshot().reads,assignments:this.work.list(),projects:this.store.workProjects.snapshot().projects,
      privateTickets:sources.privateTickets,privateSessions:sources.privateSessions,privatePages:sources.privatePages,ticketLane:id=>lanes.get(id)??null,
      replies:quiet(()=>this.pageNotes.answeredComments(since,through),[]),briefs:quiet(()=>this.news.resultsSince(since,through),[]),
      recalls:quiet(()=>this.workBrief.resultsSince(since,through),[]),merges:quiet(()=>this.workReconciler?.moves()??[],[]),practice:quiet(()=>{this.importPractice();return this.practice.lines();},[])},now);
  }
  private practiceImportedAt=0;
  /** #445: read every practice.json again, at most once a minute (the files are small and local). A broken file never stops a read. */
  importPractice(force=false){
    if(!force&&Date.now()-this.practiceImportedAt<60_000)return;
    this.practiceImportedAt=Date.now();
    try{this.practice.importAll(this.sourceLibrary);}catch(error){console.warn('[practice] import failed:',error instanceof Error?error.message:String(error));}
  }
  private nouveauListeners=new Set<(fingerprint:string)=>void>();
  private nouveauTimer:ReturnType<typeof setInterval>|null=null;
  private nouveauLast:string|null=null;
  private nouveauCheckedKey:string|null=null;
  private nouveauCheckedAt=0;
  private nouveauInflight:Promise<void>|null=null;
  private nouveauPollKey(){
    return `${this.viewVersion()}|${this.pages.stamp()}|${this.github.lastFetchedAt}`;
  }
  /** Reads the list again now; a change of what is unseen calls each listener with the new fingerprint. */
  async pokeNouveau(force=false){
    if(!this.nouveauListeners.size)return;
    const key=this.nouveauPollKey(),now=Date.now();
    // Skip full workspace + catalogue + workBoard rebuild every 3 s when no domain/page/GitHub state changed.
    if(!force&&this.nouveauCheckedKey===key&&now-this.nouveauCheckedAt<30_000)return;
    if(this.nouveauInflight)return this.nouveauInflight;
    this.nouveauInflight=(async()=>{
      try{
        const next=nouveauFingerprint(await this.nouveauSnapshot());
        this.nouveauCheckedKey=key;this.nouveauCheckedAt=Date.now();
        if(next===this.nouveauLast)return;
        this.nouveauLast=next;for(const call of this.nouveauListeners)call(next);
      }catch{/* The next look reads again. */}
    })().finally(()=>{this.nouveauInflight=null;});
    return this.nouveauInflight;
  }
  /**
   * #443: calls back when what « Nouveau » shows changes, so the bell moves within 5 s of a new ticket, page, task or card.
   * It checks cheap state keys every 3 s while a Board page listens to `/api/live`, and only rebuilds when state changed (or every 30 s).
   */
  onNouveauChange(listener:(fingerprint:string)=>void){
    this.nouveauListeners.add(listener);
    if(!this.nouveauTimer){this.nouveauTimer=setInterval(()=>{void this.pokeNouveau();},NOUVEAU_POLL_MS);this.nouveauTimer.unref?.();}
    return ()=>{this.nouveauListeners.delete(listener);if(!this.nouveauListeners.size&&this.nouveauTimer){clearInterval(this.nouveauTimer);this.nouveauTimer=null;this.nouveauLast=null;this.nouveauCheckedKey=null;this.nouveauCheckedAt=0;}};
  }
  private pagePatchListeners=new Set<(event:PagePatchBroadcast)=>void>();
  /** Subscribes to surgical live block-patch commits (board_document patch_block & Clicky live commit) for zero-reload DOM sync. */
  onPagePatch(listener:(event:PagePatchBroadcast)=>void){
    this.pagePatchListeners.add(listener);
    return ()=>{this.pagePatchListeners.delete(listener);};
  }
  private probeListeners=new Set<(event:ProbeBroadcastEvent)=>void>();
  onProbeUpdate(listener:(event:ProbeBroadcastEvent)=>void){
    this.probeListeners.add(listener);
    return ()=>{this.probeListeners.delete(listener);};
  }
  emitProbeUpdate(event:ProbeBroadcastEvent){
    for(const listener of this.probeListeners)try{listener(event);}catch{/* Ignore closed listener */}
  }
  private rewriteTraceListeners=new Set<(event:{artifactId:string;traceId:string;status:RewriteTraceStatus})=>void>();
  onRewriteTrace(listener:(event:{artifactId:string;traceId:string;status:RewriteTraceStatus})=>void){
    this.rewriteTraceListeners.add(listener);
    return ()=>{this.rewriteTraceListeners.delete(listener);};
  }
  emitRewriteTrace(event:{artifactId:string;traceId:string;status:RewriteTraceStatus}){
    for(const listener of this.rewriteTraceListeners)try{listener(event);}catch{/* Ignore closed listener */}
  }
  emitPagePatch(event:PagePatchBroadcast){
    for(const call of [...this.pagePatchListeners]){try{call(event);}catch{/* never break other listeners */}}
  }
  private liveListeners=new Set<()=>void>();
  private stopWatchingPresence:(()=>void)|null=null;
  /** Calls back when a conversation's real state changes. The folder is watched only while a page listens. */
  onLiveChange(listener:()=>void){
    this.liveListeners.add(listener);
    if(!this.stopWatchingPresence&&!this.runtime.demo)this.stopWatchingPresence=watchClaudePresence(this.runtime.home,()=>{
      // Presence flips affect workspace/work views only; never nuke unrelated cached pages (today, catalogue, requests, library).
      this.workspaceView.invalidate();this.workActivityView.invalidate();this.workView.invalidate();
      this.payloads.invalidatePrefix('workspace');this.payloads.invalidatePrefix('work');
      for(const call of this.liveListeners)call();
    });
    return ()=>{this.liveListeners.delete(listener);if(!this.liveListeners.size){this.stopWatchingPresence?.();this.stopWatchingPresence=null;}};
  }
  private async workActivitySnapshot(readOnlyView=false){
    if(readOnlyView)return this.workActivityView.get();
    return this.buildWorkActivitySnapshot(false);
  }
  private async buildWorkActivitySnapshot(readOnlyView:boolean){
    const snapshot=await (readOnlyView?this.workspaceView.get():this.snapshot()),view=readOnlyView&&!this.runtime.demo?this.codexActivity.forView(snapshot.sessions):null,codex=this.runtime.demo?[]:view?view.observations:await this.codexActivity.read(snapshot.sessions),at=new Date().toISOString();
    const assignments=this.work.list();
    const presence=this.runtime.demo?[]:presenceObservations(await readClaudePresence(this.runtime.home),[...new Set([...snapshot.sessions.map(session=>session.id),...assignments.map(item=>item.sessionId)])],new Date(at),WORK_OBSERVATION_MAX_AGE_MS);
    const work=this.projectWork(snapshot,assignments,[...this.nativeChat.workObservations(at),...this.coordination.workObservations(at),...codex,...presence],at,this.work.claimEnds());
    const deviationsByTicket=this.work.deviationsByTicket();
    const deliveriesByTicket=this.work.deliveriesByTicket();
    const toolsBySession=this.work.allTools(BOARD_TOOLS_VERSION);
    let requestsById:Map<string,InputRequest>|null=null;
    for(const row of work.tickets){
      const devs=deviationsByTicket.get(row.ticket.id);
      row.deviations=devs?devs.map(d=>{
        if(!d.cardId)return d;
        requestsById??=new Map(this.attention.list().map(r=>[r.id,r]));
        const r=requestsById.get(d.cardId);
        if(!r)return d;
        return {...d,cardState:r.answer||r.chatAnswer||r.conversationAnswer?'answered' as const:r.closed?'closed' as const:'open' as const};
      }):[];
      for(const a of [...row.agents,...row.endedAgents,...row.returned??[]])a.tools=toolsBySession.get(a.sessionId);
      // #508 B: who validates the latest delivery, what he must look at, and an agent's verdict.
      const last=deliveriesByTicket.get(row.ticket.id)?.at(-1);
      if(last){
        const name=(id:string)=>[...row.agents,...row.endedAgents].find(a=>a.sessionId===id)?.name??null;
        row.validation={by:last.validation?.by??'owner',look:last.validation?.look??null,state:last.verdict?last.verdict.verdict==='pass'?'validated':'returned':'pending',at:last.at,
          verdictAt:last.verdict?.at??null,validator:last.verdict?name(last.verdict.sessionId):null,summary:last.verdict?.summary??null};
      }
    }
    for(const {agents} of work.tickets)for(const agent of agents)if(agent.retiredDeclaration?.cause==='session-activity')this.work.noteClaimEnd(claimKey(agent.assignmentId,agent.retiredDeclaration.declaration.since),agent.retiredDeclaration.evidence);
    return {snapshot,work:{...work,...(snapshot.discoveryPending||view?.pending?{discoveryPending:true}:{})}};
  }
  /** Advisory transport version, attributed only after native caller proof. No loaded version is invented for silent sessions. */
  async observeWorkTools(identity:ToolIdentity,reported:string|undefined){
    if(reported!==undefined&&!/^\d+\.\d+\.\d+$/.test(reported))return;
    try{const caller=await confirmCaller(this.runtime.home,identity);this.work.noteTools(caller.sessionId,reported??null);this.workActivityView.invalidate();this.workView.invalidate();}catch{/* Unconfirmed calls grant no attribution. */}
  }
  workSnapshot(){return this.workView.get();}
  /** #193: what a local project home reads. Tasks from both stores; page metadata only, never a body. */
  projectSources():import('./work-projects').ProjectSources{
    let pages:Map<string,import('../shared/pages').PageSummary>|null=null;
    // #286: the Audit line names who published the latest version ("Coach", a main agent's label).
    const author=(page:import('../shared/pages').PageSummary)=>{
      const by=pageAuthor(page.latest.source)?.sessionId??(page.creator?`${page.creator.provider}:${page.creator.sessionId}`:null);
      return by?this.planDeps().agentName(by):null;
    };
    // One read of each task store per sources object: a parent's home reads them again for each sub-project (#339).
    let tasks:ReturnType<typeof this.store.tasks>|null=null,todos:ReturnType<typeof this.workBoard.list>|null=null;
    return {tasks:()=>(tasks??=this.store.tasks()),todos:()=>(todos??=this.workBoard.list()),obsolete:()=>this.workBoard.obsoleteRows(),closed:()=>this.workBoard.closedRows(),
      now:id=>{const now=this.store.plans.get(id).now;return now?{text:now.text,who:now.who}:null;},plan:id=>this.store.plans.get(id),page:id=>{
      if(id.startsWith('artifact:')){
        const artId=id.slice('artifact:'.length);
        try{
          if(this.artifacts.isDeleted(artId))return null;
          const art=this.artifacts.summary(artId);
          return {title:art.title,updatedAt:art.registeredAt,read:true,note:null,author:null};
        }catch{return null;}
      }
      const bare=id.startsWith('page:')?id.slice('page:'.length):id;
      pages??=new Map(this.pages.list().map(page=>[page.id,page]));
      const page=pages.get(bare);
      return page?{title:page.title,updatedAt:page.updatedAt,read:page.read,note:page.latest.note??null,get author(){return author(page);}}:null;
    }};
  }
  /** What a Work item page reads and writes (15/11): each title and body stays in its own store. */
  workItemDeps():WorkItemDeps{
    const sources=this.projectSources();
    return {items:this.workItems,tasks:()=>this.store.tasks(),todos:()=>this.workBoard.list(),page:sources.page,
      github:async()=>{const view=await this.workspaceView.get();return {tickets:view.tickets.filter(ticket=>ticket.source==='github'),fetchedAt:view.fetchedAt??null};},
      writeTask:(id,change,expected)=>this.store.writeTask(id,change,expected),
      renameTodo:(row,title)=>this.workBoard.write({action:'update',requestId:randomUUID(),id:row.id,expectedRevision:row.revision,title},this.notes),
      issues:this.github};
  }
  /** Link a page, an absolute file path or a URL to a local project (id or slug). A page must exist. */
  linkProject(ref:string,input:{kind:'page'|'file'|'url';ref:string;title?:string},addedBy:string){
    const project=this.store.workProjects.find(ref);
    if(!project)throw new WorkProjectError('PROJECT_NOT_FOUND',404);
    let pageTitle:string|undefined;
    if(input.kind==='page'){
      const page=this.projectSources().page(input.ref.trim());
      if(!page)throw new WorkProjectError('PAGE_NOT_FOUND',404);
      pageTitle=page.title;
    }
    return this.store.workProjects.addLink(project.id,input,addedBy,pageTitle);
  }
  /** #275: what a project page's and the Learning page's six sections read. */
  planDeps():PlanViewDeps{
    let todos:import('../shared/work-board').BoardRequest[]|null=null;
    let projectsSnap:ReturnType<typeof this.store.workProjects.snapshot>|null=null;
    let hiddenSet:Set<string>|null=null;
    let requestsList:InputRequest[]|null=null;
    let assignmentsList:ReturnType<typeof this.work.list>|null=null;
    let rolesObj:{coach:string|null;tutor:string|null}|null=null;
    let mainAgentEntries:ReturnType<typeof this.mainAgents.snapshot>['entries']|null=null;
    let mainProj:string|null|undefined=undefined;
    const homes=new Map<string,import('../shared/work-projects').ProjectHome>();
    let sharedSources:ReturnType<typeof this.projectSources>|null=null;
    const snap=()=>(projectsSnap??=this.store.workProjects.snapshot());
    return {plans:this.store.plans,project:ref=>snap().projects.find(p=>p.id===ref||p.slug===ref)??this.store.workProjects.find(ref),
      projects:()=>snap().projects,
      hidden:()=>(hiddenSet??=new Set(snap().hiddenIds)),
      home:id=>{
        let h=homes.get(id);
        if(!h){
          sharedSources??=this.projectSources();
          h=this.projectHome(id,sharedSources);
          homes.set(id,h);
        }
        return h;
      },
      requests:()=>(requestsList??=this.attention.list()),
      todos:()=>(todos??=this.workBoard.list()),
      assignments:()=>(assignmentsList??=this.work.list()),
      roles:()=>(rolesObj??=(()=>{const all=this.personalAgents.all();return {coach:all.find(a=>a.role==='coach')?.nativeId??null,tutor:all.find(a=>a.role==='tutor')?.nativeId??null};})()),
      agentName:raw=>{
        const sessionId=raw.replace(/^(?:claude|codex):/,'');
        const role=this.personalAgents.roleOf(sessionId);
        if(role)return PERSONAL_ROLE_LABEL[role];
        mainAgentEntries??=this.mainAgents.snapshot().entries;
        return mainAgentEntries.find(entry=>entry.sessionId===sessionId||entry.sessionId===raw)?.label??'Agent';
      },
      mainProject:()=>(mainProj!==undefined?mainProj:(mainProj=this.news.preferences().mainProject??null)),
      now:()=>new Date()};
  }
  /** #449: Today's « Ce qu'il te reste » and « Reprendre où tu t'es arrêté » (server/today-left.ts). */
  /** `ownerPage` (#478): the read comes from his own Board page, so private titles come unmasked (the page masks them). */
  async todayLeft(ownerView=true,ownerPage=false){
    // The Work lists' sources and privacy gate: the same private pages, tickets and sessions as Work and « Nouveau ».
    const sources=await this.workBoardSources(ownerView),snapshot=this.workBoard.snapshot(sources,{});
    return todayLeft({...this.planDeps(),rows:snapshot.rows,privateRows:this.privateProjectRowIds(),
      privatePages:sources.privatePages,privateTickets:sources.privateTickets,privateSessions:sources.privateSessions,
      unfinishedPages:()=>this.pages.unfinished(),savedDrafts:()=>this.attention.savedDrafts(),observer:!ownerView,owner:ownerView&&ownerPage});
  }
  /** The to-do ids of private local projects (Today masks their titles). */
  private privateProjectRowIds(){
    const hidden=new Set(this.store.workProjects.snapshot().projects.filter(project=>project.private).map(project=>project.id));
    if(!hidden.size)return new Set<string>();
    const sources=this.projectSources();
    return new Set([...hidden].flatMap(id=>this.store.workProjects.tasks(id,sources).map(task=>task.id)));
  }
  planView(ref:string){return planView(ref,this.planDeps());}
  planCards(){return planCards(this.planDeps());}
  /** #458: what links to a page or a project (« Lié depuis »). One index per service: page texts are read once per version. */
  private backlinkIndex:BacklinkIndex|null=null;
  linkedFrom(target:BacklinkTarget){
    this.backlinkIndex??=new BacklinkIndex({projects:()=>this.store.workProjects.snapshot().projects,links:()=>this.store.workProjects.links(),
      slots:id=>[this.store.workProjects.homePage(id),this.store.workProjects.auditPage(id)],plan:id=>this.store.plans.get(id),
      pages:()=>{
        // The Board's page rule (shared/catalogue.ts isLocalOnlyPage): career, `private: true` or private space in its
        // facts, a link from a private local project (or its Home or audit), or published `localOnly`.
        const linked=this.store.workProjects.pageProjects(),declared=this.pages.declaredLocalOnlyCheck(),hidden=new Set<string>();
        for(const project of this.store.workProjects.snapshot().projects)if(project.private)
          for(const id of [this.store.workProjects.homePage(project.id),this.store.workProjects.auditPage(project.id)])if(id)hidden.add(id);
        return this.pages.list().map(page=>({id:page.id,title:page.title,sha256:page.latest.sha256,
          private:hidden.has(page.id)||isLocalOnlyPage({project:page.project,localOnly:declared(page.id)},this.catalogueFacts.get(catalogueKey('page',page.id)),linked.get(`page:${page.id}`))}));
      },
      port:this.runtime.port,
      html:sha=>this.pages.blob(sha)});
    return this.backlinkIndex.linkedFrom(target);
  }
  /** A project home with each uploaded file's Board address (an image shows as a picture). */
  projectHome(ref:string,sources=this.projectSources()){
    const home=this.store.workProjects.home(ref,sources);
    const folder=projectUploadDir(this.runtime.dataDir,home.project.id);
    return {...home,linkedFrom:this.linkedFrom({kind:'project',id:home.project.id}),files:home.files.map(file=>file.path.startsWith(folder+'/')
      ?{...file,upload:`/api/work/projects/${encodeURIComponent(home.project.id)}/uploads/${encodeURIComponent(file.path.slice(folder.length+1))}`}:file)};
  }
  /**
   * #275 Start: the page's NOW becomes one To-dos row in progress. A shared step (Learning's `sameAs`) starts the
   * project's own row: one task for both pages. A second Start reuses the row.
   */
  startNow(ref:string,requestId:string){
    const deps=this.planDeps();
    const {owner}=planOwner(ref,deps);
    const own=this.store.plans.get(owner);
    const target=own.now?.sameAs?planOwner(own.now.sameAs,deps).owner:owner;
    const plan=this.store.plans.get(target);
    if(!plan.now)throw new PlanError('PLAN_NO_NOW',404);
    const rows:import('../shared/work-board').BoardRequest[]=this.workBoard.list();
    let row:import('../shared/work-board').BoardRequest|undefined=plan.now.taskId?rows.find(todo=>todo.id===plan.now!.taskId):undefined;
    if(!row){
      const created=this.workBoard.write({action:'create',requestId,title:plan.now.text.slice(0,600),due:parisDayOf(new Date()),projectId:target===LEARNING_PLAN?null:target},this.notes);
      row=created;
      this.store.plans.apply(target,{now:{...plan.now,taskId:created.id}},plan.revision,'owner');
    }
    if(row.state==='todo')row=this.workBoard.write({action:'update',requestId:randomUUID(),id:row.id,expectedRevision:row.revision,state:'in-progress'},this.notes);
    this.store.plans.log(owner,{who:'You',actor:'owner',text:`Started: ${plan.now.text}`});
    return {taskId:row.id,state:row.state,link:plan.now.link??null,view:this.planView(ref)};
  }
  /** #275 Done on NOW: ticks its To-dos row, like a tick on the to-do itself. */
  finishNow(ref:string){
    const deps=this.planDeps();
    const {owner}=planOwner(ref,deps);
    const own=this.store.plans.get(owner);
    const target=own.now?.sameAs?planOwner(own.now.sameAs,deps).owner:owner;
    const now=this.store.plans.get(target).now;
    const row=now?.taskId?this.workBoard.list().find(todo=>todo.id===now.taskId):undefined;
    if(!now||!row)throw new PlanError('PLAN_NOT_STARTED',409);
    if(row.state!=='done')this.workBoard.write({action:'update',requestId:randomUUID(),id:row.id,expectedRevision:row.revision,state:'done'},this.notes);
    this.store.plans.log(owner,{who:'You',actor:'owner',text:`Done: ${now.text}`});
    return this.planView(ref);
  }
  /** #275 add bar: a file or a photo he adds stays in the Board's data folder and is linked like any file. */
  async uploadToProject(ref:string,raw:unknown){
    const project=this.store.workProjects.find(ref);
    if(!project)throw new WorkProjectError('PROJECT_NOT_FOUND',404);
    const saved=await saveProjectUpload(this.runtime.dataDir,project.id,raw);
    return this.store.workProjects.addLink(project.id,{kind:'file',ref:saved.path,title:saved.title},'owner');
  }
  uploadPath(ref:string,name:string){
    const project=this.store.workProjects.find(ref);
    if(!project)return null;
    const folder=projectUploadDir(this.runtime.dataDir,project.id);
    const path=`${folder}/${name}`;
    return this.store.workProjects.links(project.id).some(link=>link.kind==='file'&&link.ref===path)?path:null;
  }
  /** #286: a linked file or folder as the project page previews it. Only a path the project links. */
  previewProjectFile(ref:string,linkId:string){
    return previewFile(linkedFile(this.store.workProjects,ref,FileTargetSchema.parse({linkId})));
  }
  /** #325: a linked `.csv` as a table. Only a path the project links. */
  projectCsvTable(ref:string,linkId:string){
    return readCsvTable(linkedFile(this.store.workProjects,ref,FileTargetSchema.parse({linkId})));
  }
  /** #325: changes cells of one row of a linked `.csv`, if the file on disk is still the one he read. */
  writeProjectCsv(ref:string,raw:unknown){
    const linkId=z.object({linkId:z.string().uuid()}).passthrough().parse(raw).linkId;
    return writeCsvCells(linkedFile(this.store.workProjects,ref,{linkId}),raw);
  }
  /** #286: shows a linked file or folder in Finder. Never opens it. */
  async revealProjectFile(ref:string,raw:unknown){
    const file=linkedFile(this.store.workProjects,ref,FileTargetSchema.parse(raw));
    await this.revealPath(file.real);
    return {revealed:true,linkId:file.linkId};
  }
  /** Local projects with their counts across both task stores. */
  /** #339: one parent per local project (null removes it). The work index reads the relation at once. */
  relateProject(ref:string,parent:string|null){
    const project=this.store.workProjects.setParent(ref,parent);
    this.workActivityView.invalidate();this.workView.invalidate();this.payloads.invalidate();
    return project;
  }
  workProjectsWithCounts(){
    const snapshot=this.store.workProjects.snapshot(),counts=this.store.workProjects.counts(this.projectSources()),tree=this.store.workProjects.treeCounts(counts);
    return {...snapshot,projects:snapshot.projects.map(project=>({...project,counts:counts.get(project.id)!,treeCounts:tree.get(project.id)!}))};
  }
  /** `ownerView`: the owner's own page, never an observer (see WorkBoardSources.ownerView). */
  async workBoardSnapshot(filters:WorkBoardFilters={},ownerView=false){
    return this.workBoard.snapshot(await this.workBoardSources(ownerView),filters);
  }
  /** #337: Work › Asked, through the same sources and privacy gate as the Work lists. */
  async workBoardAsked(ownerView=false){return (await this.workBoardAskedWith(ownerView)).asked;}
  /** The Asked rows and the sources they came from (#443 « Nouveau » reads the same privacy sets). */
  private async workBoardAskedWith(ownerView:boolean){
    const sources=await this.workBoardSources(ownerView);
    const rows=this.workBoard.asked(sources),names=new Map<string,Promise<string>>();
    // A ticket's agent the work snapshot does not name (a session out of its window) gets the recorder's name lookup.
    const named=await Promise.all(rows.map(async row=>{
      if(!row.agent||row.agent.name!=='Agent')return row;
      const id=row.agent.id;if(!names.has(id))names.set(id,this.recorderName(id));
      return {...row,agent:{id,name:await names.get(id)!}};
    }));
    return {asked:{rows:named,labels:[...this.workBoard.labels()],generatedAt:new Date().toISOString()},sources};
  }
  /** #337: the name a to-do's recorder shows: Coach, Tutor, a main agent's label, else its native session's name. */
  async recorderName(sessionId:string){
    const known=this.planDeps().agentName(sessionId);
    if(known!=='Agent')return known;
    try{
      const native=await this.native.reference(sessionId);
      return (native?.session.registration?.name??native?.session.nativeName??native?.session.title??'Agent').slice(0,180);
    }catch{return 'Agent';}
  }
  private async workBoardSources(ownerView:boolean){
    const [{snapshot,work},catalogue]=await Promise.all([this.workActivitySnapshot(true),this.catalogue.read(undefined,{warm:false})]);
    const privateEntries=catalogue.entries.filter(entry=>entry.space==='private');
    const privateTickets=new Set([
      ...privateEntries.flatMap(entry=>[entry.ticket?.ticketId,entry.subjectTicket?.ticketId].filter((id):id is string=>!!id)),
      ...(!ownerView ? snapshot.tickets.filter(t=>t.private).map(t=>t.id) : []),
    ]);
    // A page a private local project links is private here too (#193): cards that name it leave the Work lists.
    const privatePages=new Set(catalogue.entries.filter(isPrivateEntry).map(entry=>entry.id));
    const privateSessions=new Set(snapshot.sessions.filter(session=>isCareerText([session.title,session.directory?.replace(/^\/Users\/[^/]+\//,'')].join(' '))).map(session=>session.id));
    const privateNotes=new Set(this.notes.snapshot().notes.filter(note=>isCareerText(note.text)).map(note=>note.id));
    return {work,tickets:snapshot.tickets,cards:this.attention.list(),assignments:this.work.list(),threads:snapshot.threads,privateTickets,privatePages,privateSessions,privateNotes,ownerView};
  }
  private async buildWorkSnapshot(){
    const {snapshot,work}=await this.workActivitySnapshot(true),statusMoves=this.workStatus.list();
    const freshUntil=this.workspaceView.freshUntil(snapshot);
    const artifacts=await this.artifacts.listForView(),courses=await this.artifacts.coursesForWork(),text=await this.artifacts.workTextSourcesForView(artifacts);
    const result=this.indexWork({...work,statusMoves,reconciliation:{merges:this.workReconciler.moves(),inactivity:this.workReconciler.observations()},outsideTicket:this.outsideTicket.list(),tickets:work.tickets.map(t=>({...t,statusMoves:statusMoves.filter(m=>m.ticketId===t.ticket.id)}))},snapshot,artifacts,courses,text,
      (artifactId,sha256)=>{try{this.artifacts.resolveCitation(artifactId,sha256);return true;}catch{return false;}},this.store.workProjects.snapshot().projects);
    this.workSourceDeadlines.set(result,freshUntil);
    return result;
  }
  /** Synchronous projection boundaries also used by the isolated latency profiler. */
  private projectWork(...args:Parameters<typeof projectWork>){return projectWork(...args);}
  private indexWork(...args:Parameters<typeof indexWork>){return indexWork(...args);}
  async createThread(input: { title: string; ticketIds: string[]; sessionIds: string[]; requestId?: string }): Promise<ThreadDetail> {
    const conflict = () => new ServiceError('THREAD_REQUEST_CONFLICT', 'This request id already created another thread.', 409);
    // #425: the thread this requestId already created, if any; other content under the same id is a conflict.
    const receipt = (): ThreadDetail | null => {
      if (!input.requestId) return null;
      try { return this.store.threadForRequest(input.requestId, input.title, input.ticketIds, input.sessionIds); }
      catch (error) { if (error instanceof Error && error.message === 'THREAD_REQUEST_CONFLICT') throw conflict(); throw error; }
    };
    // The receipt first: a resend after a lost answer returns the first thread, even if a ticket left the sources since.
    const prior = receipt();
    if (prior) return prior;
    const sessionIds: string[] = [];
    try {
      const snapshot = await this.snapshot();
      if (input.ticketIds.some(id => !snapshot.tickets.some(t => t.id === id || t.aliases?.includes(id)))) throw new ServiceError('TICKET_NOT_FOUND', 'Ce ticket ne fait plus partie des sources chargées.', 404);
      for (const id of input.sessionIds) {
        await this.sessionForLink(id, snapshot.sessions);
        sessionIds.push(id);
      }
    } catch (error) {
      // Another send with the same requestId may have created the thread while this one read its sources: answer with it.
      const made = receipt();
      if (made) return made;
      throw error;
    }
    let detail: ThreadDetail;
    try { detail = this.store.createThread(input.title, input.ticketIds, sessionIds, input.requestId); }
    catch (error) {
      if (error instanceof Error && error.message === 'THREAD_REQUEST_CONFLICT') throw conflict();
      throw error;
    }
    this.syncNativeRetention();
    return detail;
  }

  /** Resolve an explicitly selected saved identity without starting or controlling it. */
  private async sessionForLink(id: string, sessions?: AgentSession[]): Promise<AgentSession> {
    const privateIds = this.artifacts.privateReviewNativeIds();
    if (privateIds.has(id) || id.startsWith('claude:') && this.personalAgents.isPurgedSession(id.slice(7))) {
      throw new ServiceError('SESSION_NOT_FOUND', 'Cette session n’est plus disponible.', 404);
    }
    const visible = (sessions ?? await this.sessions()).find(s => s.id === id || s.identity?.aliases.includes(id));
    if (visible) {
      if (privateIds.has(`${visible.provider}:${visible.nativeId}`) || visible.provider === 'claude' && visible.nativeId && this.personalAgents.isPurgedSession(visible.nativeId)) {
        throw new ServiceError('SESSION_NOT_FOUND', 'Cette session n’est plus disponible.', 404);
      }
      return visible;
    }
    if (/^(claude|codex):[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) {
      // The history endpoint applies the same privacy checks and exact-identity lookup.
      const detail = await this.session(id);
      if (detail) return detail.session;
    }
    throw new ServiceError('SESSION_NOT_FOUND', 'Cette session n’est plus disponible.', 404);
  }
  /**
   * A move asked from a view. Local tasks and demo tickets keep the direct path. A GitHub issue moves on
   * the Board at once; a project status write to GitHub follows and never blocks the move (#218).
   */
  async boardMoveTicket(id: string, input: { to: string; expectedFrom: string; requestId: string; projectId?: string; closeReason?: CloseReason }): Promise<TicketMove> {
    const { closeReason, ...move } = input;
    if (id.startsWith('local:') || this.runtime.demo) return this.moveTicket(id, move);
    const claim = this.store.claimMove(input.requestId, [id, input.to, input.expectedFrom, input.projectId ?? null, ...(closeReason ? [closeReason] : [])]);
    if (claim.conflict) throw new ServiceError('REQUEST_CONFLICT', 'Cet identifiant désigne un autre déplacement.', 409);
    if (!claim.claimed) return claim.result ?? { outcome: 'uncertain', ticket: null, observedStatus: null, writtenAt: null, readAt: null, message: 'Déplacement déjà engagé. Actualise la source avant toute nouvelle action.' };
    const github = await this.github.forView();
    // #364: a move into Done closes the issue as completed, or as not planned when he chose it; any other move forgets it.
    const canonical = github.tickets.find(t => t.id === id || t.aliases?.includes(id))?.id ?? id;
    this.githubProjectSync.rememberCloseReason(canonical, workColumn(input.to) === 'done' && closeReason === 'not_planned' ? 'not_planned' : null);
    const { result, followUp } = this.boardStatus.move(github.tickets, id, move,
      (ticketId, to, from, projectId) => this.github.move(ticketId, to, from, projectId),
      projectId => github.projects?.find(p => p.id === projectId)?.statuses ?? null,
      (ticket, projectId, from, to) => this.githubProjectSync.afterBoardMove(ticket, projectId, from, to));
    this.store.finishMove(input.requestId, result);
    const tracked = followUp.finally(() => { this.boardSyncs.delete(tracked); this.workspaceView.invalidate(); this.payloads.invalidate(); });
    this.boardSyncs.add(tracked);
    if (result.ticket) result.ticket = { ...result.ticket, threadIds: this.store.threads().filter(t => t.ticketIds.some(x => x === result.ticket!.id || result.ticket!.aliases?.includes(x))).map(t => t.id) };
    return result;
  }
  async moveTicket(id: string, input: { to: string; expectedFrom: string; requestId: string; projectId?: string },guard?:(ticket:Ticket)=>boolean): Promise<TicketMove> {
    const claim = this.store.claimMove(input.requestId, [id, input.to, input.expectedFrom, input.projectId ?? null]);
    if (claim.conflict) throw new ServiceError('REQUEST_CONFLICT', 'Cet identifiant désigne un autre déplacement.', 409);
    if (!claim.claimed) return claim.result ?? { outcome: 'uncertain', ticket: null, observedStatus: null, writtenAt: null, readAt: null, message: 'Déplacement déjà engagé. Actualise la source avant toute nouvelle action.' };
    let result: TicketMove;
    if (this.runtime.demo && !id.startsWith('local:')) {
      const snap = await this.snapshot(), ticket = snap.tickets.find(t=>t.id===id) ?? null;
      const member = ticket?.projects?.find(p=>p.projectId===input.projectId);
      const valid = member && snap.projects?.find(p=>p.id===input.projectId)?.statuses.includes(input.to);
      const conflict = valid && (member.status !== input.expectedFrom||Boolean(guard&&ticket&&!guard(ticket)));
      if (valid && !conflict) this.store.db.prepare('INSERT OR REPLACE INTO demo_status VALUES(?,?)').run(`${id}:${input.projectId}`,input.to);
      const updated = valid && !conflict ? {...ticket!,projects:ticket!.projects!.map(p=>p===member?{...p,status:input.to}:p)} : ticket;
      result = {outcome:!valid?'failed':conflict?'conflict-before-write':'confirmed',ticket:updated,observedStatus:valid&&!conflict?input.to:member?.status??null,writtenAt:valid&&!conflict?new Date().toISOString():null,readAt:new Date().toISOString(),message:!valid?'Projet ou statut indisponible.':conflict?'Statut modifié.':'Statut confirmé dans le projet.'};
    } else if (id.startsWith('local:')) {
      const snap = await this.snapshot();
      const ticket = snap.tickets.find(t => t.id === id) ?? null;
      const valid = ticket && [...snap.statuses, ...LOCAL_STATUSES].includes(input.to);
      let conflict = valid && (ticket.status !== input.expectedFrom||Boolean(guard&&!guard(ticket)));
      let updated = ticket;
      if (valid && !conflict) {
        if (id.startsWith('local:')) { conflict = !this.store.compareStatus(id, input.expectedFrom, input.to); updated = this.store.tasks().find(t => t.id === id) ?? null; }
        else { this.store.db.prepare('INSERT OR REPLACE INTO demo_status VALUES(?,?)').run(id, input.to); updated = { ...ticket, status: input.to }; }
      }
      result = { outcome: !valid || !updated ? 'failed' : conflict ? 'conflict-before-write' : 'confirmed', ticket: updated, observedStatus: updated?.status ?? null, writtenAt: valid && !conflict ? new Date().toISOString() : null, readAt: new Date().toISOString(), message: !valid || !updated ? 'Ticket ou statut indisponible.' : conflict ? 'Ce ticket a changé. Actualise avant de le déplacer.' : 'Statut enregistré.' };
    } else result = await this.github.move(id, input.to, input.expectedFrom, input.projectId,guard);
    this.store.finishMove(input.requestId, result);
    return result;
  }
  async linkSession(threadId: string, sessionId: string): Promise<ThreadDetail> {
    if (!this.store.detail(threadId)) throw new ServiceError('THREAD_NOT_FOUND', 'Fil introuvable.', 404);
    await this.sessionForLink(sessionId);
    const detail = this.store.linkSession(threadId, sessionId);
    this.syncNativeRetention();
    return detail;
  }
  async roleHistory(role: import('../shared/personal-agents').PersonalRole, before?: string): Promise<SessionDetail> {
    await this.desktopRoleBindings.freshen();
    const failure=this.desktopRoleBindings.failure(role);if(failure)throw new ServiceError(failure,'The current Desktop conversation could not be verified.',409);
    return roleHistory(this.personalAgents.snapshot(role), (id, cursor) => this.session(id, cursor, true), before);
  }
  async roleHistoryVersion(role:import('../shared/personal-agents').PersonalRole,before?:string){
    let nativeId=this.personalAgents.currentNativeId(role);
    if(before&&before.length<=20_000)try{
      const cursor=JSON.parse(Buffer.from(before,'base64url').toString());
      if(typeof cursor.nativeId==='string'&&this.personalAgents.historicalRoleOf(cursor.nativeId)===role)nativeId=cursor.nativeId;
    }catch{/* The history reader rejects an invalid cursor. */}
    return this.native.versionForView(`claude:${nativeId}`);
  }
  async session(id: string, before?: string, readOnlyView=false): Promise<SessionDetail | null> {
    if(id.startsWith('claude:')&&this.personalAgents.isPurgedSession(id.slice('claude:'.length)))throw new ServiceError('PERSONAL_HISTORY_REMOVED','This role segment was removed by the recorded privacy cleanup.',404);
    const privateReviews=this.artifacts.privateReviewNativeIds();
    if(privateReviews.has(id))throw new ServiceError('ARTIFACT_PRIVATE_REVIEW','Read the assessed feedback on its question card.',404);
    const exact=readOnlyView&&!this.runtime.demo&&/^(claude|codex):/.test(id)?await this.native.referenceForView(id):null;
    const sessions = exact?(await this.decorateSessions([exact.session],true)).displayed:await this.sessions();
    const selected = sessions.find(s => s.id === id || s.identity?.aliases.includes(id));
    if(selected&&privateReviews.has(`${selected.provider}:${selected.nativeId}`))throw new ServiceError('ARTIFACT_PRIVATE_REVIEW','Read the assessed feedback on its question card.',404);
    const assistant=selected?.nativeId?this.companionStore.list().find(c=>c.segments.some(s=>s.provider===selected.provider&&s.nativeId===selected.nativeId)):null;
    if(assistant&&selected){
      if(before&&!before.startsWith('companion:'))throw new ServiceError('INVALID_HISTORY_CURSOR','Reload this conversation.');
      const page=this.companionStore.detail(assistant.id,before?.slice('companion:'.length));
      const segment=assistant.segments.find(s=>s.provider===selected.provider&&s.nativeId===selected.nativeId)!;
      const messages:TranscriptMessage[]=page.turns.filter(t=>t.segmentId===segment.id).flatMap(t=>[
        {id:`${t.id}:input`,role:t.origin?'system' as const:'user' as const,text:t.text,createdAt:t.createdAt,...(t.origin?{activity:{type:'task' as const,title:`Result from ${t.origin.agentName}`}}:{})},
        ...(t.reply?[{id:`${t.id}:reply`,role:'assistant' as const,text:t.reply,createdAt:t.completedAt??t.createdAt}]:[]),
      ]);
      return {session:selected,messages,truncated:page.hasMore,history:{before:page.before?`companion:${page.before}`:null,hasMore:page.hasMore,limitation:null}};
    }
    const nativeId = selected?.spawnedBy?.address==='task-only' ? selected.id : selected?.nativeId && ['claude','codex'].includes(selected.provider) ? `${selected.provider}:${selected.nativeId}` : null;
    // A registered bridge alias resolves to its provider's canonical local history.
    let detail = this.runtime.demo ? demoDetail(id) : await this.native.detail(nativeId ?? id, before,readOnlyView);
    if(this.runtime.demo&&!detail&&selected?.id==='demo:claude-child')detail={session:selected,messages:[
      {id:'demo-child-message',role:'assistant',text:'I reviewed the upload retention path. My question is in Needs you, with the normal path and both options.',createdAt:selected.lastActivityAt},
    ],truncated:false};
    if ((!detail || !detail.history && !this.runtime.demo) && id.startsWith('happier:')) {
      if (before) throw new ServiceError('INVALID_HISTORY_CURSOR', 'Cet historique ne fournit pas de page précédente.', 409);
      detail = await this.bridge.detail(id);
      if (detail) detail.history = { before: null, hasMore: false, limitation: detail.truncated ? 'bridge-window' : null };
    }
    if (detail) {
      detail.session = selected ?? detail.session;
      if(detail.session.provider==='claude'&&detail.session.nativeId)detail.messages=this.personalAgents.projectMessages(detail.session.nativeId,detail.messages);
      detail.messages=this.commentChat.decorate(detail.session.id,detail.messages);
      const worker=detail.session.nativeId?this.coordination.byNative(detail.session.provider,detail.session.nativeId):null;
      if(worker)detail.messages=detail.messages.map(message=>message.role==='user'&&message.text.startsWith('You are a native analysis worker named ')
        ? {...message,role:'system',activity:{type:'system',title:'Native analysis instructions'}}:message);
    }
    return detail;
  }
  async connectAgent(id: string, name?: string) {
    const session = (await this.snapshot(true)).sessions.find(s => s.id === id);
    if (!session) throw new ServiceError('SESSION_NOT_FOUND', 'Session introuvable.', 404);
    if (this.runtime.demo) {
      if (!session.canConnect && !session.registration) throw new ServiceError('ROUTE_UNAVAILABLE', 'Cet historique de démonstration ne rejoint pas le canal.', 409);
      this.store.db.prepare('INSERT OR IGNORE INTO agent_connections VALUES(?,?,?,?,0,?)').run(session.id, name ?? session.title, session.nativeId, new Date().toISOString(), `unusable-${session.id}`);
      return { session: this.channel.decorate([session])[0], instructions: 'Inscription simulée. Aucun processus ni message natif n’est lancé.' };
    }
    return this.channel.connect(session, name);
  }
  async nativeAction(id:string,action:'open'|'fork',requestId:string){
    if(this.artifacts.privateReviewNativeIds().has(id))throw new ServiceError('ARTIFACT_PRIVATE_REVIEW','Read the assessed feedback on its question card.',404);
    if(action==='open'&&this.companionStore.nativeSessions().some(s=>`${s.provider}:${s.id}`===id))throw new CompanionError('COMPANION_MANAGED_SESSION');
    this.syncNativeRetention();
    const find=(sessions:WorkspaceSnapshot['sessions'])=>sessions.find(s=>s.id===id||s.identity?.aliases.includes(id));
    let session=this.runtime.demo?find(demoSnapshot().sessions):find(this.channel.decorate(await this.native.list()));
    if(!session&&!this.runtime.demo)session=find(this.channel.decorate(await this.bridge.list()));
    // Opening an exact saved identity authorizes that history, including when
    // its old process is gone and its working folder is outside discovery roots.
    if(!session&&!this.runtime.demo)session=(await this.native.detail(id))?.session;
    if(!session)throw new ServiceError('SESSION_NOT_FOUND','Session introuvable.',404);
    if(action==='open'&&session.nativeId&&this.companionStore.nativeSessions().some(s=>s.provider===session.provider&&s.id===session.nativeId))throw new CompanionError('COMPANION_MANAGED_SESSION');
    if(session.nativeId){this.actionRetention.set(`${session.provider}:${session.nativeId}`,Date.now()+60_000);this.syncNativeRetention();}
    if(action==='open'&&session.nativeId){
      const role=session.provider==='claude'?this.personalAgents.roleOf(session.nativeId):null;
      if(role)await this.personalAgents.setMode(role,{mode:'manual',requestId});
      this.coordination.releaseNative(session.provider,session.nativeId);
    }
    return action==='open'?this.personalHandoff(session,requestId,()=>this.nativeActions.act(session,action,requestId)):this.nativeActions.act(session,action,requestId);
  }
  async personalHandoff<T>(session:AgentSession,requestId:string,work:()=>Promise<T>):Promise<T>{
    if(this.mainAgents.retired(session.id))throw new ServiceError('NATIVE_HISTORY_RETIRED','This earlier main-agent conversation is a read-only record.',409);
    if(session.provider==='claude'&&session.nativeId&&this.personalAgents.isRetiredConversation(session.nativeId))throw new ServiceError('NATIVE_HISTORY_RETIRED','This earlier role conversation is a read-only record.',409);
    const role=session.provider==='claude'&&session.nativeId?this.personalAgents.roleOf(session.nativeId):null;
    return role?this.personalAgents.execution.handoff('claude',session.nativeId!,requestId,work):work();
  }
  publishHuman(input:PublishMessage){
    if(input.to.kind!=='agent')return this.channel.publish(input);
    const id=this.channel.resolveRecipient(input.to.sessionId);
    const existing=this.channel.existing({...input,to:{kind:'agent',sessionId:id}});if(existing)return existing;
    if(this.coordination.hasActor(id)){
      if(this.coordination.actor(id).role==='assistant')throw new ChannelError('COORDINATION_ASSISTANT_ROUTE','Continue this conversation in the assistant panel.');
      if(this.coordination.agent(id).status==='external')throw new ChannelError('COORDINATION_EXTERNAL_OWNER','This agent is controlled from its native terminal.');
    }
    return this.channel.publish({...input,to:{kind:'agent',sessionId:id}});
  }
  private static normalizeRoomProvider(raw: string | null | undefined): RoomProvider {
    if (raw === 'claude' || raw === 'claudeAgent') return 'claude';
    if (raw === 'codex') return 'codex';
    if (raw === 'gemini' || raw === 'antigravity') return 'gemini';
    return 'other';
  }
  private async roomSelection(
    members: readonly { sessionId: string; name?: string | null; role?: string | null; provider?: RoomProvider | null; model?: string | null }[],
  ) {
    const hasLegacy = members.some(m => !isT3RoomSessionId(m.sessionId));
    const hasT3 = members.some(m => isT3RoomSessionId(m.sessionId));
    const sessions = hasLegacy ? await this.sessions() : [];
    const t3Overview = hasT3 && this.t3HubGetter ? await this.t3HubGetter().overview().catch(() => null) : null;
    const t3CustomTitles = new Map<string, string>();
    if (hasT3) {
      try {
        const rows = this.store.db.prepare('SELECT thread_id, custom_title FROM t3_thread_prefs WHERE custom_title IS NOT NULL').all() as Array<{ thread_id: string; custom_title: string | null }>;
        for (const r of rows) if (r.custom_title?.trim()) t3CustomTitles.set(r.thread_id, r.custom_title.trim());
      } catch {
        // Table may not exist yet in isolated store tests.
      }
    }
    const t3ById = new Map((t3Overview?.threads ?? []).map(thread => [thread.id, thread]));
    const names = new Map<string, string>();
    const metadata = new Map<string, RoomMemberMeta>();
    const canonical: string[] = [];
    const aliases: { actor: string; session: string }[] = [];

    for (const item of members) {
      const id = item.sessionId;
      if (isT3RoomSessionId(id)) {
        const threadId = t3ThreadIdFromRoomSession(id);
        const thread = t3ById.get(threadId);
        const customTitle = t3CustomTitles.get(threadId);
        const rawName = (item.name?.trim() || customTitle || thread?.title?.trim() || threadId).slice(0, 180);
        const provider = item.provider ?? BoardService.normalizeRoomProvider(thread?.provider);
        const model = item.model ?? thread?.model ?? null;
        canonical.push(id);
        names.set(id, isCareerText([rawName, thread?.projectName].filter(Boolean).join(' ')) ? 'Private agent' : rawName);
        metadata.set(id, { role: item.role ?? null, provider, model });
        continue;
      }
      const session=sessions.find(s=>s.id===id||s.identity?.aliases.includes(id));
      if(!session||this.artifacts.privateReviewNativeIds().has(id))throw new RoomError('ROOM_SESSION_NOT_FOUND','This session was not found.',404);
      const key=session.nativeId&&['claude','codex'].includes(session.provider)&&session.spawnedBy?.address!=='task-only'?`${session.provider}:${session.nativeId}`:session.id;
      const name=session.preferences?.titleOverride??session.nativeName??session.title;
      canonical.push(key);names.set(key,isCareerText([name,session.project?.name,session.directory].join(' '))?'Private agent':name);
      metadata.set(key, { role: item.role ?? null, provider: BoardService.normalizeRoomProvider(session.provider), model: item.model ?? null });
      aliases.push({actor:session.id,session:key});
    }
    return {canonical,names,metadata,aliases};
  }
  /**
   * #279: a session joins as the real agent only when the Board can both reach it and let it answer: a T3 Code thread,
   * or a Claude/Codex native conversation (with an inbox when held open in Claude Desktop).
   */
  /** A session a Board job runs (#278: its folder under a job root, a registered tag, or a worker receipt). */
  async isBoardJob(id:string):Promise<boolean>{
    if(isT3RoomSessionId(id))return false;
    const session=(await this.native.reference(id))?.session;
    return Boolean(session&&(session.worker||boardJobOf(session,[this.runtime.dataDir])));
  }
  private async assertReachable(key:string,name:string,sessionId:string){
    if(this.runtime.demo)return;
    if(isT3RoomSessionId(key)){
      if(!this.t3HubGetter)throw new RoomError('ROOM_MEMBER_UNREACHABLE',`${name}: T3 Code engine is not attached to the Board.`,409,{reason:'T3_UNAVAILABLE',sessionId,canJoinAsCopy:false});
      return;
    }
    const unreachable=(reason:string,message:string)=>{throw new RoomError('ROOM_MEMBER_UNREACHABLE',`${name}: ${message} Join as a copy instead.`,409,{reason,sessionId,canJoinAsCopy:/^(claude|codex):/.test(key)});};
    if(!/^(claude|codex):[a-f0-9-]{36}$/i.test(key))unreachable('ROOM_SESSION_NOT_NATIVE','the Board cannot send messages to this session, and it has no Board tools to answer.');
    if(await this.isBoardJob(key))unreachable('BOARD_JOB_SESSION','this is a Board background job, not a conversation that can join a group.');
    if(!key.startsWith('claude:'))return;
    const holder=await this.desktopInbox.holder(key);
    if(holder&&holder.surface==='claude-desktop'&&!usableSocketPath(holder.socket))unreachable('DESKTOP_NO_INBOX','this chat is open in Claude Desktop and has no inbox the Board can reach.');
  }
  async createRoom(raw:unknown) {
    const input=RoomCreateSchema.parse(raw),{canonical,names,metadata,aliases}=await this.roomSelection(input.members);
    for(const [i,m] of input.members.entries())if(m.join==='direct')await this.assertReachable(canonical[i],names.get(canonical[i])??'Agent',m.sessionId);
    const room=this.rooms.create({...input,members:input.members.map((m,i)=>({...m,sessionId:canonical[i]}))},names,metadata);
    for(const link of aliases)this.channel.bindRoomActor(link.actor,link.session);
    this.syncNativeRetention();return room;
  }
  async addRoomMember(
    id:string,
    sessionId:string,
    join:'fork'|'direct'='direct',
    extra: { role?: string | null; name?: string | null; provider?: RoomProvider | null; model?: string | null } = {},
  ) {
    const {canonical,names,metadata,aliases}=await this.roomSelection([{ sessionId, ...extra }]);
    if(join==='direct')await this.assertReachable(canonical[0],names.get(canonical[0])??'Agent',sessionId);
    const room=this.rooms.addMember(id,canonical[0],names.get(canonical[0])!,join,metadata.get(canonical[0]));
    for(const link of aliases)this.channel.bindRoomActor(link.actor,link.session);
    this.syncNativeRetention();return room;
  }
  /** Spawns a brand-new T3 Code specialist agent thread and adds it straight into the group. */
  async spawnRoomMember(roomId: string, input: RoomSpawnMemberInput) {
    if (this.runtime.demo) throw new RoomError('ROOM_SPAWN_DEMO', 'Spawning new T3 agents is disabled in demo mode.', 409);
    const hub = this.t3HubGetter?.();
    if (!hub) throw new RoomError('T3_UNAVAILABLE', 'T3 Code is not connected.', 409);
    const current = this.rooms.detail(roomId);
    if (current.status !== 'open') throw new RoomError('ROOM_CLOSED', 'This group is closed.', 409);
    const charterLines = [
      current.charter.altitude ? `Altitude (Outcome): ${current.charter.altitude}` : null,
      current.charter.depth ? `Depth (Raw sources & methods): ${current.charter.depth}` : null,
      current.charter.judge ? `Outside Judge (Verification): ${current.charter.judge}` : null,
      current.charter.range ? `Range (Crew rules): ${current.charter.range}` : null,
    ].filter(Boolean);
    const orientation = [
      `You are joining the La Régie WhatsApp group "${current.title}"${input.role ? ` in the role: ${input.role}` : ''}.`,
      ...(charterLines.length ? ['Group charter:', ...charterLines] : []),
      ...(input.orientation?.trim() ? [input.orientation.trim()] : []),
      'Wait for your first group message turn. Reply concisely with "Ready" to confirm your role and perspective.',
    ].join('\n');
    const modelSelection = input.provider && input.model
      ? { provider: input.provider, model: input.model, ...(input.instanceId ? { instanceId: input.instanceId } : {}) }
      : undefined;
    const created = await hub.createThread({
      projectId: input.projectId,
      title: input.title.trim(),
      prompt: orientation,
      modelSelection,
      runtimeMode: input.runtimeMode ?? 'full-access',
    });
    return this.addRoomMember(roomId, `t3:${created.threadId}`, 'direct', {
      name: input.title.trim(),
      role: input.role ?? null,
      provider: BoardService.normalizeRoomProvider(input.provider),
      model: input.model ?? null,
    });
  }
  async send(id: string, input: SendMessageInput): Promise<ActionResult> {
    const snapshot = await this.snapshot(true);
    const session = snapshot.sessions.find(s => s.id === id || s.identity?.aliases.includes(id));
    if (!session) throw new ServiceError('SESSION_NOT_FOUND', 'Session introuvable.', 404);
    if (!session.capabilities.send || this.runtime.demo) throw new ServiceError('ACTION_UNAVAILABLE', session.controlReason ?? 'Cette session ne peut pas recevoir de message depuis le board.', 409);
    if (session.nativeId && await this.bridge.identity(session.id) !== session.nativeId) throw new ServiceError('NATIVE_IDENTITY_CHANGED', 'Le pont ne confirme plus cette conversation native. Actualise avant de répondre.', 409);
    if (input.threadId) {
      const thread = this.store.detail(input.threadId)?.thread;
      if (!thread?.sessionIds.some(link => link === session.id || session.identity?.aliases.includes(link))) throw new ServiceError('SESSION_NOT_LINKED', 'La session doit être liée à ce fil avant l’envoi.', 409);
    }
    const claim = this.store.claimSend(input.requestId, session.id, input.text, input.threadId);
    if (claim.conflict) throw new ServiceError('REQUEST_CONFLICT', 'Cet identifiant d’envoi désigne un autre message.', 409);
    if (!claim.claimed) {
      if (claim.result) return claim.result;
      throw new ServiceError('SEND_PENDING', 'Un envoi porte déjà cet identifiant. Vérifie l’historique avant de recommencer.', 409);
    }
    let result: ActionResult;
    try { result = await this.bridge.send(session.id, input.text, input.requestId); }
    catch (error) { result = { ok: false, receiptId: input.requestId, message: `Envoi non confirmé. Consulte l’historique avant de réessayer. ${safeError(error)}` }; }
    this.store.finishSend(input.requestId, result);
    if (input.threadId) this.store.addEvent(input.threadId, result.ok ? 'message-sent' : 'message-failed', input.text, id);
    return result;
  }
}
