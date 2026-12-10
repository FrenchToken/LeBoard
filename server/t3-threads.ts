import { parseT3ProviderAuthState } from './t3-client';
// The Board's T3 Code thread hub and Studio routes (#530, slices 2-4).
//
//   GET  /api/t3/overview                        projects, threads, providers, scopes & engine state
//   GET  /api/t3/sync-status                     observer-safe T3 Code version & baseline sync status
//   POST /api/t3/reconnect                       drop token/backoff cache and reconnect immediately
//   POST /api/t3/threads                         launch a new thread on any configured provider/model
//   GET  /api/t3/threads/:id                     one snapshot: T3ThreadView (engine state + timeline)
//   GET  /api/t3/threads/:id/events              SSE: `thread` with a T3ThreadView on each change
//   POST /api/t3/threads/:id/send                dispatch a message (start, queue, or steer)
//   POST /api/t3/threads/:id/stop                stop the active run of a thread
//   POST /api/t3/threads/:id/approvals/:reqId    approve or decline a waiting runtime request
//
// The token comes from an injected provider (Keychain item `master-board-t3-chat`). Without a token,
// GET routes answer the typed state « engine not connected » (reason `no-token`) with status 200:
// never a 500, never a call to T3. Write routes require the Board's owner-only guard (local origin +
// X-Master-Board-Action: local + non-observer) and an `orchestration:operate` token.

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type {
  T3CreateThreadInput,
  T3CreateThreadResult,
  T3EngineDownReason,
  T3EngineState,
  T3ModelSelection,
  T3OverviewView,
  T3ProviderAuthCancelInput,
  T3ProviderAuthCompleteInput,
  T3ProviderAuthRespondInput,
  T3ProviderAuthStartInput,
  T3ProviderAuthState,
  T3ProviderCatalog,
  T3ProviderRefreshResult,
  T3RespondApprovalInput,
  T3RespondApprovalResult,
  T3SendMessageInput,
  T3SendMessageResult,
  T3StopThreadResult,
  T3SyncStatusView,
  T3Timeline,
  T3ThreadView,
} from '../shared/t3-chat';
import {
  T3EngineClient,
  T3EngineError,
  parseT3ModelOptions,
  watchT3Thread,
  type T3EngineErrorCode,
  type T3ServerConfig,
  type T3ThreadWatch,
  type T3Transport,
  type T3WatchOptions,
} from './t3-client';

/** Returns the bearer token, or undefined when the Board holds none. */
export type T3TokenProvider = () => string | undefined | Promise<string | undefined>;

/** No token: tests and readers that hold none. */
export const noT3Token: T3TokenProvider = () => undefined;

const DOWN_WORDS: Record<T3EngineDownReason, string> = {
  'no-token': 'The Board holds no T3 Code token yet.',
  'auth-refused': 'T3 Code refused the Board’s token.',
  unreachable: 'T3 Code is not reachable.',
  timeout: 'T3 Code did not answer in time.',
  failed: 'The T3 Code stream failed.',
};

export function engineDown(reason: T3EngineDownReason): T3EngineState {
  return { state: 'not-connected', reason, message: DOWN_WORDS[reason] };
}

function reasonOf(error: unknown): T3EngineDownReason {
  const code: T3EngineErrorCode | undefined = error instanceof T3EngineError ? error.code : undefined;
  switch (code) {
    case 'T3_NO_TOKEN':
      return 'no-token';
    case 'T3_AUTH_REFUSED':
    case 'T3_TICKET_REFUSED':
      return 'auth-refused';
    case 'T3_UNREACHABLE':
    case 'T3_SOCKET':
      return 'unreachable';
    case 'T3_TIMEOUT':
      return 'timeout';
    default:
      return 'failed';
  }
}

/** Raised when a write is attempted with a token that only has `orchestration:read`. */
export class T3ReadOnlyScopeError extends Error {
  readonly code = 'T3_READ_ONLY_SCOPE' as const;
  constructor() {
    super('This T3 Code token is read-only. Issue a token with orchestration:operate to send messages.');
    this.name = 'T3ReadOnlyScopeError';
  }
}

/** Raised when provider management is attempted without `providers:manage` scope. */
export class T3ProvidersManageScopeError extends Error {
  readonly code = 'T3_PROVIDERS_MANAGE_SCOPE_REQUIRED' as const;
  constructor() {
    super('This T3 Code token lacks providers:manage. Re-pair with providers:manage or manage providers directly in T3 Code.');
    this.name = 'T3ProvidersManageScopeError';
  }
}

/** Raised when launching a thread without a model and no default provider model is configured. */
export class T3ModelRequiredError extends Error {
  readonly code = 'T3_MODEL_REQUIRED' as const;
  constructor() {
    super('Choose a provider model before starting a T3 Code thread.');
    this.name = 'T3ModelRequiredError';
  }
}

/** Raised when steering a run that has already settled or no longer matches the active run. */
export class T3RunEndedError extends Error {
  readonly code = 'T3_RUN_ENDED' as const;
  constructor() {
    super('That run has already ended. Send a new message instead of steering.');
    this.name = 'T3RunEndedError';
  }
}

/** After T3 refused the token, this long the hub answers `auth-refused` without a Keychain read or a T3 call. */
export const T3_CHAT_AUTH_BACKOFF_MS = 60_000;

/** How long a connected overview snapshot stays cached before refreshing from T3. */
export const T3_OVERVIEW_CACHE_MS = 5_000;

/** How long a browser waits before it reopens a closed event stream. */
export const T3_STREAM_RETRY_MS = 15_000;

/** A T3 thread id as the T3 server writes them (`thread:project:<uuid>:<uuid>`). */
export const T3_THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/;

/** Bounded opaque runtime request id (recorded v0.1.3 ids are ~400 chars and may contain `%`, `:`, etc.). */
export const T3_REQUEST_ID = /^[\x21-\x7e]{1,512}$/;

