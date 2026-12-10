import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import type { T3ThreadHub } from '../server/t3-threads';

/*
 * #724: per-page comment & Ask agent routing (default: one dedicated T3 agent thread spawned on the first
 * comment/Ask and reused for every subsequent comment and Ask on that same page; optional switch to creator).
 */
function fixture(opts?: {
  failCreateOnce?: boolean;
  failSendForThread?: Set<string>;
}) {
  const root = mkdtempSync(join(tmpdir(), 'page-notes-agent-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({
    home: root, dataDir: root, port: 47831, demo: false,
    config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } },
  }, store);

  const createdThreads: { projectId: string; title: string; prompt: string }[] = [];
  const sentMessages: { threadId: string; text: string; requestId?: string }[] = [];
  const liveThreads: { id: string; archived: boolean }[] = [];
  let engineState: { state: 'connected' } | { state: 'not-connected'; reason: 'unreachable'; message: string } = { state: 'connected' };
  let threadSeq = 0;
  let shouldFailCreate = Boolean(opts?.failCreateOnce);
  const failSendFor = opts?.failSendForThread ?? new Set<string>();

  const mockHub = {
    async overview() {
      return {
        engine: engineState,
        scopes: [],
        canOperate: engineState.state === 'connected',
        projects: engineState.state === 'connected' ? [{ id: 'proj-board', title: 'La Régie', archived: false }] : [],
        threads: engineState.state === 'connected' ? liveThreads.map(t => ({ id: t.id, title: 'Page', projectId: 'proj-board', projectName: 'La Régie', provider: 'claude', providerInstanceId: null, model: null, status: 'idle', working: false, waitingForApproval: false, activeRunId: null, updatedAt: null, createdAt: null, archived: t.archived })) : [],
        providers: [],
      };
    },
    async createThread(input: { projectId: string; title?: string; prompt: string }) {
      await new Promise(resolve => setTimeout(resolve, 15));
      if (shouldFailCreate) {
        shouldFailCreate = false;
        throw new Error('simulated T3 createThread failure');
      }
      threadSeq += 1;
      const threadId = `t3-page-thread-${threadSeq}`;
      liveThreads.push({ id: threadId, archived: false });
      createdThreads.push({ projectId: input.projectId, title: input.title ?? '', prompt: input.prompt });
      return { ok: true as const, threadId };
    },
    async sendMessage(threadId: string, input: { text: string }, requestId?: string) {
      if (engineState.state !== 'connected' || failSendFor.has(threadId)) throw new Error('simulated T3 send failure');
      sentMessages.push({ threadId, text: input.text, requestId });
      return { ok: true as const };
    },
  } as unknown as T3ThreadHub;

  const app = createApi(service, { t3Hub: mockHub });
  service.attachT3Hub(() => mockHub);
  const creatorId = randomUUID();
  const page = service.pages.publish(
    { id: 'sample-page', title: 'Sample Visual Page', project: 'master-board', purpose: 'explain', origin: 'work', reason: 'asked', html: '<!doctype html><html><body><h1>Sample</h1><p>Hello world.</p></body></html>' } as never,
    { provider: 'claude', sessionId: creatorId, path: null },
    new Date(),
  );

  return {
    service, app, page, creatorId, createdThreads, sentMessages, liveThreads, failSendFor,
    setConnected(connected: boolean) {
      engineState = connected ? { state: 'connected' } : { state: 'not-connected', reason: 'unreachable', message: 'T3 down' };
    },
    async close() {
      service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
      await Promise.all([service.questionAnswers.shutdown(), service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
      store.close(); rmSync(root, { recursive: true, force: true });
    },
  };
}

test('#724 defaults to page-agent, spawns ONE dedicated T3 thread on first comment, and reuses it across subsequent comments and Ask', async () => {
  const f = fixture();
  try {
    // 1. Default routing is 'page-agent' with no session spawned yet, and creator is available.
    const initial = f.service.pageAgentRouting('page', f.page.id);
    assert.deepEqual(initial, { mode: 'page-agent', pageAgentSessionId: null, creatorAvailable: true });

    // 2. First comment spawns ONE dedicated T3 thread and pins it for this page.
    const first = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'First question on this page.', askAgent: true,
    });
    assert.equal(f.createdThreads.length, 1);
    assert.equal(f.sentMessages.length, 0, 'first note travels as createThread initial prompt (no duplicate send)');
    assert.equal(first.delivery?.via, 'page-agent');
    assert.equal(first.delivery?.to, 't3:t3-page-thread-1');
    assert.equal(first.delivery?.state, 'queued');
    assert.equal(f.service.pageAgentRouting('page', f.page.id).pageAgentSessionId, 't3:t3-page-thread-1');

    // 3. Second comment AND an inline Ask on the same page reuse the EXACT same pinned T3 thread.
    const second = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Second comment on this page.', askAgent: true,
    });
    const ask = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'ask', text: 'Quick inline Ask on this page?', askAgent: true,
    });
    assert.equal(f.createdThreads.length, 1, 'still only ONE dedicated page agent thread');
    assert.equal(f.sentMessages.length, 2, 'both follow-up comment and Ask went to the same pinned thread');
    assert.deepEqual(f.sentMessages.map(m => m.threadId), ['t3-page-thread-1', 't3-page-thread-1']);
    assert.equal(second.delivery?.to, 't3:t3-page-thread-1');
    assert.equal(ask.delivery?.to, 't3:t3-page-thread-1');
    assert.equal(ask.delivery?.via, 'page-agent');

    // 4. Switching to 'creator' preserves the pinned sessionId so switching back reuses it.
    const toCreator = f.service.setPageAgentMode('page', f.page.id, { mode: 'creator' });
    assert.deepEqual(toCreator, { mode: 'creator', pageAgentSessionId: 't3:t3-page-thread-1', creatorAvailable: true });
    const back = f.service.setPageAgentMode('page', f.page.id, { mode: 'page-agent' });
    assert.deepEqual(back, { mode: 'page-agent', pageAgentSessionId: 't3:t3-page-thread-1', creatorAvailable: true });

    // 5. Observer GET hides agentRouting (both ?observer=1 and mb_observer=1 cookie) while owner GET includes it.
    const ownerRes = await f.app.request(`http://127.0.0.1:47831/api/pages/${f.page.id}/notes`);
    assert.equal(ownerRes.status, 200);
    const ownerJson = await ownerRes.json() as { agentRouting?: unknown };
    assert.ok(ownerJson.agentRouting, 'owner sees agentRouting');

    const obsQueryRes = await f.app.request(`http://127.0.0.1:47831/api/pages/${f.page.id}/notes?observer=1`);
    assert.equal(obsQueryRes.status, 200);
    assert.equal(((await obsQueryRes.json()) as { agentRouting?: unknown }).agentRouting, undefined);

    const obsCookieRes = await f.app.request(`http://127.0.0.1:47831/api/pages/${f.page.id}/notes`, {
      headers: { cookie: 'mb_observer=1' },
    });
    assert.equal(obsCookieRes.status, 200);
    assert.equal(((await obsCookieRes.json()) as { agentRouting?: unknown }).agentRouting, undefined);
  } finally {
    await f.close();
  }
});

