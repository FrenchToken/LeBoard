import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { BoardStore } from '../../server/store';
import { BoardService } from '../../server/service';
import { createApi } from '../../server/app';
import { noT3TokenSource } from '../../server/t3-keychain-token';
import { clientBuildId } from '../../server/client-build';
import type { NativeDriverInput } from '../../server/native-chat-drivers';
import type { BoardConfig } from '../../server/config';

/*
 * A real Board API on a temporary home, with synthetic conversations and a fake native engine that a test drives
 * step by step. No model is called, nothing under the real home is read, and the only process ever signalled is
 * this bench's own `sleep`.
 */

/** A process's start time, as Claude Code writes it in its presence file. */
const procStart = (pid: number) => execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } }).trim();
const stamp = (index: number) => new Date(Date.UTC(2026, 9, 1, 8, 0, 0) + index * 30_000).toISOString();

const CODE_SAMPLE = [
  'Here is the change in `src/widgets/ledger.ts:12`:', '',
  '```ts',
  'export function total(rows: { amount: number }[]): number {',
  '  // A long line so that a code block has to scroll in place rather than widen the page: ' + 'synthetic '.repeat(30),
  '  return rows.reduce((sum, row) => sum + row.amount, 0);',
  '}',
  '```', '', 'It keeps the sum in one place.',
].join('\n');

export interface Chat { id: string; nativeId: string; title: string; path: string; directory: string }

/** One running synthetic turn. The test decides each step; a stop from the page ends it as a real engine would. */
export class TurnControl {
  reply = '';
  aborted = false;
  firstTokenAt = 0;
  private toolCount = 0;
  private done!: (value: { status: 'completed' | 'interrupted' }) => void;
  readonly finished = new Promise<{ status: 'completed' | 'interrupted' }>(resolve => { this.done = resolve; });
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(readonly input: NativeDriverInput, private chat: Chat) {
    input.signal.addEventListener('abort', () => { this.aborted = true; this.stream(0); this.done({ status: 'interrupted' }); }, { once: true });
    input.onPid(process.pid);
    input.onSettings({ model: input.settings.model ?? 'synthetic-model', effort: input.settings.effort ?? 'medium', permissions: 'default' });
    this.row({ type: 'user', message: { role: 'user', content: input.text } });
  }

  private row(value: Record<string, unknown>) {
    appendFileSync(this.chat.path, `${JSON.stringify({ uuid: randomUUID(), sessionId: this.chat.nativeId, timestamp: new Date().toISOString(), cwd: this.chat.directory, ...value })}\n`);
  }

  token(text: string) {
    if (!this.firstTokenAt) this.firstTokenAt = Date.now();
    this.reply += text;
    this.input.onText(this.reply);
  }

  /** Tokens at a steady rate until stopped with 0. */
  stream(everyMs: number, make: (index: number) => string = index => `word${index} `) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!everyMs) return;
    let index = 0;
    this.timer = setInterval(() => this.token(make(index++)), everyMs);
  }

  tool(status: 'running' | 'completed' = 'completed', title?: string) {
    const index = status === 'running' || !title ? ++this.toolCount : this.toolCount;
    this.input.onActivity({ id: `tool-${index}`, kind: 'tool', title: title ?? `Read synthetic-${index}.ts`, detail: `Synthetic output ${index}`, status });
  }

  tools(count: number) {
    for (let i = 0; i < count; i += 1) this.tool('completed');
  }

  ask(prompt: Parameters<NativeDriverInput['ask']>[0]) { return this.input.ask(prompt); }

  /** What a native engine writes while it runs: the reply so far, with its tool calls. */
  commit(tools = 0) {
    const content: unknown[] = [{ type: 'text', text: this.reply }];
    for (let i = 0; i < tools; i += 1) content.push({ type: 'tool_use', id: `use-${randomUUID()}`, name: `Read synthetic-${i}.ts`, input: {} });
    this.row({ type: 'assistant', message: { role: 'assistant', content } });
  }

  finish(tools = 0) {
    this.stream(0);
    this.commit(tools);
    this.done({ status: this.aborted ? 'interrupted' : 'completed' });
  }
}