export interface T3ThreadHubOptions {
  token: T3TokenProvider;
  baseUrl?: string;
  origin?: string;
  transport?: T3Transport;
  /** How long a snapshot read waits for T3's first snapshot. Default 10 s. */
  snapshotTimeoutMs?: number;
  /** How long a watch stays open after its last reader left. Default 30 s. */
  idleCloseMs?: number;
  watch?: Pick<T3WatchOptions, 'reconnectDelaysMs' | 'sleep'>;
  /** Called when T3 refuses the token (or on manual reconnect): the provider drops its cached value. */
  onAuthRefused?: () => void;
  now?: () => number;
}

type Listener = (view: T3ThreadView) => void;

interface Entry {
  threadId: string;
  view: T3ThreadView;
  /** Each reader, with the function that tells it the entry ended. */
  listeners: Map<Listener, () => void>;
  /** True between a `reconnecting` status and the next `live` one. */
  reconnecting: boolean;
  /** Settles when the first snapshot is applied or the engine is known to be down. */
  ready: Promise<void>;
  watch: T3ThreadWatch | null;
  idle: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

interface OverviewCache {
  at: number;
  view: T3OverviewView;
}

function emptyOverview(reason: T3EngineDownReason, t3BaseUrl?: string): T3OverviewView {
  return {
    engine: engineDown(reason),
    scopes: [],
    canOperate: false,
    canManageProviders: false,
    ...(t3BaseUrl ? { t3BaseUrl } : {}),
    projects: [],
    threads: [],
    providers: [],
  };
}

function defaultThreadTitle(prompt: string): string {
  const firstLine = prompt
    .split(/\r?\n/u)
    .map(line => line.trim())
    .find(Boolean);
  const compact = (firstLine ?? prompt).replace(/\s+/gu, ' ').trim();
  if (!compact) return 'New thread';
  return compact.length > 72 ? `${compact.slice(0, 71).trimEnd()}…` : compact;
}

function firstEnabledModel(providers: readonly T3ProviderCatalog[]): T3ModelSelection | undefined {
  for (const prov of providers) {
    if (!prov.enabled || prov.models.length === 0) continue;
    const first = prov.models[0];
    if (first) return { provider: prov.provider, instanceId: prov.id, model: first.slug };
  }
  return undefined;
}

function isSteerRunConflictError(error: unknown): boolean {
  if (!(error instanceof T3EngineError) || error.code !== 'T3_RPC_FAILURE') return false;
  return /(?:SteerActiveRunMismatch|RunNotActive|TargetRunEnded|NoActiveRun|(?:target\s+)?run\b[^.\n]*(?:ended|finished|completed|stopped|inactive|not\s+active|no\s+longer\s+active|mismatch|not\s+found|gone|expired)|no\s+active\s+run|active\s+run\s+(?:ended|mismatch|changed|not\s+found))/i.test(error.message);
}

function redactThreadView(view: T3ThreadView, observer: boolean): T3ThreadView {
  if (!observer || !view.timeline || view.timeline.projectName === null) return view;
  return { ...view, timeline: { ...view.timeline, projectName: null } };
}

function toWireModelSelection(sel?: T3ModelSelection): Record<string, unknown> | undefined {
  if (!sel || !sel.model.trim()) return undefined;
  const options = parseT3ModelOptions(sel.options);
  return {
    provider: sel.provider,
    ...(sel.instanceId ? { instanceId: sel.instanceId, providerInstanceId: sel.instanceId } : {}),
    model: sel.model,
    ...(Object.keys(options).length > 0 ? { options } : {}),
  };
}

/**
 * One shared T3 subscription per thread, plus multi-provider Studio overview & command dispatch.
 * A watch closes `idleCloseMs` after its last reader. When the engine is down the entry is not
 * kept, so the next read tries again (a token may have appeared).
 */
export class T3ThreadHub {
  private readonly entries = new Map<string, Entry>();
  private readonly projectNames = new Map<string, string>();
  private readonly projectDefaults = new Map<string, T3ModelSelection>();
  private readonly client: T3EngineClient;
  private readonly snapshotTimeoutMs: number;
  private readonly idleCloseMs: number;
  private refusedUntil = 0;
  private generation = 0;
  private overviewCache: OverviewCache | null = null;
  private inFlightOverview: { gen: number; promise: Promise<T3OverviewView> } | null = null;

