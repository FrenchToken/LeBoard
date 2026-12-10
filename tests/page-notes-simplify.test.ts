import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { PAGE_NOTES } from '../server/page-notes-script';
import type { T3ThreadHub } from '../server/t3-threads';
import type { T3ModelSelection } from '../shared/t3-chat';
import type { PageNote } from '../shared/page-notes';
import { I18nProvider } from '../src/i18n';
import { pageNotesEn } from '../src/i18n/pageNotes.en';
import { pageNotesFr } from '../src/i18n/pageNotes.fr';
import { formatNoteModelLabel, NotesMargin, type PageNotesState } from '../src/components/PageNotes';

const ORIGIN = 'http://127.0.0.1:47831';
const OWNER_HEADERS = {
  Origin: ORIGIN,
  'X-Master-Board-Action': 'local',
  'Content-Type': 'application/json',
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'page-notes-simplify-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({
    home: root, dataDir: root, port: 47831, demo: false,
    config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } },
  }, store);

  const createdThreads: { projectId: string; title?: string; prompt: string; modelSelection?: T3ModelSelection }[] = [];
  const sentMessages: { threadId: string; text: string; modelSelection?: T3ModelSelection; requestId?: string }[] = [];
  const threadModels = new Map<string, { provider: string; model: string }>();
  let threadSeq = 0;

  const mockHub = {
    async overview() {
      return {
        engine: { state: 'connected' as const },
        scopes: ['orchestration:operate'],
        canOperate: true,
        projects: [{ id: 'proj-board', title: 'La Régie', archived: false }],
        threads: [...threadModels.entries()].map(([id, m]) => ({
          id, title: 'Page', projectId: 'proj-board', projectName: 'La Régie',
          provider: m.provider, providerInstanceId: null, model: m.model,
          status: 'idle' as const, working: false, waitingForApproval: false, activeRunId: null,
          updatedAt: null, createdAt: null, archived: false,
        })),
        providers: [
          {
            id: 'antigravity',
            provider: 'gemini',
            label: 'Gemini',
            enabled: true,
            status: 'ready',
            models: [{ slug: 'gemini-4-neon', name: 'Gemini 4 Neon', isDefault: true }],
          },
          {
            id: 'claudeAgent',
            provider: 'claude',
            label: 'Claude',
            enabled: true,
            status: 'ready',
            models: [{ slug: 'claude-opus-5-5', name: 'Claude Opus 5.5', isDefault: true }],
          },
          {
            id: 'codex',
            provider: 'codex',
            label: 'Codex',
            enabled: true,
            status: 'ready',
            models: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', isDefault: true }],
          },
        ],
      };
    },
    async createThread(input: { projectId: string; title?: string; prompt: string; modelSelection?: T3ModelSelection }) {
      threadSeq += 1;
      const threadId = `t3-simplify-${threadSeq}`;
      createdThreads.push(input);
      if (input.modelSelection) {
        threadModels.set(threadId, { provider: input.modelSelection.provider, model: input.modelSelection.model });
      }
      return { ok: true as const, threadId };
    },
    async sendMessage(threadId: string, input: { text: string; modelSelection?: T3ModelSelection }, requestId?: string) {
      sentMessages.push({ threadId, text: input.text, modelSelection: input.modelSelection, requestId });
      if (input.modelSelection) {
        threadModels.set(threadId, { provider: input.modelSelection.provider, model: input.modelSelection.model });
      }
      return { ok: true as const, threadId, messageId: `msg:${requestId ?? '1'}` };
    },
  } as unknown as T3ThreadHub;

  const app = createApi(service, { t3Hub: mockHub });
  service.attachT3Hub(() => mockHub);
  const page = service.pages.publish(
    {
      id: 'simplify-page',
      title: 'Simplify Comments Test Page',
      project: 'master-board',
      purpose: 'explain',
      origin: 'work',
      reason: 'asked',
      html: '<!doctype html><html><body><h1>Test</h1><p>Calm underline highlight test passage.</p></body></html>',
    } as never,
    { provider: 'claude', sessionId: randomUUID(), path: null },
    new Date(),
  );

  return {
    service,
    app,
    page,
    createdThreads,
    sentMessages,
    async close() {
      service.workflowSettings.stop();
      service.inputDelivery.stop();
      service.workDelivery.stop();
      service.channel.stop();
      await Promise.all([
        service.questionAnswers.shutdown(),
        service.personalAgents.shutdown(),
        service.personalAgentInputs.shutdown(),
        service.personalReaderJobs.shutdown(),
        service.nightBlockRoutine.shutdown(),
      ]);
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('DELETE /api/page-notes/:id deletes individual reply or cascades root+replies, and refuses observers with 403', async () => {
  const f = fixture();
  try {
    const root = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(),
      pageVersion: 1,
      kind: 'comment',
      text: 'Root comment to delete.',
      askAgent: false,
      anchor: { selector: { exact: 'Calm underline highlight' } },
    });
    const reply1 = f.service.pageNotes.create(
      f.page.id,
      { requestId: randomUUID(), pageVersion: 1, kind: 'reply', replyTo: root.id, text: 'First reply' },
      { kind: 'agent', provider: 'gemini', sessionId: 'gemini:reply-1', name: 'Page Agent' },
      undefined, undefined, undefined, { provider: 'gemini', model: 'gemini-4-neon' },
    );
    const reply2 = f.service.pageNotes.create(
      f.page.id,
      { requestId: randomUUID(), pageVersion: 1, kind: 'reply', replyTo: root.id, text: 'Second reply' },
      { kind: 'owner' },
    );

    // Observer mode (both query and cookie) is strictly refused with 403 before any deletion.
    const obsQuery = await f.app.request(`${ORIGIN}/api/page-notes/${reply1.id}?observer=1`, {
      method: 'DELETE',
      headers: OWNER_HEADERS,
      body: '{}',
    });
    assert.equal(obsQuery.status, 403);
    assert.equal((await obsQuery.json() as { code: string }).code, 'OBSERVER_READ_ONLY');

    const obsCookie = await f.app.request(`${ORIGIN}/api/page-notes/${reply1.id}`, {
      method: 'DELETE',
      headers: { ...OWNER_HEADERS, cookie: 'mb_observer=1' },
      body: '{}',
    });
    assert.equal(obsCookie.status, 403);
    assert.equal((await obsCookie.json() as { code: string }).code, 'OBSERVER_READ_ONLY');

    // Foreign origin is refused with 403.
    const foreign = await f.app.request(`${ORIGIN}/api/page-notes/${reply1.id}`, {
      method: 'DELETE',
      headers: { ...OWNER_HEADERS, Origin: 'https://evil.invalid' },
      body: '{}',
    });
    assert.equal(foreign.status, 403);
    assert.equal(f.service.pageNotes.list(f.page.id).length, 3, 'nothing deleted on 403s');

    // Delete individual reply -> only that reply is removed, root and reply2 remain.
    const delReply = await f.app.request(`${ORIGIN}/api/page-notes/${reply1.id}`, {
      method: 'DELETE',
      headers: OWNER_HEADERS,
      body: '{}',
    });
    assert.equal(delReply.status, 200);
    const delReplyBody = await delReply.json() as { id: string; deleted: true; deletedCount: number; rootId: string };
    assert.deepEqual(delReplyBody, { id: reply1.id, deleted: true, deletedCount: 1, rootId: root.id });
    assert.deepEqual(f.service.pageNotes.list(f.page.id).map(n => n.id), [root.id, reply2.id]);

    // Delete root -> cascades to remaining reply2 as well.
    const delRoot = await f.app.request(`${ORIGIN}/api/page-notes/${root.id}`, {
      method: 'DELETE',
      headers: OWNER_HEADERS,
      body: '{}',
    });
    assert.equal(delRoot.status, 200);
    const delRootBody = await delRoot.json() as { id: string; deleted: true; deletedCount: number; rootId: string };
    assert.deepEqual(delRootBody, { id: root.id, deleted: true, deletedCount: 2, rootId: root.id });
    assert.equal(f.service.pageNotes.list(f.page.id).length, 0);

    // Deleting an already-deleted/unknown id returns 404.
    const missing = await f.app.request(`${ORIGIN}/api/page-notes/${root.id}`, {
      method: 'DELETE',
      headers: OWNER_HEADERS,
      body: '{}',
    });
    assert.equal(missing.status, 404);
  } finally {
    await f.close();
  }
});

