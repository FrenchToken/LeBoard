import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentSession } from '../shared/contracts';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { desktopCatalog } from '../server/desktop-catalog';

/** Real Hono routes, transcript proof and Desktop metadata on a synthetic home. No socket, process or model. */
export function cardOwnerFixture(options: { nativeDiscovery?: boolean; editorSession?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'card-owner-'));
  const project = join(home, '.claude/projects/synthetic');
  const registry = join(home, 'Library/Application Support/Claude/claude-code-sessions', randomUUID(), randomUUID());
  mkdirSync(project, { recursive: true });mkdirSync(registry, { recursive: true });
  // The Skills editor is a role only when its folder holds a session id (synthetic folder in this home).
  if (options.editorSession) { mkdirSync(join(home, 'Regie', 'learning', 'editor'), { recursive: true }); writeFileSync(join(home, 'Regie', 'learning', 'editor', '.session-id'), options.editorSession + '\n'); }
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47899, demo: false, config: { sessionRoots: options.nativeDiscovery ? [home] : [], personal: { agentsEnabled: false } } }, store);
  service.inputDelivery.stop();service.workDelivery.stop();
  if (!options.nativeDiscovery) service.native.reference = async () => null;
  service.inputCredential.initialize();
  const credential = JSON.parse(readFileSync(service.inputCredential.file, 'utf8')).token as string;
  const api = createApi(service);
  const caller = (nativeId: string) => ({ sessionId: `claude:${nativeId}`, parent: nativeId, toolUseId: `toolu_${randomUUID()}`, attribution: 'confirmed-transcript' as const });
  const metadata = (nativeId: string, previous: string[] = [], options: { desktopId?: string; archived?: boolean; local?: boolean; parentDesktopId?: string; fork?: boolean } = {}) => {
    const desktopId = options.desktopId ?? `local_${randomUUID()}`;
    writeFileSync(join(registry, `${desktopId}.json`), JSON.stringify({ sessionId: desktopId, cliSessionId: nativeId, priorCliSessionIds: previous,
      cwd: home, title: 'Synthetic conversation', isArchived: options.archived ?? false,
      ...(options.local === false ? { backend: { kind: 'remote' } } : {}),
      ...(options.parentDesktopId ? { spawnedFrom: { sessionId: options.parentDesktopId, userFork: options.fork ?? false } } : {}),
    }));
    return desktopId;
  };
  const prove = (nativeId: string, tool: string, input: unknown, toolUseId = `toolu_${randomUUID()}`) => {
    appendFileSync(join(project, `${nativeId}.jsonl`), JSON.stringify({ type: 'assistant', uuid: randomUUID(), sessionId: nativeId,
      timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__master_board__${tool}`, input }] } }) + '\n');
    return { provider: 'claude' as const, parentSessionId: nativeId, toolUseId };
  };
  const tools: Record<string, string> = { ask: 'board_ask_human', revise: 'board_revise_question', cancel: 'board_cancel_question',
    'link-answer': 'board_link_answer', project: 'board_project', mailbox: 'board_mailbox', poll: 'board_await_answer' };
  const request = async (action: string, nativeId: string, input: Record<string, unknown>, options: { proof?: boolean; identity?: ReturnType<typeof prove> } = {}) => {
    const identity = options.identity ?? (options.proof === false ? { provider: 'claude', parentSessionId: nativeId, toolUseId: `toolu_${randomUUID()}` }
      : prove(nativeId, tools[action] ?? 'board_mailbox', input));
    const response = await api.request(`http://127.0.0.1:47899/input-api/${action}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credential}`, 'X-Master-Board-Input-Version': '2' },
      body: JSON.stringify({ identity, input }) });
    return { status: response.status, body: await response.json() as any };
  };
  const seed = (nativeId: string) => service.attention.ask(caller(nativeId), { requestId: randomUUID(), question: 'Choose a synthetic plan.' });
  const registerManager = async (nativeId: string, label = 'Board manager') => {
    const entry = desktopCatalog(await service.nativeApps.claude()).get(`claude:${nativeId}`);
    service.mainAgents.add({ requestId: randomUUID(), sessionId: `claude:${nativeId}`, label }, {
      id: `claude:${nativeId}`, provider: 'claude', nativeId, title: 'Synthetic manager', ...(entry ? { desktopConversation: entry.conversation } : {}),
    } as AgentSession);
  };
  return { home, registry, project, service, store, api, caller, metadata, prove, request, seed, registerManager,
    close: async () => {
      service.inputDelivery.stop();service.workDelivery.stop();service.channel.stop();
      await Promise.all([service.questionAnswers.shutdown(), service.personalAgents.shutdown(), service.personalReaderJobs.shutdown(), service.companion.shutdown(),
        service.coordination.shutdown(), service.continuations.shutdown(), service.nativeChat.shutdown()]);
      store.close();rmSync(home, { recursive: true, force: true });
    } };
}