  constructor(private readonly options: T3ThreadHubOptions) {
    this.client = new T3EngineClient({
      token: options.token,
      baseUrl: options.baseUrl,
      origin: options.origin,
      transport: options.transport,
    });
    this.snapshotTimeoutMs = options.snapshotTimeoutMs ?? 10_000;
    this.idleCloseMs = options.idleCloseMs ?? 30_000;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private noteAuthRefused(expectedGen?: number): void {
    if (expectedGen !== undefined && expectedGen !== this.generation) return;
    this.generation += 1;
    this.refusedUntil = this.now() + T3_CHAT_AUTH_BACKOFF_MS;
    this.overviewCache = null;
    this.inFlightOverview = null;
    try {
      this.options.onAuthRefused?.();
    } catch {
      // The provider's cache is best effort.
    }
  }

  private enrichTimeline(timeline: T3Timeline | null): T3Timeline | null {
    if (!timeline || timeline.projectName !== null || !timeline.projectId) return timeline;
    const known = this.projectNames.get(timeline.projectId);
    return known ? { ...timeline, projectName: known } : timeline;
  }

  /** Projects, threads, providers, scopes & engine state for the T3 Studio view. */
  async overview(options: { force?: boolean } = {}): Promise<T3OverviewView> {
    const now = this.now();
    if (this.refusedUntil > now) return emptyOverview('auth-refused');
    if (!options.force && this.overviewCache && now - this.overviewCache.at < T3_OVERVIEW_CACHE_MS) {
      return this.overviewCache.view;
    }
    const gen = this.generation;
    if (this.inFlightOverview && this.inFlightOverview.gen === gen) {
      return this.inFlightOverview.promise;
    }

    const work = (async (): Promise<T3OverviewView> => {
      try {
        const token = await this.client.resolveToken();
        const session = await this.client.session(token);
        if (!session.authenticated) {
          this.noteAuthRefused(gen);
          return emptyOverview('auth-refused');
        }
        const canOperate = session.scopes.includes('orchestration:operate');
        const canManageProviders = session.scopes.includes('providers:manage');
        const emptyConfig: T3ServerConfig = { serverVersion: null, orchestrationProtocolVersion: null, providers: [] };
        const [shell, serverConfig] = await Promise.all([
          this.client.shell(token),
          this.client.getServerConfig(token).catch((error) => {
            // Never swallow an auth refusal from the RPC ticket call: propagate to backoff.
            if (reasonOf(error) === 'auth-refused') throw error;
            return emptyConfig;
          }),
        ]);
        const providers = serverConfig.providers;
        const driverByInstance = new Map<string, string>();
        for (const prov of providers) driverByInstance.set(prov.id, prov.provider);
        const projects = shell.projects.map((project) => {
          const def = project.defaultModelSelection;
          if (!def?.instanceId) return project;
          const driver = driverByInstance.get(def.instanceId);
          return driver && driver !== def.provider
            ? { ...project, defaultModelSelection: { ...def, provider: driver } }
            : project;
        });
        const threads = shell.threads.map((thread) => {
          if (!thread.providerInstanceId) return thread;
          const driver = driverByInstance.get(thread.providerInstanceId);
          return driver && driver !== thread.provider ? { ...thread, provider: driver } : thread;
        });
        if (gen === this.generation) {
          for (const project of projects) {
            this.projectNames.set(project.id, project.title);
            if (project.defaultModelSelection) this.projectDefaults.set(project.id, project.defaultModelSelection);
            else this.projectDefaults.delete(project.id);
          }
        }
        const view: T3OverviewView = {
          engine: { state: 'connected' },
          scopes: session.scopes,
          canOperate,
          canManageProviders,
          t3BaseUrl: this.client.baseUrl,
          ...(serverConfig.serverVersion ? { serverVersion: serverConfig.serverVersion } : {}),
          ...(serverConfig.orchestrationProtocolVersion
            ? { orchestrationProtocolVersion: serverConfig.orchestrationProtocolVersion }
            : {}),
          projects,
          threads,
          providers,
        };
        if (gen === this.generation) {
          this.overviewCache = { at: this.now(), view };
        }
        return view;
      } catch (error) {
        const reason = reasonOf(error);
        if (reason === 'auth-refused') this.noteAuthRefused(gen);
        return emptyOverview(reason);
      } finally {
        if (this.inFlightOverview?.gen === gen) this.inFlightOverview = null;
      }
    })();

    this.inFlightOverview = { gen, promise: work };
    return work;
  }

  /** Clears backoff, in-flight overview generation, and Keychain caches, then reconnects immediately. */
  async reconnect(): Promise<T3OverviewView> {
    this.generation += 1;
    this.refusedUntil = 0;
    this.overviewCache = null;
    this.inFlightOverview = null;
    try {
      this.options.onAuthRefused?.();
    } catch {
      // Best effort cache drop.
    }
    return this.overview({ force: true });
  }

  /**
   * Resolves the current bearer token once and verifies `orchestration:operate` against T3 using
   * that exact same token, preventing stale scope checks across token rotation.
   */
  private async resolveOperateToken(gen: number): Promise<string> {
    if (this.refusedUntil > this.now()) {
      throw new T3EngineError('T3_AUTH_REFUSED', 'T3 Code refused the Board’s token.');
    }
    const token = await this.client.resolveToken();
    const session = await this.client.session(token);
    if (!session.authenticated) {
      this.noteAuthRefused(gen);
      throw new T3EngineError('T3_AUTH_REFUSED', 'T3 Code refused the Board’s token.');
    }
    if (!session.scopes.includes('orchestration:operate')) {
      throw new T3ReadOnlyScopeError();
    }
    return token;
  }

  private async runOperateRpc<T>(fn: (token: string) => Promise<T>): Promise<T> {
    const gen = this.generation;
    const token = await this.resolveOperateToken(gen);
    try {
      return await fn(token);
    } catch (error) {
      if (reasonOf(error) === 'auth-refused') this.noteAuthRefused(gen);
      throw error;
    }
  }

  private async resolveProvidersManageToken(gen: number): Promise<string> {
    if (this.refusedUntil > this.now()) {
      throw new T3EngineError('T3_AUTH_REFUSED', 'T3 Code refused the Board’s token.');
    }
    const token = await this.client.resolveToken();
    const session = await this.client.session(token);
    if (!session.authenticated) {
      this.noteAuthRefused(gen);
      throw new T3EngineError('T3_AUTH_REFUSED', 'T3 Code refused the Board’s token.');
    }
    if (!session.scopes.includes('providers:manage')) {
      throw new T3ProvidersManageScopeError();
    }
    return token;
  }

  private async runProvidersManageRpc<T>(fn: (token: string) => Promise<T>): Promise<T> {
    const gen = this.generation;
    const token = await this.resolveProvidersManageToken(gen);
    try {
      return await fn(token);
    } catch (error) {
      if (reasonOf(error) === 'auth-refused') this.noteAuthRefused(gen);
      throw error;
    }
  }

  /** Refreshes T3 Code's live provider catalog and invalidates the Board's overview cache. */
  async refreshProviders(): Promise<T3ProviderRefreshResult> {
    return this.runProvidersManageRpc(async (token) => {
      const providers = await this.client.refreshProviders(token);
      this.overviewCache = null;
      return { ok: true, providers };
    });
  }

  /** Starts T3 Code's official sign-in flow for one provider instance. */
  async providerInstallation(instanceId: string, operation: 'start' | 'subscribe') {
    return this.runProvidersManageRpc(async token => {
      const result = await this.client.rpcOnce('provider.install.' + operation, {instanceId}, token, operation === 'subscribe');
      const state = result as {phase?: unknown} | null;
      this.overviewCache = null;
      return {phase: typeof state?.phase === 'string' ? state.phase : 'unknown'};
    });
  }

  async providerAuthSnapshot(instanceId: string): Promise<T3ProviderAuthState> {
    return this.runProvidersManageRpc(async token => {
      const raw = await this.client.rpcOnce('provider.auth.subscribe', { instanceId }, token, true);
      return parseT3ProviderAuthState(raw, instanceId, this.client.baseUrl);
    });
  }

  async startProviderAuth(instanceId: string, input: T3ProviderAuthStartInput = {}): Promise<T3ProviderAuthState> {
    return this.runProvidersManageRpc(async (token) => this.client.startProviderAuth(instanceId, input, token));
  }

  /** Submits a user response to an active T3 provider auth interaction. */
  async respondProviderAuth(instanceId: string, input: T3ProviderAuthRespondInput): Promise<T3ProviderAuthState> {
    return this.runProvidersManageRpc(async (token) => {
      const state = await this.client.respondProviderAuth(instanceId, input, token);
      if (state.phase === 'succeeded') this.overviewCache = null;
      return state;
    });
  }

  /** Completes a callback-based provider sign-in flow in T3 Code and refreshes cached overview. */
  async completeProviderAuth(instanceId: string, input: T3ProviderAuthCompleteInput): Promise<T3ProviderAuthState> {
    return this.runProvidersManageRpc(async (token) => {
      const state = await this.client.completeProviderAuth(instanceId, input, token);
      this.overviewCache = null;
      return state;
    });
  }

  /** Cancels an active provider sign-in flow in T3 Code. */
  async cancelProviderAuth(instanceId: string, input: T3ProviderAuthCancelInput): Promise<T3ProviderAuthState> {
    return this.runProvidersManageRpc(async (token) => this.client.cancelProviderAuth(instanceId, input, token));
  }

  /** Signs out a provider instance in T3 Code and invalidates cached overview. */
  async logoutProviderAuth(instanceId: string): Promise<T3ProviderAuthState> {
    return this.runProvidersManageRpc(async (token) => {
      const state = await this.client.logoutProviderAuth(instanceId, token);
      this.overviewCache = null;
      return state;
    });
  }

  /** Launches a new thread on any configured provider/model in T3 Code. */
  async createThread(input: T3CreateThreadInput): Promise<T3CreateThreadResult> {
    return this.runOperateRpc(async (token) => {
      let selection = input.modelSelection;
      if (!selection || !selection.model.trim()) {
        const cacheFresh = Boolean(this.overviewCache && this.now() - this.overviewCache.at < T3_OVERVIEW_CACHE_MS);
        selection = cacheFresh ? (this.projectDefaults.get(input.projectId) ?? undefined) : undefined;
        if (!cacheFresh) {
          const shell = await this.client.shell(token).catch((error) => {
            if (reasonOf(error) === 'auth-refused') throw error;
            return null;
          });
          if (shell) {
            for (const project of shell.projects) {
              this.projectNames.set(project.id, project.title);
              if (project.defaultModelSelection) this.projectDefaults.set(project.id, project.defaultModelSelection);
              else this.projectDefaults.delete(project.id);
            }
            selection = this.projectDefaults.get(input.projectId) ?? undefined;
          }
        }
        if (!selection && cacheFresh) {
          const cached = this.overviewCache?.view.providers ?? [];
          selection = firstEnabledModel(cached);
        }
        if (!selection) {
          const catalog = await this.client.getConfig(token).catch((error) => {
            if (reasonOf(error) === 'auth-refused') throw error;
            return [] as T3ProviderCatalog[];
          });
          selection = firstEnabledModel(catalog);
        }
      }
      const wireModel = toWireModelSelection(selection);
      if (!wireModel) throw new T3ModelRequiredError();

      const commandId = `cmd:${randomUUID()}`;
      const title = input.title?.trim() || defaultThreadTitle(input.prompt);
      const payload: Record<string, unknown> = {
        commandId,
        projectId: input.projectId,
        title,
        modelSelection: wireModel,
        runtimeMode: input.runtimeMode ?? 'full-access',
        interactionMode: input.interactionMode ?? 'default',
        workspaceStrategy: { type: 'root' },
        initialMessage: { text: input.prompt, attachments: [] },
      };
      const { threadId } = await this.client.launchThread(payload, token);
      this.overviewCache = null;
      return { ok: true, threadId };
    });
  }

  /** Sends a user message to an existing T3 Code thread (immediately, queued, or steering an active run). */
  async sendMessage(threadId: string, input: T3SendMessageInput, requestId?: string): Promise<T3SendMessageResult> {
    return this.runOperateRpc(async (token) => {
      const mode = input.dispatchMode ?? 'start_immediately';
      let dispatchMode: Record<string, unknown>;
      if (mode === 'steer_active') {
        const watched = this.entries.get(threadId);
        const liveActiveRun = watched && !watched.closed ? watched.view.timeline?.activeRunId ?? null : undefined;
        const targetRunId = input.targetRunId?.trim() || liveActiveRun || undefined;
        if (!targetRunId) throw new T3RunEndedError();
        if (liveActiveRun !== undefined && liveActiveRun !== targetRunId) {
          throw new T3RunEndedError();
        }
        dispatchMode = { type: 'steer_active', targetRunId };
      } else {
        dispatchMode = { type: mode };
      }

      const commandId = `cmd:${requestId ?? randomUUID()}`;
      const messageId = `msg:${requestId ?? randomUUID()}`;
      const modelSelection = toWireModelSelection(input.modelSelection);
      try {
        await this.client.dispatchCommand(
          {
            type: 'message.dispatch',
            commandId,
            createdBy: 'user',
            creationSource: 'web',
            threadId,
            messageId,
            text: input.text,
            attachments: [],
            ...(modelSelection ? { modelSelection } : {}),
            ...(input.runtimeMode ? { runtimeMode: input.runtimeMode } : {}),
            ...(input.interactionMode ? { interactionMode: input.interactionMode } : {}),
            dispatchMode,
          },
          token,
        );
      } catch (error) {
        if (mode === 'steer_active' && isSteerRunConflictError(error)) {
          throw new T3RunEndedError();
        }
        throw error;
      }
      this.overviewCache = null;
      return { ok: true, threadId, messageId };
    });
  }

  /** Stops the currently active run on a T3 Code thread. */
  async stopThread(threadId: string): Promise<T3StopThreadResult> {
    return this.runOperateRpc(async (token) => {
      await this.client.dispatchCommand(
        {
          type: 'thread.stop',
          commandId: `cmd:${randomUUID()}`,
          threadId,
        },
        token,
      );
      this.overviewCache = null;
      return { ok: true, threadId };
    });
  }

  /** Approves or declines a waiting runtime permission request in T3 Code. */
  async respondApproval(threadId: string, requestId: string, input: T3RespondApprovalInput): Promise<T3RespondApprovalResult> {
    return this.runOperateRpc(async (token) => {
      await this.client.dispatchCommand(
        {
          type: 'runtime-request.respond',
          commandId: `cmd:${randomUUID()}`,
          threadId,
          requestId,
          decision: input.decision,
          ...(input.feedback?.trim() ? { feedback: input.feedback.trim() } : {}),
        },
        token,
      );
      this.overviewCache = null;
      return { ok: true, threadId, requestId, decision: input.decision };
    });
  }

  /** The current view of a thread, after T3's first snapshot or the reason it is not there. */
  async snapshot(threadId: string): Promise<T3ThreadView> {
    const entry = this.entry(threadId);
    await entry.ready;
    const view = { ...entry.view, timeline: this.enrichTimeline(entry.view.timeline) };
    this.releaseIfIdle(entry);
    return view;
  }

  /**
   * Calls `listener` with the current view, then on each change. `onEnd` runs once when the entry
   * ends (engine down, hub closed); no view follows it. Returns the unsubscribe function.
   */
  subscribe(threadId: string, listener: Listener, onEnd: () => void = () => undefined): () => void {
    const entry = this.entry(threadId);
    entry.listeners.set(listener, onEnd);
    if (entry.idle) {
      clearTimeout(entry.idle);
      entry.idle = null;
    }
    void entry.ready.then(() => {
      if (entry.listeners.has(listener)) {
        listener({ ...entry.view, timeline: this.enrichTimeline(entry.view.timeline) });
      }
    });
    return () => {
      entry.listeners.delete(listener);
      this.releaseIfIdle(entry);
    };
  }

  /** Closes every watch (server shutdown, tests). */
  close(): void {
    for (const entry of [...this.entries.values()]) this.drop(entry);
  }

  private entry(threadId: string): Entry {
    const known = this.entries.get(threadId);
    if (known && !known.closed) return known;
    const entry: Entry = {
      threadId,
      view: { threadId, engine: engineDown('failed'), timeline: null },
      listeners: new Map(),
      reconnecting: false,
      ready: Promise.resolve(),
      watch: null,
      idle: null,
      closed: false,
    };
    this.entries.set(threadId, entry);
    entry.ready = this.open(entry);
    return entry;
  }

  private publish(entry: Entry, view: T3ThreadView): void {
    const enriched = { ...view, timeline: this.enrichTimeline(view.timeline) };
    entry.view = enriched;
    for (const listener of [...entry.listeners.keys()]) {
      try {
        listener(enriched);
      } catch {
        // One broken reader never stops the others.
      }
    }
  }

  private down(entry: Entry, reason: T3EngineDownReason, expectedGen?: number): void {
    if (reason === 'auth-refused') this.noteAuthRefused(expectedGen);
    // The last timeline stays readable; the state says it is no longer live.
    this.publish(entry, { threadId: entry.threadId, engine: engineDown(reason), timeline: entry.view.timeline });
    this.drop(entry);
  }

  private async open(entry: Entry): Promise<void> {
    const gen = this.generation;
    if (this.refusedUntil > this.now()) {
      // Inside the backoff: no Keychain read, no T3 call; the backoff is not extended. The await lets the
      // first reader subscribe first, so it gets the down view and its end, as on any other failure.
      await Promise.resolve();
      this.publish(entry, { threadId: entry.threadId, engine: engineDown('auth-refused'), timeline: entry.view.timeline });
      this.drop(entry);
      return;
    }
    let firstSnapshot: () => void = () => undefined;
    const snapshotSeen = new Promise<void>((resolve) => {
      firstSnapshot = resolve;
    });
    const live = (timeline: T3Timeline) => {
      if (entry.closed) return;
      if (timeline.sequence !== null) firstSnapshot();
      this.publish(entry, { threadId: entry.threadId, engine: { state: 'connected' }, timeline });
    };
    let watch: T3ThreadWatch;
    try {
      watch = await watchT3Thread(this.client, entry.threadId, live, {
        ...this.options.watch,
        onStatus: (status) => {
          if (entry.closed) return;
          if (status.state === 'reconnecting') {
            entry.reconnecting = true;
            this.publish(entry, { ...entry.view, engine: engineDown('unreachable') });
          } else if (status.state === 'live' && entry.reconnecting) {
            // Back after a drop: the timeline is live again, before the replayed items arrive.
            entry.reconnecting = false;
            this.publish(entry, { ...entry.view, engine: { state: 'connected' } });
          }
        },
      });
    } catch (error) {
      this.down(entry, reasonOf(error), gen);
      return;
    }
    if (entry.closed) {
      watch.close();
      return;
    }
    entry.watch = watch;
    watch.done.then(
      () => {
        if (!entry.closed) this.down(entry, 'failed');
      },
      (error: unknown) => {
        if (!entry.closed) this.down(entry, reasonOf(error), gen);
      },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.snapshotTimeoutMs);
    });
    const first = await Promise.race([snapshotSeen.then(() => 'ok' as const), timedOut, watch.done.then(() => 'ended' as const, () => 'ended' as const)]);
    clearTimeout(timer);
    if (first === 'timeout' && !entry.closed) this.down(entry, 'timeout');
  }