test('#724 three concurrent first comments serialize so only ONE dedicated T3 thread is created', async () => {
  const f = fixture();
  try {
    const [a, b, c] = await Promise.all([
      f.service.addPageNote(f.page.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Comment A', askAgent: true }),
      f.service.addPageNote(f.page.id, { requestId: randomUUID(), pageVersion: 1, kind: 'ask', text: 'Ask B', askAgent: true }),
      f.service.addPageNote(f.page.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Comment C', askAgent: true }),
    ]);
    assert.equal(f.createdThreads.length, 1, '3 concurrent sends create exactly one thread');
    assert.equal(f.sentMessages.length, 2, 'other two concurrent sends reuse the pinned thread via sendMessage');
    assert.equal(a.delivery?.to, 't3:t3-page-thread-1');
    assert.equal(b.delivery?.to, 't3:t3-page-thread-1');
    assert.equal(c.delivery?.to, 't3:t3-page-thread-1');
  } finally {
    await f.close();
  }
});

test('#724 failed T3 spawn never leaks unhandledRejection and allows subsequent retry to succeed', async () => {
  const f = fixture({ failCreateOnce: true });
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const failed = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'First attempt while T3 errors.', askAgent: true,
    });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(unhandled.length, 0, 'no unhandledRejection should ever be emitted');
    assert.equal(failed.delivery?.state, 'blocked');
    assert.equal(failed.delivery?.code, 'T3_SPAWN_FAILED');
    assert.equal(f.service.pageAgentRouting('page', f.page.id).pageAgentSessionId, null);

    // Next comment recovers cleanly and spawns the dedicated thread.
    const ok = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Second attempt succeeds.', askAgent: true,
    });
    assert.equal(ok.delivery?.state, 'queued');
    assert.equal(ok.delivery?.to, 't3:t3-page-thread-1');
    assert.equal(f.createdThreads.length, 1);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await f.close();
  }
});

