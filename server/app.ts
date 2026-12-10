import { applyHtmlElementPatch } from './leclicky-patch';
import { PAGE_PATCH_SSE_EVENT, type BlockPatchMode } from '../shared/leclicky';
import { PROBE_SSE_EVENT, REWRITE_TRACE_SSE_EVENT } from '../shared/artifact-probes';
import { ArtifactProbeError } from './artifact-probes';
import { RewriteTraceError } from './rewrite-traces';
import { auditHtmlPage, auditInboxCard, auditNativeDocument, extractLinkedPageRefs, type PageQualityAudit } from './content-quality';
import { compileInboxIntent, recordInboxLearningSignal, scanWikiEntries, validateInboxCardQuality } from './inbox-compiler';
import { isPracticeDocument } from '../shared/practice';
import { agentsApi } from './agents-api';
import { T3ThreadHub, t3Api } from './t3-threads';
import { resolveHeadlessT3Url, createT3HeadlessEngine, wrapHubAsAgentEngine, type T3HeadlessAgentEngine } from './agent-engine';
import { createT3ThreadPrefsStore, t3ThreadPrefsApi } from './t3-thread-prefs';
import type { LeClickyRuntime } from '@leclicky/server';
import { registerLeClickyApi } from './leclicky-api';
import { registerWorkflowRepairRoutes } from './workflow-repair-routes';
import { registerCustomWorkflowRoutes } from './custom-workflows';
import { registerIntelRadarRoutes } from './intel-radar';
import { registerEveningBlockRoutes } from './evening-block';
import { registerWhileAwayRoutes } from './while-away';
import { registerMorePagesRoutes } from './more-pages';
import { registerCollectionRoutes } from './collections';
import { T3UsageReader, t3UsageApi } from './t3-usage';
import { resolveT3TokenFile, keychainT3ChatToken, keychainT3UsageToken, noT3TokenSource, type T3TokenSource } from './t3-keychain-token';
import { boardTimezone } from '../shared/board-settings';
import { profileAgentText } from '../shared/profile';
import { LIBRARY_ACTIONS } from '../shared/library-actions';
import { normalizeFolderPath } from '../shared/library-fs';
import { WORKSPACE_TEMPLATES, WORKSPACE_TEMPLATE_IDS, buildTemplateDocument, normalizeWorkspaceIcon } from '../shared/workspace-templates';
import { LibraryActionError } from './catalogue-facts';
import { randomUUID } from 'node:crypto';
import { sendInbox } from './inbox-send';
import { publicBoardSettings } from './board-display-settings';
import { LENSES, TOPICS } from '../shared/artifact-library';
import { MailError } from './mail';
import { MainAgentError, MainAgentRemoveSchema, MainAgentOrderSchema, MainAgentRenameSchema } from './main-agents';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { clientBuildId } from './client-build';
import { z } from 'zod';
import { BoardService, ServiceError } from './service';
import { WorkError, resolveWorkTicket } from './work-store';
import { WorkBoardError, TodoWriteSchema } from './work-board';
import { ProjectLinkSchema, ProjectPatchSchema, WorkProjectError, linkRef } from './work-projects';
import { runProjectTool } from './project-tool';
import { PlanError, PlanPatchSchema } from './project-plans';
import { planOwner } from './plan-view';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { UPLOAD_BODY_MAX, UPLOAD_NAME, imageType } from './project-uploads';
import { KickoffError } from './kickoff-store';
import { TicketRunError } from './ticket-runs';
import { McpConnectorError, runMcpTool } from './mcp-connectors';
import { WorkItemError, editWorkItem, linkWorkItem, runWorkItemTool, workItemPage } from './work-items';
import { WORK_MODES, projectHeader } from '../shared/work-projects';
import { inputHistory } from './input-history';
import { sameArgs } from './native-inputs';
import { repairToolBody } from './tool-input';
import { knowledgeApi } from './knowledge-api';
import { parseNodeKindsParam } from './wikilinks';
import { KnowledgeChangeError } from './knowledge-changes';
import { LibraryError } from './library';
import {workEntityView} from './work-index';
import {loadRelations} from './relations';
import { safeError } from './commands';
import { ChannelError } from './channel';
import { RoomError, RoomCreateSchema, RoomPostSchema, RoomMemberSchema, RoomReadSchema, RoomAgentPostSchema, RoomNeedsYouSchema } from './rooms';
import { demoUsage } from './demo';
import { publicSources } from './news-validation';
import { NewsStoreError } from './news-store';
import { briefLinkView } from './news-brief';
import { recoverNewsWorker } from './news-jobs';
import { DEMO_NEWS_SOURCES } from './news-demo';
import { NativeActionError } from './native-actions';
import { HistoryError } from './transcript';
import { cardExampleHint } from './card-example';
import { AttentionError, AskSchema, AnswerSchema, AgentPreferencesPatchSchema, QuestionSchema, assertReviseAllowed, inboxSpamProblem } from './attention';
import { OutputVoteError } from './output-votes';
import { claudeHookCaller } from './question-answers';
import { bandCards } from './band';
import { TicketCardError, ticketDocument, isTicketCard } from '../scripts/ticket-question.mjs';
import { stakesProblem } from '../shared/question-stakes';
import { catalogueKey } from '../shared/catalogue';
import { practiceProblem, lastSeenOf, PRACTICE_TUTOR_ONLY, type SeenSources } from './question-practice';
import { ASSESSES_INVALID, conceptProblem, conceptTopicsOf, conceptTree } from './question-concepts';
import { MAX_STATE_IDS } from './concept-state';
import { MAX_DEGREE_VIEW_IDS } from '../shared/concept-state';
import { ConceptViewError } from './concept-views';
import { teachesTree } from './concept-teaches';
import { pictureNoPart, PICTURE_NO_PART } from '../shared/card-picture';
import { refUnresolved, REF_UNRESOLVED } from '../shared/card-context';
import { unresolvedRefs, type RefResolver } from './question-refs';
import { ColdReaderRefusalError, type CardLike } from './cold-reader';
import { reviewProblem, resolveReviewSource, type ReviewSourceDeps } from './question-review';
import { readSourcePeek, resolvePeekPdf, SourcePeekPdfQuerySchema, SourcePeekQuerySchema, type SourcePeekDeps } from './source-peek';
import { configuredLearningRoot, configuredMemoryRoot, configuredWikiRoot } from './config';
import { join } from 'node:path';
import { recoverWorkBrief, WorkBriefJobError } from './work-brief-jobs';
import { validWorkDate, workDate } from './work-brief-source';
import { REFILE_PLACES, RefileError } from './catalogue';
import { FactKeySchema } from './catalogue-facts';
import type { WorkNotesDay, UsageSnapshot } from '../shared/contracts';
import type { ByokProvider } from '../shared/auth';
import { registerTenantContentRoutes } from './artifact-content';
import { FileTargetSchema, TenantPathError, assertPathInsideRoot, linkedFile } from './project-files';
import { CompanionError } from './companion-store';
import { CompanionPageSchema } from './companion-page';
import { TerminalError } from './native-terminal';
import { PersonalError } from './personal';
import { TodayActionError } from './today-action';
import { FocusError } from './focus';
import { TodayVisitError } from './today';
import { NativeChatError } from './native-chat';
import { ATTACHMENT_BODY_MAX } from './native-composer';
import { SIGHT_BODY_MAX } from './page-sight';
import { PageCaptureSchema } from './page-capture';
import { NativeExecutionError } from './native-execution';
import { ArtifactError } from './artifacts';
import { DOCUMENT_TEXT_BODY_MAX, NativeDocumentError } from './native-document-tool';
import { MAX_PAGE_BYTES, PageError, PagePublishSchema } from './page-store';
import { PersonalAgentError, PersonalRoleSchema } from './personal-agent-runtime';
import { ModelIdSchema, ModelEffortSchema, ModelSettingsError } from './model-settings';
import { WorkflowSettingsError, WorkflowIdSchema, AgentWorkflowIdSchema } from './workflow-settings';
import { WorkflowDetailError } from './workflow-details';
import { NewsSourceError } from './news-source-registry';
import { CalendarError } from './calendar-validation';
import { NotesError } from './notes';
import { PageNotesError } from './page-notes';
import { SourceError } from './sources';
import { PracticeError } from './source-practice';
import { isCareerText } from '../shared/private-text';
import { PageRecordError } from './page-record';
import { RECORD_KEY } from '../shared/page-record';
import { shellAgent } from './shell-agents';
import { UiEvents } from './ui-events';
import { compress } from 'hono/compress';
import { RoutineStageSettingsError, pipelineId } from './routine-stage-settings';
import { publicSourceResult, publicSourceHistory } from './routine-stage-view';
import { ReaderBatchTraces } from './reader-batch-trace';
import { NightBlockError } from './night-block';
import { ClaimInputSchema, ConceptClaimError } from './concept-claims';
import { CONCEPT_EVIDENCE_INVALID, CONCEPT_EVIDENCE_TUTOR_ONLY, ConceptEvidenceError } from './concept-evidence';
import { EvidenceInputSchema, maskedRound } from './mock-rounds';
import { skillsGuard, tenantSkillsStatus } from './skills-guard';
import { pageMirror } from './page-mirror';
import { installCheckAtSource } from './install-guard';
import { blockedHold } from './install-hold';
import { observerNouveau } from './nouveau';
import { observerHiddenKeys, observerReadGuard } from './observer-filter';
import { AuthController, isTenantOrAuthError, type AuthConfigOptions } from './auth';
import { emptyPrivateWords } from '../shared/private-text';
import { projectHidden } from './backlinks';
import { isPrivateEntry, type DeletedLibraryItem } from '../shared/catalogue';
import { NOUVEAU_EVENT } from '../shared/nouveau';
import { observedSource, observerCalendarEvent, observerPageDetail, observerTodayEvent, observerPins, observerProjectHome, observerRead, observerThreadDetail, observerWork, observerWorkTicket, observerWorkspace } from './observer-titles';