  private releaseIfIdle(entry: Entry): void {
    if (entry.closed || entry.listeners.size > 0 || entry.idle) return;
    entry.idle = setTimeout(() => this.drop(entry), this.idleCloseMs);
    entry.idle.unref?.();
  }

  private drop(entry: Entry): void {
    if (entry.idle) clearTimeout(entry.idle);
    entry.idle = null;
    entry.closed = true;
    entry.watch?.close();
    entry.watch = null;
    if (this.entries.get(entry.threadId) === entry) this.entries.delete(entry.threadId);
    const ends = [...entry.listeners.values()];
    entry.listeners.clear();
    for (const end of ends) {
      try {
        end();
      } catch {
        // One broken reader never stops the others.
      }
    }
  }
}

const ModelOptionEntrySchema = z.object({
  id: z.string().trim().min(1).max(80),
  value: z.union([z.string(), z.boolean(), z.number()]),
});

const ModelSelectionSchema = z.object({
  provider: z.string().trim().min(1).max(80),
  instanceId: z.string().trim().min(1).max(120).nullable().optional(),
  model: z.string().trim().min(1).max(160),
  options: z
    .union([z.record(z.string(), z.unknown()), z.array(ModelOptionEntrySchema)])
    .optional()
    .transform((raw) => {
      if (raw === undefined) return undefined;
      const parsed = parseT3ModelOptions(raw);
      return Object.keys(parsed).length > 0 ? parsed : undefined;
    }),
});