test('provider/model forwarding on comment & reply and reply model badge persistence', async () => {
  const f = fixture();
  try {
    // 1. First comment requests Gemini 4 Neon -> forwarded to hub.createThread as resolved T3ModelSelection.
    const first = await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(),
      pageVersion: 1,
      kind: 'comment',
      text: 'Explain this score.',
      askAgent: true,
      provider: 'gemini',
      model: 'gemini-4-neon',
    });
    assert.equal(f.createdThreads.length, 1);
    assert.deepEqual(f.createdThreads[0].modelSelection, {
      provider: 'gemini',
      instanceId: 'antigravity',
      model: 'gemini-4-neon',
    });

    const tokenMatch = /pageAgentToken: "([a-f0-9]{32})"/.exec(f.createdThreads[0].prompt);
    assert.ok(tokenMatch, 'prompt carries secret pageAgentToken');
    const agentSessionId = randomUUID();

    // 2. Agent replies via board_page_notes -> persists authorModel + authorProvider automatically!
    const agentReply = await f.service.agentPageNotes(
      { provider: 'gemini', sessionId: agentSessionId },
      {
        action: 'reply',
        requestId: randomUUID(),
        noteId: first.id,
        text: 'Score is **5/6 (83,3 %) en score partiel** with **0** penalties.',
        pageAgentToken: tokenMatch[1],
      },
    ) as PageNote;
    assert.equal(agentReply.authorModel, 'gemini-4-neon');
    assert.equal(agentReply.authorProvider, 'gemini');
    assert.equal(f.service.pageNotes.get(agentReply.id).authorModel, 'gemini-4-neon');

    // 3. Follow-up reply switches model to Claude Opus 5.5 -> forwarded to hub.sendMessage!
    await f.service.addPageNote(f.page.id, {
      requestId: randomUUID(),
      pageVersion: 1,
      kind: 'reply',
      replyTo: first.id,
      text: 'Double-check with Claude.',
      askAgent: true,
      provider: 'claude',
      model: 'claude-opus-5-5',
    });
    assert.equal(f.sentMessages.length, 1);
    assert.deepEqual(f.sentMessages[0].modelSelection, {
      provider: 'claude',
      instanceId: 'claudeAgent',
      model: 'claude-opus-5-5',
    });

    // 4. Subsequent agent reply picks up the switched model!
    const secondReply = await f.service.agentPageNotes(
      { provider: 'claude', sessionId: randomUUID() },
      {
        action: 'reply',
        requestId: randomUUID(),
        noteId: first.id,
        text: 'Verified with Opus.',
      },
    ) as PageNote;
    assert.equal(secondReply.authorModel, 'claude-opus-5-5');
    assert.equal(secondReply.authorProvider, 'claude');

    // 5. Invalid provider/model strings are strictly rejected via HTTP with 400.
    const badRes = await f.app.request(`${ORIGIN}/api/pages/${f.page.id}/notes`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({
        requestId: randomUUID(),
        pageVersion: 1,
        kind: 'comment',
        text: 'Bad model test',
        askAgent: true,
        provider: 'bad provider; rm -rf /',
        model: 'bad model',
      }),
    });
    assert.equal(badRes.status, 400);
  } finally {
    await f.close();
  }
});

