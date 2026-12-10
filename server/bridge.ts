import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentSession, ConnectorStatus, SessionDetail, ActionResult } from '../shared/contracts';
import type { Runtime } from './config';
import { isLoopbackUrl } from './config';
import { runJson, safeError } from './commands';
import { resolveObservedState } from './observability';
import { withinRoot } from './native-sessions';

export async function localBridgeSelection(home: string, serverUrl: string): Promise<string[]> {
  if (!isLoopbackUrl(serverUrl)) throw new Error('Le pont doit utiliser un relais HTTP local.');
  const normalize = (url: string) => new URL(url).href.replace(/\/$/, '');
  try {
    // Profile metadata only. Authentication keys remain owned by the CLI.
    const settings = JSON.parse(await readFile(join(home, '.happier/settings.json'), 'utf8'));
    const matches = Object.entries(settings.servers ?? {}).filter(([id, profile]: [string, any]) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(id) && typeof profile?.serverUrl === 'string' && isLoopbackUrl(profile.serverUrl) && normalize(profile.serverUrl) === normalize(serverUrl));
    const active = matches.find(([id]) => id === settings.activeServerId);
    const selected = active ?? (matches.length === 1 ? matches[0] : null);
    if (selected) return ['--server', selected[0]];
  } catch { /* No registered profile: an explicit local URL is still required. */ }
  return ['--server-url', serverUrl];
}