const CreateThreadSchema = z.object({
  projectId: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(40_000),
  title: z.string().trim().max(200).optional(),
  modelSelection: ModelSelectionSchema.optional(),
  runtimeMode: z.enum(['full-access', 'approval-required', 'auto', 'auto-accept-edits']).optional(),
  interactionMode: z.enum(['default', 'plan']).optional(),
  parentThreadId: z.string().trim().min(1).max(256).optional(),
  projectMode: z.boolean().optional(),
});

const SendMessageSchema = z.object({
  text: z.string().trim().min(1).max(40_000),
  modelSelection: ModelSelectionSchema.optional(),
  dispatchMode: z.enum(['start_immediately', 'queue_after_active', 'steer_active']).optional(),
  targetRunId: z.string().trim().min(1).max(256).optional(),
  runtimeMode: z.enum(['full-access', 'approval-required', 'auto', 'auto-accept-edits']).optional(),
  interactionMode: z.enum(['default', 'plan']).optional(),
});

const RespondApprovalSchema = z.object({
  decision: z.enum(['accept', 'decline']),
  feedback: z.string().trim().max(4_000).optional(),
});

const T3_INSTANCE_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;

const ProviderAuthStartSchema = z.object({
  methodId: z.string().trim().min(1).max(128).optional(),
  returnUrl: z.string().trim().url().max(2048).optional(),
  callbackMode: z.enum(['server', 'client']).optional(),
});

