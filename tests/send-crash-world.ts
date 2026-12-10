import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CompanionStore } from '../server/companion-store';
import type { CompanionService } from '../server/companion';
import { ArtifactService, type ArtifactDelivery } from '../server/artifact-service';
import { ArtifactStore } from '../server/artifacts';
import { AttentionStore, type Caller } from '../server/attention';
import { NativeChat } from '../server/native-chat';
import type { NativeDriver } from '../server/native-chat-drivers';
import type { Ownership } from '../server/native-ownership';
import { QuestionAnswers, type QuestionAnswerDeps } from '../server/question-answers';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import type { ArtifactManifest } from '../shared/artifacts';

/* One Board on a disk database, opened by the process that crashes and again by the one that restarts. No model and no real home. */
export const NATIVE = '2d0e3473-1ba5-40f9-b77c-ed677fe20cac', THREAD = `claude:${NATIVE}`;
export const REQUEST = '0b7f6a52-6c3e-4a54-9f0e-3d1b7a2c9e10', QUESTION_REQUEST = '7a1d4c88-2f0b-4e6a-8d33-5be1c0f2a961';
export const CALLER: Caller = { sessionId: THREAD, parent: NATIVE, toolUseId: 'synthetic-question', attribution: 'confirmed-transcript' };
export const MANIFEST: ArtifactManifest = { schema: 'master-board.artifact/1', id: 'crash-note', title: 'Crash note', summary: 'Synthetic example', kind: 'explanation', context: 'work', entry: 'index.html',
  creator: { provider: 'claude', nativeId: NATIVE }, links: [], conceptIds: [], questions: [{ id: 'restart', title: 'Restart', prompt: 'What survives?', purpose: 'practice', intent: 'understanding', taskId: 'crash-v1', revealPolicy: 'review-only', reference: 'A saved file survives.' }] };

export function openBoard(home: string, hooks: { owner?: (read: number) => Ownership | null; driver?: NativeDriver } = {}) {
  const path = join(home, `${NATIVE}.jsonl`);
  if (!existsSync(path)) writeFileSync(path, '{"type":"user"}\n');
  if (!existsSync(join(home, 'index.html'))) writeFileSync(join(home, 'index.html'), '<p>Synthetic</p>');
  const store = new BoardStore(join(home, 'board.sqlite'));
  const runs: { text: string; requestId: string }[] = [];
  let reads = 0;
  const chat = new NativeChat(store.db, { home, dataDir: home, demo: false, port: 0, config: {} } as never, { desktop: async () => null } as never, {
    reference: async () => ({ session: { id: THREAD, nativeId: NATIVE, provider: 'claude', directory: home }, path }) as never,
    settings: async () => ({ sandbox: 'read-only', claudePermission: 'default' }),
    owner: async (_provider: string, _id: string, pids: Set<number>) => { reads += 1; return hooks.owner?.(reads) ?? { owner: pids.size ? 'board' : 'none', reason: null, pids: [...pids] }; },
    openTerminal: async () => ({ outcome: 'opened', code: 'x' }), retained: () => undefined, blocked: () => false, waitRetryMs: 30,
  } as never, hooks.driver ?? (async input => { runs.push({ text: input.text, requestId: input.requestId }); return { status: 'completed' }; }));
  return { store, chat, runs, path };
}

export function openAnswers(store: BoardStore, send: QuestionAnswerDeps['send']) {
  let answers: QuestionAnswers;
  const attention = new AttentionStore(store.db, { savedInTransaction: request => answers.enqueueInTransaction(request), committed: () => undefined, collectedInTransaction: () => undefined });
  answers = new QuestionAnswers(store.db, attention, { managed: () => false, send });
  return { attention, answers };
}

/** The whole Board service, with nothing that could reach a real process: its sessions and its bridge are stand-ins in each test. */
export function openService(home: string, store: BoardStore) {
  const runtime = { home, dataDir: home, demo: false, port: 47831, config: { sessionRoots: [home], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false }, learningRoot: join(home, 'learning'), memoryRoot: join(home, 'memory') } } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = new BoardService(runtime as never, store) as any;
  service.native.presence = { read: async () => ({ records: [], sources: [] }), codex: async () => [] };
  return service;
}

export function openArtifacts(store: BoardStore, home: string, delivery: ArtifactDelivery) {
  const artifacts = new ArtifactStore(store.db, { home, dataDir: home, port: 47831, demo: true, config: { sessionRoots: [], personal: { learningRoot: home } } } as never);
  return { artifacts, service: new ArtifactService(artifacts, { create: () => { throw Error('No review here.'); } } as unknown as CompanionService, new CompanionStore(store.db), delivery) };
}