export class HappierBridge {
  private cache: AgentSession[] = [];
  private checkedAt = 0;
  private inflight: Promise<AgentSession[]> | null = null;
  status: ConnectorStatus = { id: 'happier', name: 'Happier local', state: 'unavailable', detail: 'Pont non configuré.', checkedAt: new Date().toISOString() };
  constructor(private runtime: Runtime, private run: typeof runJson = runJson) {}
  async call(args: string[], timeout = 20_000): Promise<any> {
    const bridge = this.runtime.config.bridge;
    if (!bridge || !isLoopbackUrl(bridge.serverUrl)) throw new Error('Le pont local n’est pas configuré.');
    const env: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SESSION_STATUS_LIVE_WAIT_MS: '1000' };
    // URL overrides create an unauthenticated ephemeral profile in recent CLIs.
    // Select the matching saved local profile without changing global settings.
    for (const key of ['HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL']) delete env[key];
    return this.run(bridge.command, [...await localBridgeSelection(this.runtime.home, bridge.serverUrl), ...args], { timeout, env });
  }
  async list(refresh = false): Promise<AgentSession[]> {
    if (!refresh && Date.now() - this.checkedAt < 15_000) return this.cache;
    if (this.inflight) return this.inflight;
    this.inflight = this.fetch().finally(() => { this.inflight = null; });
    return this.inflight;
  }
  /** Last completed bridge metadata for rendering; control paths still perform their own checks. */
  forView(refresh=false):AgentSession[]{void this.list(refresh).catch(()=>undefined);return this.cache;}
  private async fetch(): Promise<AgentSession[]> {
    const now = new Date().toISOString();
    try {
      const response = await this.call(['session', 'list', '--limit', '100', '--json']);
      if (!Array.isArray(response.data?.sessions)) throw new Error('Schéma de sessions du pont inconnu.');
      this.cache = await Promise.all(response.data.sessions.filter((row: any) => typeof row.id === 'string' && /^[a-zA-Z0-9_-]{6,200}$/.test(row.id) && typeof row.path === 'string' && withinRoot(row.path, this.runtime.config.sessionRoots)).map(async (row: any): Promise<AgentSession> => {
        const directory = typeof row.path === 'string' ? row.path : null;
        const exists = directory ? await access(directory).then(() => true, () => false) : false;
        const active = row.active === true;
        const writes = this.runtime.config.bridge?.writesEnabled === true && exists;
        return {
          id: `happier:${row.id}`, bridgeId: String(row.id), nativeId: null,
          provider: row.agentId === 'codex' ? 'codex' : row.agentId === 'claude' ? 'claude' : 'other',
          title: String(row.title ?? 'Session sans titre'),
          state: resolveObservedState({ sessionId: String(row.id), connectionAvailable: true, reportedState: null, stateObservedAt: typeof row.activeAt === 'number' ? new Date(row.activeAt).toISOString() : null, provenance: 'stored-snapshot' }),
          observation: 'history', observedAt: now,
          lastActivityAt: typeof row.activeAt === 'number' ? new Date(row.activeAt).toISOString() : null,
          directory, branch: null, source: 'happier', controllable: writes && active,
          controlReason: !exists ? 'Le dossier de cette session n’existe plus sur ce Mac.' : !writes ? 'Lecture connectée. Le pilotage doit encore être qualifié pour cette version du pont.' : !active ? 'Le pont signale cette session inactive.' : null,
          capabilities: { send: writes && active, attach: false, resume: false, switchProvider: false }, threadIds: [],
          nativeSignal: active ? { value: 'bridge-active', source: 'Happier : processus connecté, activité du modèle non déterminée', observedAt: typeof row.activeAt === 'number' ? new Date(row.activeAt).toISOString() : now } : null,
        };
      }));
      this.status = { id: 'happier', name: 'Happier local', state: 'connected', detail: `${this.cache.length} sessions dans les dossiers du projet. La connexion du processus ne prouve pas un tour en cours.`, checkedAt: now };
    } catch (error) {
      this.cache = this.cache.map(session => ({ ...session, state: 'unknown', nativeSignal: null, observation: 'unknown', controllable: false, capabilities: { send: false, attach: false, resume: false, switchProvider: false }, controlReason: 'Connexion au pont indisponible.' }));
      this.status = { id: 'happier', name: 'Happier local', state: 'error', detail: safeError(error), checkedAt: now };
    }
    this.checkedAt = Date.now();
    return this.cache;
  }
  async detail(id: string): Promise<SessionDetail | null> {
    const sessions = await this.list();
    const session = sessions.find(s => s.id === id);
    if (!session?.bridgeId) return null;
    const response = await this.call(['session', 'history', session.bridgeId, '--limit', '100', '--format', 'compact', '--json']);
    const rows = response.data?.messages;
    if (!Array.isArray(rows)) throw new Error('Historique du pont invalide.');
    return {
      session,
      messages: rows.filter(row => ['user', 'assistant', 'agent'].includes(row.role) && typeof row.text === 'string').map(row => ({ id: String(row.id), role: row.role === 'user' ? 'user' as const : 'assistant' as const, text: row.text, createdAt: typeof row.createdAt === 'number' ? new Date(row.createdAt).toISOString() : null })),
      truncated: rows.length >= 100,
    };
  }
  async send(id: string, text: string, requestId: string): Promise<ActionResult> {
    const session = (await this.list(true)).find(s => s.id === id);
    if (!session?.bridgeId || !session.capabilities.send) throw new Error(session?.controlReason ?? 'Session non pilotable.');
    const result = await this.call(['session', 'send', session.bridgeId, text, '--local-id', requestId, '--json']);
    // CLI success means submission to the bridge, never a completed model turn.
    if (result.data?.approvalRequest || result.data?.status === 'approval_required') return { ok: false, message: 'Le pont demande une approbation. L’envoi n’est pas confirmé.', receiptId: requestId };
    if (result.data?.suppressed || result.data?.localId !== requestId) return { ok: false, message: 'Livraison non confirmée par le pont.', receiptId: requestId };
    return { ok: true, message: 'Message accepté par le pont. La réponse de l’agent reste à recevoir.', receiptId: requestId };
  }

  async identity(id: string): Promise<string | null> {
    if (!id.startsWith('happier:')) return null;
    const response = await this.call(['session', 'history', id.slice(8), '--limit', '100', '--format', 'raw', '--include-meta', '--json']);
    const candidates = new Set<string>();
    for (const row of response.data?.messages ?? []) {
      const content = row.raw?.content;
      if (content?.type === 'output' && typeof content.data?.sessionId === 'string') candidates.add(content.data.sessionId);
      if (content?.type === 'codex' && typeof content.data?.key === 'string' && content.data.key.startsWith('codex-app-server:')) candidates.add(content.data.key.slice('codex-app-server:'.length));
    }
    const ids = [...candidates].filter(id => /^[0-9a-f-]{36}$/i.test(id));
    return ids.length === 1 ? ids[0] : null;
  }

  async route(id: string, text: string, requestId: string): Promise<'queued' | 'held' | 'wake-unavailable' | 'uncertain'> {
    const session = (await this.list(true)).find(s => s.id === id);
    if (!session?.bridgeId || !session.nativeSignal) return 'wake-unavailable';
    const status = await this.call(['session', 'status', session.bridgeId, '--live', '--json']);
    if (status.data?.agentState?.controlledByUser || status.data?.agentState?.pendingRequestsCount > 0) return 'held';
    const result = await this.call(['session', 'send', session.bridgeId, text, '--local-id', requestId, '--json']);
    return result.data?.localId === requestId && !result.data?.suppressed ? 'queued' : 'uncertain';
  }
}