const ProviderAuthRespondSchema = z.object({
  flowId: z.string().trim().min(1).max(128),
  interactionId: z.string().trim().min(1).max(128),
  response: z.discriminatedUnion('type', [
    z.object({ type: z.literal('browser'), action: z.enum(['accept', 'decline']) }),
    z.object({ type: z.literal('terminal'), data: z.string().max(4_000) }),
    z.object({ type: z.literal('credentials'), values: z.record(z.string().min(1).max(128), z.string().max(16_384)) }),
  ]),
});

const ProviderAuthCompleteSchema = z.object({
  flowId: z.string().trim().min(1).max(128),
  callbackUrl: z.string().trim().min(1).max(16_384),
});

const ProviderAuthCancelSchema = z.object({
  flowId: z.string().trim().min(1).max(128),
});

const invalidInstanceId = (c: Context) =>
  c.json({ error: 'Invalid T3 provider instance id.', code: 'T3_PROVIDER_ID_INVALID' }, 400);

const invalidId = (c: Context) =>
  c.json({ error: 'A T3 thread id has letters, digits and « :._- » only.', code: 'T3_THREAD_ID_INVALID' }, 400);

const invalidRequestId = (c: Context) =>
  c.json({ error: 'Invalid T3 approval request id.', code: 'T3_REQUEST_ID_INVALID' }, 400);

const isObserverRequest = (c: Context) =>
  c.req.query('observer') === '1' || /\bmb_observer=1\b/u.test(c.req.header('cookie') ?? '');

/** Default owner-only check when mounted standalone (in `server/app.ts`, the Board's `ownerOnly` is passed in). */
function defaultOwnerOnly(c: Context): Response | null {
  if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
  const site = c.req.header('sec-fetch-site');
  if ((site !== undefined && site !== 'same-origin') || c.req.header('x-master-board-action') !== 'local') {
    return c.json({ error: 'Action autorisée seulement depuis le board local.', code: 'INVALID_ORIGIN' }, 403);
  }
  return null;
}

function writeFailure(c: Context, error: unknown) {
  if (error instanceof z.ZodError) {
    return c.json({ error: 'Invalid T3 Code request body.', code: 'T3_INVALID_INPUT' }, 400);
  }
  if (error instanceof T3ModelRequiredError) {
    return c.json({ error: error.message, code: error.code }, 400);
  }
  if (error instanceof T3RunEndedError) {
    return c.json({ error: error.message, code: error.code }, 409);
  }
  if (error instanceof T3ReadOnlyScopeError || error instanceof T3ProvidersManageScopeError) {
    return c.json({ error: error.message, code: error.code }, 403);
  }
  if (error instanceof T3EngineError) {
    const reason = reasonOf(error);
    const status = reason === 'auth-refused' ? 403 : 503;
    return c.json({ error: DOWN_WORDS[reason], code: error.code, reason }, status);
  }
  return c.json({ error: 'The T3 Code action failed.', code: 'T3_ACTION_FAILED' }, 502);
}

export interface T3LocalSyncInfo {
  baselineVersion: string | null;
  baselineRecordedAt: string | null;
  installedVersion: string | null;
}

const DEFAULT_BASELINE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 't3-sync-baseline.json');
const DEFAULT_T3_PLIST_PATH = '/Applications/T3 Code (Beta).app/Contents/Info.plist';
const T3_LOCAL_SYNC_CACHE_MS = 60_000;

