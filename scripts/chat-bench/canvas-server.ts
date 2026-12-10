import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { once } from 'node:events';
import type { AgentSession, MessageBoard, WorkspaceSnapshot } from '../../shared/contracts';
import type { WorkSnapshot } from '../../shared/work';

/** No BoardService, SQLite, native discovery, credentials, child process, or live API exists in this replay server. */
export interface CanvasSnapshots { workspace: WorkspaceSnapshot; work: WorkSnapshot; messages: MessageBoard | null;
  mainAgents?: WorkspaceSnapshot['mainAgents']; personalAgents?: WorkspaceSnapshot['personalAgents']; }
export function loadCanvasSnapshots(dataDir: string, repo = resolve(import.meta.dirname, '../..')): CanvasSnapshots {
  const directory = realpathSync(dataDir), inside = relative(realpathSync(repo), directory);
  if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside))) throw Error('Keep private snapshots outside the repository.');
  const workspace = JSON.parse(readFileSync(join(directory, 'workspace.json'), 'utf8')) as WorkspaceSnapshot;
  const work = JSON.parse(readFileSync(join(directory, 'work.json'), 'utf8')) as WorkSnapshot;
  if (!Array.isArray(workspace.sessions) || !Array.isArray(workspace.tickets) || !Array.isArray(work.tickets) || !Array.isArray(work.sessions)) throw Error('Invalid canvas snapshots.');
  const messagePath = join(directory, 'messages.json');
  const messages = existsSync(messagePath) ? JSON.parse(readFileSync(messagePath, 'utf8')) as MessageBoard : null;
  const mainPath = join(directory, 'main-agents.json'), rolesPath = join(directory, 'personal-agents.json');
  const mainAgents = existsSync(mainPath) ? JSON.parse(readFileSync(mainPath, 'utf8')) as WorkspaceSnapshot['mainAgents'] : workspace.mainAgents;
  const roles = existsSync(rolesPath) ? JSON.parse(readFileSync(rolesPath, 'utf8')) as { agents: NonNullable<WorkspaceSnapshot['personalAgents']> } : null;
  const personalAgents = roles?.agents.map(({ role, nativeId, desktopId }) => ({ role, nativeId, ...(desktopId ? { desktopId } : {}) })) ?? workspace.personalAgents;
  return { workspace, work, messages, mainAgents, personalAgents };
}
export function createCanvasReplay(data: CanvasSnapshots, dist: string) {
  const app = new Hono();
  let workspace = structuredClone(data.workspace);
  let messages = structuredClone(data.messages);
  const attempts: { method: string; path: string }[] = [];
  const unavailable = { error: 'This read-only snapshot does not include chat history or native controls.', code: 'SNAPSHOT_UNAVAILABLE' };
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'");
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      attempts.push({ method: c.req.method, path: c.req.path });
      return c.json({ error: 'This prototype is read-only.', code: 'SNAPSHOT_READ_ONLY' }, 403);
    }
    await next();
  });
  app.get('/api/workspace', c => c.json({ ...workspace, mainAgents: data.mainAgents ?? workspace.mainAgents,
    personalAgents: data.personalAgents ?? workspace.personalAgents, demo: false,
    replay: { kind: 'real-data-snapshot', observedAt: data.work.observedAt }, unchanged: [] }));
  app.get('/api/work', c => c.json(data.work));
  app.get('/api/messages', c => c.json(messages ?? { messages: [], channel: { paused: true, pausedRootIds: [], bounds: { maxDepth: 0, perHour: 0 } }, lastSeq: 0, truncated: false, routingEnabled: false }));
  app.get('/api/requests', c => c.json({ requests: workspace.inputRequests ?? [], sources: workspace.inputSources ?? [], incidents: [] }));
  app.get('/api/main-agents', c => c.json({ version: 0, entries: [] }));
  app.get('/api/personal-agents', c => c.json({ agents: [], reader: { runs: [] } }));
  app.get('/api/companion', c => c.json({ conversations: [], providers: [] }));
  app.get('/api/coordination', c => c.json({ conversations: [] }));
  app.get('/api/sessions/:id', c => {
    const session = workspace.sessions.find(s => s.id === c.req.param('id') || s.identity?.aliases.includes(c.req.param('id')));
    return session ? c.json({ session, messages: [], truncated: true }) : c.json(unavailable, 404);
  });
  app.get('/api/*', c => c.json(unavailable, 503));
  app.use('/assets/*', serveStatic({ root: dist }));
  app.get('/build.json', serveStatic({ path: join(dist, 'build.json') }));
  app.get('/favicon.svg', serveStatic({ path: join(dist, 'favicon.svg') }));
  app.get('*', serveStatic({ path: join(dist, 'index.html') }));
  return { app, attempts,
    /** Test-only in-memory mutation; there is no HTTP route that can do this. */
    addSession(session: AgentSession) { workspace = { ...workspace, sessions: [...workspace.sessions, structuredClone(session)] }; },
    setMessages(value: MessageBoard) { messages = structuredClone(value); },
    reset() { workspace = structuredClone(data.workspace); messages = structuredClone(data.messages); },
  };
}
export function assertCanvasBench() {
  const home = process.env.CHAT_BENCH_HOME;
  if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run the canvas replay through scripts/chat-bench/run.ts.');
}
export async function startCanvasReplay(data: CanvasSnapshots, dist: string) {
  assertCanvasBench();
  const replay = createCanvasReplay(data, resolve(dist));
  const server = serve({ fetch: replay.app.fetch, hostname: '127.0.0.1', port: 0 });
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('The replay did not bind to a local port.');
  return { ...replay, base: `http://127.0.0.1:${address.port}`, stop: () => new Promise<void>((done, fail) => { if ('closeAllConnections' in server) server.closeAllConnections(); server.close(error => error ? fail(error) : done()); }) };
}
