import {
  MASTER_BOARD_TOP_LAYERS,
  type AgentEngineBackend,
  type AgentEngineStatusView,
} from '../shared/agent-engine';
import type {
  T3CreateThreadInput,
  T3CreateThreadResult,
  T3OverviewView,
  T3RespondApprovalInput,
  T3RespondApprovalResult,
  T3SendMessageInput,
  T3SendMessageResult,
  T3StopThreadResult,
  T3ThreadView,
} from '../shared/t3-chat';
import { T3_DEFAULT_BASE_URL } from './t3-client';
import { T3ThreadHub, type T3ThreadHubOptions } from './t3-threads';

/**
 * Single server boundary between La Régie's product features (Inbox, Artifacts, Comments,
 * Rooms, Hey Clicky, unified bottom-right chat) and the underlying multi-provider agent engine (#729).
 *
 * Today this is backed by T3 Code running headless (`T3HeadlessAgentEngine`). If we ever need
 * custom runtime behavior, swapping to a vendored MIT `t3code` server requires implementing
 * this one interface without touching any UI or Board feature.
 */
export interface AgentEngine {
  readonly backend: AgentEngineBackend;
  readonly baseUrl: string;
  overview(options?: { force?: boolean }): Promise<T3OverviewView>;
  status(options?: { force?: boolean; observer?: boolean }): Promise<AgentEngineStatusView>;
  reconnect(): Promise<T3OverviewView>;
  createThread(input: T3CreateThreadInput): Promise<T3CreateThreadResult>;
  sendMessage(threadId: string, input: T3SendMessageInput, requestId?: string): Promise<T3SendMessageResult>;
  stopThread(threadId: string): Promise<T3StopThreadResult>;
  respondApproval(
    threadId: string,
    requestId: string,
    input: T3RespondApprovalInput,
  ): Promise<T3RespondApprovalResult>;
  snapshot(threadId: string): Promise<T3ThreadView>;
  subscribe(threadId: string, listener: (view: T3ThreadView) => void, onEnd?: () => void): () => void;
  close(): void;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Resolves the headless T3 Code server URL from env (`MB_T3_ENGINE_URL` or `T3_ENGINE_URL`),
 * strictly restricted to local loopback origins to prevent SSRF.
 */
export function resolveHeadlessT3Url(raw = process.env.MB_T3_ENGINE_URL ?? process.env.T3_ENGINE_URL ?? process.env.T3_BASE_URL): string {
  const candidate = raw?.trim();
  if (!candidate) return T3_DEFAULT_BASE_URL;
  try {
    const parsed = new URL(candidate);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return T3_DEFAULT_BASE_URL;
    }
    return parsed.origin;
  } catch {
    return T3_DEFAULT_BASE_URL;
  }
}

export class T3HeadlessAgentEngine implements AgentEngine {
  readonly backend: AgentEngineBackend = 't3-headless';
  readonly baseUrl: string;

  constructor(
    readonly hub: T3ThreadHub,
    baseUrl = resolveHeadlessT3Url(),
  ) {
    this.baseUrl = baseUrl;
  }

  overview(options?: { force?: boolean }): Promise<T3OverviewView> {
    return this.hub.overview(options);
  }

  async status(options: { force?: boolean; observer?: boolean } = {}): Promise<AgentEngineStatusView> {
    const view = await this.hub.overview({ force: options.force });
    const connected = view.engine.state === 'connected';
    return {
      backend: this.backend,
      connected,
      canOperate: connected && view.canOperate,
      reason: view.engine.state === 'not-connected' ? view.engine.reason : null,
      message: view.engine.state === 'not-connected' ? view.engine.message : null,
      baseUrl: options.observer ? null : this.baseUrl,
      serverVersion: view.serverVersion ?? null,
      protocolVersion: view.orchestrationProtocolVersion ?? null,
      providerCount: view.providers.filter(p => p.enabled).length,
      projectCount: view.projects.filter(p => !p.archived).length,
      threadCount: view.threads.filter(t => !t.archived).length,
      layersOnTop: MASTER_BOARD_TOP_LAYERS,
    };
  }

  reconnect(): Promise<T3OverviewView> {
    return this.hub.reconnect();
  }

  createThread(input: T3CreateThreadInput): Promise<T3CreateThreadResult> {
    return this.hub.createThread(input);
  }

  sendMessage(threadId: string, input: T3SendMessageInput, requestId?: string): Promise<T3SendMessageResult> {
    return this.hub.sendMessage(threadId, input, requestId);
  }

  stopThread(threadId: string): Promise<T3StopThreadResult> {
    return this.hub.stopThread(threadId);
  }

  respondApproval(
    threadId: string,
    requestId: string,
    input: T3RespondApprovalInput,
  ): Promise<T3RespondApprovalResult> {
    return this.hub.respondApproval(threadId, requestId, input);
  }

  snapshot(threadId: string): Promise<T3ThreadView> {
    return this.hub.snapshot(threadId);
  }

  subscribe(threadId: string, listener: (view: T3ThreadView) => void, onEnd?: () => void): () => void {
    return this.hub.subscribe(threadId, listener, onEnd);
  }

  close(): void {
    this.hub.close();
  }
}

export function createT3HeadlessEngine(options: T3ThreadHubOptions): T3HeadlessAgentEngine {
  const baseUrl = resolveHeadlessT3Url(options.baseUrl);
  const hub = new T3ThreadHub({ ...options, baseUrl });
  return new T3HeadlessAgentEngine(hub, baseUrl);
}

export function wrapHubAsAgentEngine(hub: T3ThreadHub, baseUrl = resolveHeadlessT3Url()): T3HeadlessAgentEngine {
  return new T3HeadlessAgentEngine(hub, baseUrl);
}