export class Bench {
  /** Synthetic release screenshots use the application's demo data, without starting its jobs. */
  demo = false;
  /** Optional fresh-install config. No fixture or native process is needed for an empty-page sweep. */
  config?: BoardConfig;
  /** Coach and Tutor switched on, for a page that shows them. Their schedule is never started here. */
  rolesOn = false;
  /** Set by the launcher, which removes it. */
  home: string;
  directory: string;
  constructor(home = process.env.CHAT_BENCH_HOME!) { this.home = home; this.directory = join(home, 'work'); }
  chats = new Map<string, Chat>();
  /** Added before a send is answered, so that the test can tell an optimistic message from an echoed one. */
  sendDelay = 0;
  /** Added to each read of who holds a conversation: on the real Mac one read took up to 7 seconds on 2/11. */
  ownerDelay = 0;
  /** Added before an answer to a card is saved, on the server: the request stays in flight, as with a stalled Board. */
  answerDelay = 0;
  turns: TurnControl[] = [];
  /** What the fake opener was asked to open. */
  opened: string[] = [];
  /** Requests the API has not answered yet: said when a step fails. */
  inflight = new Set<{ path: string; at: number }>();
  private waiters: ((turn: TurnControl) => void)[] = [];
  private desktop = new Map<string, ChildProcess>();
  store!: BoardStore;
  service!: BoardService;
  private server!: ReturnType<typeof serve>;
  base = '';
  /** API-only profiling can use the identical synthetic service without opening a socket. */
  request!: (path: string, init?: RequestInit) => Promise<Response>;

  /** A synthetic conversation of `count` messages. `tools`: tool calls after each assistant message. */
  chat(key: string, title: string, count: number, tools = 0): Chat {
    const nativeId = randomUUID();
    const path = join(this.home, '.claude/projects/synthetic', `${nativeId}.jsonl`);
    const rows: string[] = [];
    const push = (index: number, value: Record<string, unknown>) => rows.push(JSON.stringify({ uuid: randomUUID(), sessionId: nativeId, timestamp: stamp(index), cwd: this.directory, ...value }));
    let at = 0;
    for (let i = 0; i < count; i += 1) {
      const user = i % 2 === 0;
      const last = i === count - 1;
      const body = last ? `LAST-MESSAGE-${key}` : i === 0 ? title
        : user ? `Question ${i}: why does the synthetic ledger keep row ${i} apart from the others?`
          : i % 7 === 1 ? CODE_SAMPLE
            : `Answer ${i}. ${'The synthetic ledger keeps rows apart so that a total can be read again. '.repeat(1 + i % 4)}\n\n- First point of ${i}\n- Second point of ${i}\n\nSee \`row.amount\` for the value.`;
      if (user) push(at++, { type: 'user', message: { role: 'user', content: body } });
      else {
        const content: unknown[] = [{ type: 'text', text: body }];
        for (let j = 0; j < tools; j += 1) content.push({ type: 'tool_use', id: `use-${i}-${j}`, name: `Read synthetic-${j}.ts`, input: {} });
        push(at++, { type: 'assistant', message: { role: 'assistant', content } });
      }
    }
    writeFileSync(path, `${rows.join('\n')}\n`);
    const chat = { id: `claude:${nativeId}`, nativeId, title, path, directory: this.directory };
    this.chats.set(key, chat);
    return chat;
  }

  /** A conversation Claude desktop holds: a real, harmless process of ours, with the presence file the release reads. */
  desktopChat(key: string, title: string): Chat {
    const chat = this.chat(key, title, 6);
    const child = spawn('sleep', ['600'], { stdio: 'ignore' });
    this.desktop.set(chat.nativeId, child);
    writeFileSync(join(this.home, '.claude/sessions', `${child.pid}.json`), JSON.stringify({ pid: child.pid, sessionId: chat.nativeId, cwd: chat.directory, procStart: procStart(child.pid!), entrypoint: 'claude-desktop', status: 'idle', waitingFor: null }));
    return chat;
  }