/** Reads docs/t3-sync-baseline.json and the local T3 Code app Info.plist read-only, returning versions only (never paths). */
export async function readLocalT3SyncInfo(
  options: { baselinePath?: string; plistPath?: string } = {},
): Promise<T3LocalSyncInfo> {
  const baselinePath = options.baselinePath ?? DEFAULT_BASELINE_PATH;
  const plistPath = options.plistPath ?? DEFAULT_T3_PLIST_PATH;

  let baselineVersion: string | null = null;
  let baselineRecordedAt: string | null = null;
  try {
    const raw = await readFile(baselinePath, 'utf8');
    const parsed = JSON.parse(raw) as { appVersion?: unknown; cliVersion?: unknown; recordedAt?: unknown };
    const ver = typeof parsed.appVersion === 'string' && parsed.appVersion.trim()
      ? parsed.appVersion.trim()
      : typeof parsed.cliVersion === 'string' && parsed.cliVersion.trim()
        ? parsed.cliVersion.trim()
        : null;
    baselineVersion = ver;
    baselineRecordedAt = typeof parsed.recordedAt === 'string' && parsed.recordedAt.trim() ? parsed.recordedAt.trim() : null;
  } catch {
    // Missing or unreadable baseline stays null.
  }

  let installedVersion: string | null = null;
  try {
    const plistXml = await readFile(plistPath, 'utf8');
    const match = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/u.exec(plistXml);
    if (match?.[1]?.trim()) installedVersion = match[1].trim();
  } catch {
    // T3 Code app not installed at default path (e.g. CI/Linux).
  }

  return { baselineVersion, baselineRecordedAt, installedVersion };
}

/** Combines local baseline/app versions with live T3 overview metadata into an observer-safe sync status view. */
export function buildT3SyncStatus(local: T3LocalSyncInfo, overview: T3OverviewView | null): T3SyncStatusView {
  const connected = overview?.engine.state === 'connected';
  const serverVersion = connected && typeof overview?.serverVersion === 'string' && overview.serverVersion.trim()
    ? overview.serverVersion.trim()
    : null;
  const orchestrationProtocolVersion =
    connected && typeof overview?.orchestrationProtocolVersion === 'number'
      ? overview.orchestrationProtocolVersion
      : null;
  const installedVersion = local.installedVersion?.trim() || null;
  const baselineVersion = local.baselineVersion?.trim() || null;
  const currentVersion = serverVersion ?? installedVersion;

  const reasons: string[] = [];
  let status: T3SyncStatusView['status'] = 'unknown';

  if (!baselineVersion) {
    reasons.push('no_baseline');
  }
  if (!currentVersion) {
    reasons.push('no_current_version');
  }
  if (baselineVersion && currentVersion) {
    if (baselineVersion !== currentVersion) {
      status = 'update-available';
      reasons.push(`version:${baselineVersion}->${currentVersion}`);
    } else if (serverVersion && installedVersion && serverVersion !== installedVersion) {
      status = 'update-available';
      reasons.push(`server_vs_app:${serverVersion}->${installedVersion}`);
    } else {
      status = 'synced';
    }
  }

  return {
    baselineVersion,
    baselineRecordedAt: local.baselineRecordedAt,
    serverVersion,
    installedVersion,
    currentVersion,
    orchestrationProtocolVersion,
    connected,
    status,
    reasons,
  };
}

export interface T3ApiOptions {
  /** Board's owner-only guard (observer + local origin + Sec-Fetch-Site + X-Master-Board-Action). */
  ownerOnly?: (c: Context) => Response | null;
  /** Optional hook invoked after a thread is successfully created (e.g. to persist projectMode/parentThreadId prefs). */
  onThreadCreated?: (threadId: string, input: T3CreateThreadInput) => void;
  /** Optional local sync-info reader override (for deterministic unit tests). */
  readLocalSyncInfo?: () => Promise<T3LocalSyncInfo> | T3LocalSyncInfo;
}