test('comment highlights use calm accent underline with zero harsh yellow in both iframe script and native CSS', () => {
  // Iframe script style checks
  assert.doesNotMatch(PAGE_NOTES, /rgba\(\s*255\s*,\s*(?:200|190)\s*,\s*0/i, 'no yellow fill in iframe script');
  assert.doesNotMatch(PAGE_NOTES, /rgba\(\s*224\s*,\s*168\s*,\s*0/i, 'no yellow outline/shadow in iframe script');
  assert.match(PAGE_NOTES, /mark\.board-note\{[^}]*border-bottom:1\.5px solid rgba\(124,138,255,\.48\)/);

  // Native document CSS checks
  const css = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'page-notes.css'), 'utf8');
  assert.match(css, /::highlight\(mb-note\)\s*\{[^}]*text-decoration:\s*underline/);
  assert.match(css, /::highlight\(mb-note\)\s*\{[^}]*color-mix\(in srgb,\s*var\(--accent/);
  assert.doesNotMatch(css, /rgba\(\s*255\s*,\s*(?:200|190)\s*,\s*0/i);
});

test('margin cards render Markdown, model badge, delete button, and simplified i18n labels', () => {
  assert.equal(pageNotesEn.askCard.threadNew, 'New agent');
  assert.equal(pageNotesFr.askCard.threadNew, 'Nouvel agent');
  assert.equal(pageNotesEn.thread.continueInChat, 'Open in chat →');
  assert.equal(pageNotesFr.thread.continueInChat, 'Ouvrir dans le chat →');
  assert.equal(formatNoteModelLabel('gemini-4-neon', 'gemini'), 'Gemini 4 Neon');
  assert.equal(formatNoteModelLabel('claude-opus-5-5', 'claude'), 'Claude Opus 5.5');
  assert.equal(formatNoteModelLabel('gpt-6.2-sol', 'codex'), 'GPT-6.2 Sol');

  const root: PageNote = {
    id: '00000000-0000-4000-8000-000000000010',
    pageId: 'simplify-page',
    store: 'page',
    pageVersion: 1,
    revision: null,
    kind: 'comment',
    text: 'Check **this bold metric** please.',
    anchor: null,
    author: { kind: 'owner' },
    createdAt: '2026-12-06T10:00:00Z',
    replyTo: null,
    status: 'open',
    askAgent: true,
    askedAt: '2026-12-06T10:00:00Z',
    delivery: { to: 't3:t1', state: 'queued', code: null, at: '2026-12-06T10:00:00Z', via: 'page-agent', owner: null },
    versions: [],
    links: [],
  };
  const reply: PageNote = {
    ...root,
    id: '00000000-0000-4000-8000-000000000011',
    kind: 'reply',
    replyTo: root.id,
    text: 'Result is **5/6 (83,3 %) en score partiel** and **0** errors.',
    author: { kind: 'agent', provider: 'gemini', sessionId: 'gemini:s1', name: 'Page Agent' },
    authorModel: 'gemini-4-neon',
    authorProvider: 'gemini',
  };
  const state = {
    place: { store: 'page', id: 'simplify-page', pageVersion: 1 },
    roots: [root],
    notes: [root, reply],
    asks: [],
    active: null,
    panelOpen: false,
    setActive: () => {},
    selectThread: () => {},
    removeNote: async () => {},
    reload: () => {},
    reported: true,
    tops: {},
    ends: {},
    lefts: {},
    hidden: {},
    missing: [],
    draft: null,
    resolvedCount: 0,
    observerFeedback: 0,
    error: null,
    showResolved: false,
    setCommentsHidden: () => {},
    agentRouting: { mode: 'page-agent', pageAgentSessionId: 't3:t1', creatorAvailable: true },
  } as unknown as PageNotesState;

  const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(NotesMargin, { state, stacked: true })));
  assert.ok(html.includes('<strong>this bold metric</strong>'), 'root comment renders Markdown bold');
  assert.ok(html.includes('<strong>5/6 (83,3 %) en score partiel</strong>'), 'reply renders Markdown bold');
  assert.ok(html.includes('<strong>0</strong>'), 'reply renders Markdown bold zero');
  assert.ok(!html.includes('**5/6'), 'no raw ** markdown syntax leaked');
  assert.ok(html.includes('Gemini 4 Neon'), 'agent reply displays model badge');
  assert.ok(html.includes(`data-note-delete="${root.id}"`), 'margin card shows direct Delete button');
});