  async start(dist: string) {
    mkdirSync(join(this.home, '.claude/projects/synthetic'), { recursive: true });
    mkdirSync(join(this.home, '.claude/sessions'), { recursive: true });
    mkdirSync(join(this.directory, '.claude/commands'), { recursive: true });
    mkdirSync(join(this.directory, 'src/widgets'), { recursive: true });
    writeFileSync(join(this.directory, '.claude/commands/synth-review.md'), 'Synthetic command\n');
    writeFileSync(join(this.directory, 'src/widgets/ledger.ts'), 'export const ledger = 1;\n');
    writeFileSync(join(this.directory, 'bench-file.ts'), 'export const bench = 1;\n');
    // A real Mac holds hundreds of Claude desktop sessions, and each Board snapshot lists them: an empty folder here would flatter S2.
    const desktop = join(this.home, 'Library/Application Support/Claude/claude-code-sessions', randomUUID(), randomUUID());
    mkdirSync(desktop, { recursive: true });
    for (let i = 0; i < 2000; i += 1) writeFileSync(join(desktop, `local_${randomUUID()}.json`), JSON.stringify({ sessionId: `local_${randomUUID()}`, cliSessionId: randomUUID(), cwd: this.directory, title: `Synthetic desktop ${i}`, lastActivityAt: 1 }));
    return this;
  }

  /** After the chats are written: the service reads them, the fake engine and the fake owner replace the real ones. */
  async listen(dist: string, inProcess = false) {
    this.store = new BoardStore(join(this.home, 'board.sqlite'));
    // No GitHub, no bridge, no personal roles, no reader, no schedule: nothing of the service is started here.
    const runtime = { home: this.home, dataDir: this.home, config: { sessionRoots: [this.home], personal: { agentsEnabled: this.rolesOn, liveRoles: [], reader: { enabled: false } } }, demo: this.demo, port: inProcess ? 47909 : 0 } as any;
    if (this.config) runtime.config = this.config;
    this.service = new BoardService(runtime, this.store);
    // Discovery asks the real `claude agents` and reads the real process list. Here no live process exists but the fake engine.
    (this.service.native as any).presence = { read: async () => ({ records: [], sources: [] }), codex: async () => [] };
    // The account limit readers start a real `codex` and read real credentials. Here they answer nothing.
    const noLimits = { get: async () => [] };
    Object.assign(this.service.usage as any, { account: noLimits, claudeAccount: noLimits });
    const chatService = this.service.nativeChat as any;
    chatService.driver = (input: NativeDriverInput) => {
      const chat = [...this.chats.values()].find(item => item.nativeId === input.nativeId)!;
      const turn = new TurnControl(input, chat);
      this.turns.push(turn);
      this.waiters.splice(0).forEach(waiter => waiter(turn));
      return turn.finished;
    };
    chatService.deps.owner = async (_provider: string, nativeId: string, pids: Set<number>) => {
      if (this.ownerDelay) await new Promise(done => setTimeout(done, this.ownerDelay));
      const child = this.desktop.get(nativeId);
      if (child && child.exitCode === null && child.signalCode === null) return { owner: 'desktop', reason: 'NATIVE_OWNED_ELSEWHERE', pids: [child.pid] };
      return { owner: pids.size ? 'board' : 'none', reason: null, pids: [...pids] };
    };
    chatService.deps.settings = async () => ({ sandbox: 'read-only', claudePermission: 'default' });
    chatService.deps.openPath = async (path: string) => { this.opened.push(path); };
    // #286: Reveal in Finder never runs the real `open -R` here.
    this.service.revealPath = async (path: string) => { this.opened.push(`reveal:${path}`); };
    // The bench never reads the Keychain: both T3 readers hold no token (#530 slice 2c).
    const app = createApi(this.service, { buildId: clientBuildId(dist), t3ChatToken: noT3TokenSource, t3UsageToken: noT3TokenSource });
    this.request = async (path, init) => app.request(`http://127.0.0.1:${runtime.port}${path}`, init);
    const root = dist;
    app.use('*', serveStatic({ root }));
    app.get('/assets/*', c => c.notFound());
    app.get('*', serveStatic({ path: join(root, 'index.html') }));
    if (inProcess) { this.base = `http://127.0.0.1:${runtime.port}`; return this; }
    this.server = serve({
      hostname: '127.0.0.1', port: 0,
      fetch: async (request, env) => {
        const path = new URL(request.url).pathname;
        const entry = { path: `${request.method} ${path}`, at: Date.now() };
        this.inflight.add(entry);
        try {
          if (this.sendDelay && request.method === 'POST' && /\/native\/send$/.test(path)) await new Promise(done => setTimeout(done, this.sendDelay));
          if (this.answerDelay && request.method === 'POST' && /^\/api\/requests\/[^/]+\/answer$/.test(path)) await new Promise(done => setTimeout(done, this.answerDelay));
          return await app.fetch(request, env);
        } finally { this.inflight.delete(entry); }
      },
    });
    await once(this.server, 'listening');
    const address = this.server.address();
    if (!address || typeof address === 'string') throw Error('No address');
    runtime.port = address.port;
    this.base = `http://127.0.0.1:${address.port}`;
    return this;
  }