/** Registers the T3 Code routes. `hub` is made on first use, so a Board that never opens T3 never builds one. */
export function t3Api(app: Hono, hub: () => T3ThreadHub, options: T3ApiOptions = {}): void {
  const guardOwner = options.ownerOnly ?? defaultOwnerOnly;
  let localSyncCache: { at: number; info: T3LocalSyncInfo } | null = null;
  const loadLocalSyncInfo = async (force: boolean): Promise<T3LocalSyncInfo> => {
    if (options.readLocalSyncInfo) return options.readLocalSyncInfo();
    const now = Date.now();
    if (!force && localSyncCache && now - localSyncCache.at < T3_LOCAL_SYNC_CACHE_MS) {
      return localSyncCache.info;
    }
    const info = await readLocalT3SyncInfo();
    localSyncCache = { at: now, info };
    return info;
  };

  app.get('/api/t3/overview', async (c) => {
    c.header('cache-control', 'no-store');
    const force = c.req.query('refresh') === '1';
    const view = await hub().overview({ force });
    // Observers never receive T3 project/thread/provider metadata, scopes, or operate capability.
    if (isObserverRequest(c)) {
      return c.json({ engine: view.engine, scopes: [], canOperate: false, projects: [], threads: [], providers: [] });
    }
    return c.json(view);
  });

  app.get('/api/t3/sync-status', async (c) => {
    c.header('cache-control', 'no-store');
    const force = c.req.query('refresh') === '1';
    const [local, overview] = await Promise.all([
      loadLocalSyncInfo(force),
      hub().overview({ force }).catch(() => null),
    ]);
    return c.json(buildT3SyncStatus(local, overview));
  });

  app.post('/api/t3/reconnect', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    c.header('cache-control', 'no-store');
    return c.json(await hub().reconnect());
  });

  app.post('/api/t3/providers/refresh', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    c.header('cache-control', 'no-store');
    try {
      return c.json(await hub().refreshProviders());
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.post('/api/t3/providers/:instanceId/install/:action', async c => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const instanceId = c.req.param('instanceId'), action = c.req.param('action');
    if (!T3_INSTANCE_ID.test(instanceId) || !['start','state'].includes(action)) return invalidInstanceId(c);
    c.header('cache-control', 'no-store');
    try { return c.json(await hub().providerInstallation(instanceId, action === 'start' ? 'start' : 'subscribe')); }
    catch (error) { return writeFailure(c, error); }
  });

  app.post('/api/t3/providers/:instanceId/auth/state', async c => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const instanceId = c.req.param('instanceId');
    if (!T3_INSTANCE_ID.test(instanceId)) return invalidInstanceId(c);
    c.header('cache-control', 'no-store');
    try { return c.json(await hub().providerAuthSnapshot(instanceId)); }
    catch (error) { return writeFailure(c, error); }
  });

  app.post('/api/t3/providers/:instanceId/auth/start', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const instanceId = c.req.param('instanceId');
    if (!T3_INSTANCE_ID.test(instanceId)) return invalidInstanceId(c);
    c.header('cache-control', 'no-store');
    try {
      const raw = await c.req.json().catch(() => ({}));
      const body = ProviderAuthStartSchema.parse(raw ?? {});
      return c.json(await hub().startProviderAuth(instanceId, body));
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.post('/api/t3/providers/:instanceId/auth/respond', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const instanceId = c.req.param('instanceId');
    if (!T3_INSTANCE_ID.test(instanceId)) return invalidInstanceId(c);
    c.header('cache-control', 'no-store');
    try {
      const body = ProviderAuthRespondSchema.parse(await c.req.json());
      return c.json(await hub().respondProviderAuth(instanceId, body));
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.post('/api/t3/providers/:instanceId/auth/complete', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const instanceId = c.req.param('instanceId');
    if (!T3_INSTANCE_ID.test(instanceId)) return invalidInstanceId(c);
    c.header('cache-control', 'no-store');
    try {
      const body = ProviderAuthCompleteSchema.parse(await c.req.json());
      return c.json(await hub().completeProviderAuth(instanceId, body));
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.post('/api/t3/providers/:instanceId/auth/cancel', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const instanceId = c.req.param('instanceId');
    if (!T3_INSTANCE_ID.test(instanceId)) return invalidInstanceId(c);
    c.header('cache-control', 'no-store');
    try {
      const body = ProviderAuthCancelSchema.parse(await c.req.json());
      return c.json(await hub().cancelProviderAuth(instanceId, body));
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.post('/api/t3/providers/:instanceId/auth/logout', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const instanceId = c.req.param('instanceId');
    if (!T3_INSTANCE_ID.test(instanceId)) return invalidInstanceId(c);
    c.header('cache-control', 'no-store');
    try {
      return c.json(await hub().logoutProviderAuth(instanceId));
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.post('/api/t3/threads', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    try {
      const body = CreateThreadSchema.parse(await c.req.json());
      const created = await hub().createThread(body);
      if (body.projectMode || body.parentThreadId) {
        try {
          options.onThreadCreated?.(created.threadId, body);
        } catch {
          // Persisting local prefs must never fail a thread already launched in T3 Code.
        }
      }
      return c.json(created, 201);
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.get('/api/t3/threads/:id', async (c) => {
    const threadId = c.req.param('id');
    if (!T3_THREAD_ID.test(threadId)) return invalidId(c);
    c.header('cache-control', 'no-store');
    const snapshot = await hub().snapshot(threadId);
    return c.json(redactThreadView(snapshot, isObserverRequest(c)));
  });

  app.post('/api/t3/threads/:id/send', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const threadId = c.req.param('id');
    if (!T3_THREAD_ID.test(threadId)) return invalidId(c);
    try {
      const body = SendMessageSchema.parse(await c.req.json());
      return c.json(await hub().sendMessage(threadId, body));
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.post('/api/t3/threads/:id/stop', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const threadId = c.req.param('id');
    if (!T3_THREAD_ID.test(threadId)) return invalidId(c);
    try {
      return c.json(await hub().stopThread(threadId));
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.post('/api/t3/threads/:id/approvals/:requestId', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    const threadId = c.req.param('id');
    const requestId = c.req.param('requestId');
    if (!T3_THREAD_ID.test(threadId)) return invalidId(c);
    if (!T3_REQUEST_ID.test(requestId)) return invalidRequestId(c);
    try {
      const body = RespondApprovalSchema.parse(await c.req.json());
      return c.json(await hub().respondApproval(threadId, requestId, body));
    } catch (error) {
      return writeFailure(c, error);
    }
  });

  app.get('/api/t3/threads/:id/events', (c) => {
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ code: 'INVALID_ORIGIN' }, 403);
    const threadId = c.req.param('id');
    if (!T3_THREAD_ID.test(threadId)) return invalidId(c);
    let stop = () => undefined as void;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (text: string) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            stop();
          }
        };
        // T3 sends the message text every 50 ms: the last view of each 50 ms window is sent.
        let latest: T3ThreadView | null = null;
        let flush: ReturnType<typeof setTimeout> | null = null;
        const sendLatest = () => {
          if (flush) clearTimeout(flush);
          flush = null;
          if (latest) send(`event: thread\ndata: ${JSON.stringify(latest)}\n\n`);
          latest = null;
        };
        let ended = false;
        const isObs = isObserverRequest(c);
        const off = hub().subscribe(
          threadId,
          (view) => {
            latest = redactThreadView(view, isObs);
            flush ??= setTimeout(sendLatest, 50);
          },
          () => {
            // The engine went down: send its last view now, then close; EventSource reconnects after `retry`.
            ended = true;
            sendLatest();
            stop();
            try {
              controller.close();
            } catch {
              // Already closed by the reader.
            }
          },
        );
        const keep = setInterval(() => send(':\n\n'), 25_000);
        stop = () => {
          clearInterval(keep);
          if (flush) clearTimeout(flush);
          flush = null;
          off();
        };
        if (ended) stop();
        // A closed stream comes back after 15 s, not the browser's default 3 s.
        send(`retry: ${T3_STREAM_RETRY_MS}\n\n`);
      },
      cancel() {
        stop();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
  });
}