test('#724 non-private localOnly page keeps default page-agent routing while private career page stays on creator', async () => {
  const f = fixture();
  try {
    const localPage = f.service.pages.publish(
      { id: 'local-visual', title: 'LeHealth Visual Architecture', project: 'none', localOnly: true, purpose: 'explain', origin: 'work', reason: 'asked', html: '<!doctype html><html><body><h1>Visual</h1><p>Local only.</p></body></html>' } as never,
      { provider: 'claude', sessionId: f.creatorId, path: null },
      new Date(),
    );
    assert.equal(f.service.pageAgentRouting('page', localPage.id).mode, 'page-agent');

    const careerPage = f.service.pages.publish(
      { id: "zephyr-notes", title: "Private zephyr Plan", project: 'career', purpose: 'explain', origin: 'work', reason: 'asked', html: "<!doctype html><html><body><h1>zephyr</h1><p>Private.</p></body></html>" } as never,
      { provider: 'claude', sessionId: f.creatorId, path: null },
      new Date(),
    );
    assert.equal(f.service.pageAgentRouting('page', careerPage.id).mode, 'creator');
    await f.service.addPageNote(careerPage.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Check this paragraph.', askAgent: true,
    });
    assert.equal(f.createdThreads.length, 0, "private zephyr page must never spawn a T3 thread");
  } finally {
    await f.close();
  }
});

test('#724 transient T3 outage keeps pinned thread intact; truly deleted/archived thread respawns ONE fresh thread', async () => {
  const f = fixture();
  try {
    const first = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Initial comment.', askAgent: true,
    });
    assert.equal(first.delivery?.to, 't3:t3-page-thread-1');

    // 1. Transient T3 outage: must NOT wipe the pin or spawn a duplicate thread.
    f.setConnected(false);
    const duringOutage = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Comment during brief T3 outage.', askAgent: true,
    });
    assert.equal(duringOutage.delivery?.state, 'blocked');
    assert.equal(duringOutage.delivery?.code, 'T3_UNAVAILABLE');
    assert.equal(f.service.pageAgentRouting('page', f.page.id).pageAgentSessionId, 't3:t3-page-thread-1', 'pin preserved during transient outage');
    assert.equal(f.createdThreads.length, 1);

    // 2. T3 comes back AND the pinned thread was archived/deleted in T3 Code -> clean respawn!
    f.setConnected(true);
    f.liveThreads[0].archived = true;
    f.failSendFor.add('t3-page-thread-1');

    const second = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Comment after thread was archived.', askAgent: true,
    });
    assert.equal(second.delivery?.state, 'queued');
    assert.equal(second.delivery?.to, 't3:t3-page-thread-2', 'respawned a fresh T3 thread');
    assert.equal(f.createdThreads.length, 2);
    assert.equal(f.service.pageAgentRouting('page', f.page.id).pageAgentSessionId, 't3:t3-page-thread-2');

    // Subsequent Ask reuses the respawned thread.
    const ask = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'ask', text: 'Follow-up Ask.', askAgent: true,
    });
    assert.equal(ask.delivery?.to, 't3:t3-page-thread-2');
    assert.equal(f.createdThreads.length, 2);
  } finally {
    await f.close();
  }
});