  /** Claude Desktop holds this conversation: a real, harmless process of ours that ends as the real one does. */
  async holdInDesktop(chat: Chat, status: 'idle' | 'busy' | 'waiting' = 'idle', ignore = false) {
    const log = join(this.home, `holder-${randomUUID()}.log`);
    const child = spawn(process.execPath, [join(import.meta.dirname, 'fake-holder.mjs')], { stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, HOLDER_TRANSCRIPT: chat.path, HOLDER_SESSION: chat.nativeId, HOLDER_LOG: log, ...(ignore ? { HOLDER_IGNORE: '1' } : {}) } });
    await once(child.stdout!, 'data');
    this.desktop.set(chat.nativeId, child);
    const file = join(this.home, '.claude/sessions', `${child.pid}.json`);
    const started = procStart(child.pid!);
    const presence = (state: string) => writeFileSync(file, JSON.stringify({ pid: child.pid, sessionId: chat.nativeId, cwd: chat.directory, procStart: started, entrypoint: 'claude-desktop', status: state, waitingFor: null }));
    presence(status);
    return { child, log, presence, ended: () => child.exitCode !== null || child.signalCode !== null, signals: () => { try { return readFileSync(log, 'utf8'); } catch { return ''; } } };
  }

  url(key: string) { return `${this.base}/agents/${encodeURIComponent(this.chats.get(key)!.id)}`; }

  /** The next turn the Board starts on this conversation, or fails after the timeout. */
  nextTurn(timeout = 8000): Promise<TurnControl> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('No turn started')), timeout);
      this.waiters.push(turn => { clearTimeout(timer); resolve(turn); });
    });
  }

  /** Display choices live on the server and sync across browsers: a test combination starts from the defaults, then its own. */
  resetDisplay(values: Record<string, string | null> = {}) {
    this.store.db.exec('DELETE FROM display_preferences');
    if (Object.keys(values).length) this.service.displayPreferences.write({ values });
  }

  async stop() {
    await this.service?.rooms.stop();
    for (const child of this.desktop.values()) child.kill('SIGKILL');
    for (const turn of this.turns) turn.finish();
    await this.service?.workflowRepair.shutdown().catch(() => undefined);
    await this.service?.nativeChat.shutdown().catch(() => undefined);
    this.server?.close();
    this.store?.close();
  }
}