const title = z.string().trim().min(1).max(180);
const ids = z.array(z.string().min(1).max(250)).max(30).default([]);
const publish = z.object({ to: z.discriminatedUnion('kind', [z.object({ kind: z.literal('agent'), sessionId: z.string().min(1).max(250) }).strict(), z.object({ kind: z.literal('broadcast') }).strict(),z.object({kind:z.literal('human')}).strict()]), text: z.string().trim().min(1).max(16_000), ticketId: z.string().max(250).optional(), inReplyTo: z.string().uuid().optional(), requestId: z.string().uuid() }).strict();
const companionId=z.string().min(1).max(250);
const companionContext=z.union([
  z.object({kind:z.enum(['question','session','ticket','thread']),id:companionId}).strict(),
  z.object({kind:z.literal('story'),id:companionId,editionId:companionId,editionAttempt:z.number().int().min(1).optional()}).strict(),
  z.object({kind:z.literal('topic'),id:companionId,editionId:companionId,editionVersion:z.string().max(100).optional()}).strict(),
  z.object({kind:z.literal('artifact'),id:companionId,questionId:companionId.optional(),revision:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict(),
  z.object({kind:z.literal('course'),id:companionId}).strict(),
]);
const companionInput={requestId:z.string().uuid(),provider:z.enum(['codex','claude']),text:z.string().min(1).max(12_000).refine(s=>Boolean(s.trim())),context:companionContext.nullable(),
  model:ModelIdSchema.optional(),effort:ModelEffortSchema.optional(),capture:PageCaptureSchema.optional(),
  expectedContextRevision:z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),page:CompanionPageSchema.nullable().optional(),expectedPageRevision:z.string().regex(/^[a-f0-9]{64}$/).nullable().optional()};
/** Every action on /input-api/:action. A new one must join this list to run, and tests/role-chat-input.test.ts then requires its case in the turn walk. */
export const INPUT_ACTIONS = ['ask', 'mailbox-count', 'mailbox', 'link-answer', 'poll', 'collect', 'disconnect', 'cancel', 'revise', 'calendar-propose'] as const;
/** Control routes a local program may call without a browser Origin. Never a human answer or message. */
/** The largest body a route takes. A pasted image is the one larger than a form. */
export const bodyCap = (path: string) => (/^\/api\/sessions\/[^/]+\/native\/attachments$/.test(path) ? ATTACHMENT_BODY_MAX
  : /^\/api\/work\/projects\/[^/]+\/uploads$/.test(path) ? UPLOAD_BODY_MAX
  // #615: his text in a native document is the whole list of blocks; a long paste fits up to the document's limit.
  : /^\/api\/artifacts\/[^/]+\/text$/.test(path) ? DOCUMENT_TEXT_BODY_MAX
  : (/^\/api\/companion\/sight\/[^/]+$/.test(path) && path !== '/api/companion/sight/events')
    || /^\/api\/companion\/conversations(?:\/[^/]+\/messages)?$/.test(path)
    || /^\/api\/leclicky\/(?:run|ask(?:\/stream)?|tool|explorable|patch-element|patch-commit)$/.test(path) ? SIGHT_BODY_MAX : 65_536);
const LOCAL_PROGRAM_ROUTES = [/^\/api\/personal-agents\/(?:coach|tutor|editor)\/mode$/];
const HEALTH_BODY=JSON.stringify({ok:true,version:'0.1.0'});

/** The observer cookie, set by `?observer=1` in the browser (src/lib/uiTelemetry.ts). */
export const observerOf = (cookie: string | undefined) => /(?:^|;\s*)mb_observer=1(?:;|$)/.test(cookie ?? '');

export interface CreateApiOptions {
  buildId?: string;
  t3Hub?: T3ThreadHub;
  t3Usage?: T3UsageReader;
  t3UsageToken?: T3TokenSource;
  t3ChatToken?: T3TokenSource;
  leclickyRuntime?: LeClickyRuntime;
  /** Optional auth controller or config overrides (`MB_AUTH_MODE=local|oauth`). */
  auth?: AuthController | AuthConfigOptions;
  /** Internal flag used when creating a per-tenant Hono app inside TenantManager. */
  tenantMode?: boolean;
  /** Explicit trusted origins forwarded to per-tenant sub-apps. */
  allowedOrigins?: string[];
  /** Explicit host check forwarded to per-tenant sub-apps. */
  allowedHost?: (host: string) => boolean;
  /** Per-tenant decrypted BYOK keys supplier (passed only to tenant sub-apps). */
  getTenantKeys?: () => Partial<Record<ByokProvider, string>>;
}

export function createApi(service: BoardService, { buildId = clientBuildId(), t3Hub, t3Usage, t3UsageToken, t3ChatToken, leclickyRuntime, auth, tenantMode = false, allowedOrigins, allowedHost, getTenantKeys }: CreateApiOptions = {}) {
  const isTenant = tenantMode || Boolean(service.runtime.tenant);
  const actorId = isTenant ? (service.runtime.config.owner?.trim() || 'owner') : 'owner';
  const actorName = isTenant ? (service.runtime.config.owner?.trim() || 'Owner') : 'Owner';
  const emptyTenantUsage = (): UsageSnapshot => {
    const nowIso = new Date().toISOString();
    return {
      generatedAt: nowIso,
      timezone: service.runtime.config.timezone ?? boardTimezone(),
      coverage: [],
      days: [],
      agents: [],
      rhythm: {
        windowSeconds: 300,
        from: nowIso,
        to: nowIso,
        tokens: { inputUncached: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoningIncludedInOutput: 0, inputTotal: 0 },
        outputPerSecond: null,
      },
      limits: [],
      limitHistory: [],
    };
  };
  /**
   * Lot 1: where a review card's sourceRef is read. A conversation is read page by page back to its message (5 pages at
   * most); a private review conversation is never copied; a file must lie in the Board's own folders or a linked project path.
   */
  const reviewSourceDeps=():ReviewSourceDeps=>({
    sessionDetail:async sessionId=>{
      let page=await service.session(sessionId);if(!page)return null;
      const messages=[...page.messages];
      for(let i=0;i<4&&page?.history?.hasMore&&page.history.before;i++){
        page=await service.session(sessionId,page.history.before);if(!page)break;messages.unshift(...page.messages);
      }
      return {messages};
    },
    artifactDetail:id=>service.artifacts.detail(id),
    isPrivateArtifact:id=>service.artifacts.privateReviewConversation(id),
    allowedRoots:(()=>{
      if(isTenant)return [service.runtime.dataDir];
      const rt=service.runtime,roots=[rt.dataDir,configuredLearningRoot(rt),configuredWikiRoot(rt),configuredMemoryRoot(rt),join(rt.home,'projects')];
      try{roots.push(...service.store.workProjects.links().filter(link=>link.kind==='file'&&link.ref.startsWith('/')).map(link=>link.ref));}catch{/* A partial test service. */}
      return roots;
    })(),
  });
  /** #384: the objects a card's `ref` blocks name, read from the Board's own stores. */
  const refResolver=():RefResolver=>({
    page:(id,version)=>{try{return service.pages.served(id,version??service.pages.get(id).latest.version);}catch{return null;}},
    document:id=>{try{const detail=service.artifacts.detail(id) as {document?:{blocks?:{type:string;id:string}[]}|null};
      return (detail.document?.blocks??[]).filter(block=>block.type==='heading').map(block=>block.id);}catch{return null;}},
    file:(project,link)=>{try{const text=(service.previewProjectFile(project,link) as {text?:string}).text;return text===undefined?1:text.split('\n').length;}catch{return null;}},
    rows:(project,link)=>{try{return service.projectCsvTable(project,link).rows.length;}catch{return null;}},
    project:ref=>!!service.store.workProjects.find(ref),
    ticket:async ref=>{try{const snapshot=await service.snapshot();resolveWorkTicket(ref,[...snapshot.tickets,...service.workBoard.tickets()]);return true;}catch{return false;}},
  });
  const app = new Hono();
  const authController = tenantMode ? null : (auth instanceof AuthController ? auth : new AuthController(service.runtime, auth));
  if (authController?.tenants) {
    authController.tenants.setTenantApiFactory((tenantService, userId) => createApi(tenantService, {
      buildId,
      tenantMode: true,
      allowedOrigins: authController.trustedOrigins(),
      allowedHost: host => authController.isAllowedHost(host),
      getTenantKeys: () => authController.tenants!.getTenantDecryptedKeys(userId),
    }));
  }
  if (authController && authController.mode === 'oauth' && authController.tenants) {
    registerTenantContentRoutes(app, {
      isAllowedHost: host => authController.isAllowedHost(host),
      trustedOrigins: () => authController.trustedOrigins(),
      resolveRequestAuth: c => authController.resolveRequestAuth(c),
      getTenantStores: userId => {
        try {
          const ctx = authController.tenants!.getTenantContext(userId);
          return {
            artifacts: ctx.service.artifacts,
            pages: ctx.service.pages,
            observerHidden: observerHiddenKeys(async () => (await ctx.service.catalogue.read(undefined, { warm: false })).entries),
          };
        } catch {
          return null;
        }
      },
    });
  }
  /** #409: the tree topic an id or an alias names, for the teaches checks. */
  /** #409: one tree read per publish, for the teaches check and the recorded topics. */
  const teachesContext=()=>teachesTree(service.library.tree());
  // JSON is ~10x smaller compressed; Hono never compresses event streams. Skip duplicate compression inside tenant sub-apps.
  if (!tenantMode) app.use('/api/*', compress());
  // Telemetry, observation, and read-only POST endpoints never mutate domain read models (Today, Work, Inbox, Catalogue).
  const READ_ONLY_POSTS = new Set([
    '/api/ui-events', '/api/client-errors', '/api/agents/map-positions',
    '/api/mail/list', '/api/mail/message', '/api/mail/accounts',
    '/input-api/answers/fresh', '/input-api/examples', '/input-api/rooms/read',
    '/input-api/knowledge/recall', '/input-api/knowledge/health',
    '/agent-api/rooms/read', '/agent-api/calendar/list', '/agent-api/list',
    '/agent-api/messages', '/agent-api/receive', '/agent-api/context',
    '/calendar-bridge/snapshot', // handled selectively inside the route only when events actually changed
  ]);
  const isNonMutatingPost = (path: string) =>
    READ_ONLY_POSTS.has(path) || path.startsWith('/api/companion/sight/');
  // Any domain-mutating HTTP call immediately invalidates cached read projections so writes are reflected at once.
  const invalidateReads = (path?: string) => {
    if (path && isNonMutatingPost(path)) return;
    if (path === '/api/today/visit') {
      service.payloads?.invalidatePrefix?.('today');
      return;
    }
    if (path === '/api/catalogue/opened') {
      service.payloads?.invalidatePrefix?.('catalogue');
      service.catalogue?.invalidateCache?.();
      return;
    }
    service.payloads?.invalidate();
    service.catalogue?.invalidateCache?.();
    service.workflows?.invalidateList?.();
    if (typeof service.invalidateViews === 'function') service.invalidateViews();
    else { service.workspaceView?.invalidate(); service.workView?.invalidate(); }
  };
  for (const prefix of ['/api/*', '/input-api/*', '/artifact-api/*', '/agent-api/*', '/calendar-bridge/*']) {
    app.use(prefix, async (c, next) => {
      const mutating = c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.method !== 'OPTIONS';
      if (mutating) invalidateReads(c.req.path);
      try { await next(); } finally { if (mutating) invalidateReads(c.req.path); }
    });
  }
  const cachedJson = (c: Context, key: string, read: () => object | Promise<object>, maxAgeMs = 30_000, staleWhileRevalidateMs = 120_000) => {
    const refresh = c.req.query('refresh') === '1';
    return typeof service.payloads?.respond === 'function'
      ? service.payloads.respond(c, key, read, { refresh, maxAgeMs, staleWhileRevalidateMs })
      : Promise.resolve(read()).then(value => c.json(value));
  };
  // #441: every observer read passes one guard: a declared rule per GET route, no write, no private text in the answer.
  // The names are read again at most every 5 seconds: the Library list is built from several stores.
  let privateNames: { at: number; names: Promise<string[]> } | null = null;
  const readPrivateNames = async () => {
    let projects: string[] = [], pages: string[] = [];
    try { projects = service.store.workProjects.snapshot().projects.filter(projectHidden).flatMap(project => [project.title, project.slug]); } catch { /* A partial test service. */ }
    try { pages = (await service.catalogue.read(undefined, { warm: false })).entries.filter(isPrivateEntry).flatMap(entry => [entry.title, entry.id]).filter(name => name.length >= 8); } catch { /* No Library: projects only. */ }
    // A page title shorter than 8 characters (« Notes ») would mask every sentence with the word: the catalogue's own rule.
    return [...projects, ...pages].filter(Boolean);
  };
  app.use('/api/*', observerReadGuard(() => {
    if (!privateNames || Date.now() - privateNames.at > 5_000) privateNames = { at: Date.now(), names: readPrivateNames() };
    return privateNames.names;
  }));
  const publicCompanion=(id:string)=>{if(service.artifacts.privateReviewConversation(id))throw new ServiceError('ARTIFACT_PRIVATE_REVIEW','Read the assessed feedback on its question card.',404);};
  app.use('/calendar-bridge/*', bodyLimit({ maxSize: 8 * 1024 * 1024, onError: c => c.json({ error: 'EVENTKIT_SNAPSHOT_TOO_LARGE', code: 'EVENTKIT_SNAPSHOT_TOO_LARGE' }, 413) }));
  app.use('/calendar-bridge/*', async (c, next) => {
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    const token = c.req.header('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host) || c.req.header('origin') || !token || !service.calendar.eventKit.authenticates(token)) return c.json({ code: 'CALENDAR_BRIDGE_REQUIRED' }, 403);
    c.header('Cache-Control', 'no-store'); await next();
  });
  // A card can carry a picture made for its question (64 KiB of document, in its envelope).
  app.use('/input-api/*',bodyLimit({maxSize:131_072}));
  app.use('/input-api/*',async(c,next)=>{
    const host=c.req.header('host')??new URL(c.req.url).host;
    if(!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)||c.req.header('origin'))return c.json({code:'LOCAL_TOOL_REQUIRED'},403);
    const token=c.req.header('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if(!token||!service.managedInput.knows(token)&&!service.inputCredential.authenticate(token))return c.json({code:'INPUT_TOOL_REQUIRED'},403);
    c.header('Cache-Control','no-store');
    // #296: one repair of a stale tool list's string arguments, against the current schema, before any route reads them.
    const body=await c.req.json().catch(()=>undefined),repaired=repairToolBody(c.req.path,body);
    if(repaired!==body){
      const headers=new Headers(c.req.raw.headers);headers.delete('content-length');
      c.req.raw=new Request(c.req.raw.url,{method:c.req.raw.method,headers,body:JSON.stringify(repaired)});c.req.bodyCache={};
    }
    await next();
    if(c.res.ok){
      const envelope=await c.req.json().catch(()=>null);
      const identity=z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).safeParse(envelope?.identity);
      if(identity.success)await service.observeWorkTools?.(identity.data,c.req.header('x-master-board-tools-version'));
    }
  });
  // Artifacts section: the same private tool credential as /input-api, with room for one HTML page.
  app.use('/artifact-api/*',bodyLimit({maxSize:MAX_PAGE_BYTES+262_144,onError:c=>c.json({error:'PAGE_TOO_LARGE',code:'PAGE_TOO_LARGE'},413)}));
  app.use('/artifact-api/*',async(c,next)=>{
    const host=c.req.header('host')??new URL(c.req.url).host;
    if(!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)||c.req.header('origin'))return c.json({code:'LOCAL_TOOL_REQUIRED'},403);
    const token=c.req.header('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if(!token||!service.managedInput.knows(token)&&!service.inputCredential.authenticate(token))return c.json({code:'INPUT_TOOL_REQUIRED'},403);
    c.header('Cache-Control','no-store');await next();
  });
  app.use('/agent-api/*', bodyLimit({ maxSize: 65_536, onError: c => c.json({ error: 'Requête trop volumineuse.' }, 413) }));
  app.use('/agent-api/*', async (c, next) => {
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host) || c.req.header('origin')) return c.json({ error: 'Client local attendu.' }, 403);
    const token = c.req.header('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const actor=token?service.channel.authenticate(token):null;
    // A conversation with the La Régie tools posts in a group with board_room_post (/input-api/rooms), not here (#279).
    if (!actor) return c.json(c.req.path.startsWith('/agent-api/rooms/')
      ? { error: 'This route needs a Board agent connection. Use the board_room_read and board_room_post tools of the La Régie tools.', code: 'ROOM_TOOLS_REQUIRED' }
      : { error: 'Connexion d’agent requise.' }, 403);
    if(service.channel.nativeMailboxes().some(m=>m.session_id===actor)){
      const expected=service.channel.registrations().find(r=>r.id===actor)?.native_id;
      if(!expected||c.req.header('x-master-board-native-id')!==expected)return c.json({error:'Native caller does not match this mailbox.',code:'MAILBOX_NATIVE_ID_MISMATCH'},403);
    }
    c.header('Cache-Control', 'no-store'); await next();
  });
  const tooLarge = (c: Context) => c.json({ error: 'Requête trop volumineuse.', code: 'BODY_TOO_LARGE' }, 413);
  const boardOrigins = () => allowedOrigins ?? authController?.trustedOrigins() ?? [`http://127.0.0.1:${service.runtime.port}`, `http://localhost:${service.runtime.port}`, 'http://127.0.0.1:5176', 'http://localhost:5176', 'http://127.0.0.1:5177', 'http://localhost:5177'];
  const hostAllowed = (host: string) => allowedHost ? allowedHost(host) : authController ? authController.isAllowedHost(host) : /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host);
  /** #286: a private read for his own Board page: its action header, no foreign Origin, no cross-site fetch, no observer. */
  const ownerOnly = (c: Context) => {
    if (observerOf(c.req.header('cookie')) || c.req.query('observer') === '1') return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    const origin = c.req.header('origin'), site = c.req.header('sec-fetch-site');
    if ((origin !== undefined && !boardOrigins().includes(origin)) || (site !== undefined && site !== 'same-origin') || c.req.header('x-master-board-action') !== 'local')
      return c.json({ error: 'Action autorisée seulement depuis le board local.', code: 'INVALID_ORIGIN' }, 403);
    return null;
  };
  // #425: observer mode (the cookie or `?observer=1` alone) reads with GET and nothing else. Only its click record,
  // POST /api/ui-events (kept as `tester`), is let through. This runs before the body limit and every route.
  app.use('/api/*', async (c, next) => {
    if (observerRead(c) && c.req.method !== 'GET' && !(c.req.method === 'POST' && c.req.path === '/api/ui-events'))
      return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    await next();
  });
  // A pasted image is the one larger body: only its own route takes it.
  if (!tenantMode) {
    const smallBody = bodyLimit({ maxSize: 65_536, onError: tooLarge }), attachmentBody = bodyLimit({ maxSize: ATTACHMENT_BODY_MAX, onError: tooLarge });
    const sightBody = bodyLimit({ maxSize: SIGHT_BODY_MAX, onError: tooLarge }), documentTextBody = bodyLimit({ maxSize: DOCUMENT_TEXT_BODY_MAX, onError: tooLarge });
    app.use('/api/*', (c, next) => { const cap = bodyCap(c.req.path); return (cap === ATTACHMENT_BODY_MAX ? attachmentBody : cap === SIGHT_BODY_MAX ? sightBody : cap === DOCUMENT_TEXT_BODY_MAX ? documentTextBody : smallBody)(c, next); });
  }
  app.use('/api/*', async (c, next) => {
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    if (!hostAllowed(host)) return c.json({ error: 'Hôte non autorisé.', code: 'INVALID_HOST' }, 403);
    const mutation = !['GET', 'HEAD'].includes(c.req.method);
    // Observer mode (`?observer=1`, a simulated user): look at everything, change nothing. The guard above refuses its
    // writes (both forms) before this one; only its clicks are recorded, as `tester`.
    if (mutation) {
      const origin = c.req.header('origin');
      const site = c.req.header('sec-fetch-site');
      const allowed = boardOrigins();
      // A browser always sends Origin on a cross-site POST, so a missing Origin with the custom header is a local
      // program (scripts/personal-agent.mjs), never a page. Only the control routes listed here accept it. Answers,
      // messages and anything recorded as Owner's own words stay browser-only; agents reach roles with SendMessage.
      const localProgram = origin === undefined && LOCAL_PROGRAM_ROUTES.some(route => route.test(c.req.path));
      if (site === 'cross-site' || (!localProgram && (!origin || !allowed.includes(origin))) || c.req.header('x-master-board-action') !== 'local') return c.json({ error: 'Action autorisée seulement depuis le board local.', code: 'INVALID_ORIGIN' }, 403);
      if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'JSON attendu.', code: 'INVALID_CONTENT_TYPE' }, 415);
      if (Number(c.req.header('content-length') ?? 0) > bodyCap(c.req.path)) return tooLarge(c);
    }
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Master-Board-Build', buildId);
    await next();
  });
  if (authController) {
    app.use('/api/*', authController.isolationMiddleware());
  }
  app.onError((error, c) => {
    if (error instanceof TenantPathError) return c.json({ error: error.message, code: error.code }, 403);
    if (isTenantOrAuthError(error)) return c.json({ error: error.message, code: error.code }, error.status);
    if(error instanceof MainAgentError)return c.json({error:error.code,code:error.code},error.status);
    if(error instanceof WorkError)return c.json({error:error.code,code:error.code,...(error.detail?{detail:error.detail}:{})},error.status);
    if(error instanceof PlanError)return c.json({error:error.code,code:error.code,...error.detail},error.status);
    if(error instanceof WorkItemError)return c.json({error:error.code,code:error.code,...error.detail},error.status);
    if(error instanceof KickoffError)return c.json({error:error.code,code:error.code,...error.detail},error.status);
    if(error instanceof TicketRunError)return c.json({error:error.message,code:error.code},error.status as 400|403|404|409|502|503);
    if(error instanceof McpConnectorError)return c.json({error:error.message,code:error.code},error.status);
    if(error instanceof WorkProjectError){
      const available=error.detail?.available as string[]|undefined;
      return c.json({error:error.code,code:error.code,...error.detail,...(available?{hint:available.length?`Available projects: ${available.join(', ')}.`:'No local project exists yet. Create one with action create.'}:{})},error.status);
    }
    if(error instanceof WorkBoardError)return c.json({error:'The work board could not save this change. Reload and try again.',code:error.code},error.status);
    if (error instanceof MailError) return c.json({ error: error.code, code: error.code }, error.status);
    // Fixed words: any other message could quote mail or a token.
    if (c.req.path.startsWith('/api/mail/')) return c.json({ error: 'MAIL_FAILED', code: 'MAIL_FAILED' }, 500);
    if (error instanceof CalendarError) return c.json({ error: error.code, code: error.code }, error.status);
    if (error instanceof NotesError) return c.json({ error: error.code, code: error.code }, error.status);
    if (error instanceof PageNotesError) return c.json({ error: error.sentence ?? error.code, code: error.code }, error.status);
    if (error instanceof PracticeError) return c.json({ error: error.code, code: error.code }, error.status);
    if (error instanceof SourceError) return c.json({ error: error.code, code: error.code }, error.status);
    if (error instanceof PageRecordError) return c.json({ error: error.code, code: error.code }, error.status);
    if (error instanceof OutputVoteError) return c.json({ error: error.message, code: error.code }, error.status);
    if (error instanceof NightBlockError) return c.json({ error: error.message, code: error.code }, error.status);
    if(error instanceof RoutineStageSettingsError)return c.json({error:error.code,code:error.code,reason:error.reason},error.status);
    if(error instanceof WorkflowDetailError||error instanceof NewsSourceError)return c.json({error:error.code,code:error.code},error.status);
    if (error instanceof z.ZodError) return c.json({ error: error.issues.map(i => i.message).join(' '), code: 'INVALID_INPUT' }, 400);
    if (error instanceof ServiceError) return c.json({ error: error.message, code: error.code }, error.status);
    if (error instanceof ChannelError) return c.json({ error: error.message, code: error.code }, error.status);
    if (error instanceof RoomError) return c.json({ error: error.message, code: error.code, ...(error.detail ?? {}) }, error.status);
    if (error instanceof NativeActionError) return c.json({ error:error.code,code:error.code },error.status);
    if (error instanceof TerminalError || error instanceof PersonalError || error instanceof TodayActionError || error instanceof FocusError || error instanceof TodayVisitError || error instanceof NativeChatError || error instanceof NativeExecutionError || error instanceof ModelSettingsError) return c.json({error:error.code,code:error.code},error.status);
    if (error instanceof HistoryError) return c.json({ error: error.message, code: error.code }, 409);
    if (error instanceof AttentionError) return c.json({error:error.code,code:error.code,...(error.hint?{hint:error.hint}:{}),...(error.evidence?{evidence:error.evidence}:{})},error.status);
    if (error instanceof TicketCardError) return c.json({error:error.message,code:'TICKET_CARD'},400);
    if (error instanceof ColdReaderRefusalError) return c.json(error.payload, 400);
    if (error instanceof PageError) return c.json({error:error.message,code:error.code},error.status);
    if (error instanceof NativeDocumentError) return c.json({error:error.message,code:error.code,...error.detail},error.status);
    if (error instanceof ArtifactProbeError) return c.json({error:error.message,code:error.code,...error.detail},error.status);
    if (error instanceof RewriteTraceError) return c.json({error:error.message,code:error.code},error.status);
    if (error instanceof ArtifactError) return c.json({error:error.code,code:error.code},error.status);
    if (error instanceof LibraryError) return c.json({error:error.code,code:error.code,issues:error.issues},error.status);
    if (error instanceof KnowledgeChangeError) return c.json({error:error.code,code:error.code},error.status);
    if (error instanceof PersonalAgentError) return c.json({error:error.code,code:error.code},error.status);
    if (error instanceof WorkflowSettingsError) return c.json({error:error.code,code:error.code},error.status);
    if (error instanceof CompanionError) return c.json({error:error.code,code:error.code},error.status);
    if (error instanceof WorkBriefJobError) return c.json({error:error.message,code:error.code},409);
    if (error instanceof NewsStoreError) return c.json({ error: error.message, code: `NEWS_${error.code.toUpperCase().replace('-', '_')}` }, error.code === 'not-found' ? 404 : error.code === 'conflict' ? 409 : 400);
    if (error instanceof SyntaxError) return c.json({ error: 'JSON invalide.', code: 'INVALID_JSON' }, 400);
    console.error('[api]', error instanceof Error ? error.name : 'error');
    return c.json({ error: safeError(error), code: 'SOURCE_ERROR' }, 502);
  });
  // The explicit small length keeps health out of Hono's asynchronous compression queue.
  app.get('/api/display-settings', c => c.json(publicBoardSettings(service.runtime.config)));
  app.get('/api/display-preferences', c => c.json(service.displayPreferences.read()));
  app.post('/api/display-preferences', async c => {
    if (c.req.query('observer') === '1') return c.json({ code: 'OBSERVER_READ_ONLY' }, 403);
    return c.json(service.displayPreferences.write(await c.req.json()));
  });
  app.get('/api/health', c => c.body(HEALTH_BODY,200,{'Content-Type':'application/json; charset=UTF-8','Content-Length':String(Buffer.byteLength(HEALTH_BODY))}));
  if (authController) authController.registerRoutes(app);
  app.get('/api/client-errors', c => c.json({ errors: service.clientErrors.list() }));
  // #441: an observer never reads the private words (nor their file's path): the server already masked every answer with
  // them, so its page installs an empty list and keeps its built-in rule.
  app.get('/api/private-words', c => c.json(observerRead(c) ? { rules: emptyPrivateWords(), error: false, path: '' } : service.privateWords.read()));
  app.post('/api/private-words', async c => {
    if (c.req.query('observer') === '1') return c.json({ code: 'OBSERVER_READ_ONLY' }, 403);
    return c.json(service.privateWords.write(await c.req.json()));
  });
  app.post('/api/client-errors', async c => c.json({ error: service.clientErrors.add(await c.req.json()) }, 202));
  app.get('/api/calendar', async c => {
    const snapshot = await service.calendar.snapshot({ from: c.req.query('from'), to: c.req.query('to') });
    // #446 round 3: an observer (cookie or `?observer=1`) reads no notes and no Mac calendar link.
    return c.json(observerRead(c) ? { ...snapshot, events: snapshot.events.map(observerCalendarEvent) } : snapshot);
  });
  app.get('/api/calendar/access',c=>c.json(service.calendar.eventKit.connection()));
  app.post('/api/calendar/providers/accounts', async c => { z.object({}).strict().parse(await c.req.json()); return c.json(service.calendar.providers.view()); });
  app.post('/api/calendar/providers/connect', async c => {
    const { provider, ...input } = z.object({ provider: z.enum(['google', 'outlook', 'microsoft365']), expectedEmail: z.string().min(3).max(254), clientId: z.string().max(200).optional(), clientSecret: z.string().max(500).optional(), tenant: z.string().max(64).optional() }).strict().parse(await c.req.json());
    return c.json({ url: await service.calendar.providers.connect(provider, input) });
  });
  app.post('/api/calendar/providers/remove', async c => { await service.calendar.providers.remove(z.object({ id: z.string().uuid() }).strict().parse(await c.req.json()).id); return c.json({ ok: true }); });
  app.post('/api/calendar/providers/refresh', async c => {
    z.object({}).strict().parse(await c.req.json());
    void service.calendar.providers.refresh();
    return c.json({ ok: true });
  });
  app.get('/api/calendar/agent', async c => c.json(await service.calendar.agentSnapshot({ from: c.req.query('from'), to: c.req.query('to') })));
  app.post('/api/calendar/settings', async c => c.json(service.calendar.settings(await c.req.json())));
  app.post('/api/calendar/items', async c => c.json(service.calendar.create(await c.req.json())));
  app.post('/api/calendar/items/:id', async c => c.json(await service.calendar.update(c.req.param('id'), await c.req.json())));
  app.post('/api/calendar/items/:id/match', async c => c.json(service.calendar.match(c.req.param('id'), await c.req.json())));
  app.post('/api/calendar/connect', async c => { z.object({}).strict().parse(await c.req.json()); return c.json(await service.calendar.eventKit.connect()); });
  // The badge needs two numbers. Everything else is a POST, so the browser guard above applies: an Origin from the Board plus its action header.
  app.get('/api/today', c => {
    const observer = observerRead(c);
    return cachedJson(c, observer ? 'today:observer' : 'today', async () => {
      const today = await service.today.snapshot();
      return observer ? { ...today, today: { ...today.today, events: today.today.events.map(observerTodayEvent) } } : today;
    }, 30_000);
  });
  // #449: « Ce qu'il te reste » and « Reprendre où tu t'es arrêté ». An observer gets no private to-do and no private NOW text.
  // #478: his own page (the Board's action header, same origin: `ownerOnly`) gets his private titles; the page masks them
  // under his Show / Hide private switch. An agent or a script without that header keeps the masked titles.
  app.get('/api/today/left', c => {
    const observer = observerRead(c) || observerOf(c.req.header('cookie')) || c.req.query('observer') === '1';
    const ownerPage = !observer && ownerOnly(c) === null;
    const key = observer ? 'today-left:observer' : ownerPage ? 'today-left:owner-page' : 'today-left:owner';
    return cachedJson(c, key, () => service.todayLeft(!observer, ownerPage), 30_000);
  });
  app.get('/api/today/qcm', c => {
    const observer = observerRead(c) || observerOf(c.req.header('cookie')) || c.req.query('observer') === '1';
    return cachedJson(c, observer ? 'today-qcm:observer' : 'today-qcm', async () => {
      const cat = await service.catalogue.read();
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
      const match = (cat.entries ?? [])
        .filter((entry) => !entry.archivedAt && (!observer || !entry.private) && /\bqcm\b|\bquiz\b/i.test(`${entry.title ?? ''} ${entry.id ?? ''} ${entry.key ?? ''}`))
        .sort((a, b) => Date.parse(b.at || b.createdAt || '') - Date.parse(a.at || a.createdAt || ''))[0];
      if (!match) return { qcm: null };
      const stamp = match.at || match.createdAt || '';
      const ts = Date.parse(stamp);
      if (!Number.isFinite(ts) || ts < cutoff) return { qcm: null };
      return {
        qcm: {
          id: match.id,
          title: match.title,
          summary: match.summary ?? null,
          url: match.url,
          at: stamp,
          topics: match.topics ?? [],
        },
      };
    }, 60_000);
  });
  // 15/11: the owner's page keeps his own private to-dos (masked by the page); an observer never receives them.
  app.get('/api/work-board', c => {
    const domain = c.req.query('domain'), agent = c.req.query('agent'), thread = c.req.query('thread');
    const group = z.enum(['date','state']).optional().parse(c.req.query('group'));
    const ownerView = !(observerOf(c.req.header('cookie')) || c.req.query('observer') === '1');
    const key = `work-board:${ownerView ? 'owner' : 'obs'}:${domain ?? ''}:${agent ?? ''}:${thread ?? ''}:${group ?? ''}`;
    return cachedJson(c, key, () => service.workBoardSnapshot({ domain, agent, thread, group }, ownerView), 30_000);
  });
  // #337: Work › Asked. The owner's page keeps his own private to-dos (masked by the page), like /api/work-board.
  app.get('/api/work-board/asked', c => {
    const ownerView = !(observerOf(c.req.header('cookie')) || c.req.query('observer') === '1');
    return cachedJson(c, ownerView ? 'work-board-asked:owner' : 'work-board-asked:obs', () => service.workBoardAsked(ownerView), 30_000);
  });
  // #193: each local project carries its slug, description, private flag, revision and counts across both task stores.
  app.get('/api/work/projects', c => cachedJson(c, 'work-projects', () => ({ ...service.workProjectsWithCounts(),
    captureAgents: service.personalAgents.all().filter(agent => agent.nativeId && agent.enabled && agent.role !== 'editor').map(agent => agent.role) }), 30_000));
  // One local project's home by id or slug: tasks of both stores, linked pages (metadata only), files and URLs.
  // #458 round 3: an observer never receives a private ancestor, sub-project or « Lié depuis » title (observerProjectHome).
  app.get('/api/work/projects/:ref/home', c => { const home = service.projectHome(c.req.param('ref')); return c.json(observerRead(c) ? observerProjectHome(home) : home); });
  /*
   * #275: a project page's and the Learning page's six sections. `:ref` is a project id or slug, or `@learning`.
   * GET reads the record with his open cards and what happened since yesterday; PATCH replaces the given fields against
   * the revision read (409 PLAN_STALE with the current record). Start makes NOW one To-dos row in progress.
   */
  app.get('/api/plans', c => cachedJson(c, 'plans', () => service.planCards(), 30_000));
  app.get('/api/plans/:ref', c => cachedJson(c, `plan:${c.req.param('ref')}`, () => service.planView(c.req.param('ref')), 30_000));
  app.patch('/api/plans/:ref', async c => {
    const { owner } = planOwner(c.req.param('ref'), service.planDeps());
    const input = PlanPatchSchema.parse(await c.req.json());
    const before = service.store.plans.get(owner);
    const after = service.store.plans.write(owner, input, actorId);
    const changed = (['projectGoal', 'goal', 'now', 'milestones'] as const).filter(key => input[key] !== undefined && JSON.stringify(before[key]) !== JSON.stringify(after[key]));
    if (changed.length) service.store.plans.log(owner, { who: 'You', actor: actorId, text: `Changed ${changed.map(key => key === 'projectGoal' ? 'the project goal' : key === 'goal' ? 'the goal of the week' : key === 'now' ? 'NOW' : 'the plan').join(', ')}` });
    return c.json(service.planView(c.req.param('ref')));
  });
  app.post('/api/plans/:ref/start', async c => {
    const { requestId } = z.object({ requestId: z.string().uuid() }).strict().parse(await c.req.json());
    return c.json(service.startNow(c.req.param('ref'), requestId));
  });
  app.post('/api/plans/:ref/done', c => c.json(service.finishNow(c.req.param('ref'))));
  app.post('/api/plans/:ref/notes', async c => {
    const { owner } = planOwner(c.req.param('ref'), service.planDeps());
    return c.json(service.store.plans.addNote(owner, await c.req.json(), actorId), 201);
  });
  app.delete('/api/plans/:ref/notes/:id', c => {
    const { owner } = planOwner(c.req.param('ref'), service.planDeps());
    return c.json(service.store.plans.removeNote(owner, c.req.param('id')));
  });
  // #275 add bar: a file or a photo he picks, kept in the Board's data folder and linked to the project.
  app.post('/api/work/projects/:id/uploads', async c => c.json(await service.uploadToProject(c.req.param('id'), await c.req.json()), 201));
  // Only a file the project links from its own upload folder. A photo renders; anything else downloads.
  app.get('/api/work/projects/:id/uploads/:name', async c => {
    const name = c.req.param('name');
    const path = UPLOAD_NAME.test(name) ? service.uploadPath(c.req.param('id'), name) : null;
    if (!path || !existsSync(path)) return c.json({ error: 'NOT_FOUND', code: 'NOT_FOUND' }, 404);
    const image = imageType(name);
    return new Response(new Uint8Array(readFileSync(path)), { headers: { 'content-type': image ?? 'application/octet-stream', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'", 'cache-control': 'private, max-age=3600',
      ...(image ? {} : { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name.slice(37))}` }) } });
  });
  /*
   * #286: a linked file's preview, for his own Board only. A GET, so the write guard above does not run: it needs the
   * Board's action header (a page elsewhere cannot send it), no foreign Origin or cross-site fetch, and no observer.
   */
  app.get('/api/work/projects/:id/files/preview', c => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    const projectId = c.req.param('id');
    const linkId = c.req.query('link') ?? '';
    if (isTenant) {
      const rawPath = c.req.query('path');
      if (rawPath !== undefined) assertPathInsideRoot(rawPath, service.runtime.dataDir);
      linkedFile(service.store.workProjects, projectId, FileTargetSchema.parse({ linkId }), { allowedRoot: service.runtime.dataDir });
    }
    return c.json(service.previewProjectFile(projectId, linkId));
  });
  // #325: a linked CSV as a table: the same owner-only read as the preview; the write also passes the /api write guard.
  app.get('/api/work/projects/:id/files/table', c => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    const projectId = c.req.param('id');
    const linkId = c.req.query('link') ?? '';
    if (isTenant) {
      linkedFile(service.store.workProjects, projectId, FileTargetSchema.parse({ linkId }), { allowedRoot: service.runtime.dataDir });
    }
    return c.json(service.projectCsvTable(projectId, linkId));
  });
  app.post('/api/work/projects/:id/files/table', async c => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    const projectId = c.req.param('id');
    const body = await c.req.json();
    if (isTenant) {
      const parsed = z.object({ linkId: z.string().uuid() }).passthrough().parse(body);
      linkedFile(service.store.workProjects, projectId, { linkId: parsed.linkId }, { allowedRoot: service.runtime.dataDir });
    }
    return c.json(service.writeProjectCsv(projectId, body));
  });
  // #286 Reveal in Finder: `open -R` on a linked path only (the write guard checks Origin and the observer cookie).
  app.post('/api/work/projects/:id/files/reveal', async c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    if (isTenant) return c.json({ error: 'Reveal in Finder is disabled in cloud workspaces.', code: 'TENANT_REVEAL_FORBIDDEN' }, 403);
    return c.json(await service.revealProjectFile(c.req.param('id'), await c.req.json()));
  });
  app.post('/api/work/projects', async c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Read-only.' }, 403);
    const input = z.object({ title, workMode: z.enum(WORK_MODES).nullable().optional() }).strict().parse(await c.req.json());
    return c.json(service.store.workProjects.create(input.title, '', '', input.workMode ?? null), 201);
  });
  app.patch('/api/work/projects/:id', async c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    const input = ProjectPatchSchema.parse(await c.req.json());
    const { hidden, expectedRevision, area, parent, workMode, ...changes } = input;
    // Chantier 3: {workMode} sets or clears the project's mode A, B or C (no revision), like {parent}.
    if (workMode !== undefined) {
      const project = service.store.workProjects.setWorkMode(c.req.param('id'), workMode);
      if (parent === undefined && !Object.keys(changes).length && hidden === undefined && area === undefined) return c.json({ project: projectHeader(project) });
    }
    // #339: {parent} sets or removes the one parent (no revision: title and body stay as they are). A cycle is a 409.
    if (parent !== undefined) {
      service.relateProject(c.req.param('id'), parent);
      if (!Object.keys(changes).length && hidden === undefined && area === undefined) return c.json(service.workProjectsWithCounts());
    }
    // #209: {area} applies to any project id and answers with the projects snapshot, like {hidden}.
    if (area !== undefined && !Object.keys(changes).length) {
      if (hidden !== undefined) service.store.workProjects.visibility(c.req.param('id'), hidden);
      return c.json(service.store.workProjects.setArea(c.req.param('id'), area));
    }
    // {hidden} alone keeps its old answer: the visibility snapshot. It also applies to GitHub project ids.
    if (!Object.keys(changes).length) {
      if (hidden === undefined) return c.json({ error: 'Nothing to change.', code: 'INVALID_INPUT' }, 400);
      return c.json(service.store.workProjects.visibility(c.req.param('id'), hidden));
    }
    if (area !== undefined) service.store.workProjects.setArea(c.req.param('id'), area);
    if (expectedRevision === undefined) return c.json({ error: 'PROJECT_REVISION_REQUIRED', code: 'PROJECT_REVISION_REQUIRED' }, 400);
    const project = service.store.workProjects.edit(c.req.param('id'), changes, expectedRevision);
    if (hidden !== undefined) service.store.workProjects.visibility(project.id, hidden);
    return c.json({ project: projectHeader(project) });
  });
  // A link from a local project to a Board page, a local file path or a web address. The same link twice returns the first.
  app.post('/api/work/projects/:id/links', async c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    const input = ProjectLinkSchema.parse(await c.req.json());
    if (isTenant && input.kind === 'file') {
      assertPathInsideRoot(input.ref, service.runtime.dataDir);
    }
    return c.json(service.linkProject(c.req.param('id'), input, actorId));
  });
  // Removes the link only: a linked page stays in Library.
  app.delete('/api/work/projects/:id/links/:linkId', c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    const project = service.store.workProjects.find(c.req.param('id'));
    if (!project) return c.json({ error: 'PROJECT_NOT_FOUND', code: 'PROJECT_NOT_FOUND' }, 404);
    return c.json(service.store.workProjects.removeLink(project.id, c.req.param('linkId')));
  });
  /*
   * 15/11: a Work item as a page. GET reads the item's title, Markdown body, its body revision and its links; PATCH
   * renames it or saves its body against the text the editor started from (409 WORK_ITEM_STALE with the current text).
   * A GitHub issue writes back to GitHub (502 WORK_ITEM_SYNC_FAILED when GitHub does not take it).
   */
  const isPrivateLocalTicket = (id: string) => service.store.tasks().some(t => t.id === id && t.private === true);
  app.get('/api/work/items/:id/page', async c => {
    const id = c.req.param('id');
    if (observerRead(c) && isPrivateLocalTicket(id)) throw new WorkItemError('WORK_ITEM_NOT_FOUND', 404);
    const item = await workItemPage(id, service.workItemDeps());
    if (!observerRead(c)) {
      const creator = await service.ticketRunDispatcher.creator(item.id);
      if (creator) item.creator = { name: creator.name, runMode: creator.runMode };
    }
    return c.json(item);
  });
  // #374: the ticket thread of a work item, in time order (read-only; agents write with board_work action comment).
  app.get('/api/work/items/:id/thread', async c => {
    const id = c.req.param('id');
    if (observerRead(c) && isPrivateLocalTicket(id)) throw new WorkItemError('WORK_ITEM_NOT_FOUND', 404);
    return c.json(await service.ticketThread(id));
  });
  app.patch('/api/work/items/:id', async c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    return c.json(await editWorkItem(c.req.param('id'), await c.req.json(), service.workItemDeps()));
  });
  app.post('/api/work/items/:id/links', async c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    const raw = await c.req.json();
    if (isTenant && raw && typeof raw === 'object' && (raw as { kind?: unknown }).kind === 'file') {
      assertPathInsideRoot(String((raw as { ref?: unknown }).ref ?? ''), service.runtime.dataDir);
    }
    return c.json(await linkWorkItem(c.req.param('id'), raw, actorId, service.workItemDeps()));
  });
  app.delete('/api/work/items/:id/links/:linkId', c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    return c.json(service.workItems.removeLink(c.req.param('id'), c.req.param('linkId')));
  });
  // W4: Always-On Morning Kickoff + Discovery Harvester (strictly read-only GET; owner-only transactional writes).
  app.get('/api/kickoff', c => {
    c.header('cache-control', 'no-store');
    return c.json(service.kickoff.snapshot({ observer: observerRead(c), demo: service.runtime.demo }));
  });
  app.post('/api/kickoff/proposals/:id/promote', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const res = service.kickoff.promote(c.req.param('id'), await c.req.json(), { demo: service.runtime.demo });
    service.workspaceView.invalidate(); service.payloads.invalidate();
    return c.json(res);
  });
  app.post('/api/kickoff/proposals/:id/snooze', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    return c.json(service.kickoff.snooze(c.req.param('id'), await c.req.json(), { demo: service.runtime.demo }));
  });
  app.post('/api/kickoff/proposals/:id/dismiss', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    return c.json(service.kickoff.dismiss(c.req.param('id'), await c.req.json(), { demo: service.runtime.demo }));
  });
  app.post('/api/work-board/todos',async c=>{
    if(c.req.query('observer')==='1')return c.json({error:'Observer mode is read-only.'},403);
    const input=TodoWriteSchema.parse(await c.req.json());
    if (input.action === 'create' && input.assignee && !service.personalAgents.all().some(agent => agent.role === input.assignee && agent.enabled)) return c.json({code:'WORK_BOARD_OWNER'},403);
    if (input.action === 'update' && input.id.startsWith('local:')) {
      const result = service.store.writeTaskRequest(input);
      return 'row' in result ? c.json(result.row) : c.json({ code: result.error }, result.error === 'NOT_FOUND' ? 404 : 409);
    }
    const derived=input.action==='update'&&(!input.id.startsWith('todo:')||service.workBoard.list().find(row=>row.id===input.id)?.kind==='agent')
      ?(await service.workBoardSnapshot()).rows:[];
    return c.json(service.workBoard.write(input,service.notes,derived));
  });
  app.post('/api/work-board/notes/:id/read',c=>{
    if(c.req.query('observer')==='1')return c.json({error:'Observer mode is read-only.'},403);
    return c.json(service.workBoard.readNote(c.req.param('id')));
  });
  app.post('/api/today/visit', async c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Observer mode is read-only.' }, 403);
    const { through } = z.object({ through: z.string().datetime() }).strict().parse(await c.req.json());
    return c.json(service.today.visit(through));
  });
  app.get('/api/today/verdicts', c => c.json({ verdicts: service.todayVerdicts.list(z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(c.req.query('day'))) }));
  app.post('/api/today/verdict', async c => c.json(service.todayVerdicts.set(await c.req.json())));
  app.get('/api/mail/state', c => cachedJson(c, 'mail-state', () => service.mail.state(), 15_000));
  const mailId = z.object({ id: z.string().min(1).max(100) }).strict();
  app.post('/api/mail/list', async c => c.json({ messages: await service.mail.list(z.object({ limit: z.number().int().min(1).max(2000) }).strict().parse(await c.req.json()).limit) }));
  app.post('/api/mail/message', async c => c.json(await service.mail.body(mailId.parse(await c.req.json()).id)));
  app.post('/api/mail/read', async c => { await service.mail.markRead(mailId.parse(await c.req.json()).id); return c.json({ ok: true }); });
  app.post('/api/mail/accounts', async c => { z.object({}).strict().parse(await c.req.json()); return c.json(await service.mail.accounts()); });
  app.post('/api/mail/connect', async c => {
    const { provider, ...input } = z.object({ provider: z.enum(['gmail', 'outlook', 'microsoft365']), expectedEmail: z.string().max(254).optional(), clientId: z.string().max(200).optional(), clientSecret: z.string().max(500).optional(), tenant: z.string().max(64).optional() }).strict().parse(await c.req.json());
    return c.json({ url: await service.mail.connect(provider, input) });
  });
  app.post('/api/mail/remove', async c => { await service.mail.remove(mailId.parse(await c.req.json()).id); return c.json({ ok: true }); });
  app.post('/api/mail/filter', async c => { const { id, mode } = z.object({ id: z.string().min(1).max(100), mode: z.enum(['none', 'claude']) }).strict().parse(await c.req.json()); await service.mail.setFilter(id, mode); return c.json({ ok: true }); });
  app.post('/api/mail/retry-filter', async c => { await service.mail.retryFilter(mailId.parse(await c.req.json()).id); return c.json({ ok: true }); });
  app.post('/api/mail/style', async c => { await service.mail.setStyle(z.object({ style: z.string().max(5000) }).strict().parse(await c.req.json()).style); return c.json({ ok: true }); });
  app.post('/api/mail/vip', async c => { const { entry, on } = z.object({ entry: z.string().min(1).max(300), on: z.boolean() }).strict().parse(await c.req.json()); return c.json({ vip: await service.mail.setVip(entry, on) }); });
  app.post('/api/mail/ask', async c => { const { id, role, question } = z.object({ id: z.string().min(1).max(100), role: z.enum(['Coach', 'Tutor']), question: z.string().min(1).max(5000) }).strict().parse(await c.req.json()); return c.json({ answer: await service.mail.ask(id, role, question) }); });
  app.get('/calendar-bridge/config', c => c.json(service.calendar.eventKit.request()));
  app.post('/calendar-bridge/snapshot', async c => {
    try {
      const connection = service.calendar.eventKit.accept(await c.req.json());
      if (service.calendar.eventKit.lastAcceptChanged) service.payloads?.invalidatePrefix?.('today');
      return c.json(connection);
    }
    catch (error) {
      // #330: the bridge logs which fields failed. Paths hold only indexes and field names, never values.
      if (error instanceof z.ZodError) return c.json({ error: 'EVENTKIT_SNAPSHOT_INVALID', code: 'EVENTKIT_SNAPSHOT_INVALID',
        issues: error.issues.slice(0, 20).map(issue => ({ path: issue.path.join('.'), code: issue.code })) }, 400);
      throw error;
    }
  });
  app.get('/api/notes', c => c.json(service.notes.snapshot()));
  app.post('/api/notes', async c => c.json(service.notes.create(await c.req.json())));
  // Owner's notes become his message to a new assistant conversation, which can propose calendar items.
  app.post('/api/notes/consolidate', async c => c.json(service.notes.consolidate(await c.req.json(), input => service.companion.create({ ...input, context: null })), 202));
  app.post('/api/notes/:id', async c => c.json(service.notes.update(c.req.param('id'), await c.req.json())));
  app.post('/api/notes/:id/delete', async c => c.json(service.notes.remove(c.req.param('id'), await c.req.json())));
  app.get('/api/native/pins',async c=>{const pins=await service.nativeApps.pins();return c.json(observerRead(c)?observerPins(pins):pins);});
  app.post('/api/native/pins/import',async c=>{
    if(service.runtime.demo)throw new NativeChatError('NATIVE_DEMO');
    const input=z.object({requestId:z.string().uuid(),providers:z.array(z.enum(['claude','codex'])).min(1).max(2).optional()}).strict().parse(await c.req.json());
    const pins=await service.nativeApps.pins();if(input.providers){pins.pins=pins.pins.filter(p=>input.providers!.includes(p.provider));pins.sources=pins.sources.filter(s=>input.providers!.includes(s.provider));}
    const result=service.attention.importPins(pins,input.requestId);await service.native.list(true);return c.json(result);
  });
  // One event each time a conversation's real state changes, so a page never waits for its next poll.
  app.get('/api/live',c=>{
    if(c.req.header('sec-fetch-site')==='cross-site')return c.json({code:'INVALID_ORIGIN'},403);
    const isObserver=observerRead(c);
    let stop=()=>{};
    const encoder=new TextEncoder();
    const body=new ReadableStream({
      start(controller){
        const send=(text:string)=>{try{controller.enqueue(encoder.encode(text));}catch{stop();}};
        const keep=setInterval(()=>send(':\n\n'),25_000);
        const off=service.onLiveChange(()=>send('data: changed\n\n'));
        // #443: the « Nouveau » list changed (a new ticket, page, task, delivery or card, or a seen mark).
        const offNew=service.onNouveauChange(fingerprint=>send(`event: ${NOUVEAU_EVENT}\ndata: ${fingerprint}\n\n`));
        // Observers never receive raw patch/probe/rewrite payloads (which can contain private feedback summaries).
        const offPatch=isObserver?()=>{} :service.onPagePatch(ev=>send(`event: ${PAGE_PATCH_SSE_EVENT}\ndata: ${JSON.stringify(ev)}\n\n`));
        const offProbe=isObserver?()=>{} :service.onProbeUpdate(ev=>send(`event: ${PROBE_SSE_EVENT}\ndata: ${JSON.stringify(ev)}\n\n`));
        const offRewrite=isObserver?()=>{} :service.onRewriteTrace(ev=>send(`event: ${REWRITE_TRACE_SSE_EVENT}\ndata: ${JSON.stringify(ev)}\n\n`));
        stop=()=>{clearInterval(keep);off();offNew();offPatch();offProbe();offRewrite();};
        send(`event: build\ndata: ${buildId}\n\n`);
      },
      cancel(){stop();},
    });
    return new Response(body,{headers:{'content-type':'text/event-stream','cache-control':'no-store'}});
  });
  // Page sight: the open tabs receive the side assistant's requests and post their answers.
  app.get('/api/companion/sight/events',c=>{
    if(c.req.header('sec-fetch-site')==='cross-site')return c.json({code:'INVALID_ORIGIN'},403);
    let stop=()=>{};
    const encoder=new TextEncoder();
    const body=new ReadableStream({
      start(controller){
        const send=(text:string)=>{try{controller.enqueue(encoder.encode(text));}catch{stop();}};
        const keep=setInterval(()=>send(':\n\n'),25_000);
        const off=service.sight.subscribe(request=>send(`data: ${JSON.stringify(request)}\n\n`));
        stop=()=>{clearInterval(keep);off();};
        send(':\n\n');
      },
      cancel(){stop();},
    });
    return new Response(body,{headers:{'content-type':'text/event-stream','cache-control':'no-store'}});
  });
  app.post('/api/companion/sight/:id',async c=>c.json({accepted:service.sight.reply(c.req.param('id'),await c.req.json())}));
  app.get('/api/sessions/:id/native',async c=>{
    const id=c.req.param('id'),version=await service.native.versionForView(id);
    return service.payloads.respond(c,`native:${id}:${version}:${service.nativeChat.viewRevision()}`,()=>service.nativeChat.snapshot(id));
  });
  app.post('/api/sessions/:id/native/activate',async c=>{const v=z.object({requestId:z.string().uuid()}).strict().parse(await c.req.json());return c.json(await service.nativeChat.activate(c.req.param('id'),v.requestId));});
  app.post('/api/sessions/:id/native/send',async c=>c.json(await service.nativeChat.dispatch(c.req.param('id'),await c.req.json()),202));
  app.post('/api/sessions/:id/native/answer',async c=>c.json(await service.nativeChat.answer(c.req.param('id'),await c.req.json())));
  app.get('/api/sessions/:id/native/files',async c=>c.json(await service.nativeChat.files(c.req.param('id'),c.req.query('q')??'')));
  app.get('/api/sessions/:id/native/commands',async c=>c.json(await service.nativeChat.commands(c.req.param('id'))));
  app.post('/api/sessions/:id/native/attachments',async c=>c.json(await service.nativeChat.attach(c.req.param('id'),await c.req.json())));
  app.post('/api/sessions/:id/native/file',async c=>c.json(await service.nativeChat.openFile(c.req.param('id'),await c.req.json())));
  app.post('/api/sessions/:id/native/queue',async c=>c.json(await service.nativeChat.enqueue(c.req.param('id'),await c.req.json())));
  app.post('/api/sessions/:id/native/queue/:item/remove',async c=>{
    const input=z.object({editing:z.boolean().optional()}).strict().parse(await c.req.json());
    return c.json(await service.nativeChat.dequeue(c.req.param('id'),c.req.param('item'),input.editing));
  });
  app.post('/api/sessions/:id/native/queue/:item/send',async c=>c.json(await service.nativeChat.sendQueued(c.req.param('id'),c.req.param('item'))));
  app.post('/api/sessions/:id/native/stop',async c=>{const v=z.object({requestId:z.string().uuid(),turnId:z.string().uuid()}).strict().parse(await c.req.json());return c.json(await service.nativeChat.stop(c.req.param('id'),v.turnId,v.requestId));});
  app.post('/api/sessions/:id/native/open',async c=>c.json(await service.nativeChat.open(c.req.param('id'),await c.req.json())));
  app.post('/api/sessions/:id/native/title',async c=>{const v=z.object({requestId:z.string().uuid(),title:z.string().trim().min(1).max(180)}).strict().parse(await c.req.json());const result=await service.nativeChat.rename(c.req.param('id'),v.title,v.requestId);const ref=await service.native.reference(c.req.param('id'));if(ref)service.attention.updatePreferences(ref.session,{titleOverride:null});await service.native.list(true);return c.json(result);});
  app.get('/api/sessions/:id/native/events',c=>{
    if(c.req.header('sec-fetch-site')==='cross-site')return c.json({code:'INVALID_ORIGIN'},403);
    const id=c.req.param('id');
    return streamSSE(c,async stream=>{
      let closed=false,pending=false,again=false;let end!:()=>void;const stopped=new Promise<void>(resolve=>{end=resolve;});
      const emit=async()=>{if(closed)return;if(pending){again=true;return;}pending=true;try{await stream.writeSSE({event:'state',data:JSON.stringify(await service.nativeChat.snapshot(id))});}catch{closed=true;end();}finally{pending=false;if(again&&!closed){again=false;void emit();}}};
      const dispose=service.nativeChat.subscribe(id,()=>void emit()),timer=setInterval(()=>void emit(),3000);
      // #321: a reply written outside the Board (Claude Desktop) shows within a second: one stat of the transcript, sent on change.
      let seen:string|null=null;const watch=setInterval(()=>void service.native.versionForView(id).then(version=>{if(seen!==null&&version!==seen)void emit();seen=version;},()=>undefined),1000);
      stream.onAbort(()=>{closed=true;end();});await emit();await stopped;clearInterval(timer);clearInterval(watch);dispose();
    });
  });
  app.get('/api/learning',async c=>c.json(await service.personal.learning()));
  // #460: the user's standing principles, read from the native document `user-profile` (or its older id) (heading + first sentence per level-2 section).
  // Learn's « Tes principes » block and the Board tools' MCP instructions read it; { profile: null } when the document is missing.
  app.post('/api/profile/keep',async c=>{
    const body=z.object({sectionId:z.string().min(1).max(200),keep:z.boolean()}).strict().parse(await c.req.json());
    service.keepPrinciple(body.sectionId,body.keep);
    return c.json({profile:service.profile()});
  });
  app.get('/api/profile',c=>{
    // #425: an observer (either form) never reads a private principle, and never the agents' text.
    const observer=observerRead(c);
    return cachedJson(c,observer?'profile:obs':'profile',()=>{const profile=service.profile({observer});return {profile,agentText:observer?null:profileAgentText(profile)};},30_000);
  });
  app.patch('/api/learning/today/:id',async c=>c.json(await service.personal.setTodayAction(c.req.param('id'),await c.req.json())));
  // Focus (#156): the Coach's project of the week or weekend. An observer reads it without private words; the /api guard refuses its POST.
  app.get('/api/focus',c=>{const obs=Boolean(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1');return cachedJson(c,obs?'focus:obs':'focus',()=>service.personal.focus.snapshot(new Date(),obs),30_000);});
  app.post('/api/focus/steps/:id',async c=>c.json(await service.personal.focus.setStep(c.req.param('id'),await c.req.json())));
  app.get('/api/artifacts',c=>cachedJson(c,'artifacts',()=>({artifacts:service.artifacts.list()}),30_000));
  app.get('/api/artifacts/:id/source-versions/:sha256',c=>c.json(service.artifacts.sourceVersion(c.req.param('id'),c.req.param('sha256'))));
  app.get('/api/artifacts/:id/citations/:sha256',c=>c.json(service.artifacts.resolveCitation(c.req.param('id'),c.req.param('sha256'))));
  agentsApi(app, service);
  // #530: T3 Code threads, read side. The hub is built on first use.
  // Two token providers, one per scope and Keychain item (docs/t3-tokens.md); neither serves the other reader.
  // The chat reader (#530 slice 2c) reads `master-board-t3-chat` (scope `orchestration:read`); the spend reader
  // (#555 slice 2) reads `master-board-t3-diagnostics` (scope `diagnostics:read`). A demo Board reads no Keychain.
  const tokenFile = resolveT3TokenFile({ ...process.env, MASTER_BOARD_DATA_DIR: service.runtime.dataDir });
  const t3ChatTokenSource: T3TokenSource = t3ChatToken ?? (service.runtime.demo || isTenant ? noT3TokenSource : keychainT3ChatToken({tokenFile}));
  const t3UsageTokenSource: T3TokenSource = t3UsageToken ?? (service.runtime.demo || isTenant ? noT3TokenSource : keychainT3UsageToken({tokenFile}));
  let engine: T3HeadlessAgentEngine | undefined = t3Hub ? wrapHubAsAgentEngine(t3Hub) : undefined;
  const getAgentEngine = () =>
    (engine ??= createT3HeadlessEngine({
      token: t3ChatTokenSource.token,
      onAuthRefused: t3ChatTokenSource.invalidate,
      origin: `http://127.0.0.1:${service.runtime.port}`,
    }));
  const getT3Hub = () => getAgentEngine().hub;
  if (typeof service.attachAgentEngine === 'function') service.attachAgentEngine(getAgentEngine);
  if (typeof service.attachT3Hub === 'function') service.attachT3Hub(getT3Hub);
  // #729: provider-neutral headless engine health & reconnect endpoints.
  app.get('/api/engine/status', async c => {
    const observer = observerRead(c);
    const force = !observer && c.req.query('refresh') === '1';
    const status = await getAgentEngine().status({ force, observer });
    return c.json(status);
  });
  app.post('/api/engine/reconnect', async c => {
    const denied = ownerOnly(c);
    if (denied) return denied;
    await getAgentEngine().reconnect();
    return c.json(await getAgentEngine().status({ observer: false }));
  });
  const t3Prefs = createT3ThreadPrefsStore(service);
  t3ThreadPrefsApi(app, t3Prefs, { ownerOnly });
  t3Api(app, getT3Hub, {
    ownerOnly,
    onThreadCreated: (threadId, input) => {
      if (input.projectMode || input.parentThreadId) {
        t3Prefs.patch({
          threadId,
          ...(input.projectMode ? { pinned: true, projectMode: true } : {}),
          ...(input.parentThreadId ? { parentOverride: input.parentThreadId } : {}),
        });
      }
    },
  });
  registerLeClickyApi(app, service, { getT3Hub, ownerOnly, observerRead, runtime: leclickyRuntime, getTenantKeys });
  registerWorkflowRepairRoutes(
    app,
    {
      workflowSupervisor: service.workflowSupervisor,
      workflowRepair: service.workflowRepair,
      workflowGraph: service.workflowGraph,
      runtime: service.runtime,
    },
    {
      isObserver: observerRead,
      isTenantMode: () => isTenant,
      getT3Hub: isTenant ? () => null : () => getT3Hub(),
    },
  );
  registerCustomWorkflowRoutes(app, service, {
    ownerOnly,
    observerRead,
    getT3Hub: isTenant ? () => null : getT3Hub,
  });
  registerIntelRadarRoutes(app, service, { disableBackgroundLoop: isTenant });
  registerEveningBlockRoutes(app, service, {
    tenantMode: isTenant,
    ...(authController?.mode === 'oauth' ? { autoSchedule: false } : {}),
  });
  registerWhileAwayRoutes(app, service, { ownerOnly });
  registerMorePagesRoutes(app, service, { ownerOnly });
  registerCollectionRoutes(app, service, { ownerOnly, isObserverRequest: observerRead });
  // #555: model spend in USD from T3's usage summary. Without a token it answers `not-connected` and never calls T3.
  let spend: T3UsageReader | undefined = t3Usage;
  t3UsageApi(app, () => (spend ??= new T3UsageReader({
    baseUrl: resolveHeadlessT3Url(), token: t3UsageTokenSource.token, onAuthRefused: t3UsageTokenSource.invalidate,
    origin: `http://127.0.0.1:${service.runtime.port}`, timeZone: boardTimezone,
    boardUsage: async days => service.runtime.demo ? demoUsage() : isTenant ? emptyTenantUsage() : service.usage.snapshot(days),
  })));
  app.get('/api/main-agents',async c=>{await service.freshenAgentDirectory();return c.json({...service.mainAgents.snapshot(),checking:service.agentDirectoryChecking});});
  app.post('/api/main-agents',async c=>c.json(await service.addMainAgent(await c.req.json())));
  app.post('/api/main-agents/:id/remove',async c=>c.json(service.mainAgents.remove(c.req.param('id'),MainAgentRemoveSchema.parse(await c.req.json()))));
  app.post('/api/main-agents/:id/label',async c=>c.json(service.mainAgents.rename(c.req.param('id'),MainAgentRenameSchema.parse(await c.req.json()))));
  app.post('/api/main-agents/order',async c=>c.json(service.mainAgents.order(MainAgentOrderSchema.parse(await c.req.json()))));
  app.get('/api/personal-agents',c=>{
    const shell=c.req.query('view')==='shell';
    return service.payloads.respond(c,`personal-agents:${shell?'shell':'full'}`,async()=>{
      await service.desktopRoleBindings.freshen();
      await Promise.all(service.personalAgents.all().map(a=>service.personalAgents.inspectHold(a.role)));
      const agents=service.personalAgents.all().map(a=>service.desktopRoleBindings.failure(a.role)?{...a,status:'unavailable' as const}:a);
      return shell?{agents:agents.map(shellAgent),reader:{runs:service.personalReaderJobs.snapshot()}}:
        {agents,inputs:service.personalAgentInputs.status(),reader:{batches:service.personalReader.list(),runs:service.personalReaderJobs.snapshot(),progress:service.personalReader.progress(),budget:service.personalReader.budget()}};
    },{sections:shell?['agents','reader']:['agents','inputs','reader'],maxAgeMs:30_000,staleWhileRevalidateMs:120_000});
  });
  app.get('/api/workflow-settings',c=>c.json(service.workflowSettings.snapshot()));
  app.get('/api/workflow-settings/:id',c=>c.json(service.workflowSettings.get(WorkflowIdSchema.parse(c.req.param('id')))));
  app.get('/api/workflow-settings/:id/history',c=>c.json(service.workflowSettings.history(WorkflowIdSchema.parse(c.req.param('id')))));
  app.post('/api/workflow-settings/:id',async c=>c.json(service.workflowSettings.update(WorkflowIdSchema.parse(c.req.param('id')),await c.req.json(),{kind:'human',id:actorName})));
  app.post('/api/workflow-settings/:id/rollback',async c=>c.json(service.workflowSettings.rollback(WorkflowIdSchema.parse(c.req.param('id')),await c.req.json(),{kind:'human',id:actorName})));
  app.get('/api/personal-agents/:role',async c=>{await service.desktopRoleBindings.sync();const role=PersonalRoleSchema.parse(c.req.param('role'));await service.personalAgents.inspectHold(role);const a=service.personalAgents.snapshot(role);return c.json(service.desktopRoleBindings.failure(role)?{...a,status:'unavailable'}:a);});
  app.get('/api/personal-agents/:role/history',async c=>{
    const role=PersonalRoleSchema.parse(c.req.param('role')),before=c.req.query('before'),version=await service.roleHistoryVersion(role,before);
    return service.payloads.respond(c,`role-history:${role}:${before??''}:${version}`,()=>service.roleHistory(role,before));
  });
  app.post('/api/personal-agents/:role/seen',async c=>c.json(service.personalAgents.seen(PersonalRoleSchema.parse(c.req.param('role')),await c.req.json())));
  app.post('/api/personal-agents/:role/messages',async c=>c.json(service.personalAgents.humanMessage(PersonalRoleSchema.parse(c.req.param('role')),await c.req.json()),202));
  app.post('/api/personal-agents/:role/mode',async c=>{await service.desktopRoleBindings.sync(true);const role=PersonalRoleSchema.parse(c.req.param('role'));if(service.desktopRoleBindings.failure(role))throw new ServiceError('PERSONAL_DESKTOP_UNAVAILABLE','Verify the selected Desktop conversation before changing its owner.',409);return c.json(await service.personalAgents.setMode(role,await c.req.json()));});
  app.post('/api/personal-agents/:role/settings',async c=>c.json(service.personalAgents.settings(PersonalRoleSchema.parse(c.req.param('role')),await c.req.json())));
  app.post('/api/personal-agents/:role/stop',async c=>{const input=z.object({runId:z.string().uuid().optional()}).strict().parse(await c.req.json());return c.json(service.personalAgents.stop(PersonalRoleSchema.parse(c.req.param('role')),input.runId));});
  app.post('/api/personal-agents/:role/resolve',async c=>c.json(await service.personalAgents.resolve(PersonalRoleSchema.parse(c.req.param('role')),await c.req.json())));
  const parseDeleteBody = async (c: Context) => {
    const raw = await c.req.text();
    if (!raw.trim()) return { reason: undefined as string | undefined };
    return z.object({ reason: z.string().trim().max(800).optional() }).strict().parse(JSON.parse(raw));
  };
  const logDeletion = (entry: { kind: 'page' | 'document' | 'card' | 'task'; objectId: string; action: 'delete' | 'restore'; actor: string; at?: string; reason?: string | null }) => {
    try { service.store?.recordDeletion?.(entry); } catch { /* Test doubles without store. */ }
  };
  app.get('/api/artifacts/:id',c=>{
    const id = c.req.param('id');
    const del = service.artifacts.deletedInfo(id);
    if (del) {
      let title = id;
      try { title = service.artifacts.detail(id, undefined, { includeDeleted: true }).artifact.title; } catch { /* fallback */ }
      return c.json({ error: 'ARTIFACT_DELETED', code: 'ARTIFACT_DELETED', deleted: { at: del.deletedAt, by: del.deletedBy, reason: del.reason, title } }, 404);
    }
    service.artifactService.refresh(id);
    // #608: his text after a pause becomes a revision before it is read; a draft still being written comes with the latest revision.
    const revision=c.req.query('revision');
    if(!revision)service.nativeDocuments.flushOwner(id);
    const detail=service.artifacts.detail(id,revision),draft=service.nativeDocuments.ownerDraft(id);
    return c.json({...detail,sectionEdits:service.nativeDocuments.sectionEdits(id),
      ...(draft&&draft.base===detail.artifact.revision?{ownerDraft:draft}:{}),removedWords:service.nativeDocuments.removedWords(id),
      // #616 review: the draft this revision of his came from, so the browser's kept words know it is still his session.
      ownerCommit:service.nativeDocuments.commitOf(id,detail.artifact.revision)});
  });
  // #600: owner-only soft delete & restore for native documents. Nothing is erased from disk.
  app.post('/api/artifacts/:id/delete', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const id = c.req.param('id');
    const { reason } = await parseDeleteBody(c);
    const res = service.artifacts.deleteArtifact(id, actorId, reason);
    if (!res.alreadyDeleted) logDeletion({ kind: 'document', objectId: id, action: 'delete', actor: actorId, at: res.deletedAt, reason: res.reason });
    service.workspaceView.invalidate(); service.payloads.invalidate();
    return c.json(res);
  });
  app.post('/api/artifacts/:id/restore', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const id = c.req.param('id');
    const { reason } = await parseDeleteBody(c);
    const res = service.artifacts.restoreArtifact(id, actorId, reason);
    if (!res.alreadyActive) logDeletion({ kind: 'document', objectId: id, action: 'restore', actor: actorId, at: res.restoredAt, reason: res.reason });
    service.workspaceView.invalidate(); service.payloads.invalidate();
    return c.json(res);
  });
  // #314: the owner edits a text section of a native document, from the revision he read. A stale revision is refused with the current text.
  // #608: he writes in the document: his text is saved as a draft, and becomes one revision by him after a 30 s pause.
  app.post('/api/artifacts/:id/text',async c=>{const refused=ownerOnly(c);if(refused)return refused;const id=c.req.param('id');const saved=service.nativeDocuments.ownerText(id,await c.req.json());return c.json(saved);});
  app.post('/api/artifacts/:id/words',async c=>{const refused=ownerOnly(c);if(refused)return refused;const id=c.req.param('id');const done=service.nativeDocuments.ownerWords(id,await c.req.json());service.workspaceView.invalidate();service.payloads.invalidate();return c.json(done);});
  app.post('/api/artifacts/:id/sections/:sectionId',async c=>c.json(service.nativeDocuments.ownerSection(c.req.param('id'),c.req.param('sectionId'),await c.req.json())));
  app.post('/api/artifacts/:id/preferences',async c=>c.json(service.artifacts.preferences(c.req.param('id'),await c.req.json())));
  app.post('/api/artifacts/:id/drafts',async c=>c.json(service.artifacts.saveDraft(c.req.param('id'),await c.req.json())));
  app.post('/api/artifacts/:id/attempts',async c=>c.json(await service.artifactService.submit(c.req.param('id'),await c.req.json())));
  app.post('/api/artifacts/:id/deliver',async c=>c.json(await service.artifactService.deliver(c.req.param('id'),await c.req.json())));
  app.post('/api/artifacts/:id/reviews',async c=>c.json(service.artifactService.review(c.req.param('id'),await c.req.json()),202));
  app.post('/api/artifacts/:id/record',async c=>c.json(await service.artifactService.record(c.req.param('id'),await c.req.json())));
  app.post('/api/artifacts/:id/aids/explain',async c=>c.json(service.artifacts.explainAid(c.req.param('id'),await c.req.json())));
  // #697: 100x Artifact Interaction — shared T3 <-> Board probes, snapshot reruns & atomic coupled recompose/revert.
  app.get('/api/artifacts/:id/probes',c=>{
    service.artifacts.summary(c.req.param('id'));
    return c.json({ artifactId: c.req.param('id'), probes: service.artifactProbes.list(c.req.param('id')) });
  });
  app.post('/api/artifacts/:id/probes',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const probe=service.artifactProbes.create(c.req.param('id'),await c.req.json());
    return c.json({ probe }, probe.status==='running'?202:201);
  });
  app.get('/api/probes/:probeId',c=>c.json({ probe: service.artifactProbes.get(c.req.param('probeId')) }));
  app.patch('/api/probes/:probeId',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    return c.json({ probe: service.artifactProbes.updateUiState(c.req.param('probeId'),await c.req.json()) });
  });
  app.post('/api/probes/:probeId/rerun',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    return c.json({ probe: service.artifactProbes.rerun(c.req.param('probeId')) });
  });
  app.post('/api/artifacts/:id/recompose',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const id=c.req.param('id');
    const body=await c.req.json() as { expectedRevision?: string; probeId?: string; summary?: string; feedback?: string; patches?: Array<{ blockId: string; field: 'markdown' | 'caption'; afterText: string }> };
    const beforeDoc=typeof body.expectedRevision==='string'?service.nativeDocuments.documentAt(id,body.expectedRevision):null;
    const res=service.artifactProbes.recompose(id,body,{ provider:'cli', sessionId:null });
    // Automatically record permanent `(before, feedback, after)` rewrite traces for each changed block!
    const feedbackText=(typeof body.feedback==='string'&&body.feedback.trim())||(typeof body.summary==='string'&&body.summary.trim())||'Recompose au propre';
    const traces=[];
    if(beforeDoc&&Array.isArray(body.patches)){
      for(const patch of body.patches){
        if(!res.changedBlockIds.includes(patch.blockId))continue;
        const blk=beforeDoc.blocks.find(b=>b.id===patch.blockId);
        let beforeText='';
        if(blk&&patch.field==='markdown'&&(blk.type==='text'||blk.type==='aside'))beforeText=blk.markdown;
        else if(blk&&patch.field==='caption'&&(blk.type==='image'||blk.type==='interactive'||blk.type==='video'))beforeText=blk.caption??'';
        traces.push(service.rewriteTraces.record({
          artifactId:id, blockId:patch.blockId, field:patch.field, beforeText, afterText:patch.afterText,
          feedback:feedbackText, fromRevision:res.previousRevision, toRevision:res.revision,
        }));
      }
    }
    service.workspaceView.invalidate();service.payloads.invalidate();
    service.emitPagePatch({ kind:'document', id, version:null, revision:res.revision, domId:res.changedBlockIds[0]??null, selector:null, heading:null, originalText:null, mode:'replace', patchHtml:'', matchedBy:'recompose', summary:feedbackText, at:new Date().toISOString() });
    return c.json({ ...res, traces });
  });
  app.get('/api/artifacts/:id/rewrites',c=>{
    service.artifacts.summary(c.req.param('id'));
    return c.json({ artifactId:c.req.param('id'), traces:service.rewriteTraces.listForArtifact(c.req.param('id')) });
  });
  app.post('/api/artifacts/:id/rewrites',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const id=c.req.param('id');
    const res=service.rewriteTraces.applyRewrite(id,await c.req.json(),{ provider:'cli', sessionId:null });
    service.workspaceView.invalidate();service.payloads.invalidate();
    service.emitPagePatch({ kind:'document', id, version:null, revision:res.revision, domId:res.trace.blockId, selector:null, heading:null, originalText:null, mode:'replace', patchHtml:'', matchedBy:'rewrite', summary:res.trace.feedback.slice(0,180), at:new Date().toISOString() });
    return c.json(res,201);
  });
  app.post('/api/rewrites/:traceId/resolve',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const res=service.rewriteTraces.resolve(c.req.param('traceId'),await c.req.json(),{ provider:'cli', sessionId:null });
    if(res.revision){
      service.workspaceView.invalidate();service.payloads.invalidate();
      service.emitPagePatch({ kind:'document', id:res.trace.artifactId, version:null, revision:res.revision, domId:res.trace.blockId, selector:null, heading:null, originalText:null, mode:'replace', patchHtml:'', matchedBy:'rewrite-revert', summary:'Réécriture annulée', at:new Date().toISOString() });
    }
    return c.json(res);
  });
  app.get('/api/feedback/rewrites',c=>{
    const limit=Number(c.req.query('limit')||'50');
    return c.json({ traces:service.rewriteTraces.listRecentForReview(Number.isFinite(limit)?limit:50) });
  });
  app.post('/api/artifacts/:id/revert',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const id=c.req.param('id');
    const res=service.artifactProbes.revert(id,await c.req.json(),{ provider:'cli', sessionId:null });
    service.workspaceView.invalidate();service.payloads.invalidate();
    service.emitPagePatch({ kind:'document', id, version:null, revision:res.revision, domId:null, selector:null, heading:null, originalText:null, mode:'replace', patchHtml:'', matchedBy:'revert', summary:'Annuler -> version précédente', at:new Date().toISOString() });
    return c.json(res);
  });
  app.get('/api/courses',c=>cachedJson(c,'courses',()=>service.artifacts.courses(),30_000));
  app.get('/api/courses/:id',c=>c.json(service.artifacts.course(c.req.param('id'))));
  // One Reader batch followed by recorded ids. Read-only; message text is never returned.
  // Built on first use: some test doubles of the service have no store.
  let traces:ReaderBatchTraces|null=null;
  const batchTraces=()=>traces??=new ReaderBatchTraces(service.store.db,{tutorMode:()=>{try{return service.personalAgents.snapshot('tutor').mode;}catch{return null;}}});
  app.get('/api/workflows/reader/batches',c=>cachedJson(c,'workflows:reader-batches',()=>({batches:batchTraces().list()}),15_000));
  app.get('/api/workflows/reader/batches/:batchId/trace',c=>c.json(batchTraces().trace(c.req.param('batchId'))));
  // #378: the skills check line for Workflows. Names and codes only, never paths.
  app.get('/api/skills-check',async c=>c.json(isTenant ? await tenantSkillsStatus(service.runtime.dataDir) : await skillsGuard.status(c.req.query('refresh')==='1')));
  app.get('/api/workflow-graph',async c=>c.json(service.workflowRepair.decorate(await service.workflowGraph.get(c.req.query('refresh')==='1'))));
  app.get('/api/workflow-repairs',c=>c.json({incidents:service.workflowRepair.list()}));
  app.get('/api/workflows/health',async c=>{
    const workflowId=c.req.query('workflowId')?.trim()||undefined;
    const graph=await service.workflowGraph.get(c.req.query('refresh')==='1').catch(()=>null);
    return c.json(await service.workflowSupervisor.health(graph,workflowId));
  });
  app.post('/api/workflows/:id/diagnose',async c=>{
    const id=c.req.param('id').trim();
    if(!id||id.length>120)return c.json({code:'INVALID_WORKFLOW_ID',error:'Invalid workflow id.'},400);
    const body=await c.req.json().catch(()=>({})) as {reason?:string;stage?:string;command?:string};
    let reason=typeof body.reason==='string'?body.reason:null;
    if(!reason){
      const graph=await service.workflowGraph.get(false).catch(()=>null);
      const wf=graph?.workflows.find(w=>w.id===id||w.routineId===id);
      if(wf?.reason&&wf.status!=='ok')reason=wf.reason;
    }
    const result=await service.workflowSupervisor.diagnoseWorkflow(id,{reason,stage:typeof body.stage==='string'?body.stage:undefined,command:typeof body.command==='string'?body.command:undefined});
    return c.json(result);
  });
  app.post('/api/workflows/:id/retry',async c=>{
    const id=c.req.param('id').trim();
    if(!id||id.length>120)return c.json({code:'INVALID_WORKFLOW_ID',error:'Invalid workflow id.'},400);
    const result=await service.workflowSupervisor.retryWorkflow(id);
    return c.json(result);
  });
  app.post('/api/workflows/incidents/:id/resolve',async c=>{
    const id=c.req.param('id').trim();
    const body=await c.req.json().catch(()=>({})) as {note?:string};
    const incident=service.workflowSupervisor.resolveIncident(id,typeof body.note==='string'&&body.note.trim()?body.note.trim():'Resolved manually from Workflows.');
    if(!incident)return c.json({code:'INCIDENT_NOT_FOUND',error:'Incident not found.'},404);
    return c.json({incident});
  });
  app.get('/api/workflows',c=>cachedJson(c,'workflows:list',()=>service.workflows.list(),30_000));
  // #418: read-only, the same check `service:install` runs at the source (scripts/install-check.ts).
  // #418: a hold whose installer cannot be confirmed for 15 minutes blocks the routines; the screens say so.
  app.get('/api/install/hold',c=>c.json({blocked:blockedHold(service.store.db)}));
  app.get('/api/install/jobs',c=>c.json(installCheckAtSource({dataDir:service.runtime.dataDir,home:service.runtime.home})));
  app.get('/api/workflows/:id/detail',async c=>c.json(await service.workflows.detail(c.req.param('id'))));
  app.get('/api/workflows/:id/stage-settings',async c=>c.json((await service.workflows.detail(pipelineId(c.req.param('id')))).stageSettings));
  app.get('/api/workflows/:id/stage-settings/history',c=>c.json(service.routineStageSettings.history(c.req.param('id'))));
  app.post('/api/workflows/:id/stage-settings',async c=>c.json(service.routineStageSettings.mutate(c.req.param('id'),await c.req.json())));
  app.post('/api/workflows/:id/stage-settings/rollback',async c=>c.json(service.routineStageSettings.mutate(c.req.param('id'),await c.req.json(),'rollback')));
  app.get('/api/workflows/:id/documents/:documentId',async c=>c.json(await service.workflows.document(c.req.param('id'),c.req.param('documentId'))));
  app.get('/api/workflows/morning-brief/sources/history',c=>c.json(publicSourceHistory(service.news.sources.history())));
  app.post('/api/workflows/morning-brief/sources',async c=>c.json(publicSourceResult(service.news.sources.mutate('add',await c.req.json()))));
  app.post('/api/workflows/morning-brief/sources/remove',async c=>c.json(publicSourceResult(service.news.sources.mutate('remove',await c.req.json()))));
  app.post('/api/workflows/morning-brief/sources/suspend',async c=>c.json(publicSourceResult(service.news.sources.mutate('suspend',await c.req.json()))));
  app.post('/api/workflows/morning-brief/sources/resume',async c=>c.json(publicSourceResult(service.news.sources.mutate('resume',await c.req.json()))));
  app.post('/api/workflows/morning-brief/sources/rollback',async c=>c.json(publicSourceResult(service.news.sources.mutate('rollback',await c.req.json()))));
  app.get('/api/personal/sources/:id',async c=>c.json(await service.personal.source(c.req.param('id'))));
  const terminalSession=async(id:string)=>{const detail=await service.session(id);if(!detail)throw new TerminalError('SESSION_NOT_FOUND',404);return detail.session;};
  app.get('/api/sessions/:id/terminal',async c=>{
    const session=await terminalSession(c.req.param('id'));
    const role=session.provider==='claude'&&session.nativeId?service.personalAgents.roleOf(session.nativeId):null;
    if(role&&service.personalAgents.snapshot(role).status==='running')return c.json({provider:session.provider,nativeId:session.nativeId,available:false,mode:'unavailable',reason:'PERSONAL_RUN_BUSY'});
    if(session.nativeId&&service.coordination.byNative(session.provider,session.nativeId)?.activeRunId)return c.json({provider:session.provider,nativeId:session.nativeId,available:false,mode:'unavailable',reason:'COORDINATION_WORKER_BUSY'});
    return c.json(await service.terminal.capability(session));
  });
  app.post('/api/sessions/:id/terminal',async c=>{
    const {requestId}=z.object({requestId:z.string().uuid()}).strict().parse(await c.req.json());
    const session=await terminalSession(c.req.param('id'));
    const role=session.provider==='claude'&&session.nativeId?service.personalAgents.roleOf(session.nativeId):null;
    if(role)await service.personalAgents.setMode(role,{mode:'manual',requestId});
    if(session.nativeId)service.coordination.releaseNative(session.provider,session.nativeId);
    return c.json(await service.personalHandoff(session,requestId,()=>service.terminal.prepare(session,requestId)));
  });
  app.get('/api/terminal/:id/events',c=>{
    if(c.req.header('sec-fetch-site')==='cross-site')return c.json({code:'INVALID_ORIGIN'},403);
    const id=c.req.param('id');service.terminal.inspect(id);
    return streamSSE(c,async stream=>{
      let end:()=>void=()=>{},queued=0,stopped=false,pending=Promise.resolve();
      const finished=new Promise<void>(resolve=>{end=resolve;});
      const dispose=service.terminal.subscribe(id,event=>{
        if(stopped)return;const data=JSON.stringify(event);queued+=Buffer.byteLength(data);
        if(queued>1024*1024){stopped=true;end();return;}
        pending=pending.then(async()=>{await stream.writeSSE({data});queued-=Buffer.byteLength(data);if(event.kind==='closed'){stopped=true;end();}}).catch(()=>{stopped=true;end();});
      });
      stream.onAbort(()=>{stopped=true;dispose();end();});
      try{await finished;await pending;}finally{dispose();}
    });
  });
  app.post('/api/terminal/:id/input',async c=>{
    const {sequence,data}=z.object({sequence:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),data:z.string().min(1).max(8192)}).strict().parse(await c.req.json());
    return c.json(await service.terminal.input(c.req.param('id'),sequence,data));
  });
  app.post('/api/terminal/:id/resize',async c=>{
    const {cols,rows}=z.object({cols:z.number().int().min(20).max(400),rows:z.number().int().min(6).max(160)}).strict().parse(await c.req.json());
    return c.json(await service.terminal.resize(c.req.param('id'),cols,rows));
  });
  app.get('/api/companion',async c=>{const snapshot=await service.companion.snapshot();return c.json({...snapshot,conversations:snapshot.conversations.filter(conversation=>!service.artifacts.privateReviewConversation(conversation.id))});});
  app.get('/api/companion/context',async c=>{
    const q=c.req.query(),value={kind:q.kind,id:q.id,...(q.editionId?{editionId:q.editionId}:{}),...(q.editionAttempt?{editionAttempt:Number(q.editionAttempt)}:{}),...(q.editionVersion?{editionVersion:q.editionVersion}:{}),...(q.questionId?{questionId:q.questionId}:{}),...(q.revision?{revision:q.revision}:{})};
    return c.json(await service.companion.contexts.capture(companionContext.parse(value),{observer:observerRead(c)}));
  });
  app.post('/api/companion/page-preview',async c=>{
    const {page}=z.object({page:CompanionPageSchema}).strict().parse(await c.req.json());return c.json(await service.companion.pages.capture(page));
  });
  app.post('/api/companion/conversations',async c=>{
    const input=z.object(companionInput).strict().parse(await c.req.json());
    if(input.context?.kind==='artifact'&&input.context.questionId)service.artifacts.noteHelp(input.context.id,input.context.questionId,input.context.revision,input.requestId);
    return c.json(service.companion.create(input),202);
  });
  app.get('/api/companion/conversations/:id',c=>{publicCompanion(c.req.param('id'));return c.json(service.companionStore.detail(c.req.param('id'),c.req.query('before')));});
  app.patch('/api/companion/conversations/:id',async c=>{
    publicCompanion(c.req.param('id'));
    const input=z.object({title:title.refine(s=>!/[\r\n\u0000]/.test(s))}).strict().parse(await c.req.json());
    return c.json(service.companionStore.rename(c.req.param('id'),input.title));
  });
  app.post('/api/companion/conversations/:id/messages',async c=>{
    publicCompanion(c.req.param('id'));
    const input=z.object({...companionInput,expectedSegmentId:z.string().uuid()}).strict().parse(await c.req.json());
    if(input.context?.kind==='artifact'&&input.context.questionId)service.artifacts.noteHelp(input.context.id,input.context.questionId,input.context.revision,input.requestId);
    return c.json(service.companion.send(c.req.param('id'),input),202);
  });
  app.get('/api/companion/turns/:id',c=>{publicCompanion(service.companionStore.turn(c.req.param('id')).conversationId);return c.json(service.companionStore.update(c.req.param('id'),z.number().int().min(0).max(100_000).parse(Number(c.req.query('from')??0))));});
  app.post('/api/companion/conversations/:id/stop',async c=>{
    const input=z.object({turnId:z.string().uuid()}).strict().parse(await c.req.json());
    const stopped=service.companion.stop(c.req.param('id'),input.turnId);
    return c.json(service.artifacts.privateReviewConversation(c.req.param('id'))?{...stopped,text:'Internal assessment. Read feedback on its question card.',reply:'',context:null,page:null}:stopped);
  });
  app.post('/api/companion/conversations/:id/export',async c=>{
    publicCompanion(c.req.param('id'));
    const input=z.object({requestId:z.string().uuid()}).strict().parse(await c.req.json());return c.json(await service.exportCompanion(c.req.param('id'),input.requestId));
  });
  app.post('/api/sessions/:id/continue',async c=>{
    const input=z.object({requestId:z.string().uuid(),provider:z.enum(['codex','claude']),mode:z.enum(['native-fork','context-copy']),questionId:z.string().min(1).max(250).optional()}).strict().parse(await c.req.json());
    return c.json(service.continuations.start(c.req.param('id'),input),202);
  });
  app.get('/api/native-continuations/:id',c=>c.json(service.continuations.get(c.req.param('id'))));
  app.get('/api/work-brief/status',c=>service.payloads.respond(c,'work-brief:status',()=>{
    if(!service.runtime.demo)recoverWorkBrief(service.runtime,service.workBrief);
    return service.workBrief.wakeStatus(new Date(),service.runtime.demo);
  }));
  app.get('/api/work-brief/preview',c=>service.payloads.respond(c,'work-brief:preview',()=>{
    if(!service.runtime.demo)recoverWorkBrief(service.runtime,service.workBrief);
    return service.workBrief.preview(new Date(),service.runtime.demo);
  }));
  app.get('/api/work-brief',async c=>{
    const date=c.req.query('date');if(date&&!validWorkDate(date))return c.json({code:'INVALID_DATE'},400);
    return service.payloads.respond(c,`work-brief:${date??''}`,()=>{
      if(!service.runtime.demo)recoverWorkBrief(service.runtime,service.workBrief);
      return {...service.workBrief.snapshot(new Date(),date,service.runtime.demo),...service.workBriefActivity.snapshot(new Date(),service.workBrief.settings().enabled)};
    });
  });
  app.get('/api/work-notes',c=>{
    const dates=c.req.queries('date');
    if(dates?.length!==1||!validWorkDate(dates[0]))return c.json({code:'INVALID_DATE'},400);
    const date=dates[0],artifacts=service.artifacts.list(),note=artifacts.find(a=>a.id===`work-notes-${date}`);
    const result:WorkNotesDay={date,
      note:note?{id:note.id,title:note.title,summary:note.summary,revision:note.revision,registeredAt:note.registeredAt,readAt:note.readAt}:null,
      additions:artifacts.flatMap(a=>(a.additions??[]).filter(addition=>workDate(new Date(addition.at))===date)
        .map(addition=>({artifactId:a.id,artifactTitle:a.title,conceptIds:a.conceptIds,courseId:a.courseId,addition})))
        .sort((a,b)=>Date.parse(a.addition.at)-Date.parse(b.addition.at))};
    return c.json(result);
  });
  app.patch('/api/work-brief/preferences',async c=>{
    const input=z.object({enabled:z.boolean()}).strict().parse(await c.req.json());
    return c.json({enabled:service.workBrief.settingsUpdate(input).enabled});
  });
  app.post('/api/work-brief/run',async c=>{
    const input=z.object({requestId:z.string().uuid(),trigger:z.enum(['manual','catch-up'])}).strict().parse(await c.req.json());
    return c.json(service.workBriefJobs.launch(input));
  });
  app.post('/api/work-brief/reading',async c=>{
    const v=z.object({date:z.string().refine(validWorkDate),topicId:z.string().min(1).max(250),read:z.boolean().optional(),viewed:z.boolean().optional(),viewedAt:z.string().datetime().optional()}).strict().refine(v=>v.read!==undefined||v.viewed===true).refine(v=>!v.viewedAt||v.viewed===true&&Date.parse(v.viewedAt)<=Date.now()+60_000).parse(await c.req.json());
    const result=service.workBrief.mark(v.date,v.topicId,v);return result?c.json(result):c.json({code:'TOPIC_NOT_FOUND'},404);
  });
  // #463: an observer keeps the count of his feedback on a card, never its words or the agent's reply.
  const blankFeedback=<T extends {feedback?:import('../shared/attention').CardFeedback[]}>(r:T):T=>r.feedback?.length?{...r,feedback:r.feedback.map(({aboutRef:_about,...f})=>({...f,text:'',...(f.reply?{reply:{...f.reply,text:'',rule:''}}:{})}))}:r;
  // Lot 2A + 2D: read-only source peek for clickable card citations: a file (text, JSONL, CSV/TSV, PDF), a conversation,
  // a document, a Board page, a captured source or a web address. Owner-only.
  const sourcePeekDeps=():SourcePeekDeps=>({
    ...reviewSourceDeps(),session:(id,before)=>service.session(id,before),
    page:(id,version)=>{
      const detail=service.pages.get(id),at=version??detail.latest.version;
      if(!detail.versions.some(v=>v.version===at))return null;
      return {title:detail.title,version:at,html:service.pages.served(id,at)};
    },
    sourceDetail:id=>{
      const files=service.sourceLibrary.files(id),meta=files.meta,{format,blocks}=service.sourceLibrary.version(meta);
      return {id:meta.id,title:meta.title,kind:meta.kind,author:meta.author??null,url:meta.url??meta.resolved_url??null,format,blocks,
        claims:files.claims.map(claim=>({claimId:claim.claimId,quote:claim.quote}))};
    },
    sourceByUrl:url=>service.sourceLibrary.findByUrl(url),
    sourcePdf:id=>service.sourceLibrary.pdfFilePath(id),
  });
  app.get('/api/source-peek',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const parsed=SourcePeekQuerySchema.safeParse(c.req.query());
    if(!parsed.success)return c.json({error:`SOURCE_PEEK_INVALID: ${parsed.error.issues[0]?.message??'invalid query'}`,code:'SOURCE_PEEK_INVALID'},400);
    if(isTenant && parsed.data.kind==='file'){
      assertPathInsideRoot(parsed.data.path,service.runtime.dataDir);
    }
    const result=await readSourcePeek(parsed.data,sourcePeekDeps());
    return result.ok?c.json(result.peek):c.json({error:result.error,code:result.code},result.status);
  });
  // Lot 2D: the cited PDF itself (a local file inside the Board's folders, or a captured source's PDF), inline, owner-only.
  // The drawer fetches it with the Board's action header and shows it from a blob address.
  app.get('/api/source-peek/pdf',c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const parsed=SourcePeekPdfQuerySchema.safeParse(c.req.query());
    if(!parsed.success)return c.json({error:`SOURCE_PEEK_INVALID: ${parsed.error.issues[0]?.message??'invalid query'}`,code:'SOURCE_PEEK_INVALID'},400);
    if(isTenant && 'path' in parsed.data && typeof parsed.data.path==='string'){
      assertPathInsideRoot(parsed.data.path,service.runtime.dataDir);
    }
    const pdf=resolvePeekPdf(parsed.data,sourcePeekDeps());
    if(!pdf.ok)return c.json({error:pdf.error,code:pdf.code},pdf.status);
    const body=Readable.toWeb(createReadStream(pdf.filePath)) as unknown as ReadableStream<Uint8Array>;
    return new Response(body,{headers:{'content-type':'application/pdf','content-disposition':`inline; filename*=UTF-8''${encodeURIComponent(pdf.filename)}`,
      'x-content-type-options':'nosniff','cache-control':'private, no-store'}});
  });
  app.get('/api/requests',c=>{const observer=observerRead(c);return cachedJson(c,observer?'requests:observer':'requests',async()=>{const page=await service.requestsForPage();return observer?{...page,requests:page.requests.map(blankFeedback)}:page;},30_000);});
  app.get('/api/band',c=>c.json({cards:bandCards(service.requestActions.reconcile(service.attention.list()),`http://127.0.0.1:${service.runtime.port}`)}));
  app.get('/api/requests/:id',c=>{const r=service.decorateAnswer(service.requestActions.reconcile([service.attention.get(c.req.param('id'))])[0]);return c.json(observerRead(c)?blankFeedback(r):r);});
  app.post('/api/requests/:id/action/open',async c=>c.json(await service.requestActions.open(c.req.param('id'),await c.req.json())));
  app.post('/api/requests/:id/action/calendar',async c=>c.json(service.requestActions.bind(c.req.param('id'),await c.req.json())));
  app.get('/api/requests/:id/revisions',c=>c.json(service.attention.revisions(c.req.param('id'))));
  app.post('/api/requests/:id/clarify',async c=>{
    const id=c.req.param('id'),raw=await c.req.json(),r=service.attention.requestClarification(id,raw);
    const item=r.clarifications!.find(item=>item.id===raw.requestId)!;
    if(item.state==='clarified'||item.state==='clarifying')return c.json(r);
    try {
      const receipt=await service.nativeChat.dispatch(r.asker.sessionId,{requestId:item.id,text:`Inbox clarification for ${r.id}, revision ${item.revision}.\nQuestion: ${item.question??r.document?.ask??r.text}\n\n${item.text}\n\nRevise this same card with board_revise_question. Change the requested content; do not answer only in chat. Preserve the card owner and question ID.`});
      if(receipt.outcome==='uncertain')throw new NativeChatError('NATIVE_LAUNCH_UNCERTAIN');
      return c.json(service.attention.clarificationDelivery(id,item.id));
    } catch(error) {
      service.attention.clarificationDelivery(id,item.id,error instanceof Error?error.message:'CLARIFICATION_UNAVAILABLE');throw error;
    }
  });
  app.get('/api/requests/:id/draft',c=>c.json(service.attention.draft(c.req.param('id'))));
  app.post('/api/requests/:id/draft',async c=>c.json(service.attention.saveDraft(c.req.param('id'),await c.req.json())));
  app.post('/api/inbox/send',async c=>c.json(await sendInbox(service,await c.req.json())));
  const handleInboxCompile = async (c: Context) => {
    const raw = await c.req.json();
    const result = compileInboxIntent(raw, {
      wikiRoot: service.knowledgeIndex.roots().wikiRoot,
      learnerProfile: (q) => service.adaptiveQuestioning.profile(q),
      recentAnswered: () =>
        service.attention
          .list()
          .filter((r) => Boolean(r.answer))
          .slice(0, 60)
          .map((r) => ({
            id: r.id,
            title: r.document?.title ?? r.text?.slice(0, 80) ?? '',
            ask: r.document?.ask ?? r.text ?? '',
            concepts: r.document?.concepts,
            answeredAt: r.answer?.savedAt ?? null,
            answerSummary: r.answer?.rendered ?? null,
          })),
    });
    return c.json(result);
  };
  app.post('/api/inbox/compile', async (c) => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    return handleInboxCompile(c);
  });
  app.post('/input-api/inbox/compile', async (c) => handleInboxCompile(c));
  app.post('/api/requests/:id/answer',async c=>{
    const id=c.req.param('id'),input=AnswerSchema.parse(await c.req.json());
    // A replay validates the original answer bytes and never claims comments saved after that answer.
    if(service.attention.get(id).answer)return c.json(service.decorateAnswer(service.attention.answer(id,input)));
    const result=await sendInbox(service,{requestId:randomUUID(),answers:[{id,input}]});
    const item=result.answers[0];
    if(item.error)throw new AttentionError(item.error,item.status as 400|404|409);
    return c.json(item.request);
  });
  app.post('/api/requests/:id/deliver',async c=>{
    const input=z.object({requestId:z.string().uuid()}).strict().parse(await c.req.json());
    return c.json(service.questionAnswers.retry(c.req.param('id'),input.requestId));
  });
  app.post('/api/requests/:id/close',async c=>{
    const v=z.object({revision:z.number().int().min(1),contentHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(await c.req.json());
    return c.json(service.attention.close(c.req.param('id'),v.revision,v.contentHash));
  });
  app.post('/api/requests/:id/disposition',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    return c.json(service.attention.disposition(c.req.param('id'),await c.req.json()));
  });
  // #598/#600: owner-only delete and undo for Inbox cards (closes as supprimée par Owner, visible in board_mailbox).
  app.post('/api/requests/:id/delete',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const id=c.req.param('id');
    const v=z.object({revision:z.number().int().min(1),contentHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(await c.req.json());
    const result=service.attention.disposition(id,{...v,action:'delete'});
    logDeletion({kind:'card',objectId:id,action:'delete',actor:'owner',reason:null});
    return c.json(result);
  });
  app.post('/api/requests/:id/restore',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const id=c.req.param('id');
    const v=z.object({revision:z.number().int().min(1),contentHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(await c.req.json());
    const result=service.attention.disposition(id,{...v,action:'restore'});
    logDeletion({kind:'card',objectId:id,action:'restore',actor:'owner',reason:null});
    return c.json(result);
  });
  app.post('/api/agents/:id/archive',async c=>{
    const v=z.object({archived:z.boolean()}).strict().parse(await c.req.json());
    const s=(await service.snapshot()).sessions.find(s=>s.id===c.req.param('id')||s.identity?.aliases.includes(c.req.param('id')));
    if(!s)throw new ServiceError('SESSION_NOT_FOUND','Session not found',404);
    return c.json(service.attention.archive(s,v.archived));
  });
  app.patch('/api/agents/:id/preferences',async c=>{
    const patch=AgentPreferencesPatchSchema.parse(await c.req.json());
    const session=(await service.snapshot()).sessions.find(s=>s.id===c.req.param('id')||s.identity?.aliases.includes(c.req.param('id')));
    if(!session)throw new ServiceError('SESSION_NOT_FOUND','Session not found',404);
    const result=service.attention.updatePreferences(session,patch);
    if(patch.titleOverride!==undefined&&session.nativeId){
      const chat=service.coordination.renameNative(session.provider,session.nativeId,patch.titleOverride);
      if(chat&&patch.titleOverride)service.companionStore.rename(chat,patch.titleOverride);
    }
    return c.json(result);
  });
  // Inbox → Done: explicit deliveries and his read marks. A read mark is a write: observer mode is refused by the mutation guard.
  app.get('/api/inbox/done',c=>cachedJson(c,'inbox-done',()=>service.inboxDone.snapshot(),30_000));
  app.post('/api/inbox/done/read',async c=>{
    if(c.req.query('observer')==='1')return c.json({error:'Observer mode is read-only.',code:'OBSERVER_READ_ONLY'},403);
    return c.json(service.inboxDone.mark(await c.req.json()));
  });
  // #443 « Nouveau »: everything that arrives on the Board, behind the bell and the Inbox tab. Reading marks nothing; a
  // mark is a write. It replaces #376 Inbox › Activity (`/api/inbox/activity`): its seen marks carry over.
  app.get('/api/nouveau',c=>{
    const observer=Boolean(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1');
    return cachedJson(c,observer?'nouveau:observer':'nouveau',async()=>{
      const snapshot=await service.nouveauSnapshot(!observer);
      return observer?observerNouveau(snapshot):snapshot;
    },30_000);
  });
  app.post('/api/nouveau/seen',async c=>{
    if(c.req.query('observer')==='1')return c.json({error:'Observer mode is read-only.',code:'OBSERVER_READ_ONLY'},403);
    const result=service.nouveau.mark(await c.req.json());
    void service.pokeNouveau();
    return c.json(result);
  });
  // #445 practice rows: what trusted sources say about how to work, searched by topic; his decision on one line.
  // An observer receives no row that matches the private-word rule.
  const practiceVisible=(row:{quote:string;sourceTitle:string;weDo:string|null;ourRule:string|null;section:string})=>!isCareerText([row.quote,row.sourceTitle,row.weDo,row.ourRule,row.section].filter(Boolean).join(' '));
  app.get('/api/practice',c=>{
    const observer=Boolean(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1');
    service.importPractice();
    const topics=c.req.query('topics')?.split(',').map(item=>item.trim()).filter(Boolean);
    const result=service.practice.search({...(c.req.query('q')?{query:c.req.query('q')}:{}),...(topics?.length?{topics}:{})});
    return c.json(observer?{...result,rows:result.rows.filter(practiceVisible)}:result);
  });
  app.post('/api/practice/:id/decide',async c=>{
    if(c.req.query('observer')==='1'||observerOf(c.req.header('cookie')))return c.json({error:'Observer mode is read-only.',code:'OBSERVER_READ_ONLY'},403);
    const row=service.practice.decide(decodeURIComponent(c.req.param('id')),await c.req.json());
    void service.pokeNouveau();
    return c.json({row});
  });
  // board_practice: an agent searches the rows, or says its work touches them (`touch`), so a line can reach the owner.
  app.post('/input-api/practice',async c=>{
    const refused=(code:string)=>c.json({error:code,code},403);
    if(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')return refused('OBSERVER_READ_ONLY');
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    const credential=c.req.header('authorization')!.slice(7);
    try{
      const gate=await service.managedInput.gate(credential,identity,c.req.header('x-master-board-helper-pid'));
      if(!gate.caller)await service.inputDelivery.prove(identity,{tools:['board_practice'],accept:sameArgs(input)});
      gate.check();
    }catch(error){
      if(error instanceof AttentionError)return callerRefused(c,error);
      throw error;
    }
    const {action,...query}=z.object({action:z.enum(['search','touch'])}).passthrough().parse(input);
    service.importPractice();
    const result=service.practice.search({...query,touch:action==='touch'});
    if(action==='touch')void service.pokeNouveau(true);
    return c.json(result);
  });
  app.get('/api/work/assignments',c=>cachedJson(c,'work:assignments',()=>({assignments:service.work.list()}),15_000));
  app.get('/api/work/status-moves',c=>c.json({moves:service.workStatus.list()}));
  app.get('/api/inputs/history',c=>c.json(inputHistory(service.attention.list())));
  // #425: an observer's copy has no private thread title; it is cached apart from the owner's.
  app.get('/api/work',c=>{const observer=observerRead(c);return service.payloads.respond(c,observer?'work:observer':'work',async()=>{const work=await service.workSnapshot();return observer?observerWork(work):work;},{freshUntil:value=>service.workView.freshUntil(observedSource(value)),maxAgeMs:10_000});});
  app.get('/api/relations',c=>cachedJson(c,'relations',()=>loadRelations(service),10_000));
  app.get('/api/work/index',c=>cachedJson(c,'work:index',async()=>{const work=await service.workSnapshot();return {observedAt:work.observedAt,...work.index};},10_000));
  for(const [path,kind] of [['artifacts','artifact'],['courses','course'],['projects','project']] as const)app.get(`/api/${path}/:id/work`,async c=>{
    const view=workEntityView(await service.workSnapshot(),kind,c.req.param('id'));if(!view)throw new WorkError('WORK_ENTITY_NOT_FOUND',404);return c.json(view);
  });
  app.get('/api/tickets/:id/work',async c=>{
    const work=await service.workSnapshot(),id=c.req.param('id');
    const ticket=work.tickets.find(t=>t.ticket.id===id||t.ticket.aliases?.includes(id));if(!ticket||(observerRead(c)&&ticket.ticket.private))throw new WorkError('WORK_TICKET_NOT_FOUND',404);
    return c.json({observedAt:work.observedAt,...(observerRead(c)?observerWorkTicket(ticket):ticket)});
  });
  app.get('/api/sessions/:id/work',async c=>{
    const work=await service.workSnapshot(),session=work.sessions.find(s=>s.sessionId===c.req.param('id'));
    if(!session)throw new WorkError('WORK_SESSION_NOT_FOUND',404);return c.json({observedAt:work.observedAt,...session});
  });
  app.post('/api/work/assignments',async c=>c.json(await service.mutateWork(await c.req.json(),{kind:'human',sessionId:null,ref:'Local Board action'})));
  knowledgeApi(app,service);
  // The mirror (claude.ai copies) reads its list here. Local-only pages are never in it (pageMirror).
  const mirror=()=>pageMirror({facts:key=>service.catalogueFacts.get(key),localProjects:()=>service.store.workProjects.pageProjects(),declared:id=>service.pages.declaredLocalOnly(id)});
  app.get('/api/pages',c=>cachedJson(c,'pages',()=>({pages:mirror().decorate(service.pages.list())}),30_000));
  app.get('/api/pages/mirror',c=>cachedJson(c,'pages:mirror',()=>({pages:mirror().list(service.pages.list())}),30_000));
  // Artifacts: every entry with its shelf. Metadata only, fast; a private entry says so, and the client keeps it out of every other view.
  app.get('/api/catalogue',c=>{
    const filters=z.object({lens:z.enum(['all',...LENSES]).optional(),domain:z.string().optional(),topic:z.string().optional(),project:z.string().optional(),lead:z.string().optional(),creator:z.string().optional(),type:z.string().optional(),localProject:z.string().max(200).optional()}).parse(c.req.query());
    // #193: a local project by id or slug. An unknown one matches no row.
    if(filters.localProject)filters.localProject=service.store.workProjects.find(filters.localProject)?.id??filters.localProject;
    const hasFilters=Object.keys(filters).length>0;
    const key=hasFilters?`catalogue:${JSON.stringify(filters)}`:'catalogue:all';
    return cachedJson(c,key,()=>service.catalogue.read(hasFilters?filters:undefined),30_000);
  });
  app.get('/api/catalogue/status',async c=>{
    const key=z.string().regex(RECORD_KEY).parse(c.req.query('key'));
    const target=await service.statusTarget(key);
    const observer=observerOf(c.req.header('cookie'))||c.req.query('observer')==='1';
    return c.json(await service.artifactStatus.view(target,Boolean(observer),c.req.query('refresh')==='1'));
  });
  app.post('/api/catalogue/status/seen',async c=>{
    const {key,version}=z.object({key:z.string().regex(RECORD_KEY),version:z.number().int().nonnegative()}).strict().parse(await c.req.json());
    const target=await service.statusTarget(key);
    if(!target.private)service.artifactStatusStore.seen(key,version);
    return c.json({ok:true});
  });
  app.get('/api/catalogue/search',async c=>c.json(await service.catalogue.search(z.string().max(500).parse(c.req.query('q')??''),c.req.query('scope'))));
  // Owner refiles a page from the strip above it: a fact of his, never on a private page. The /api guard keeps it local and refuses an observer.
  app.post('/api/catalogue/facts',async c=>{
    const input=z.union([
      z.object({key:FactKeySchema,topics:z.array(z.enum(TOPICS.map(topic=>topic.id) as [string,...string[]])).max(3)}).strict(),
      z.object({key:FactKeySchema,place:z.enum(REFILE_PLACES)}).strict(),
      z.object({
        key:FactKeySchema,
        folderPath:z.string().max(240).nullable().optional(),
        parentKey:z.string().regex(/^(page|artifact):[^\s]{1,200}$/).nullable().optional(),
        project:z.string().max(100).nullable().optional(),
        localProject:z.string().max(200).nullable().optional(),
        icon:z.string().max(16).nullable().optional(),
        customTitle:z.string().max(180).nullable().optional(),
        sortOrder:z.number().int().min(0).max(999_999).nullable().optional(),
      }).strict(),
    ]).parse(await c.req.json());
    try{
      const entry = 'topics' in input
        ? await service.catalogue.editTopics(input.key,input.topics)
        : 'place' in input
          ? await service.catalogue.refile(input.key,input.place)
          : await (async () => {
              if (input.localProject !== undefined) {
                if (input.localProject) {
                  try {
                    const resolved = service.store.workProjects.resolve(input.localProject);
                    service.store.workProjects.removePageLinks(input.key, resolved.id);
                    service.store.workProjects.addLink(resolved.id, { kind: "page", ref: input.key }, "owner");
                  } catch { /* ignore unknown localProject */ }
                } else {
                  try {
                    service.store.workProjects.removePageLinks(input.key);
                  } catch { /* ignore non-page keys */ }
                }
              }
              return service.catalogue.organize(input.key, {
                folderPath: input.folderPath,
                parentKey: input.parentKey,
                project: input.project,
                icon: input.icon,
                customTitle: input.customTitle,
                sortOrder: input.sortOrder,
              });
            })();
      service.payloads.invalidate();
      return c.json({entry});
    }
    catch(error){if(error instanceof RefileError)return c.json({error:error.message},error.status);throw error;}
  });

  // Pillar 1: Optional Notion-style starter templates catalog (never rigid cages).
  app.get('/api/library/templates', c => c.json({ templates: WORKSPACE_TEMPLATES }));

  // Pillar 1: Batch sibling reorder + optional reparenting in the Notion workspace tree.
  app.post('/api/library/reorder', async c => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    const input = z.object({
      parentKey: z.string().regex(/^(page|artifact):[^\s]{1,200}$/).nullable(),
      orderedKeys: z.array(z.string().regex(/^(page|artifact):[^\s]{1,200}$/)).min(1).max(200),
    }).strict().parse(await c.req.json());
    try {
      const entries = await service.catalogue.reorderSiblings(input.parentKey, input.orderedKeys);
      service.payloads.invalidate();
      return c.json({ entries });
    } catch (error) {
      if (error instanceof RefileError) return c.json({ error: error.code }, error.status);
      throw error;
    }
  });

  // Notion-style Library FS: create a new native document directly from the Board UI or /page slash command.
  app.post('/api/library/pages', async c => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    const input = z.object({
      title: z.string().trim().min(1).max(180),
      parentKey: z.string().regex(/^(page|artifact):[^\s]{1,200}$/).nullable().optional(),
      folderPath: z.string().max(240).nullable().optional(),
      project: z.string().max(100).nullable().optional(),
      localProject: z.string().max(200).nullable().optional(),
      lead: z.string().max(400).optional(),
      markdown: z.string().max(100_000).optional(),
      lang: z.string().max(16).optional(),
      template: z.enum(WORKSPACE_TEMPLATE_IDS).optional(),
      icon: z.string().max(16).nullable().optional(),
    }).strict().parse(await c.req.json());

    const baseSlug = input.title.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'page';
    const existingIds = new Set(service.artifacts.list().map(a => a.id));
    let id = baseSlug;
    let suffix = 2;
    while (existingIds.has(id)) {
      id = `${baseSlug.slice(0, 58)}-${suffix++}`;
    }

    let parentEntry = input.parentKey ? await service.catalogue.entry(input.parentKey) : null;
    if (input.parentKey && (!parentEntry || parentEntry.store === 'course')) {
      return c.json({ error: 'CATALOGUE_PARENT_NOT_FOUND' }, 404);
    }
    if (parentEntry && (parentEntry.private || parentEntry.space === 'private')) {
      return c.json({ error: 'CATALOGUE_ENTRY_PRIVATE' }, 403);
    }

    const effectiveFolder = input.folderPath !== undefined
      ? normalizeFolderPath(input.folderPath)
      : (parentEntry?.folderPath ?? null);

    const configuredIds = new Set((service.runtime.config.projects ?? []).map(p => p.id));
    const rawProject = input.project !== undefined ? input.project : (parentEntry?.project ?? null);
    const publishProject = rawProject && (configuredIds.has(rawProject) || rawProject === 'learning') ? rawProject : undefined;

    const lang = input.lang || 'fr';
    const generated = buildTemplateDocument(input.template, input.title, lang, input.lead, input.markdown);
    const doc = {
      schema: 'master-board.document/1',
      lang,
      ...(generated.lead ? { lead: generated.lead } : {}),
      blocks: generated.blocks,
    };

    const handled = service.nativeDocuments.handle({
      action: 'publish',
      id,
      title: input.title,
      ...(publishProject ? { project: publishProject } : {}),
      purpose: generated.purpose,
      origin: 'work',
      summary: generated.lead || input.title,
      document: doc,
    }, { provider: 'cli', sessionId: null }, teachesContext());

    const effectiveIcon = input.icon !== undefined
      ? normalizeWorkspaceIcon(input.icon)
      : (input.template && input.template !== 'blank' ? generated.defaultIcon : null);

    const key = catalogueKey('artifact', id);
    const factPatch: Record<string, unknown> = { source: 'owner' };
    if (effectiveFolder) factPatch.folderPath = effectiveFolder;
    if (parentEntry) factPatch.parentKey = parentEntry.key;
    if (rawProject && rawProject !== 'none') factPatch.project = rawProject;
    if (effectiveIcon) factPatch.icon = effectiveIcon;
    if (Object.keys(factPatch).length > 1) {
      service.catalogueFacts.merge(key, factPatch as never);
    }

    const localProjRef = input.localProject ?? parentEntry?.localProjects?.[0]?.id ?? null;
    if (localProjRef) {
      try {
        const resolved = service.store.workProjects.resolve(localProjRef);
        service.store.workProjects.addLink(resolved.id, { kind: 'page', ref: key }, 'owner', input.title);
      } catch { /* Non-fatal if local project ref no longer exists. */ }
    }

    service.catalogue.invalidateCache();
    service.payloads.invalidate();
    const entry = await service.catalogue.entry(key);
    return c.json({
      id,
      key,
      title: input.title,
      url: `/bibliotheque/${encodeURIComponent(id)}?read=1`,
      folderPath: effectiveFolder,
      parentKey: parentEntry?.key ?? null,
      icon: effectiveIcon,
      template: input.template ?? 'blank',
      revision: 'revision' in handled ? handled.revision : null,
      entry,
    }, 201);
  });

  app.get('/api/library/folders', c => c.json({ folders: service.catalogueFacts.listFolders() }));

  app.post('/api/library/folders', async c => {
    const refused = ownerOnly(c);
    if (refused) return refused;
    const input = z.union([
      z.object({ action: z.literal('create'), project: z.string().max(120).nullable().optional(), path: z.string().min(1).max(240) }).strict(),
      z.object({ action: z.literal('rename'), project: z.string().max(120).nullable().optional(), oldPath: z.string().min(1).max(240), newPath: z.string().min(1).max(240) }).strict(),
      z.object({ action: z.literal('delete'), project: z.string().max(120).nullable().optional(), path: z.string().min(1).max(240) }).strict(),
    ]).parse(await c.req.json());
    try {
      const project = input.project ?? null;
      if (input.action === 'create') {
        const folder = service.catalogueFacts.createFolder(project, input.path);
        service.payloads.invalidate();
        return c.json({ folder, folders: service.catalogueFacts.listFolders() }, 201);
      }
      if (input.action === 'rename') {
        const result = service.catalogueFacts.renameFolder(project, input.oldPath, input.newPath);
        service.catalogue.invalidateCache();
        service.payloads.invalidate();
        return c.json({ ...result, folders: service.catalogueFacts.listFolders() });
      }
      const result = service.catalogueFacts.deleteFolder(project, input.path);
      service.catalogue.invalidateCache();
      service.payloads.invalidate();
      return c.json({ ...result, folders: service.catalogueFacts.listFolders() });
    } catch (error) {
      if (error instanceof LibraryActionError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  });

  // Obsidian + Notion Library Structure Map: nodes, hierarchy edges, and cross-document link edges.
  app.get('/api/library/map', c => {
    const includePrivate = c.req.query('private') === '1' && !observerRead(c);
    return cachedJson(c, `library:map:${includePrivate ? 'all' : 'public'}`, () => service.catalogue.map(includePrivate), 15_000);
  });
  // Pillar 4: Interactive Obsidian-style Knowledge Graph across pages, native docs, wiki, sources, projects, tickets & notes (observer-safe).
  app.get('/api/graph/knowledge', async c => {
    const obs = observerRead(c);
    const includePrivate = c.req.query('private') === '1' && !obs;
    const center = c.req.query('center') || null;
    const hopsRaw = c.req.query('hops');
    const hops = hopsRaw ? Math.max(1, Math.min(2, Number.parseInt(hopsRaw, 10) || 1)) : null;
    const types = parseNodeKindsParam(c.req.query('types'));
    const includeOrphans = c.req.query('orphans') !== '0';
    const includeUnlinked = c.req.query('unlinked') !== '0';
    const query = c.req.query('q') || null;
    const limitRaw = c.req.query('limit');
    const limit = limitRaw ? Math.max(10, Math.min(1000, Number.parseInt(limitRaw, 10) || 500)) : 500;
    const payload = await service.wikilinks.graph({
      center,
      hops,
      types,
      includeOrphans,
      includeUnlinked,
      includePrivate,
      query,
      limit,
    });
    return c.json(payload);
  });
  // Bidirectional wikilink context (outgoing, broken, incoming backlinks, unlinked mentions, local neighborhood) for any node.
  app.get('/api/wikilinks/node', async c => {
    const obs = observerRead(c);
    const includePrivate = c.req.query('private') === '1' && !obs;
    const key = (c.req.query('key') ?? '').trim();
    if (!key) return c.json({ error: 'Missing key parameter', code: 'WIKILINK_KEY_REQUIRED' }, 400);
    const hopsRaw = c.req.query('hops');
    const hops = hopsRaw ? Math.max(1, Math.min(2, Number.parseInt(hopsRaw, 10) || 1)) : 1;
    const payload = await service.wikilinks.nodeBacklinks(key, { hops, includePrivate });
    return c.json(payload);
  });
  // Fast fuzzy suggestion endpoint for `[[` wikilink autocomplete across pages, docs, wiki, sources, projects & tickets.
  app.get('/api/wikilinks/suggest', async c => {
    const obs = observerRead(c);
    const includePrivate = c.req.query('private') === '1' && !obs;
    const q = c.req.query('q') ?? '';
    const excludeKey = c.req.query('exclude') || null;
    const limitRaw = c.req.query('limit');
    const limit = limitRaw ? Math.max(1, Math.min(30, Number.parseInt(limitRaw, 10) || 12)) : 12;
    const suggestions = await service.wikilinks.suggest(q, { excludeKey, limit, includePrivate });
    return c.json({ suggestions });
  });
  // Owner-only force reindex of the SQLite `page_links` table.
  app.post('/api/wikilinks/reindex', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const result = await service.wikilinks.sync(true);
    return c.json(result);
  });
  app.post('/api/catalogue/actions', async c => {
    const input = z.object({ requestId: z.string().uuid(), keys: z.array(FactKeySchema).min(1).max(200).refine(keys => new Set(keys).size === keys.length), action: z.enum(LIBRARY_ACTIONS) }).strict().parse(await c.req.json());
    try { return c.json(await service.catalogue.libraryAction(input.requestId, input.keys, input.action)); }
    catch (error) { if (error instanceof RefileError || error instanceof LibraryActionError) return c.json({ error: error.message }, error.status); throw error; }
  });
  app.post('/api/catalogue/actions/undo', async c => {
    const { undoId } = z.object({ undoId: z.string().uuid() }).strict().parse(await c.req.json());
    try { return c.json(await service.catalogue.undoLibraryAction(undoId)); }
    catch (error) { if (error instanceof RefileError || error instanceof LibraryActionError) return c.json({ error: error.message }, error.status); throw error; }
  });
  app.post('/api/catalogue/opened',async c=>{
    const {key}=z.object({key:z.string().regex(/^(page|artifact):[\w.:-]{1,200}$/)}).strict().parse(await c.req.json());
    return c.json({key,...service.catalogueOpens.open(key)});
  });
  // #600: Library › Deleted view: soft-deleted HTML pages and native documents waiting to be restored.
  app.get('/api/library/deleted', c => {
    const observer = observerRead(c);
    const stamp = typeof service.pages?.stamp === 'function' ? service.pages.stamp() : '';
    return cachedJson(c, `library:deleted:${observer ? 'observer' : 'owner'}:${stamp}`, () => {
      const pageProjects = service.store?.workProjects?.pageProjects?.() ?? new Map();
      const pages: DeletedLibraryItem[] = service.pages.listDeleted().map(p => {
        const key = `page:${p.id}`;
        const fact = service.catalogueFacts?.get?.(key);
        const localProjects = pageProjects.get(key) ?? [];
        const isPrivate = fact?.space === 'private' || fact?.private === true || localProjects.some((lp: { private?: boolean }) => lp.private === true);
        return {
          kind: 'page',
          id: p.id,
          key,
          title: p.title,
          summary: p.summary ?? null,
          project: p.project ?? null,
          deletedAt: p.deletedAt,
          deletedBy: p.deletedBy,
          reason: p.deleteReason ?? null,
          ...(isPrivate ? { private: true } : {}),
        };
      });
      const docs: DeletedLibraryItem[] = service.artifacts.listDeleted().map(a => {
        const key = `artifact:${a.id}`;
        const fact = service.catalogueFacts?.get?.(key);
        const localProjects = pageProjects.get(key) ?? [];
        const isPrivate = fact?.space === 'private' || fact?.private === true || localProjects.some((lp: { private?: boolean }) => lp.private === true);
        return {
          kind: 'document',
          id: a.id,
          key,
          title: a.title,
          summary: a.summary || null,
          project: a.courseId ?? null,
          deletedAt: a.deletedAt,
          deletedBy: a.deletedBy,
          reason: a.deleteReason ?? null,
          ...(isPrivate ? { private: true } : {}),
        };
      });
      let items = [...pages, ...docs].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
      if (observer) items = items.filter(item => !item.private);
      return { items };
    }, 30_000);
  });
  // The reader also names the local projects that link the page (#193), so it can link back to their homes.
  app.get('/api/pages/:id',c=>{
    const id = c.req.param('id');
    const del = service.pages.deletedInfo(id);
    if (del) {
      let title = id;
      try { title = service.pages.get(id, { includeDeleted: true }).title; } catch { /* fallback */ }
      return c.json({ error: 'PAGE_DELETED', code: 'PAGE_DELETED', deleted: { at: del.deletedAt, by: del.deletedBy, reason: del.reason, title } }, 404);
    }
    const detail={...mirror().decorate([service.pages.get(id)])[0],localProjects:service.store.workProjects.pageProjects().get(`page:${id}`)??[],linkedFrom:service.linkedFrom({kind:'page',id})};
    return c.json(observerRead(c)?observerPageDetail(detail):detail);
  });
  // #600: owner-only soft delete & restore for HTML pages. Nothing is erased from disk.
  app.post('/api/pages/:id/delete', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const id = c.req.param('id');
    const { reason } = await parseDeleteBody(c);
    const res = service.pages.deletePage(id, actorId, reason);
    if (!res.alreadyDeleted) logDeletion({ kind: 'page', objectId: id, action: 'delete', actor: actorId, at: res.deletedAt, reason: res.reason });
    service.workspaceView.invalidate(); service.payloads.invalidate();
    return c.json(res);
  });
  app.post('/api/pages/:id/restore', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const id = c.req.param('id');
    const { reason } = await parseDeleteBody(c);
    const res = service.pages.restorePage(id, actorId, reason);
    if (!res.alreadyActive) logDeletion({ kind: 'page', objectId: id, action: 'restore', actor: actorId, at: res.restoredAt, reason: res.reason });
    service.workspaceView.invalidate(); service.payloads.invalidate();
    return c.json(res);
  });
  // What Owner views and clicks (shared/ui-usage.ts); an observer's events are kept apart as `tester`.
  app.post('/api/ui-events',async c=>c.json(service.uiEvents.add(await c.req.json(),observerRead(c)?'tester':'owner')));
  app.get('/api/ui-usage',c=>c.json(service.uiEvents.report(z.coerce.number().int().min(1).max(90).default(7).parse(c.req.query('days')),c.req.query('actor')==='tester'?'tester':'owner')));
  // Tonight's review block (#158): keys stay on the server until an item is answered.
  // #467: an observer (a tester, a capture) never reads his answer text, nor a private origin's title.
  app.get('/api/night-block/today',c=>{const obs=observerRead(c);return cachedJson(c,obs?'night-block-today:obs':'night-block-today',()=>service.nightBlocks.today(service.nightBlockRoutine?.upcoming()??null,obs),15_000);});
  // #467: Learn › « Révisions du soir »: every block, newest night first, with his answers (keys only for answered items).
  // #607: last night's review of his feedback, for Today's « Hier soir ».
  app.get('/api/feedback-review/today',c=>cachedJson(c,'feedback-review-today',async()=>({review:await service.feedbackReviewToday()}),30_000));
  // #605: 👍/👎 + one word votes on any output. Observer sees counts only, never his word.
  app.get('/api/votes',async c=>c.json(await service.votesView(c.req.query(),observerRead(c))));
  app.post('/api/votes',async c=>{
    const raw=await c.req.json();
    const recorded=service.outputVotes.record(raw);
    // Closed-loop Inbox signal: a 👎 vote on a card logs Error Book + dated Wiki adaptation note.
    if(raw&&typeof raw==='object'&&(raw as {kind?:unknown}).kind==='card'&&(raw as {vote?:unknown}).vote==='down'){
      try{
        const cardId=String((raw as {id?:unknown}).id??'');
        const word=String((raw as {word?:unknown}).word??'');
        const req=cardId?service.attention.get(cardId):null;
        recordInboxLearningSignal(
          {
            cardId,
            concepts:req?.document?.concepts??[],
            signalKind:'downvote',
            userWords:word||'Vote 👎 sur la carte Inbox',
            cardTitle:req?.document?.title??req?.text?.slice(0,80)??null,
          },
          {
            wikiRoot:service.knowledgeIndex.roots().wikiRoot,
            recordErrorBook:(e)=>service.errorBook.record(e),
            recordFsrs:(r)=>{service.fsrs.recordReview(r as Parameters<typeof service.fsrs.recordReview>[0]);},
          },
        );
      }catch{ /* Never block vote persistence. */ }
    }
    return c.json({observer:false,...recorded});
  });
  app.get('/api/night-block/history',c=>{const obs=observerRead(c);return cachedJson(c,obs?'night-block-history:obs':'night-block-history',()=>({blocks:service.nightBlocks.history(obs)}),30_000);});
  // His answer, graded against its key. The /api guard refuses an observer; this check also covers ?observer=1.
  app.post('/api/night-block/:id/answer',async c=>{
    if(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')return c.json({error:'Observer mode is read-only.',code:'OBSERVER_READ_ONLY'},403);
    const receipt=service.nightBlocks.answer(c.req.param('id'),await c.req.json());
    if(receipt.evidence&&!receipt.replayed)service.personalAgents.notify('tutor');
    return c.json(receipt);
  });
  // An answer to a figure's prediction: one evidence event for the Tutor (server/role-inbox.ts). Observers are refused above.
  app.post('/api/pages/:id/practice',async c=>{service.pages.get(c.req.param('id'));return c.json(service.roleInbox.recordPractice(c.req.param('id'),await c.req.json()));});
  // Notes on a page: Owner's highlights, comments and replies; the agents answer with board_page_notes.
  app.get('/api/note-outbox',c=>cachedJson(c,'note-outbox',()=>service.noteOutbox.snapshot(),30_000));
  app.post('/api/note-outbox/send',async c=>{
    const input=z.object({requestId:z.string().uuid()}).strict().parse(await c.req.json());
    return c.json(await service.noteOutbox.send(input.requestId));
  });
  app.post('/api/note-outbox/:id/retry',async c=>{
    const id=z.union([z.string().uuid(),z.string().regex(/^answer:input:[a-f0-9-]{36}$/i)]).parse(c.req.param('id'));
    const input=z.object({destinationId:z.string().uuid().optional()}).strict().parse(await c.req.json());
    return c.json(await service.noteOutbox.retry(id,input.destinationId));
  });
  app.get('/api/note-outbox/:id/:destination/context',async c=>c.json(await service.noteOutbox.context(c.req.param('id'),c.req.param('destination'))));
  // #483: an observer keeps the count of his feedback, never its words, its reasons or the settle line.
  // #491: a « Change it now » thread keeps its state for an observer (the mark shows), never his words, the old passage, the reason or the new anchor.
  const blankNoteFeedback=(notes:import('../shared/page-notes').PageNote[],observer:boolean)=>{
    if(!observer)return notes;
    const asks=new Set(notes.filter(n=>n.kind==='ask').map(n=>n.id));
    return notes.filter(n=>n.kind!=='ask'&&(!n.replyTo||!asks.has(n.replyTo))).map(n=>n.kind==='feedback'||n.change?{...n,text:'',versions:[],anchor:null,
      feedback:n.feedback?{...n.feedback,reasons:[],madeBy:null,settle:n.feedback.settle?{...n.feedback.settle,text:'',rule:null,file:null}:null,working:n.feedback.working?{at:n.feedback.working.at,by:null}:null}:null,
      ...(n.change?{change:{...n.change,oldText:null,oldHtml:null,reason:null,newAnchor:null,workingBy:null}}:{})}:n);
  };
  app.get('/api/pages/:id/notes',c=>{
    const id=c.req.param('id'),obs=observerRead(c);
    service.pages.get(id);
    return c.json({pageId:id,store:'page',notes:blankNoteFeedback(service.pageNotesFor(id),obs),...(obs?{}:{agentRouting:service.pageAgentRouting('page',id)})});
  });
  app.post('/api/pages/:id/notes/agent',async c=>c.json({agentRouting:service.setPageAgentMode('page',c.req.param('id'),await c.req.json())}));
  // The same notes on a Library document, keyed apart from pages (a page and a document may share an id).
  app.get('/api/artifacts/:id/notes',c=>{
    const id=c.req.param('id'),obs=observerRead(c);
    service.artifacts.summary(id);
    return c.json({pageId:id,store:'artifact',notes:blankNoteFeedback(service.notesFor('artifact',id),obs),...(obs?{}:{agentRouting:service.pageAgentRouting('artifact',id)})});
  });
  app.post('/api/artifacts/:id/notes/agent',async c=>c.json({agentRouting:service.setPageAgentMode('artifact',c.req.param('id'),await c.req.json())}));
  // #483: his feedback on how pages were made, by output kind (the Library list). An observer gets the counts only.
  app.get('/api/page-feedback',c=>{const obs=observerRead(c);return cachedJson(c,obs?'page-feedback:obs':'page-feedback',()=>service.feedbackSnapshot(obs),15_000);});
  app.post('/api/artifacts/:id/notes',async c=>c.json(await service.addDocumentNote(c.req.param('id'),await c.req.json())));
  app.post('/api/pages/:id/notes',async c=>c.json(await service.addPageNote(c.req.param('id'),await c.req.json())));
  // Raw sources (#157): the Tutor's files, read-only; his notes on them in the Board. An observer sees no private source.
  // #465: the wiki folder. A read looks at the folder again (cheap: unchanged files are not registered twice); the entries are the Library's documents.
  app.get('/api/wiki',c=>c.json(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1'?{present:false,entries:[],problems:[],checkedAt:new Date().toISOString()}:service.wiki.snapshot()));
  app.post('/api/wiki/sync',c=>c.json(service.wiki.sync()));
  app.get('/api/sources',c=>{const obs=Boolean(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1');return cachedJson(c,obs?'sources:obs':'sources',()=>service.sources.list(obs),30_000);});
  app.get('/api/sources/:id',async c=>c.json(await service.sources.detail(c.req.param('id'),observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')));
  app.get('/api/sources/:id/notes',c=>c.json({pageId:c.req.param('id'),store:'source',notes:service.sourceNotesFor(c.req.param('id'),observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')}));
  app.post('/api/sources/:id/notes',async c=>c.json(await service.addSourceNote(c.req.param('id'),await c.req.json())));
  // Add a source by its link. The /api guard keeps it to the Board's own page (its origin and action header) and refuses an observer.
  app.post('/api/sources/capture',async c=>c.json(await service.captureSource(await c.req.json())));
  app.post('/api/page-notes/:id',async c=>c.json(service.pageNotes.edit(c.req.param('id'),await c.req.json(),{kind:'owner'})));
  app.delete('/api/page-notes/:id',c=>{const refused=ownerOnly(c);if(refused)return refused;return c.json(service.pageNotes.delete(c.req.param('id')));});
  app.post('/api/page-notes/:id/status',async c=>c.json(service.pageNotes.setStatus(c.req.param('id'),await c.req.json())));
  app.post('/api/page-notes/:id/dismiss',c=>c.json(service.pageNotes.dismiss(c.req.param('id'))));
  app.post('/api/page-notes/:id/promote',c=>c.json(service.pageNotes.promote(c.req.param('id'))));
  app.get('/api/notes/:id/comments',c=>{
    if(!service.notes.snapshot().notes.some(note=>note.id===c.req.param('id')))throw new PageNotesError('NOTE_NOT_FOUND',404);
    return c.json({pageId:c.req.param('id'),store:'note',notes:service.notesFor('note',c.req.param('id'))});
  });
  app.post('/api/notes/:id/comments',async c=>c.json(await service.addBoardNoteComment(c.req.param('id'),await c.req.json())));
  app.get('/api/page-notes/:id/chat',async c=>c.json(await service.commentChat.preview(c.req.param('id'))));
  app.get('/api/page-notes/:id/continued-in-chat',c=>c.json(service.commentChat.receipt(c.req.param('id'))));
  // The normal browser mutation guard also refuses observers. There is no write route for cancelling a draft.
  app.post('/api/companion/note-threads/:id/send',async c=>c.json(await service.commentChat.send(c.req.param('id'),await c.req.json()),202));
  // He sends a comment he kept to himself to the page's agent. The /api guard keeps it local and refuses an observer.
  app.get('/api/page-notes/:id/context',c=>c.json(blankNoteFeedback([service.pageNotes.get(c.req.param('id'))],observerRead(c))[0]));
  app.get('/api/page-notes/:id/frame',c=>{
    const frame=service.pageNotes.get(c.req.param('id')).anchor?.video?.frame;
    if(!frame)return c.text('Unavailable',404);
    const [header,base64]=frame.split(',');
    c.header('Content-Type',header.includes('image/png')?'image/png':'image/jpeg');
    c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');
    return c.body(new Uint8Array(Buffer.from(base64,'base64')));
  });
  app.post('/api/page-notes/:id/send',async c=>c.json(await service.sendPageNote(c.req.param('id'))));
  // The end of a page or document (shared/page-record.ts): openings, Read, ratings and last comments, per version.
  // Agents read the record with GET; the /api guard keeps every write local and refuses an observer.
  app.get('/api/page-record',c=>c.json(service.pageRecord(z.string().regex(RECORD_KEY,'A key is page:<id> or artifact:<id>.').parse(c.req.query('key')??''))));
  /*
   * #409 (F2), part C: a view event of the owner's Board app. What the server proves: the request comes from a browser
   * page on the Board's origin (Origin, X-Master-Board-Action, and the Sec-Fetch-Site: same-origin and Sec-Fetch-Mode:
   * cors headers that a page script cannot set), outside observer mode, from a browser that is not automated
   * (navigator.webdriver false). What it does not prove: a local process that forges all these headers. A forged view can
   * only open a practice card earlier; it never moves a level (Tutor, #409). Each event keeps its user agent and page.
   */
  // #409: what opening this revision of a document would credit, by the same resolution as a view; nothing is written.
  app.get('/api/concepts/document-credits',c=>c.json({credits:service.conceptViews.documentCredits(String(c.req.query('id')??''),String(c.req.query('revision')??''))}));
  // #409 D: the read model per concept. Read only: it writes nothing. Labels and dates for any local caller; the evidence
  // ids (attempt, review and card ids) only for the owner's Board app in a browser: the owner check of every Board action
  // (ownerOnly: no observer, the Board's Origin when one is sent, the X-Master-Board-Action marker), plus the browser's own
  // Sec-Fetch-Site: same-origin, and no tool token.
  // Trust model (Board manager, 18/11/2026; docs/api.md « Read model per concept »): every process on the loopback is
  // trusted, as for the whole Board API. This check is a browser-context filter against third-party sites, not
  // authentication: a local program can forge these headers, and no session authentication is added.
  app.get('/api/concepts/state',c=>{
    const ids=[...new Set((c.req.query('ids')??'').split(',').map(id=>id.trim()).filter(Boolean))];
    if(!ids.length||ids.length>MAX_STATE_IDS||ids.some(id=>id.length>200))
      return c.json({error:`CONCEPT_STATE_IDS: ids: give 1 to ${MAX_STATE_IDS} concept ids, comma-separated.\nExample: ids=rubric,rubric-score`,code:'CONCEPT_STATE_IDS'},400);
    const evidence=ownerOnly(c)===null&&c.req.header('sec-fetch-site')==='same-origin'&&!c.req.header('authorization');
    return c.json({states:service.conceptStates.states(ids,{evidence})});
  });
  // #497 phase 3: the agent's degree read for the Board app (the « Written for » line, Learn › Progress). Read only.
  // Anyone but the owner's Board app gets the degree and its evidence like the state read, never what he said himself (ownerClaim).
  // The route's own cap is wider than the agent tool's (20): Learn › Progress asks for every learning topic in one request, answered by one `states` pass.
  const hiddenFromObserver=observerHiddenKeys(async()=>(await service.catalogue.read(undefined,{warm:false})).entries);
  /** An observer never gets the link of a private page, of a page of a private project, or a Board path this rule cannot place. */
  const observerLink=async(link:string|null|undefined):Promise<string|null>=>{
    if(!link)return null;
    if(link==='/inbox')return link;
    const match=/^\/(artifacts|bibliotheque)\/([^/?#]+)/.exec(link);
    if(!match)return null;
    let id:string;try{id=decodeURIComponent(match[2]);}catch{return null;}
    const keys=match[1]==='artifacts'?[catalogueKey('page',id),catalogueKey('artifact',id)]:[catalogueKey('artifact',id)];
    for(const key of keys)if(await hiddenFromObserver(key))return null;
    return link;
  };
  app.get('/api/concepts/degrees',async c=>{
    const ids=[...new Set((c.req.query('ids')??'').split(',').map(id=>id.trim()).filter(Boolean))];
    if(!ids.length||ids.length>MAX_DEGREE_VIEW_IDS||ids.some(id=>id.length>200))
      return c.json({error:`CONCEPT_STATE_IDS: ids: give 1 to ${MAX_DEGREE_VIEW_IDS} concept ids, comma-separated.`,code:'CONCEPT_STATE_IDS'},400);
    // His own claim only for the owner's Board app (the same check as the evidence ids of the state read).
    const owner=ownerOnly(c)===null&&!c.req.header('authorization');
    const reads=service.conceptStates.degrees(ids);
    if(owner)return c.json({concepts:reads});
    const concepts=await Promise.all(reads.map(async read=>{
      const {earlierLink,evidence,...rest}=read;
      const link=await observerLink(earlierLink);
      return {...rest,ownerClaim:null,...(link?{earlierLink:link}:{}),evidence:evidence?{...evidence,link:await observerLink(evidence.link)}:null};
    }));
    return c.json({concepts});
  });
  // #526: one row per mock round (the Tutor's summary and the per-question counts). For an observer a round shows only when its
  // debrief page is proven visible by the same rule as an evidence link (`observerLink`, above); else it is masked.
  app.get('/api/mock-rounds',async c=>{
    const owner=ownerOnly(c)===null&&!c.req.header('authorization');
    const rounds=service.mockRounds.rounds();
    if(owner)return c.json({rounds});
    return c.json({rounds:await Promise.all(rounds.map(async row=>{
      // Visible only when the page exists (a path to nothing cannot be proven visible) and the one rule shows its link.
      const id=/^\/artifacts\/([^/?#]+)/.exec(row.ref??'')?.[1];
      const pageExists=(raw:string)=>{try{const key=decodeURIComponent(raw);try{service.pages.get(key);}catch{service.artifacts.summary(key);}return true;}catch{return false;}};
      const exists=!!id&&pageExists(id);
      const link=exists?await observerLink(row.ref):null;
      return link?row:maskedRound(row);
    }))});
  });
  // #497 phase 3: « I know this » / « I do not know this ». Owner action only. A claim, never evidence: the degree does not change.
  app.post('/api/concepts/claim',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    const parsed=ClaimInputSchema.safeParse(await c.req.json().catch(()=>null));
    if(!parsed.success)return c.json({error:`CONCEPT_CLAIM_INVALID: give concept (a tree topic id) and claim (knows, does-not-know or null to clear).`,code:'CONCEPT_CLAIM_INVALID'},400);
    try{
      const topics=new Set((service.library.tree().tree?.topics??[]).filter(topic=>topic.kind==='topic').map(topic=>topic.id));
      return c.json({claim:service.conceptClaims.write(parsed.data.concept,parsed.data.claim,topics)});
    }catch(error){
      if(error instanceof ConceptClaimError)return c.json({error:error.message,code:error.code},error.status);
      throw error;
    }
  });
  app.post('/api/concepts/seen',async c=>{
    const refused=ownerOnly(c);if(refused)return refused;
    if(c.req.header('sec-fetch-site')!=='same-origin'||c.req.header('sec-fetch-mode')!=='cors')
      return c.json({error:'INVALID_ORIGIN: a view event comes only from the Board app in a browser (Sec-Fetch-Site: same-origin, Sec-Fetch-Mode: cors).',code:'INVALID_ORIGIN'},403);
    const body=await c.req.json().catch(()=>null) as Record<string,unknown>|null;
    if(!body||body.webdriver!==false)return c.json({error:'CONCEPT_SEEN_AUTOMATED: an automated browser (navigator.webdriver) records no view. Agents browse the Board with ?observer=1.',code:'CONCEPT_SEEN_AUTOMATED'},403);
    const {webdriver:_automated,...input}=body;
    // #409 privacy: the event keeps no User-Agent and no referrer path (server/concept-views.ts lists what it keeps).
    try{return c.json(service.conceptViews.record(input));}
    catch(error){if(error instanceof ConceptViewError)return c.json({error:error.message,code:error.code},error.status);throw error;}
  });
  app.post('/api/page-record/opened',async c=>c.json(service.recordAct(await c.req.json(),raw=>service.pageRecords.opened(raw))));
  const notifyNouveauArtifacts = () => {
    service.catalogue?.invalidateCache?.();
    service.payloads?.invalidate();
    void service.pokeNouveau(true);
  };
  app.post('/api/page-record/read',async c=>{
    const raw=await c.req.json(),read=service.recordAct(raw,input=>service.pageRecords.read(input));
    // #450: « Lu » at the end of a page: the reader's « Nouveau depuis ta lecture » marks go.
    const mark=z.object({key:z.string().regex(/^page:/),version:z.string().regex(/^\d+$/),read:z.literal(true)}).safeParse(raw);
    if(mark.success)try{service.pages.caughtUp(mark.data.key.slice(5),Number(mark.data.version));}catch{/* An older version or a missing page: nothing to drop. */}
    notifyNouveauArtifacts();
    return c.json({read});
  });
  app.post('/api/page-record/rating',async c=>c.json(service.recordAct(await c.req.json(),raw=>service.pageRecords.rate(raw))));
  app.post('/api/page-record/comments',async c=>c.json(await service.addEndComment(await c.req.json())));
  app.post('/api/page-record/comments/:id/send',async c=>c.json(await service.sendEndComment(c.req.param('id'))));
  app.post('/api/pages/:id/caught-up',async c=>c.json(service.pages.caughtUp(c.req.param('id'),z.object({version:z.number().int().positive()}).strict().parse(await c.req.json()).version)));
  app.post('/api/pages/:id/read',async c=>{const res=service.pages.markRead(c.req.param('id'),z.object({version:z.number().int().positive()}).strict().parse(await c.req.json()).version);notifyNouveauArtifacts();return c.json(res);});
  app.post('/artifact-api/publish',async c=>{
    const {source,input}=z.object({
      source:z.object({provider:z.enum(['claude','codex','gemini','cli']),sessionId:z.string().min(1).max(200).nullable(),path:z.string().min(1).max(1024).nullable()}).strict(),
      input:z.record(z.string(),z.unknown()),
    }).strict().parse(await c.req.json());
    // `localProject` (#193) is a Board link, not a page field: resolve it first, so an unknown project publishes nothing.
    const {localProject:projectRef,...pageInput}=input;
    const localProject=projectRef===undefined?null:service.store.workProjects.resolve(z.string().min(1).max(200).parse(projectRef));
    // `answers` and `replaces` are facts about the page: they never reach its version.
    const pageFolderPath = typeof pageInput.folderPath === 'string' ? normalizeFolderPath(pageInput.folderPath) : null;
    const pageParentKey = typeof pageInput.parentKey === 'string' && /^(page|artifact):[^\s]{1,200}$/.test(pageInput.parentKey) ? pageInput.parentKey : null;
    delete pageInput.folderPath;
    delete pageInput.parentKey;
    const {answers,replaces,needs,...page}=PagePublishSchema.parse(pageInput);
    // #409: what the page and its step regions teach are Library tree topics. New publishes only; stored pages keep loading.
    // A republish keeps the ids the stored version already held, as they were; new ids are checked.
    // #409: the teaches and region checks run in the store (server/page-guard.ts), for this route and every other caller.
    const teachingTree=teachesContext();
    // Artifacts rules (Owner, 02/11): a reason for every new page, no status page, one topic one page (server/page-policy.ts).
    // #395: the policy reads `replaces` (a page may replace its own draft on one ticket); publish stores only page fields.
    // #409: the version stores what its teaches ids name, from the same tree read as the check, in the same write.
    const receipt=service.pages.publishChecked({...page,...(replaces?{replaces}:{})} as never,source,{cardExists:id=>{try{service.attention.get(id);return true;}catch{return false;}},pageHasCard:id=>service.pageHasCard(id)},new Date(),teachingTree);
    const attention=service.publishCatalogueNeed(receipt.id,needs);
    await service.stampPageLead(receipt.id);
    if (pageFolderPath || pageParentKey) {
      service.catalogueFacts.merge(catalogueKey('page', receipt.id), { ...(pageFolderPath ? { folderPath: pageFolderPath } : {}), ...(pageParentKey ? { parentKey: pageParentKey } : {}), source: 'publish' });
    }
    const {filed,warnings:filedWarnings}=await service.catalogue.filed(receipt.id,{answers,replaces});
    const qualityAudit = auditHtmlPage(page.html, { purpose: page.purpose });
    const qualityWarnings = qualityAudit.warnings.map(w => `${w.code}: ${w.message}`);
    const warnings=[...(receipt.warnings??[]),...filedWarnings,...qualityWarnings];
    const linked=localProject?service.store.workProjects.addLink(localProject.id,{kind:'page',ref:receipt.id},source.sessionId&&source.provider!=='cli'?`${source.provider}:${source.sessionId}`:'agent',page.title):null;
    notifyNouveauArtifacts();
    return c.json({...receipt,...(attention?{attention}:{}),url:`http://127.0.0.1:${service.runtime.port}${receipt.url}`,filed,quality:{textChars:qualityAudit.textChars,visualCount:qualityAudit.visualCount,citationCount:qualityAudit.citationCount,hasExamples:qualityAudit.hasExamples},...(linked&&localProject?{localProject:{id:localProject.id,slug:localProject.slug,title:localProject.title,linkId:linked.linkId,url:`http://127.0.0.1:${service.runtime.port}/projects/${encodeURIComponent(localProject.slug)}`}}:{}),...(warnings.length?{warnings}:{})});
  });
  const PagePatchBlockInputSchema = z.object({
    id: z.string().trim().min(1).max(120),
    domId: z.string().trim().min(1).max(160).nullable().optional(),
    selector: z.string().trim().min(1).max(240).nullable().optional(),
    heading: z.string().trim().min(1).max(200).nullable().optional(),
    originalHtml: z.string().max(40_000).optional(),
    originalText: z.string().max(4_000).optional(),
    patchHtml: z.string().max(250_000).optional(),
    newHtml: z.string().max(250_000).optional(),
    mode: z.enum(['replace', 'replace_element', 'replace_figure', 'insert_after', 'insert_before', 'remove']).default('replace'),
    summary: z.string().trim().min(1).max(280).optional(),
    expectedVersion: z.number().int().min(1).optional(),
  });

  const applySurgicalHtmlPagePatch = (
    rawInput: z.infer<typeof PagePatchBlockInputSchema>,
    source: { provider: 'claude' | 'codex' | 'gemini' | 'cli'; sessionId: string | null },
  ) => {
    const detail = service.pages.get(rawInput.id);
    if (rawInput.expectedVersion !== undefined && detail.latest.version !== rawInput.expectedVersion) {
      return {
        status: 409 as const,
        body: {
          ok: false,
          code: 'PAGE_STALE',
          error: `Page ${detail.id} is now at v${detail.latest.version} (expected v${rawInput.expectedVersion}).`,
          currentVersion: detail.latest.version,
        },
      };
    }
    const currentHtml = service.pages.html(detail.id, detail.latest.version).toString('utf8');
    const applied = applyHtmlElementPatch(currentHtml, {
      domId: rawInput.domId ?? null,
      selector: rawInput.selector ?? null,
      heading: rawInput.heading ?? null,
      originalHtml: rawInput.originalHtml,
      originalText: rawInput.originalText,
      patchHtml: rawInput.patchHtml ?? rawInput.newHtml,
      mode: rawInput.mode as BlockPatchMode,
    });
    if (!applied.ok) {
      return {
        status: 409 as const,
        body: { ok: false, code: 'PATCH_TARGET_NOT_FOUND', error: applied.error },
      };
    }
    const summary = rawInput.summary ?? 'Block patched';
    const receipt = service.pages.publish(
      {
        id: detail.id,
        title: detail.title,
        html: applied.html,
        project: detail.project,
        purpose: detail.purpose ?? 'explain',
        origin: detail.origin ?? 'work',
        topics: detail.topics,
        reason: detail.reason ?? undefined,
        outputKind: detail.outputKind ?? undefined,
        initiative: detail.initiative,
        importance: detail.importance,
        learning: detail.learning,
        ticket: detail.ticket ?? undefined,
        summary: detail.summary ?? undefined,
        note: summary,
      },
      {
        provider: source.provider,
        sessionId: source.sessionId,
        path: null,
      },
    );
    service.emitPagePatch?.({
      kind: 'page',
      id: receipt.id,
      version: receipt.version,
      revision: null,
      domId: rawInput.domId ?? null,
      selector: rawInput.selector ?? null,
      heading: rawInput.heading ?? null,
      originalText: rawInput.originalText?.slice(0, 240) ?? null,
      mode: rawInput.mode as BlockPatchMode,
      patchHtml: rawInput.patchHtml ?? rawInput.newHtml ?? '',
      matchedBy: applied.matchedBy,
      summary,
      at: new Date().toISOString(),
    });
    notifyNouveauArtifacts();
    return {
      status: 200 as const,
      body: {
        ok: true,
        kind: 'page' as const,
        id: receipt.id,
        version: receipt.version,
        changed: receipt.changed,
        matchedBy: applied.matchedBy,
        url: `http://127.0.0.1:${service.runtime.port}${receipt.url}`,
        summary,
      },
    };
  };

  // Owner REST endpoint for surgical HTML block patching (zero-reload SSE broadcast + atomic versioned commit).
  app.post('/api/pages/:id/patch-block', async c => {
    if (observerOf(c.req.header('cookie'))) return c.json({ error: 'An observer cannot patch pages.' }, 403);
    const raw = await c.req.json();
    const parsed = PagePatchBlockInputSchema.parse({ ...(typeof raw === 'object' && raw ? raw : {}), id: c.req.param('id') });
    const outcome = applySurgicalHtmlPagePatch(parsed, { provider: 'cli', sessionId: 'owner:patch-block' });
    return c.json(outcome.body, outcome.status);
  });

    // board_document (#314): an agent publishes a native document, replaces one section, or reads it. The registry is the register CLI's.
  app.post('/artifact-api/document',async c=>{
    const {source,input}=z.object({
      source:z.object({provider:z.enum(['claude','codex','gemini','cli']),sessionId:z.string().min(1).max(200).nullable()}).strict(),
      input:z.record(z.string(),z.unknown()),
    }).strict().parse(await c.req.json());
    // W6: accept localProject directly OR resolve a local Board project slug/id passed in project.
    let docLocalProject = null;
    const docInput: Record<string, unknown> = { ...input };
    const docFolderPath = typeof docInput.folderPath === 'string' ? normalizeFolderPath(docInput.folderPath) : null;
    const docParentKey = typeof docInput.parentKey === 'string' && /^(page|artifact):[^\s]{1,200}$/.test(docInput.parentKey) ? docInput.parentKey : null;
    delete docInput.folderPath;
    delete docInput.parentKey;
    if (docInput.action === 'publish') {
      if ('localProject' in docInput) {
        const docLocalRef = docInput.localProject;
        delete docInput.localProject;
        if (docLocalRef !== undefined) {
          docLocalProject = service.store.workProjects.resolve(z.string().min(1).max(200).parse(docLocalRef));
        }
      }
      if (!docLocalProject && typeof docInput.project === 'string' && docInput.project !== 'none') {
        const configuredIds = new Set((service.runtime.config.projects ?? []).map(p => p.id));
        if (!configuredIds.has(docInput.project) && docInput.project !== 'learning') {
          try {
            docLocalProject = service.store.workProjects.resolve(docInput.project);
            delete docInput.project;
          } catch { /* Let NativeDocumentTool report DOCUMENT_PROJECT for truly unknown ids. */ }
        }
      }
    }
    if (docInput.action === 'publish' && docLocalProject && typeof docInput.id === 'string') {
      linkRef('page', `artifact:${docInput.id}`);
    }
    // Surgical patch_block: supports BOTH HTML Artifact Pages (/artifacts/<id>) and Native Documents (/bibliotheque/<id>).
    if (docInput.action === 'patch_block' && typeof docInput.id === 'string') {
      let isHtmlPage = false;
      try {
        service.pages.get(docInput.id);
        isHtmlPage = true;
      } catch {
        isHtmlPage = false;
      }
      if (isHtmlPage) {
        const parsed = PagePatchBlockInputSchema.parse({
          id: docInput.id,
          domId: typeof docInput.domId === 'string' ? docInput.domId : typeof docInput.blockId === 'string' ? docInput.blockId : null,
          selector: typeof docInput.selector === 'string' ? docInput.selector : null,
          heading: typeof docInput.heading === 'string' ? docInput.heading : null,
          originalHtml: typeof docInput.originalHtml === 'string' ? docInput.originalHtml : undefined,
          originalText: typeof docInput.originalText === 'string' ? docInput.originalText : undefined,
          patchHtml: typeof docInput.patchHtml === 'string' ? docInput.patchHtml : typeof docInput.newHtml === 'string' ? docInput.newHtml : undefined,
          mode: typeof docInput.mode === 'string' ? docInput.mode : 'replace',
          summary: typeof docInput.summary === 'string' ? docInput.summary : undefined,
          expectedVersion: typeof docInput.expectedVersion === 'number' ? docInput.expectedVersion : undefined,
        });
        const outcome = applySurgicalHtmlPagePatch(parsed, source);
        return c.json(outcome.body, outcome.status);
      }
    }
    // #409: a heading's teaches are checked and stamped inside board_document (server/native-document-tool.ts), with this tree read.
    const teachingTree=teachesContext();
    // #409: each heading stores what its teaches ids name, from the same tree read, in the same revision.
    const handled=service.nativeDocuments.handle(docInput,source,teachingTree);
    if (docInput.action === 'patch_block' && 'id' in handled && 'revision' in handled) {
      service.emitPagePatch?.({
        kind: 'document',
        id: handled.id,
        version: null,
        revision: handled.revision,
        domId: typeof docInput.domId === 'string' ? docInput.domId : typeof docInput.blockId === 'string' ? docInput.blockId : null,
        selector: typeof docInput.selector === 'string' ? docInput.selector : null,
        heading: typeof docInput.heading === 'string' ? docInput.heading : null,
        originalText: null,
        mode: (typeof docInput.mode === 'string' ? docInput.mode : 'replace') as BlockPatchMode,
        patchHtml: '',
        matchedBy: 'matchedBy' in handled && typeof handled.matchedBy === 'string' ? handled.matchedBy : 'domId',
        summary: 'summary' in handled && typeof handled.summary === 'string' ? handled.summary : 'Block patched',
        at: new Date().toISOString(),
      });
    }
    // #350: a get also says when he last saw the document, so a page can show "seen 12 days ago".
    const result=docInput.action==='get'&&'id' in handled?{...handled,lastSeen:lastSeenOf(`/bibliotheque/${handled.id}`,seenSources())}:handled;
    // Topics are Library facts, as for pages: an agent's topics never overwrite the owner's.
    if(docInput.action==='publish'&&'id' in result){
      const pubFacts: Record<string, unknown> = {};
      if (Array.isArray(docInput.topics)) pubFacts.topics = docInput.topics.map(String);
      if (docFolderPath) pubFacts.folderPath = docFolderPath;
      if (docParentKey) pubFacts.parentKey = docParentKey;
      if (Object.keys(pubFacts).length) service.catalogueFacts.merge(catalogueKey('artifact',result.id),{...pubFacts,source:'publish'} as never);
    }
    const linkedDoc = docInput.action === 'publish' && docLocalProject && 'id' in result
      ? service.store.workProjects.addLink(
          docLocalProject.id,
          { kind: 'page', ref: `artifact:${result.id}` },
          source.sessionId && source.provider !== 'cli' ? `${source.provider}:${source.sessionId}` : 'agent',
          typeof docInput.title === 'string' ? docInput.title : result.id,
        )
      : null;
    let docQuality: { textChars: number; visualCount: number; citationCount: number; hasExamples: boolean } | undefined;
    let docWarnings: string[] = [];
    if ((docInput.action === 'publish' || docInput.action === 'section') && 'id' in result) {
      try {
        const storedDoc = service.nativeDocuments.get(result.id).document;
        const audit = auditNativeDocument(storedDoc);
        docQuality = { textChars: audit.textChars, visualCount: audit.visualCount, citationCount: audit.citationCount, hasExamples: audit.hasExamples };
        docWarnings = audit.warnings.map(w => `${w.code}: ${w.message}`);
      } catch { /* Quality audit never blocks a valid publish. */ }
    }
    if (docInput.action === 'publish' || docInput.action === 'section' || docInput.action === 'patch_block') {
      notifyNouveauArtifacts();
    }
    return c.json({
      ...result,
      ...(docQuality ? { quality: docQuality } : {}),
      ...(linkedDoc && docLocalProject ? { localProject: { id: docLocalProject.id, slug: docLocalProject.slug, title: docLocalProject.title, linkId: linkedDoc.linkId, url: `http://127.0.0.1:${service.runtime.port}/projects/${encodeURIComponent(docLocalProject.slug)}` } } : {}),
      ...(docWarnings.length ? { warnings: docWarnings } : {}),
    });
  });
  app.post('/artifact-api/catalogue/rank',async c=>{
    if(observerOf(c.req.header('cookie')))return c.json({error:'An observer cannot change the reading order.'},403);
    const {source,input}=z.object({source:z.object({provider:z.enum(['claude','codex','gemini','cli']),sessionId:z.string().min(1).max(200).nullable()}).strict(),input:z.unknown()}).strict().parse(await c.req.json());
    // Only a running Coach turn's own credential can rank: a declared session id proves nothing (Sol review, PR 93).
    const token=c.req.header('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]??'';
    const refused=()=>c.json({error:'Only a running Coach turn can order the reading list.',code:'CATALOGUE_COACH_RUN_REQUIRED'},403);
    if(!service.managedInput.knows(token))return refused();
    let owner:string;
    try{owner=service.managedInput.ownerOf(token);}catch{return refused();}
    if(source.provider!=='claude'||source.sessionId!==owner)return refused();
    return c.json(await service.rankCatalogue({provider:'claude',sessionId:owner},input,()=>{if(service.managedInput.ownerOf(token)!==owner)throw new Error('MANAGED_RUN_CHANGED');}));
  });
  // An agent adds a source with the tool credential (the /artifact-api guard: local host, no browser Origin, the token).
  app.post('/artifact-api/sources/capture',async c=>c.json(await service.captureSource(await c.req.json())));
  app.post('/artifact-api/notes',async c=>{
    const {source,input}=z.object({
      source:z.object({provider:z.enum(['claude','codex','gemini','cli']),sessionId:z.string().min(1).max(200).nullable()}).strict(),
      input:z.record(z.string(),z.unknown()),
    }).strict().parse(await c.req.json());
    return c.json(await service.agentPageNotes(source,input));
  });
  // board_role_inbox: the Coach, the Tutor or the Skills editor, held by Desktop, reads and closes its own queued events.
  app.post('/artifact-api/role-inbox',async c=>{
    const {source,input}=z.object({
      source:z.object({provider:z.enum(['claude','codex','gemini','cli']),sessionId:z.string().min(1).max(200).nullable()}).strict(),
      input:z.record(z.string(),z.unknown()),
    }).strict().parse(await c.req.json());
    const role=source.provider==='claude'&&source.sessionId?service.personalAgents.roleOf(source.sessionId):null;
    if(!role)return c.json({error:'Only the Coach, the Tutor or the Skills editor reads a role inbox.',code:'ROLE_SESSION_REQUIRED'},403);
    return c.json(service.roleInbox.handle(role,input));
  });
  // The mirror session (a Claude Code run with the Artifact tool) records each page's claude.ai copy.
  app.post('/artifact-api/desktop',async c=>c.json(service.pages.setDesktop(await c.req.json(),new Date(),mirror().isLocalOnly)));
  app.post('/input-api/answers/fresh',async c=>{
    // This hook uses the shared input-tool credential, never a managed role's capability.
    if(!service.inputCredential.authenticate(c.req.header('authorization')!.slice(7)))return c.json({code:'INPUT_TOOL_REQUIRED'},403);
    const input=z.object({provider:z.literal('claude'),sessionId:z.string().uuid(),transcriptPath:z.string().min(1).max(4096)}).strict().parse(await c.req.json());
    const caller=await claudeHookCaller(service.runtime.home,input.sessionId,input.transcriptPath);
    const fresh=await service.questionAnswers.fresh(caller,input.transcriptPath);
    // The installed hook prints `context` only when `items` is not empty: the reminder is an item without an offer.
    const notice=caller.sessionId===`claude:${caller.parent}`?service.takeOutsideTicketNudge(caller.sessionId):null;
    // #464: the role's answers wait in its mailbox while Desktop holds its chat. Say so once, in this turn.
    const role=await service.roleAnswersNotice(caller).catch(()=>null);
    if(!notice&&!role)return c.json(fresh);
    return c.json({...fresh,items:[...fresh.answers,...role?[{kind:'role-answers',questionIds:role.questionIds}]:[],...notice?[{kind:'work-nudge'}]:[]],
      context:[fresh.context,role?.text,notice].filter(Boolean).join('\n\n')});
  });
  app.post('/input-api/answers/ack',async c=>{
    if(!service.inputCredential.authenticate(c.req.header('authorization')!.slice(7)))return c.json({code:'INPUT_TOOL_REQUIRED'},403);
    const input=z.object({sessionId:z.string().uuid(),transcriptPath:z.string().min(1).max(4096),offerIds:z.array(z.string().uuid()).max(100)}).strict().parse(await c.req.json());
    const caller=await claudeHookCaller(service.runtime.home,input.sessionId,input.transcriptPath);
    return c.json(await service.questionAnswers.ack(caller,input.transcriptPath,input.offerIds));
  });
  /*
   * board_night_block (#158): the Tutor writes tonight's review block, or reads it back with its keys and his answers.
   * The body's identity proves nothing by itself (Sol review, PR 159). A Board run's own credential proves its run;
   * the shared credential needs this exact call in the caller's own native transcript. Then the proven thread must be
   * the Tutor's current session, not a sub-agent of it. Every refusal names its code and carries no block content.
   */
  app.post('/input-api/night-block',async c=>{
    // The helper shows `error` and retries UNCONFIRMED_CALLER by it, so `error` is the code, as on the other input routes.
    const refused=(code:string)=>c.json({error:code,code},403);
    if(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')return refused('OBSERVER_READ_ONLY');
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    const credential=c.req.header('authorization')!.slice(7);
    let caller;
    try{
      const gate=await service.managedInput.gate(credential,identity,c.req.header('x-master-board-helper-pid'));
      caller=gate.caller??await service.inputDelivery.prove(identity,{tools:['board_night_block'],accept:sameArgs(input)});
      // The turn check after the last async read: a thread a Board turn holds speaks only through that run.
      gate.check();
      if(caller.sessionId!==`claude:${caller.parent}`||service.personalAgents.roleOf(caller.parent)!=='tutor')return refused('NIGHT_BLOCK_TUTOR_ONLY');
    }catch(error){
      // UNCONFIRMED_CALLER keeps its code: the helper retries it while the native transcript flushes.
      if(error instanceof AttentionError)return refused(error.code);
      throw error;
    }
    const {action,...rest}=input;
    if(action==='read')return c.json(service.nightBlocks.tutorRead(z.object({day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()}).strict().parse(rest).day));
    // #467: the Tutor grades a short answer; the answer and its attempt on the concept take the grade.
    if(action==='grade')return c.json(service.nightBlocks.grade(rest));
    if(action!=='write')return c.json({error:'action is write, read or grade.',code:'NIGHT_BLOCK_INVALID'},400);
    return c.json(service.nightBlocks.write(rest,{provider:'claude',sessionId:caller.parent}));
  });
  /*
   * board_library action evidence (#497 phase 2): the Tutor records the results of a mock interview, one record per question and concept.
   * The same caller proof as board_night_block: a Board run's credential, or this exact call in the caller's own native transcript,
   * and the proven thread must be the Tutor's current session. Every refusal names its code and carries no record content.
   */
  app.post('/input-api/library/evidence',async c=>{
    const refused=(code:string)=>c.json({error:code,code},403);
    if(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')return refused('OBSERVER_READ_ONLY');
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    const credential=c.req.header('authorization')!.slice(7);
    let caller;
    try{
      const gate=await service.managedInput.gate(credential,identity,c.req.header('x-master-board-helper-pid'));
      caller=gate.caller??await service.inputDelivery.prove(identity,{tools:['board_library'],accept:sameArgs(input)});
      gate.check();
      if(caller.sessionId!==`claude:${caller.parent}`||service.personalAgents.roleOf(caller.parent)!=='tutor')return refused(CONCEPT_EVIDENCE_TUTOR_ONLY);
    }catch(error){
      if(error instanceof AttentionError)return refused(error.code);
      throw error;
    }
    const parsed=EvidenceInputSchema.safeParse(input);
    if(!parsed.success)return c.json({error:`${CONCEPT_EVIDENCE_INVALID}: ${parsed.error.issues.slice(0,3).map(issue=>`${issue.path.join('.')||'input'}: ${issue.message}`).join('; ')}`,code:CONCEPT_EVIDENCE_INVALID},400);
    try{
      const topics=new Set((service.library.tree().tree?.topics??[]).filter(topic=>topic.kind==='topic').map(topic=>topic.id));
      // Records first: an unknown concept refuses the call before anything is written. A summary cannot fail after that (it is already valid).
      const recorded=parsed.data.records?service.conceptEvidence.write(parsed.data.records,topics):{};
      const rounds=parsed.data.rounds?service.mockRounds.write(parsed.data.rounds):{};
      return c.json({status:'recorded',...recorded,...rounds});
    }catch(error){
      if(error instanceof ConceptEvidenceError)return c.json({error:error.message,code:error.code},error.status);
      throw error;
    }
  });
  /*
   * board_brief_link (#266): the Tutor reads the morning brief's entries and links each to a course, concept or skill.
   * The same caller proof as board_night_block: a Board run's credential, or this exact call in the caller's own native
   * transcript, and the proven thread must be the Tutor's current session.
   */
  app.post('/input-api/brief-link',async c=>{
    const refused=(code:string)=>c.json({error:code,code},403);
    if(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')return refused('OBSERVER_READ_ONLY');
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    const credential=c.req.header('authorization')!.slice(7);
    let caller,role:string|null=null;
    try{
      const gate=await service.managedInput.gate(credential,identity,c.req.header('x-master-board-helper-pid'));
      caller=gate.caller??await service.inputDelivery.prove(identity,{tools:['board_brief_link'],accept:sameArgs(input)});
      gate.check();
      // #276: the Coach and the Tutor read and write notes; only the Tutor writes course links.
      role=caller.sessionId===`claude:${caller.parent}`?service.personalAgents.roleOf(caller.parent):null;
      if(role!=='tutor'&&role!=='coach')return refused('BRIEF_LINK_ROLE_ONLY');
      if(role!=='tutor'&&input.action==='write')return refused('BRIEF_LINK_TUTOR_ONLY');
    }catch(error){
      if(error instanceof AttentionError)return refused(error.code);
      throw error;
    }
    const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const parsed=z.discriminatedUnion('action',[
      z.object({action:z.literal('read'),date:day.optional()}).strict(),
      z.object({action:z.literal('write'),date:day,links:z.array(z.object({itemId:z.string().min(1).max(100),link:z.union([z.literal('none'),
        z.object({kind:z.enum(['course','concept','skill']),id:z.string().trim().min(1).max(120),label:z.string().trim().min(1).max(80)}).strict()])}).strict()).min(1).max(20)}).strict(),
      z.object({action:z.literal('note'),date:day,notes:z.array(z.object({itemId:z.string().min(1).max(100),importance:z.enum(['high','medium','low']),integrate:z.string().trim().min(1).max(280)}).strict()).min(1).max(20)}).strict(),
    ]).safeParse(input);
    if(!parsed.success)return c.json({error:'BRIEF_LINK_INVALID',code:'BRIEF_LINK_INVALID'},400);
    const now=new Date().toISOString();
    try{
      const edition=parsed.data.action==='write'?service.news.setTutorLinks(parsed.data.date,parsed.data.links,now)
        :parsed.data.action==='note'?service.news.setRoleNotes(parsed.data.date,role as 'coach'|'tutor',parsed.data.notes,now)
        :parsed.data.date?service.news.edition(parsed.data.date):service.news.snapshot([],now).lastGood;
      if(!edition?.brief)return c.json({error:'NEWS_BRIEF_NOT_PUBLISHED',code:'NEWS_BRIEF_NOT_PUBLISHED'},404);
      return c.json(briefLinkView(edition));
    }catch(error){
      if(error instanceof NewsStoreError)return c.json({error:error.message,code:error.message},error.code==='not-found'?404:400);
      throw error;
    }
  });
  /*
   * board_project (#193): an agent lists, reads, creates and fills local projects. The body's identity proves nothing by
   * itself: a Board run's credential proves its run, the shared credential needs this exact call in the caller's own native
   * transcript. UNCONFIRMED_CALLER keeps its code: the helper retries it while the transcript flushes.
   */
  /*
   * #328: a caller refusal says why. `hint` tells the agent what to do; `evidence` tells the helper whether a repeat can
   * pass: `not-found` (the row was not flushed in time, the helper repeats the same call) or `mismatch` (the row holds
   * other arguments, a repeat cannot pass). #369: `transcript-too-large` (the proof read its whole bound, the helper
   * does not repeat). Nothing was applied in any case.
   */
  const callerRefused=(c:Context,error:AttentionError)=>c.json({error:error.code,code:error.code,
    ...(error.hint?{hint:error.hint}:{}),...(error.code==='UNCONFIRMED_CALLER'?{evidence:error.evidenceMismatch?'mismatch':error.evidence??'not-found'}:{})},403);
  app.post('/input-api/project',async c=>{
    const refused=(code:string)=>c.json({error:code,code},403);
    if(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')return refused('OBSERVER_READ_ONLY');
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    const credential=c.req.header('authorization')!.slice(7);
    let caller;
    try{
      const gate=await service.managedInput.gate(credential,identity,c.req.header('x-master-board-helper-pid'));
      caller=gate.caller??await service.inputDelivery.prove(identity,{tools:['board_project'],accept:sameArgs(input)});
      // The turn check after the last async read: a thread a Board turn holds speaks only through that run.
      gate.check();
    }catch(error){
      if(error instanceof AttentionError)return callerRefused(c,error);
      throw error;
    }
    // #337: add_task records who asked: the proven caller and its name now. #365: task_state checks the owner by both.
    // #464: task_state also carries the sessions of the role this main thread holds now: a role's tasks follow its current session.
    const grant=input.action==='task_state'&&caller.sessionId===`claude:${caller.parent}`?service.cardOwners.roleGrant(caller.parent):{};
    const roleSessionIds=grant.role?.sessionIds,releasedSessionIds=grant.releasedSessionIds;
    const recorder=input.action==='add_task'||input.action==='task_state'?{sessionId:caller.sessionId,name:await service.recorderName(caller.sessionId),...(roleSessionIds?{roleSessionIds}:{}),...(releasedSessionIds?{releasedSessionIds}:{})}:undefined;
    return c.json(runProjectTool(input,caller.sessionId,{projects:service.store.workProjects,sources:()=>service.projectSources(),
      link:(project,link,actor)=>service.linkProject(project,link,actor),caller:recorder,labels:()=>service.workBoard.labels(),
      origin:`http://127.0.0.1:${service.runtime.port}`,plans:service.store.plans,planView:ref=>service.planView(ref),agentName:actor=>service.planDeps().agentName(actor),
      todos:service.workBoard,relate:(project,parent)=>service.relateProject(project,parent)}));
  });
  // board_mcp: self-service MCP connector management for agents, gated with the same caller proof as board_project.
  app.post('/input-api/mcp',async c=>{
    const refused=(code:string)=>c.json({error:code,code},403);
    if(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')return refused('OBSERVER_READ_ONLY');
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    const credential=c.req.header('authorization')!.slice(7);
    try{
      const gate=await service.managedInput.gate(credential,identity,c.req.header('x-master-board-helper-pid'));
      if(!gate.caller)await service.inputDelivery.prove(identity,{tools:['board_mcp'],accept:sameArgs(input)});
      gate.check();
    }catch(error){
      if(error instanceof AttentionError)return callerRefused(c,error);
      throw error;
    }
    const origin=`http://127.0.0.1:${service.runtime.port}`;
    return c.json(await runMcpTool(input,service.mcpConnectors,{boardOrigin:origin}));
  });
  // board_work_item (15/11): the same caller proof as board_project. A body or title write checks the text the agent read.
  app.post('/input-api/work-item',async c=>{
    const refused=(code:string)=>c.json({error:code,code},403);
    if(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')return refused('OBSERVER_READ_ONLY');
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    const credential=c.req.header('authorization')!.slice(7);
    try{
      const gate=await service.managedInput.gate(credential,identity,c.req.header('x-master-board-helper-pid'));
      if(!gate.caller)await service.inputDelivery.prove(identity,{tools:['board_work_item'],accept:sameArgs(input)});
      gate.check();
    }catch(error){
      if(error instanceof AttentionError)return callerRefused(c,error);
      throw error;
    }
    const result=await runWorkItemTool(input,service.workItemDeps(),`http://127.0.0.1:${service.runtime.port}`);
    service.workspaceView.invalidate();service.payloads.invalidate();
    return c.json(result);
  });
  app.post('/input-api/work',async c=>{
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    const credential=c.req.header('authorization')!.slice(7);
    const gate=await service.managedInput.gate(credential,identity,c.req.header('x-master-board-helper-pid'));
    if(input.action==='receipt'){
      const v=z.object({action:z.literal('receipt'),requestId:z.string().uuid(),token:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(input);
      return c.json(await service.workDelivery.receipt(identity,v.requestId,v.token,gate.check));
    }
    if(gate.caller)return c.json({status:'applied',receipt:await service.applyNativeWorkCall(gate.caller,input,gate.check)});
    return c.json(await service.workDelivery.submit(identity,input,gate.check));
  });
  /** #350: where lastSeen reads: the page's last opening, the Library read mark, his answers to cards that link it. */
  const seenSources=():SeenSources=>({pageSeen:id=>{try{return service.pages.seenAt(id);}catch{return null;}},
    documentRead:id=>{try{return service.artifacts.summary(id).readAt;}catch{return null;}},answered:path=>service.attention.lastAnswerLinking(path)});
  // #350: lastSeen for the card's recall chips and a practice page ("seen 12 days ago").
  app.get('/api/practice/last-seen',c=>{
    const refs=z.array(z.string().min(1).max(300)).max(12).parse(c.req.queries('ref')??[]);
    return c.json({lastSeen:Object.fromEntries(refs.map(ref=>[ref,lastSeenOf(ref,seenSources())]))});
  });
  // #605: read-only MCP tool board_examples — read rated outputs of one kind with immutable version snapshots.
  app.post('/input-api/examples',async c=>{
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    const credential=c.req.header('authorization')!.slice(7);
    if(service.managedInput.knows(credential))await service.managedInput.authorize(credential,identity,z.coerce.number().int().positive().parse(c.req.header('x-master-board-helper-pid')));
    return c.json(await service.examples(input));
  });
  // #600: board_delete MCP tool — any agent may soft-delete or restore any page, document, card, or task.
  app.post('/input-api/delete', async c => {
    const refused = (code: string) => c.json({ error: code, code }, 403);
    if (observerOf(c.req.header('cookie')) || c.req.query('observer') === '1') return refused('OBSERVER_READ_ONLY');
    const { identity, input } = z.object({
      identity: z.object({ provider: z.enum(['claude', 'codex', 'gemini']), parentSessionId: z.string().uuid(), toolUseId: z.string().min(1).max(200) }).strict(),
      input: z.record(z.string(), z.unknown()),
    }).strict().parse(await c.req.json());
    const credential = c.req.header('authorization')!.slice(7);
    let caller;
    try {
      const gate = await service.managedInput.gate(credential, identity, c.req.header('x-master-board-helper-pid'));
      caller = gate.caller ?? await service.inputDelivery.prove(identity, { tools: ['board_delete'], accept: sameArgs(input) });
      gate.check();
    } catch (error) {
      if (error instanceof AttentionError) return callerRefused(c, error);
      throw error;
    }
    const parsed = z.object({
      action: z.enum(['delete', 'restore']),
      kind: z.enum(['page', 'document', 'card', 'task']),
      id: z.string().trim().min(1).max(300),
      reason: z.string().trim().max(800).optional(),
    }).strict().parse(input);
    const actorLabel = (await service.recorderName(caller.sessionId)) || caller.sessionId;
    const reason = parsed.reason || null;
    const at = new Date().toISOString();
    let resolvedId = parsed.id;
    let already = false;
    if (parsed.kind === 'page') {
      resolvedId = parsed.id.startsWith('page:') ? parsed.id.slice(5) : parsed.id;
      if (parsed.action === 'delete') {
        const res = service.pages.deletePage(resolvedId, actorLabel, reason);
        already = res.alreadyDeleted;
      } else {
        const res = service.pages.restorePage(resolvedId, actorLabel, reason);
        already = res.alreadyActive;
      }
    } else if (parsed.kind === 'document') {
      resolvedId = parsed.id.startsWith('artifact:') ? parsed.id.slice(9) : parsed.id;
      if (parsed.action === 'delete') {
        const res = service.artifacts.deleteArtifact(resolvedId, actorLabel, reason);
        already = res.alreadyDeleted;
      } else {
        const res = service.artifacts.restoreArtifact(resolvedId, actorLabel, reason);
        already = res.alreadyActive;
      }
    } else if (parsed.kind === 'card') {
      if (parsed.action === 'delete') {
        service.attention.deleteByActor(resolvedId, { sessionId: caller.sessionId, label: actorLabel }, reason);
      } else {
        service.attention.restoreByActor(resolvedId);
      }
    } else if (parsed.kind === 'task') {
      if (resolvedId.startsWith('todo:')) {
        if (parsed.action === 'delete') service.workBoard.deleteByActor(resolvedId, { actor: actorLabel, reason });
        else service.workBoard.restoreByActor(resolvedId, { actor: actorLabel, reason });
      } else if (resolvedId.startsWith('local:')) {
        const res = parsed.action === 'delete'
          ? service.store.deleteTask(resolvedId, { actor: actorLabel, reason, idempotent: true })
          : service.store.restoreTask(resolvedId, { actor: actorLabel, reason, idempotent: true });
        if ('error' in res) return c.json({ error: res.error, code: res.error }, res.error === 'NOT_FOUND' ? 404 : 409);
      } else {
        return c.json({ error: 'READ_ONLY_SOURCE', code: 'READ_ONLY_SOURCE' }, 409);
      }
    }
    if (!already) logDeletion({ kind: parsed.kind, objectId: resolvedId, action: parsed.action, actor: actorLabel, at, reason });
    service.workspaceView.invalidate(); service.payloads.invalidate();
    return c.json({ ok: true, action: parsed.action, kind: parsed.kind, id: resolvedId, actor: actorLabel, at, reason });
  });
  app.post('/input-api/:action',async c=>{
    const envelope=z.object({
      identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),
      input:z.record(z.string(),z.unknown()),
    }).strict().parse(await c.req.json());
    const action=c.req.param('action');
    if(!(INPUT_ACTIONS as readonly string[]).includes(action))return c.json({code:'UNKNOWN_INPUT_ACTION'},404);
    // Ticket cards are built and checked here, for creation and every revision (learning decision 2026-10-26).
    const viaTicket=envelope.input.ticket!==undefined;
    if(viaTicket&&envelope.input.document!==undefined)throw new TicketCardError('TICKET_CARD: give ticket or document, not both.');
    // Ticket metadata belongs to the typed path; authored titles do not identify new ticket cards.
    if(!viaTicket&&isTicketCard(QuestionSchema.safeParse(envelope.input.document).data))throw new TicketCardError('TICKET_CARD: post ticket cards with board_ask_ticket.');
    const {ticket,...rest}=envelope.input;
    const input=viaTicket?{...rest,document:ticketDocument(ticket)}:envelope.input;
    const credential=c.req.header('authorization')!.slice('Bearer '.length);
    const gate=await service.managedInput.gate(credential,envelope.identity,c.req.header('x-master-board-helper-pid'));
    const managed=gate.caller?await service.cardOwners.qualify(gate.caller):null;
    const advisoryQualityWarnings: string[] = [];
    // A page is optional on a participation card (Owner, 02/11). A link to a missing page is refused.
    if(action==='ask'||action==='revise'){
      const problem=stakesProblem(input as any,id=>{try{service.pages.get(id);return true;}catch{return false;}});
      if(problem)return c.json({error:problem,code:'QUESTION_CONTEXT'},400);
      const served=(id:string,version:number|null)=>{try{return service.pages.served(id,version??service.pages.get(id).latest.version);}catch{return null;}};
      const stored=action==='revise'?(()=>{try{return service.attention.get(String(input.questionId));}catch{return null;}})():null;
      // #597: the Board checks no form on a card (subject, pictures, live parts, length, context layout). It refuses only a
      // broken card (schema, a page, ref, part or concept that does not exist), practice owned by the Tutor, and security.
      // Lot 1: a review card is refused only when it is broken; its source drawer is read by the Board, never pasted.
      const badReview=reviewProblem(input as any);
      if(badReview)return c.json({error:badReview.error,code:badReview.code},400);
      const review=(input as any).document?.kind==='review'?(input as any).document.review:null;
      if(review){
        const resolved=await resolveReviewSource(review.sourceRef,reviewSourceDeps());
        if(!resolved.ok)return c.json({error:resolved.error,code:resolved.code},400);
        review.sourceTurns=resolved.turns;
      }
      // #350: a practice question lives in a course page at a step, and only the Tutor posts it. New posts and revisions.
      let practiceRole = null;
      if (isPracticeDocument((input as any).document)) {
        try {
          const caller = managed ?? await service.inputDelivery.prove(envelope.identity, {
            tools: action === 'ask' ? [viaTicket ? 'board_ask_ticket' : 'board_ask_human'] : ['board_revise_question'],
            accept: sameArgs(envelope.input),
          });
          gate.check();
          practiceRole = caller.role?.name ?? (caller.sessionId === `claude:${caller.parent}`
            ? service.personalAgents.historicalRoleOf(caller.parent) : null);
        } catch (error) {
          if (error instanceof AttentionError) return callerRefused(c, error);
          throw error;
        }
      }
      const practiceContext={role:practiceRole,
        page:served,document:(id:string)=>{try{return service.nativeDocuments.get(id).document;}catch{return null;}},
        attempts:(capability:string)=>service.attention.practiceAttempts(capability),lastSeen:(ref:string)=>lastSeenOf(ref,seenSources()),now:Date.now()};
      const practice = practiceProblem(input as any, practiceContext);
      const grandfathered = practice && practice.code !== PRACTICE_TUTOR_ONLY && stored && practiceProblem(stored as any, practiceContext);
      if(practice && !grandfathered)return c.json({error:practice.error,code:practice.code},practice.code===PRACTICE_TUTOR_ONLY?403:400);
      // #409: the concepts a card names are Library tree topics. New posts and revisions; a stored card keeps loading.
      // On a revision, the ids the card already held stay as they were; a retry of a delivered ask gets its receipt.
      // One tree read for the check and for the resolution the card will store (pinned to the pending request).
      // An identical send already delivered, or already checked and pinned while it waits for its proof, is not checked
      // again: it keeps the resolution of its first send.
      const tree=conceptTree(service.library.tree());
      const key=action==='ask'?service.attention.askKey(input):service.attention.reviseKey(String((input as any).questionId),(input as any).revision,(input as any).document);
      const repeat=action==='ask'&&service.attention.delivered(input)||key!==null&&service.attention.hasConceptPin(key);
      const concepts=repeat?null:conceptProblem(input as any,{...tree,previous:stored as any});
      if(concepts?.code===ASSESSES_INVALID)return c.json({error:concepts.error,code:concepts.code},400);
      if(!repeat){
        const topics=conceptTopicsOf((input as any).document,tree,(stored as any)?.conceptTopics??null);
        if(topics&&key)service.attention.pinConceptTopics(key,topics);
      }
      // #367, narrowed by #597: a content block that names a part the card does not have never shows; it is refused.
      const noPart=stored&&pictureNoPart((stored as any).document)?null:pictureNoPart((input as any).document);
      if(noPart)return c.json({error:noPart,code:PICTURE_NO_PART},400);
      const missing=await unresolvedRefs((input as any).document,refResolver());
      const refs=refUnresolved(missing);
      if(refs)return c.json({error:refs,code:REF_UNRESOLVED},400);
      // Focused anti-spam gate: reject ONLY genuinely broken/noise cards (empty question, empty choices on choose,
      // or importance: "not-important" non-learning decision spam) with a 1-line hint. Never crash valid rich cards!
      if (!stored) {
        const spam = inboxSpamProblem(input);
        if (spam) return c.json({ error: spam.error, code: spam.code }, 400);
      }
      // Advisory quality hints (non-blocking warnings so valid rich cards never crash or force agents to lie with kind: "fact").
      if((input as any).document && !stored){
        const doc=(input as any).document;
        const wikiRoot=service.knowledgeIndex.roots().wikiRoot;
        const wikiEntries=scanWikiEntries(wikiRoot);
        const profile=service.adaptiveQuestioning.profile({concepts:Array.isArray(doc.concepts)?doc.concepts:undefined,query:typeof doc.ask==='string'?doc.ask:undefined});
        const masteredConcepts=new Set(profile.briefs.filter(item=>item.degree>=3).map(item=>item.conceptId.toLowerCase()));
        const guard=validateInboxCardQuality(doc,{masteredConcepts,wikiEntries});
        if(!guard.ok){
          for (const issue of guard.issues) advisoryQualityWarnings.push(`${issue.code}: ${issue.message}`);
        }
      }
      if(action==='ask'&&!viaTicket){
        // A card shape the schema refuses: say what is wrong, then show the smallest valid card (a new user's agent took six tries).
        const shape=AskSchema.safeParse(input);
        if(!shape.success)return c.json({error:`${shape.error.issues.map(i=>i.message).join(' ')} ${cardExampleHint()}`,code:'INVALID_INPUT'},400);
      }
    }
    const role=envelope.identity.provider==='claude'?service.personalAgents.roleOf(envelope.identity.parentSessionId):null;
    if (action === 'calendar-propose') {
      // Explicit: the Skills editor has no calendar events; its turns carry no calendar source.
      if (!managed || !role || role === 'editor') throw new CalendarError('CALENDAR_MANAGED_ROLE_REQUIRED', 403);
      return c.json(await service.calendar.proposePersonal(input, role, envelope.identity.parentSessionId, gate.check));
    }
    const cardQualityWarnings = (): string[] => {
      try {
        const refs = extractLinkedPageRefs(input);
        if (!refs.length) return [];
        const audits: Array<{ ref: string; audit: PageQualityAudit }> = [];
        for (const r of refs) {
          if (r.store === 'page') {
            try {
              const p = service.pages.get(r.id);
              const html = service.pages.html(p.id, p.latest.version).toString('utf8');
              audits.push({ ref: r.ref, audit: auditHtmlPage(html, { purpose: p.purpose }) });
            } catch { /* Missing or unreadable page already checked elsewhere. */ }
          } else {
            try {
              const d = service.nativeDocuments.get(r.id).document;
              audits.push({ ref: r.ref, audit: auditNativeDocument(d) });
            } catch { /* Missing or unreadable document. */ }
          }
        }
        const rawCard = input as Record<string, unknown>;
        const cardPayload = rawCard.document !== undefined ? rawCard.document : { question: rawCard.question, context: rawCard.context };
        return auditInboxCard(cardPayload, audits).map(w => `${w.code}: ${w.message}`);
      } catch {
        return [];
      }
    };
    const attachCardWarnings = <T extends Record<string, unknown>>(res: T): T => {
      const qWarnings = [...advisoryQualityWarnings, ...cardQualityWarnings()];
      if (!qWarnings.length) return res;
      const existing = Array.isArray(res.warnings) ? (res.warnings as string[]) : [];
      return { ...res, warnings: [...existing, ...qWarnings] };
    };
    if(action==='ask'&&managed){
      gate.check();
      const parsed=service.inputDelivery.assertCanAskVerified(managed,input);
      if(!service.attention.delivered(parsed)){
        const refused=await service.coldReadCard({action:'ask',questionId:`input:${parsed.requestId}`,input:parsed as CardLike});
        if(refused)return c.json(refused,400);
      }
      gate.check();
      return c.json(attachCardWarnings(service.inputDelivery.askVerified(managed,input) as unknown as Record<string, unknown>));
    }
    if(action==='ask'){
      const res = await (c.req.header('x-master-board-input-version')==='2'
        ?service.inputDelivery.ask(envelope.identity,input):service.inputDelivery.askLegacy(envelope.identity,input));
      return c.json(attachCardWarnings(res as unknown as Record<string, unknown>));
    }
    // The mailbox answers to the agent's native identity, so an agent that lost its question token can still read its answers.
    if(action==='mailbox-count'){
      const caller=managed??await service.cardOwners.qualify({sessionId:`${envelope.identity.provider}:${envelope.identity.parentSessionId}`,parent:envelope.identity.parentSessionId,toolUseId:envelope.identity.toolUseId,attribution:'connection'},true);
      gate.check();
      // A main thread observed working outside a ticket gets its one reminder with its next Board call.
      const notice=managed?null:service.takeOutsideTicketNudge(caller.sessionId);
      return c.json({unread:service.attention.unreadCount(caller),...(notice?{notice}:{})});
    }
    if(action==='mailbox'&&input.feedbackReply!==undefined){
      throw new AttentionError('FEEDBACK_REPLY_REMOVED',400,'feedbackReply was removed; card feedback and ratings now go to the evening review.');
    }
    if(!managed&&(['mailbox','cancel','revise','link-answer'] as const).some(value=>value===action)){
      return c.json(await service.inputDelivery.submitOperation(envelope.identity,action as import('./input-delivery').InputOperation,envelope.input,gate.check));
    }
    if(action==='mailbox'){
      const reader=managed??await service.inputDelivery.prove(envelope.identity,{tools:['board_mailbox'],accept:sameArgs(input)});
      gate.check();
      if(input.settle===undefined)return c.json(service.attention.mailbox(reader));
      const v=z.object({questionId:z.string().min(1).max(160),receiptId:z.string().uuid(),state:z.enum(['applied','not-needed','needs-clarification']),note:z.string().max(1000).optional(),effectMatched:z.boolean().optional()}).strict().parse(input.settle);
      const settled=service.attention.settleAnswer(v.questionId,reader,v);
      // Lot 1: an applied review answer says what changed, so the promised effect can be checked against it.
      const noNote=settled.answer?.outcome?.promisedEffect&&v.state==='applied'&&!v.note?.trim();
      return c.json({questionId:settled.id,outcome:settled.answer!.outcome,
        ...(noNote?{warnings:['REVIEW_OUTCOME_NOTE_RECOMMENDED: specify in note what was actually changed so it can be verified against promisedEffect.']}:{})});
    }
    const id=z.string().min(1).max(160).parse(input.questionId);
    const token=z.string().max(200).optional().parse(input.token);
    let managedCaller=managed;
    if(managed&&role&&['poll','collect','disconnect'].includes(action)){
      const request=service.attention.get(id),owner=/^claude:([a-f0-9-]{36})$/i.exec(request.asker.sessionId)?.[1];
      // A verified current role can collect its old card after rotation. This
      // grants neither impersonation to generic sessions nor old-card edits.
      if(owner&&service.personalAgents.historicalRoleOf(owner)===role)managedCaller={...managed,sessionId:request.asker.sessionId,parent:owner};
    }
    if(action==='mark-delivered'){
      // Any confirmed agent may say it relayed an answer by hand; the asking chat's own record is the proof, not the caller.
      const relayer=managed??await service.inputDelivery.prove(envelope.identity,{tools:['board_mark_delivered'],fields:{questionId:id},accept:sameArgs(input)});
      if(!('sessionId' in relayer))return c.json(relayer);
      const v=z.object({revision:z.number().int().min(1),quote:z.string().trim().min(1).max(2000)}).parse(input);
      const r=await service.markAnswerDelivered(relayer,id,v,gate.check);
      return c.json({status:'delivered',questionId:r.id,revision:r.answer?.revision??v.revision,delivery:r.answer?.delivery??null});
    }
    if(action==='link-answer'){
      // A reported card has no token: its owner proves its identity from its own transcript, then the store checks it asked the card.
      const linker=managed??(token!==undefined?await service.inputDelivery.authorize(id,envelope.identity,token,{action,input:envelope.input}):await service.inputDelivery.prove(envelope.identity,{tools:['board_link_answer'],fields:{questionId:id},accept:sameArgs(input)}));
      if(!('sessionId' in linker))return c.json(linker);
      const v=z.object({revision:z.number().int().min(1),nativeMessageId:z.string().min(1).max(200).optional(),quote:z.string().trim().min(3).max(2000).optional()}).parse(input);
      if(!v.nativeMessageId===!v.quote)return c.json({error:'Give exactly one of nativeMessageId or quote.',code:'CHAT_MESSAGE_SELECTOR'},400);
      return c.json(await service.linkChatAnswer(linker,id,v,gate.check));
    }
    if(action==='cancel'){
      const reason=z.string().trim().min(1).max(800).optional().parse(input.reason);
      const closer=managed??(token!==undefined?await service.inputDelivery.authorize(id,envelope.identity,token,{action,input:envelope.input}):await service.inputDelivery.prove(envelope.identity,{tools:['board_cancel_question'],fields:{questionId:id},accept:sameArgs(input)}));
      if(!('sessionId' in closer))return c.json(closer);
      return c.json(await service.cancelQuestion(closer,id,reason,gate.check));
    }
    const caller=managedCaller?(service.attention.assertOwner(id,managedCaller),managedCaller):await service.inputDelivery.authorize(id,envelope.identity,token,{action,input:envelope.input});
    if(!('sessionId' in caller))return c.json(caller);
    gate.check();
    if(action==='poll')return c.json(service.requestActions.reconcile([service.attention.touch(id,caller)])[0]);
    if(action==='collect')return c.json(service.attention.collect(id,caller,z.string().uuid().parse(input.receiptId)));
    if(action==='disconnect')return c.json(service.attention.disconnect(id,caller));
    if(action==='revise'){
      const revision=z.number().int().min(1).parse(input.revision);
      const existing=service.attention.assertOwner(id,caller);assertReviseAllowed(existing,revision,input.document,viaTicket);
      const refused=await service.coldReadCard({action:'revise',questionId:id,input:input as CardLike,existing});
      if(refused)return c.json(refused,400);
      gate.check();
      return c.json(service.attention.revise(id,caller,revision,input.document,viaTicket));
    }
    return c.json({code:'UNKNOWN_INPUT_ACTION'},404);
  });
  app.get('/api/briefing', c => {
    if (!service.runtime.demo) recoverNewsWorker(service.runtime, service.news);
    const snapshot = service.news.snapshot(service.runtime.demo ? DEMO_NEWS_SOURCES : service.news.sources.current().items, new Date().toISOString(), service.runtime.demo);
    const date = c.req.query('date');
    if (date) {snapshot.edition = service.news.edition(z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(date));snapshot.sourceHistory=service.news.sourceHistory(date);}
    const target=c.req.query('story');
    if(target&&snapshot.edition)snapshot.edition=service.news.editionForTarget(snapshot.edition.id,z.string().min(1).max(100).parse(target))??snapshot.edition;
    if(!service.runtime.demo&&snapshot.edition?.sourcesVersion)snapshot.sources=service.news.sources.at(snapshot.edition.sourcesVersion);
    return c.json(snapshot);
  });
  app.post('/api/briefing/events', async c => {
    const input = z.object({ id: z.string().uuid(), editionId: z.string().max(100), targetId: z.string().max(100), kind: z.enum(['expanded','opened','saved','unsaved','done','undone','more','less','not-now']) }).strict().parse(await c.req.json());
    return c.json(service.news.interact(input, new Date().toISOString()), 201);
  });
  app.patch('/api/briefing/preferences', async c => c.json(service.news.updatePreferences(z.object({ enabled: z.boolean().optional(), includeConversations: z.boolean().optional(), readingMinutes: z.number().int().min(1).max(120).optional(), mainProject: z.string().regex(/^[\w:.-]{1,120}$/).nullable().optional() }).strict().parse(await c.req.json()))));
  app.post('/api/briefing/run', async c => {
    const input = z.object({ requestId: z.string().uuid(), trigger: z.enum(['manual','catch-up']) }).strict().parse(await c.req.json());
    return c.json(service.newsJobs.launch(input.trigger), 202);
  });
  app.post('/api/briefing/weekly/:id/revert', async c => {
    z.object({ requestId: z.string().uuid() }).strict().parse(await c.req.json());
    return c.json(service.news.revertWeekly(c.req.param('id'), new Date().toISOString()));
  });
  // The open Board polls this every 15 s: unchanged sections are left out (shared/sections.ts).
  // #425: an observer's copy has no private thread title; it is cached apart from the owner's.
  app.get('/api/workspace', c => { const observer = observerRead(c); return service.payloads.respond(c,observer?'workspace:observer':'workspace',
    async()=>{ const view=await service.workspaceView.get(c.req.query('refresh') === '1'); return observer?observerWorkspace(view):view; },{
    sections:['tickets','sessions','inputRequests','threads','projects','statuses','repositoryCoverage','repositories','connectors','presenceSources','inputSources'],refresh:c.req.query('refresh')==='1',freshUntil:value=>service.workspaceView.freshUntil(observedSource(value))}); });
  app.get('/api/usage', async c => {
    const days = z.coerce.number().int().min(1).max(90).default(30).parse(c.req.query('days'));
    if (isTenant) {
      return c.json({ ...emptyTenantUsage(), connected: false });
    }
    const usageVer = typeof service.usage?.version === 'function' ? service.usage.version() : '';
    return cachedJson(c, `usage:${days}:${usageVer}`, () => service.runtime.demo ? demoUsage() : service.usage.snapshot(days), 15_000);
  });
  app.get('/api/messages', c => c.json(service.channel.board(z.coerce.number().int().min(0).default(0).parse(c.req.query('after')))));
  app.post('/api/messages', async c => c.json(service.publishHuman(publish.parse(await c.req.json())), 201));
  app.post('/api/messages/:id/pause', async c => {
    const { paused } = z.object({ paused: z.boolean() }).strict().parse(await c.req.json());
    return c.json(service.channel.pauseChain(c.req.param('id'), paused));
  });
  app.patch('/api/channel', async c => c.json(service.channel.configure(z.object({ paused: z.boolean().optional(), pausedRootIds: z.array(z.string().uuid()).max(300).optional(), bounds: z.object({ maxDepth: z.number().int().min(1).max(100), perHour: z.number().int().min(1).max(1000) }).strict().optional() }).strict().parse(await c.req.json()))));
  app.post('/api/agents/:id/connect', async c => {
    const input = z.object({ name: title.optional() }).strict().parse(await c.req.json());
    return c.json(await service.connectAgent(c.req.param('id'), input.name));
  });
  app.patch('/api/agents/:id', async c => {
    const input = z.object({ doNotDisturb: z.boolean() }).strict().parse(await c.req.json());
    service.channel.setDnd(c.req.param('id'), input.doNotDisturb);
    const session = (await service.snapshot()).sessions.find(s => s.id === c.req.param('id'));
    return session ? c.json(session) : c.json({ error: 'Session introuvable.', code: 'NOT_FOUND' }, 404);
  });
  const channelActor=(c:any)=>service.channel.authenticate(c.req.header('authorization')!.slice(7))!;
  app.get('/api/rooms',c=>cachedJson(c,'rooms:list',()=>({rooms:service.rooms.list()}),15_000));
  app.get('/api/rooms/:id',c=>{
    const after=c.req.query('after');
    return c.json(service.rooms.detail(c.req.param('id'),after===undefined?undefined:z.coerce.number().int().min(0).parse(after)));
  });
  app.post('/api/rooms',async c=>c.json(await service.createRoom(RoomCreateSchema.parse(await c.req.json())),201));
  app.post('/api/rooms/:id/messages',async c=>c.json(service.rooms.post(c.req.param('id'),RoomPostSchema.parse(await c.req.json())),201));
  app.post('/api/rooms/:id/members',async c=>{
    const {sessionId,join,role,name,provider,model}=RoomMemberSchema.parse(await c.req.json());
    return c.json(await service.addRoomMember(c.req.param('id'),sessionId,join,{role,name,provider,model}));
  });
  app.post('/api/rooms/:id/spawn-member',async c=>{
    const input = z.object({
      projectId: z.string().trim().min(1).max(200),
      title: z.string().trim().min(1).max(180),
      role: z.string().trim().max(80).nullable().optional(),
      provider: z.string().trim().max(80).nullable().optional(),
      model: z.string().trim().max(160).nullable().optional(),
      instanceId: z.string().trim().max(200).nullable().optional(),
      runtimeMode: z.enum(['approval-required', 'full-access']).optional(),
      orientation: z.string().trim().max(2000).nullable().optional(),
    }).strict().parse(await c.req.json());
    return c.json(await service.spawnRoomMember(c.req.param('id'), input), 201);
  });
  app.delete('/api/rooms/:id/members/:sessionId',c=>c.json(service.rooms.removeMember(c.req.param('id'),c.req.param('sessionId'))));
  app.put('/api/rooms/:id/goal',async c=>c.json(service.rooms.setGoal(c.req.param('id'),await c.req.json())));
  app.put('/api/rooms/:id/charter',async c=>c.json(service.rooms.setCharter(c.req.param('id'),await c.req.json())));
  app.put('/api/rooms/:id/decisions',async c=>c.json(service.rooms.setDecisions(c.req.param('id'),await c.req.json())));
  app.post('/api/rooms/:id/close',async c=>c.json(service.rooms.close(c.req.param('id'),await c.req.json())));
  app.post('/api/rooms/:id/continue',async c=>{
    z.object({}).strict().parse(await c.req.json());return c.json(service.rooms.continue(c.req.param('id')));
  });
  // Round order, pause, mute and stop (#220).
  app.put('/api/rooms/:id/mode',async c=>c.json(service.rooms.setMode(c.req.param('id'),await c.req.json())));
  app.put('/api/rooms/:id/order',async c=>c.json(service.rooms.setOrder(c.req.param('id'),await c.req.json())));
  app.put('/api/rooms/:id/members/:sessionId',async c=>c.json(service.rooms.setMember(c.req.param('id'),c.req.param('sessionId'),await c.req.json())));
  app.post('/api/rooms/:id/members/:sessionId/stop',async c=>c.json(await service.rooms.stopMember(c.req.param('id'),c.req.param('sessionId'))));
  app.post('/api/rooms/:id/next',async c=>{z.object({}).strict().parse(await c.req.json());return c.json(service.rooms.next(c.req.param('id')));});
  app.post('/api/rooms/:id/pause',async c=>{z.object({}).strict().parse(await c.req.json());return c.json(service.rooms.pause(c.req.param('id')));});
  // #279: send a member's undelivered message again.
  app.post('/api/rooms/:id/members/:sessionId/retry',async c=>{z.object({}).strict().parse(await c.req.json());return c.json(service.rooms.retry(c.req.param('id'),c.req.param('sessionId')));});
  /*
   * #279: board_room_read, board_room_post and board_room_needs_you from any conversation that has the La Régie tools,
   * an open Claude Desktop chat included. The same caller proof as board_project: a Board run's credential proves its run;
   * the shared credential needs this exact call in the caller's own native transcript. The proven session is the member.
   */
  for(const [action,tool] of [['read','board_room_read'],['post','board_room_post'],['needs-you','board_room_needs_you']] as const)app.post(`/input-api/rooms/${action}`,async c=>{
    const refused=(code:string)=>c.json({error:code,code},403);
    if(observerOf(c.req.header('cookie'))||c.req.query('observer')==='1')return refused('OBSERVER_READ_ONLY');
    const {identity,input}=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict().parse(await c.req.json());
    let caller;
    try{
      const gate=await service.managedInput.gate(c.req.header('authorization')!.slice(7),identity,c.req.header('x-master-board-helper-pid'));
      caller=gate.caller??await service.inputDelivery.prove(identity,{tools:[tool],accept:sameArgs(input)});
      gate.check();
    }catch(error){
      if(error instanceof AttentionError)return refused(error.code);
      throw error;
    }
    const actor=caller.sessionId;
    if(tool==='board_room_read'){const {roomId,...range}=RoomReadSchema.parse(input);return c.json(service.rooms.read(roomId,actor,range));}
    if(tool==='board_room_post'){const {roomId,...post}=RoomAgentPostSchema.parse(input);return c.json(service.rooms.post(roomId,post,actor),201);}
    const ask=RoomNeedsYouSchema.parse(input);return c.json(service.rooms.needsYou(ask.roomId,ask,actor),201);
  });
  app.post('/agent-api/rooms/read',async c=>{
    const actor=channelActor(c),{roomId,...range}=RoomReadSchema.parse(await c.req.json());
    service.coordination.assertMayRead(actor);
    return c.json(service.rooms.read(roomId,service.channel.roomActor(actor),range));
  });
  app.post('/agent-api/rooms/post',async c=>{
    const {roomId,...input}=RoomAgentPostSchema.parse(await c.req.json());
    return c.json(service.rooms.post(roomId,input,service.channel.roomActor(channelActor(c))),201);
  });
  // A hand-raise: the tool board_room_needs_you calls rooms/needs_you; needs-you is the documented path.
  for(const path of ['/agent-api/rooms/needs-you','/agent-api/rooms/needs_you'])app.post(path,async c=>{
    const input=RoomNeedsYouSchema.parse(await c.req.json());
    return c.json(service.rooms.needsYou(input.roomId,input,service.channel.roomActor(channelActor(c))),201);
  });
  app.post('/agent-api/calendar/list', async c => {
    if (!service.calendarTurn(channelActor(c)).active) throw new CalendarError('CALENDAR_ACTIVE_TURN_REQUIRED', 403);
    return c.json(await service.calendar.agentList(await c.req.json()));
  });
  app.post('/agent-api/calendar/propose', async c => {
    const input = await c.req.json(), actor = channelActor(c), turn = service.calendarTurn(actor);
    return c.json(await service.calendar.propose(input, turn, () => {
      const current = service.calendarTurn(actor);
      if (!current.active || current.turnId !== turn.turnId) throw new CalendarError('CALENDAR_ACTIVE_TURN_REQUIRED', 403);
    }));
  });
  app.post('/agent-api/calendar/authorize', async c => c.json(service.calendar.authorize(await c.req.json(), service.calendarTurn(channelActor(c)))));
  app.post('/agent-api/calendar/execute', async c => c.json(service.calendar.execute(await c.req.json(), service.calendarTurn(channelActor(c)))));
  app.post('/agent-api/list', async c => {
    const id=channelActor(c);
    if(service.channel.nativeMailboxes().some(m=>m.session_id===id))return c.json({agents:service.channel.nativePeers(id)});
    return c.json({ agents: (await service.snapshot()).sessions.filter(s => s.registration).map(s => ({ id: s.id, nativeId: s.nativeId, name: s.registration!.name, provider: s.provider, reachability: s.reachability })) });
  });
  app.post('/agent-api/messages', c => {
    const id=channelActor(c);
    service.coordination.assertMayRead(id);
    return c.json(service.channel.nativeMailboxes().some(m=>m.session_id===id)?{messages:service.channel.nativeMessages(id)}:service.channel.board());
  });
  app.post('/agent-api/receive',async c=>{
    const {messageIds}=z.object({messageIds:z.array(z.string().uuid()).max(100).optional()}).strict().parse(await c.req.json());
    service.coordination.assertMayRead(channelActor(c));
    return c.json({messages:service.channel.retrieve(channelActor(c),messageIds)});
  });
  app.post('/agent-api/send', async c => {
    const sender = service.channel.authenticate(c.req.header('authorization')!.slice(7))!;
    const input=publish.parse(await c.req.json());
    if(service.coordination.hasActor(sender)){
      if(input.to.kind==='broadcast')throw new ChannelError('MAILBOX_SCOPE','Managed agents use addressed messages.',403);
      return c.json(service.coordination.send(sender,{to:input.to.kind==='human'?'human':input.to.sessionId,text:input.text,requestId:input.requestId,inReplyTo:input.inReplyTo}),201);
    }
    return c.json(service.channel.publish(input, sender), 201);
  });
  app.post('/agent-api/start',async c=>{
    const input=z.object({name:title,provider:z.enum(['claude','codex']),task:z.string().trim().min(1).max(12_000),requestId:z.string().uuid()}).strict().parse(await c.req.json());
    return c.json(await service.coordination.start(channelActor(c),input),201);
  });
  app.post('/agent-api/context',async c=>{
    if(service.coordination.actor(channelActor(c)).role!=='assistant')throw new ChannelError('COORDINATION_CONTEXT_SCOPE','Only the coordinator can read this context.',403);
    const {kind}=z.object({kind:z.enum(['learning','workflows'])}).strict().parse(await c.req.json());
    return c.json(await service.companion.pages.capture(kind==='learning'?{kind,skillId:null}:{kind,workflowId:null}));
  });
  // The side assistant looks at the page Owner is on. Only the assistant itself, never a worker it launched.
  app.post('/agent-api/page/:kind',async c=>{
    const kind=z.enum(['screenshot','tree','point']).parse(c.req.param('kind'));
    const scope=service.coordination.sightScope(channelActor(c));
    const {element}=z.object({element:z.number().int().min(1).max(100_000).optional()}).strict().parse(await c.req.json());
    if(kind==='point'&&element===undefined)throw new ChannelError('PAGE_SIGHT_ELEMENT','page_point needs an element number from page_tree.',400);
    return c.json(await service.sight.look(scope,kind,element??null));
  });
  app.post('/agent-api/settings',async c=>{
    const input=z.discriminatedUnion('action',[
      z.object({action:z.literal('read'),id:AgentWorkflowIdSchema.optional()}).strict(),
      z.object({action:z.literal('update'),id:AgentWorkflowIdSchema,requestId:z.string().uuid(),expectedVersion:z.number().int().positive(),settings:z.unknown(),reason:z.string()}).strict(),
      z.object({action:z.literal('rollback'),id:AgentWorkflowIdSchema,requestId:z.string().uuid(),expectedVersion:z.number().int().positive(),targetVersion:z.number().int().positive(),reason:z.string()}).strict(),
    ]).parse(await c.req.json());
    const actor=service.coordination.settingsActor(channelActor(c));
    if(input.action==='read')return c.json(input.id?service.workflowSettings.get(input.id):service.workflowSettings.snapshot());
    const {id,action,...request}=input;
    return c.json(action==='update'?service.workflowSettings.update(id,request,actor):service.workflowSettings.rollback(id,request,actor));
  });
  app.get('/api/coordination',c=>c.json(service.coordination.all()));
  app.get('/api/companion/conversations/:id/coordination',c=>{publicCompanion(c.req.param('id'));service.companionStore.get(c.req.param('id'));return c.json(service.coordination.snapshot(c.req.param('id')));});
  app.post('/api/coordination/agents/:id/messages',async c=>c.json(service.coordination.humanMessage(c.req.param('id'),z.object({text:z.string().trim().min(1).max(12_000),requestId:z.string().uuid()}).strict().parse(await c.req.json())),201));
  app.post('/api/coordination/agents/:id/stop',c=>c.json(service.coordination.stop(c.req.param('id'))));
  app.post('/api/tasks', async c => {
    if (c.req.query('observer') === '1') return c.json({ error: 'Read-only.' }, 403);
    const data = z.object({ title, body: z.string().max(20_000).default(''), localProjectId: z.string().nullable().optional(), due: TodoWriteSchema.options[0].shape.due }).strict().parse(await c.req.json());
    if (data.localProjectId && !service.store.workProjects.snapshot().projects.some(p => p.id === data.localProjectId)) return c.json({ code: 'LOCAL_PROJECT_NOT_FOUND' }, 404);
    const options = data.localProjectId !== undefined || data.due !== undefined ? { localProjectId: data.localProjectId, due: data.due } : undefined;
    return c.json(service.store.createTask(data.title, data.body, options), 201);
  });
  app.post('/api/tickets/:id/status', async c => {
    const input = z.object({ to: z.string().min(1).max(100), expectedFrom: z.string().min(1).max(100), requestId: z.string().uuid(), projectId: z.string().min(1).max(200).optional(),
      // #364: Close (completed) or Close as not planned; read only for a move into Done.
      closeReason: z.enum(['completed', 'not_planned']).optional() }).strict().parse(await c.req.json());
    return c.json(await service.boardMoveTicket(c.req.param('id'), input));
  });
  app.get('/api/ticket-runs', c => {
    c.header('cache-control', 'no-store');
    if (observerRead(c)) return c.json({ runs: [] });
    const ticketId = c.req.query('ticketId')?.trim() || undefined;
    const activeOnly = c.req.query('active') === '1';
    const limit = Number(c.req.query('limit') ?? 80) || 80;
    return c.json({ runs: service.ticketRuns.list({ ticketId, activeOnly, limit }) });
  });
  app.get('/api/ticket-runs/targets', async c => {
    c.header('cache-control', 'no-store');
    if (observerRead(c)) {
      return c.json({ roles: [], rooms: [], t3Connected: false, t3CanOperate: false, t3Message: null, t3Projects: [], t3Providers: [], t3Threads: [] });
    }
    return c.json(await service.ticketRunDispatcher.targets(c.req.query('ticketId')));
  });
  app.post('/api/tickets/:id/run', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const result = await service.ticketRunDispatcher.runOrSchedule(c.req.param('id'), await c.req.json());
    return c.json({ ok: true, ...result }, result.run.status === 'scheduled' ? 202 : 201);
  });
  app.post('/api/ticket-runs/:id/run-now', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const run = await service.ticketRunDispatcher.runNow(c.req.param('id'));
    return c.json({ ok: true, run });
  });
  app.post('/api/ticket-runs/:id/cancel', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const run = service.ticketRunDispatcher.cancel(c.req.param('id'));
    return c.json({ ok: true, run });
  });
  // MCP Connectors Hub & inbound MCP export configuration (owner-only, isolated per tenant workspace).
  app.get('/api/mcp/connectors', c => {
    if (observerRead(c)) return c.json({ error: 'Observer mode does not read this.', code: 'OBSERVER_PRIVATE' }, 403);
    return c.json(service.mcpConnectors.list());
  });
  app.get('/api/mcp/export-config', c => {
    if (observerRead(c)) return c.json({ error: 'Observer mode does not read this.', code: 'OBSERVER_PRIVATE' }, 403);
    const reqUrl = new URL(c.req.url);
    const origin = `${reqUrl.protocol}//${c.req.header('host') ?? reqUrl.host}`;
    return c.json(service.mcpConnectors.exportConfig(origin));
  });
  app.post('/api/mcp/connectors', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const connector = service.mcpConnectors.create(await c.req.json());
    return c.json({ ok: true, connector }, 201);
  });
  app.patch('/api/mcp/connectors/:id', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const connector = service.mcpConnectors.update(c.req.param('id'), await c.req.json());
    return c.json({ ok: true, connector });
  });
  app.delete('/api/mcp/connectors/:id', c => {
    const refused = ownerOnly(c); if (refused) return refused;
    return c.json(service.mcpConnectors.delete(c.req.param('id')));
  });
  app.post('/api/mcp/connectors/:id/test', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const result = await service.mcpConnectors.testConnector(c.req.param('id'));
    return c.json(result);
  });
  app.patch('/api/tasks/:id', async c => {
    const id = c.req.param('id');
    if (!id.startsWith('local:')) return c.json({ error: 'Le statut de ce ticket appartient à GitHub.', code: 'READ_ONLY_SOURCE' }, 409);
    const changes = z.object({ title: title.optional(), body: z.string().max(20_000).optional(), status: z.string().trim().min(1).max(60).optional() }).strict().parse(await c.req.json());
    const task = service.store.updateTask(id, changes);
    return task ? c.json(task) : c.json({ error: 'Tâche introuvable.', code: 'NOT_FOUND' }, 404);
  });
  // #598: owner-only delete and undo for local tasks and work-board / project tasks. Nothing is erased from disk.
  app.post('/api/tasks/:id/delete', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const id = c.req.param('id');
    const input = z.object({ requestId: z.string().uuid().optional(), expectedRevision: z.number().int().positive().optional() }).strict().parse(await c.req.json());
    if (id.startsWith('todo:')) {
      const out = service.workBoard.deleteByOwner(id, { requestId: input.requestId ?? randomUUID(), expectedRevision: input.expectedRevision });
      logDeletion({ kind: 'task', objectId: id, action: 'delete', actor: 'owner', reason: null });
      return c.json(out);
    }
    if (id.startsWith('local:')) {
      const result = service.store.deleteTask(id, input);
      if ('task' in result) {
        logDeletion({ kind: 'task', objectId: id, action: 'delete', actor: 'owner', reason: null });
        return c.json(result.task);
      }
      return c.json({ error: 'Tâche introuvable.', code: result.error }, result.error === 'NOT_FOUND' ? 404 : 409);
    }
    return c.json({ error: 'Seules les tâches locales peuvent être supprimées ici.', code: 'READ_ONLY_SOURCE' }, 409);
  });
  app.post('/api/tasks/:id/restore', async c => {
    const refused = ownerOnly(c); if (refused) return refused;
    const id = c.req.param('id');
    const input = z.object({ requestId: z.string().uuid().optional(), expectedRevision: z.number().int().positive().optional() }).strict().parse(await c.req.json());
    if (id.startsWith('todo:')) {
      const out = service.workBoard.restoreByOwner(id, { requestId: input.requestId ?? randomUUID(), expectedRevision: input.expectedRevision });
      logDeletion({ kind: 'task', objectId: id, action: 'restore', actor: 'owner', reason: null });
      return c.json(out);
    }
    if (id.startsWith('local:')) {
      const result = service.store.restoreTask(id, input);
      if ('task' in result) {
        logDeletion({ kind: 'task', objectId: id, action: 'restore', actor: 'owner', reason: null });
        return c.json(result.task);
      }
      return c.json({ error: 'Tâche introuvable.', code: result.error }, result.error === 'NOT_FOUND' ? 404 : 409);
    }
    return c.json({ error: 'Seules les tâches locales peuvent être restaurées ici.', code: 'READ_ONLY_SOURCE' }, 409);
  });
  app.post('/api/threads', async c => {
    // #425: `requestId` makes a repeated send return the thread it already created (server/store.ts createThread).
    const input = z.object({ title, ticketIds: ids, sessionIds: ids, requestId: z.string().uuid().optional() }).strict().parse(await c.req.json());
    return c.json(await service.createThread(input), 201);
  });
  app.get('/api/threads/:id', c => {
    const detail = service.store.detail(c.req.param('id'));
    return detail ? c.json(observerRead(c) ? observerThreadDetail(detail) : detail) : c.json({ error: 'Fil introuvable.', code: 'NOT_FOUND' }, 404);
  });
  app.post('/api/threads/:id/notes', async c => {
    const id = c.req.param('id');
    if (!service.store.detail(id)) return c.json({ error: 'Fil introuvable.', code: 'NOT_FOUND' }, 404);
    const input = z.object({ text: z.string().trim().min(1).max(10_000) }).strict().parse(await c.req.json());
    return c.json(service.store.addEvent(id, 'note', input.text), 201);
  });
  app.post('/api/threads/:id/sessions', async c => {
    const input = z.object({ sessionId: z.string().min(1).max(250) }).strict().parse(await c.req.json());
    return c.json(await service.linkSession(c.req.param('id'), input.sessionId));
  });
  app.get('/api/sessions/:id', async c => {
    const before = z.string().min(1).max(1500).optional().parse(c.req.query('before'));
    const detail = await service.session(c.req.param('id'), before);
    return detail ? c.json(detail) : c.json({ error: 'Session introuvable.', code: 'NOT_FOUND' }, 404);
  });
  app.post('/api/sessions/:id/messages', async c => {
    const input = z.object({ text: z.string().trim().min(1).max(16_000), requestId: z.string().uuid(), threadId: z.string().uuid().optional() }).strict().parse(await c.req.json());
    return c.json(await service.send(c.req.param('id'), input));
  });
  for(const action of ['open','fork'] as const)app.post(`/api/sessions/:id/${action}`,async c=>{
    const {requestId}=z.object({requestId:z.string().uuid()}).strict().parse(await c.req.json());
    return c.json(await service.nativeAction(c.req.param('id'),action,requestId));
  });
  for (const action of ['attach', 'resume']) app.post(`/api/sessions/:id/${action}`, c => c.json({ error: 'Cette commande n’est pas encore qualifiée pour ce pont. Utilise son terminal natif.', code: 'ACTION_UNAVAILABLE' }, 409));
  app.all('/api/*', c => c.json({ error: 'Route inconnue.', code: 'NOT_FOUND' }, 404));
  return app;
}