test('#724 dedicated page agent binds ONLY with secret pageAgentToken; stranger acting first cannot hijack it', async () => {
  const f = fixture();
  try {
    const changeNote = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Clarify the opening sentence.', askAgent: true, change: { requested: true },
    });
    assert.equal(changeNote.delivery?.to, 't3:t3-page-thread-1');

    // Secret binding token is delivered ONLY inside the prompt to the dedicated T3 thread.
    const match = /pageAgentToken: "([a-f0-9]{32})"/.exec(f.createdThreads[0].prompt);
    assert.ok(match, 'prompt includes secret 32-hex pageAgentToken');
    const secretToken = match[1];

    const pageAgentSession = randomUUID();
    const strangerSession = randomUUID();

    // 1. Stranger tries to hijack BEFORE the real page agent acts (with no token, then with a bogus token).
    await assert.rejects(
      () => f.service.agentPageNotes({ provider: 'claude', sessionId: strangerSession }, { action: 'working', noteId: changeNote.id }),
      /CHANGE_NOT_YOURS/,
    );
    await assert.rejects(
      () => f.service.agentPageNotes({ provider: 'claude', sessionId: strangerSession }, { action: 'working', noteId: changeNote.id, pageAgentToken: '0'.repeat(32) }),
      /CHANGE_NOT_YOURS/,
    );
    assert.equal(f.service.pageNotes.getPageAgent('page', f.page.id).agentSessionId, null, 'stranger did not bind agent_session_id');

    // 2. Real dedicated page agent calls `waiting` WITH its prompt's pageAgentToken -> binds immediately and sees waiting threads!
    const waiting = await f.service.agentPageNotes({ provider: 'claude', sessionId: pageAgentSession }, {
      action: 'waiting', pageAgentToken: secretToken,
    }) as { threads: { thread: { id: string }[] }[] };
    assert.equal(waiting.threads.length, 1);
    assert.equal(waiting.threads[0].thread[0].id, changeNote.id);

    // 3. Now bound, dedicated page agent claims `working` and settles WITHOUT repeating the token.
    const claimed = await f.service.agentPageNotes({ provider: 'claude', sessionId: pageAgentSession }, {
      action: 'working', noteId: changeNote.id,
    });
    assert.equal((claimed as { change?: { state: string } }).change?.state, 'working');

    // 4. Even if someone else later obtained the token, they cannot steal an already-bound page agent.
    await assert.rejects(
      () => f.service.agentPageNotes({ provider: 'claude', sessionId: strangerSession }, { action: 'settle', noteId: changeNote.id, pageAgentToken: secretToken, settle: { outcome: 'declined', reason: 'hijack' } }),
      /CHANGE_NOT_YOURS/,
    );

    const settled = await f.service.agentPageNotes({ provider: 'claude', sessionId: pageAgentSession }, {
      action: 'settle', noteId: changeNote.id, settle: { outcome: 'declined', reason: 'Already clear in v1.' },
    }) as { change?: { state: string } };
    assert.equal(settled.change?.state, 'declined');
  } finally {
    await f.close();
  }
});

test('#724 bare highlight does not mark page agent preference explicit', async () => {
  const f = fixture();
  try {
    await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'highlight', text: '', askAgent: false, agentTarget: 'creator',
      anchor: { selector: { exact: 'Hello world.' } },
    });
    assert.equal(f.service.pageNotes.getPageAgent('page', f.page.id).explicit, false);
    assert.equal(f.service.pageNotes.getPageAgent('page', f.page.id).mode, 'page-agent');
  } finally {
    await f.close();
  }
});
