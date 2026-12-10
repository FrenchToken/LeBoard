import { forkSession } from '@anthropic-ai/claude-agent-sdk';
import { isAbsolute } from 'node:path';
import { NativeRpc } from './native-rpc';
import { RoomError, type ResolvableRoomForks, type RoomConclusion, type RoomConclusions } from './rooms';

const NATIVE = /^(claude|codex):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The part of a known session that a fork needs: its provider, native id and folder. */
export interface ForkParent { provider: 'claude' | 'codex'; nativeId: string; directory: string | null }
/** The calls a Codex fork makes. `NativeRpc` fits; tests pass a fake. */
export interface CodexForkRpc { initialize(): Promise<void>; request(method: string, params: unknown, timeout?: number): Promise<any>; close(): Promise<void> }
export interface RoomForkDeps {
  /** The picked main session, as the Board knows it. Null: not found. */
  parent(sessionId: string): Promise<ForkParent | null>;
  /** True once the Board resolves this session id (`claude:<uuid>` or `codex:<uuid>`), so NativeChat can run its turns. */
  resolve(sessionId: string): Promise<boolean>;
  /** Agent SDK `forkSession`. Tests pass a fake. */
  claudeFork?: (nativeId: string, options: { dir?: string; title: string }) => Promise<{ sessionId: string }>;
  /** A Codex app-server over stdio in the parent's folder. Tests pass a fake. */
  codexRpc?: (cwd: string) => CodexForkRpc;
}
export const forkTitle = (title: string) => `${title} · group`;
const short = (error: unknown) => String((error as { code?: string })?.code ?? (error as Error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 200) || 'failed';

/**
 * Exact `thread/fork` request on codex-cli 0.167 (`codex app-server generate-ts`, v2/ThreadForkParams.ts):
 * a persistent fork (`ephemeral: false`) in the parent's folder, without the turns in the answer.
 */
export function codexForkParams(threadId: string, cwd: string) {
  return { threadId, cwd, ephemeral: false, excludeTurns: true };
}

/**
 * One headless fork per group member. The main session is only read, never resumed or changed.
 * `fork` returns as soon as the provider saved the fork; the rooms store records the id, then asks `resolve`
 * (now and on later ticks) until the Board finds the new file. The provider is never called twice for one member.
 */
export function createRoomForks(deps: RoomForkDeps): ResolvableRoomForks {
  const claudeFork = deps.claudeFork ?? ((nativeId, options) => forkSession(nativeId, options));
  const codexRpc = deps.codexRpc ?? (cwd => new NativeRpc(cwd));
  return {
    async fork(sessionId, title) {
      const id = NATIVE.exec(sessionId);
      if (!id) throw new RoomError('ROOM_FORK_SESSION_INVALID', 'Only a Claude or Codex session can be forked.', 400);
      const parent = await deps.parent(sessionId).catch(() => null);
      if (!parent || parent.provider !== id[1].toLowerCase() || parent.nativeId.toLowerCase() !== id[2].toLowerCase()) throw new RoomError('ROOM_FORK_PARENT_UNKNOWN', 'The Board does not know this session.', 404);
      const directory = parent.directory && isAbsolute(parent.directory) ? parent.directory : null;
      const name = forkTitle(title).slice(0, 180);
      let forked: string;
      if (parent.provider === 'claude') {
        let result: { sessionId: string };
        try { result = await claudeFork(parent.nativeId, { ...(directory ? { dir: directory } : {}), title: name }); }
        catch (error) { throw new RoomError('ROOM_FORK_FAILED', `Claude fork: ${short(error)}`); }
        if (!UUID.test(result?.sessionId ?? '')) throw new RoomError('ROOM_FORK_INVALID', 'The Claude fork returned no session.');
        forked = `claude:${result.sessionId.toLowerCase()}`;
      } else {
        if (!directory) throw new RoomError('ROOM_FORK_NO_FOLDER', 'This Codex session has no folder to fork in.');
        const rpc = codexRpc(directory);
        try {
          await rpc.initialize();
          let answer: any;
          try { answer = await rpc.request('thread/fork', codexForkParams(parent.nativeId, directory)); }
          catch (error) { throw new RoomError('ROOM_FORK_FAILED', `Codex fork: ${short(error)}`); }
          const thread = answer?.thread;
          if (!UUID.test(thread?.id ?? '') || thread.id.toLowerCase() === parent.nativeId.toLowerCase()) throw new RoomError('ROOM_FORK_INVALID', 'The Codex fork returned no new thread.');
          if (thread.ephemeral === true) throw new RoomError('ROOM_FORK_EPHEMERAL', 'The Codex fork is not saved.');
          forked = `codex:${thread.id.toLowerCase()}`;
          // The name only helps to find the fork in lists. A refused name does not undo a saved fork.
          await rpc.request('thread/name/set', { threadId: thread.id, name }).catch(() => undefined);
        } catch (error) { throw error instanceof RoomError ? error : new RoomError('ROOM_FORK_FAILED', `Codex fork: ${short(error)}`); }
        finally { await rpc.close().catch(() => undefined); }
      }
      return { sessionId: forked };
    },
    resolve: id => deps.resolve(id).catch(() => false),
  };
}

/** The one message a main session gets when a group closes. */
export function conclusionText(input: Pick<RoomConclusion, 'title' | 'conclusion' | 'decisions' | 'link'>) {
  const decisions = input.decisions.length ? input.decisions.map(d => `- ${d}`).join('\n') : '- (none)';
  return `Group "${input.title}" closed.\nConclusion: ${input.conclusion}\nDecisions:\n${decisions}\nOpen the group: ${input.link}`;
}

export interface RoomConclusionDeps {
  /** NativeChat.acceptRoom: the same queue as a group wake. It never interrupts a role or closes Desktop. */
  accept(sessionId: string, input: { requestId: string; text: string }): Promise<unknown>;
  /** NativeChat.knows: this request is already queued or ran. */
  knows(sessionId: string, requestId: string): boolean;
  /** The Board's address, so the link opens from any chat. */
  base?: string;
}
/**
 * Queues one message per main session through the NativeChat queue. Idempotent on `requestId`: the queue and
 * the turn table refuse a second copy. A refusal (a managed role, a retired chat) is `not-delivered`, never retried.
 */
export function createRoomConclusions(deps: RoomConclusionDeps): RoomConclusions {
  return {
    async send(input) {
      if (!NATIVE.test(input.mainSessionId)) return 'not-delivered';
      if (deps.knows(input.mainSessionId, input.requestId)) return 'sent';
      const link = deps.base && input.link.startsWith('/') ? `${deps.base}${input.link}` : input.link;
      try { await deps.accept(input.mainSessionId, { requestId: input.requestId, text: conclusionText({ ...input, link }) }); return 'sent'; }
      catch { return deps.knows(input.mainSessionId, input.requestId) ? 'sent' : 'not-delivered'; }
    },
  };
}
