import { useSyntheticProjects, syntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { noteMessage } from '../server/note-message';
import { I18nProvider } from '../src/i18n';
import { WorkspaceProvider } from '../src/state/workspace';
import { pageNotesEn } from '../src/i18n/pageNotes.en';
import { pageNotesFr } from '../src/i18n/pageNotes.fr';
import { SelectionBar, NotesMargin, ASK_SLOW_MS, isAskSlow, placeAnchoredBar, placeDraftPopover, type PageNotesState } from '../src/components/PageNotes';
import { allowFigureMessage, RATE_MAX, RATE_WINDOW } from '../src/components/DocumentFigure';
import { startArtifactContent, FIGURE_SELECTION_SCRIPT } from '../server/artifact-content';
import type { PageNote } from '../shared/page-notes';
import type { ArtifactManifest } from '../shared/artifacts';

const origin = 'http://127.0.0.1:47831';
const maker = randomUUID();
const tutor = randomUUID();
const manager = randomUUID();

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'selection-actions-606-'));
  const bundle = join(home, 'bundle');
  mkdirSync(bundle);
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({
    schema: 'master-board.document/1',
    lang: 'en',
    blocks: [{ type: 'text', id: 'prose', markdown: 'Synthetic document passage for selection tests.' }],
  }));
  const db = new BoardStore(join(home, 'board.sqlite'));
  const service = new BoardService({
    home,
    dataDir: join(home, 'data'),
    demo: true,
    port: 47831,
    config: {
      defaultsProfile: 'legacy',
      sessionRoots: [],
      projects: syntheticProjects,
      personal: { learningRoot: join(home, 'learning'), memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] },
    },
  } as never, db);
  const sent: { target: string; text: string; id: string }[] = [];
  const hooks = service as unknown as {
    sendQuestionAnswer(t: string, x: string, id: string): Promise<unknown>;
    noteOwnerSession(owner: string): Promise<string | null>;
  };
  hooks.sendQuestionAnswer = async (target, text, id) => {
    sent.push({ target, text, id });
    return { state: 'queued', code: null };
  };
  hooks.noteOwnerSession = async owner => owner === 'learning' ? `claude:${tutor}` : owner === 'board' ? `claude:${manager}` : null;
  const app = createApi(service);
  const post = (path: string, body: unknown) => app.request(origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Master-Board-Action': 'local' },
    body: JSON.stringify(body),
  });
  const publishPage = (id: string) =>
    service.pages.publish(
      { id, title: `Page ${id}`, project: 'atlas', purpose: 'explain', origin: 'work', html: '<p>Synthetic page passage for selection tests.</p>' } as never,
      { provider: 'claude', sessionId: maker, path: null },
    );
  const publishDoc = (id: string) => {
    const manifest: ArtifactManifest = {
      schema: 'master-board.artifact/1', id, title: `Doc ${id}`, kind: 'explanation',
      summary: 'Synthetic prose', document: 'document.json',
      creator: { provider: 'claude', nativeId: maker },
      project: 'atlas', links: [], questions: [], conceptIds: [],
    };
    return service.artifacts.register(manifest, bundle).artifact;
  };
  return {
    service, app, db, sent, post, publishPage, publishDoc,
    async close() {
      await service.nativeChat.shutdown();
      await service.workflowRepair.shutdown();
      db.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test('#606 Ask lifecycle on page and native document: creates with askAgent, sends short-answer prompt, replies inline, dismiss deletes ask + reply, never enters outbox', async () => {
  const f = fixture();
  try {
    const page = f.publishPage('ask-page-606');
    const doc = f.publishDoc('ask-doc-606');

    const createdRes = await f.post(`/api/pages/${page.id}/notes`, {
      requestId: randomUUID(),
      pageVersion: 1,
      kind: 'ask',
      text: 'What does synthetic mean here?',
      anchor: { selector: { exact: 'Synthetic page passage', prefix: '', suffix: ' for selection', start: 0, end: 22 } },
    });
    assert.equal(createdRes.status, 200);
    const ask = await createdRes.json() as PageNote;
    assert.equal(ask.kind, 'ask');
    assert.equal(ask.askAgent, true);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].target, `claude:${maker}`);
    assert.match(f.sent[0].text, /asked a quick question/i);
    assert.match(f.sent[0].text, /short answer/i);
    assert.match(f.sent[0].text, /board_page_notes/);

    // Outbox never includes Ask
    assert.equal((await f.service.noteOutbox.snapshot()).count, 0);

    // Agent replies to Ask
    const reply = await f.service.agentPageNotes(
      { provider: 'claude', sessionId: maker },
      { action: 'reply', requestId: randomUUID(), noteId: ask.id, text: 'It means bench test data.' },
    ) as PageNote;
    assert.equal(reply.replyTo, ask.id);
    assert.equal(f.service.pageNotes.list(page.id).length, 2);

    // Dismiss removes both Ask and its reply
    const dismissRes = await f.post(`/api/page-notes/${ask.id}/dismiss`, {});
    assert.equal(dismissRes.status, 200);
    assert.equal(f.service.pageNotes.list(page.id).length, 0);

    // Document Ask + dismiss
    const docAskRes = await f.post(`/api/artifacts/${doc.id}/notes`, {
      requestId: randomUUID(),
      revision: doc.revision,
      kind: 'ask',
      text: 'Why this phrase?',
      anchor: { selector: { exact: 'Synthetic document passage', prefix: '', suffix: '', start: 0, end: 26 } },
    });
    assert.equal(docAskRes.status, 200);
    const docAsk = await docAskRes.json() as PageNote;
    assert.equal(docAsk.kind, 'ask');
    assert.equal(f.sent.length, 2);
    const docDismiss = await f.post(`/api/page-notes/${docAsk.id}/dismiss`, {});
    assert.equal(docDismiss.status, 200);
    assert.equal(f.service.pageNotes.list(doc.id, 'artifact').length, 0);

    // Dismiss rejects non-Ask notes
    const commentRes = await f.post(`/api/pages/${page.id}/notes`, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', askAgent: false, text: 'Keep this.',
    });
    const comment = await commentRes.json() as PageNote;
    const badDismiss = await f.post(`/api/page-notes/${comment.id}/dismiss`, {});
    assert.equal(badDismiss.status, 400);
    assert.equal(f.service.pageNotes.list(page.id).length, 1);
  } finally { await f.close(); }
});

test('#606 Highlight, Comment Keep vs Send, and Feedback delivery rules on page and native document', async () => {
  const f = fixture();
  try {
    const page = f.publishPage('actions-page-606');
    const doc = f.publishDoc('actions-doc-606');

    // Highlight -> nobody told
    await f.post(`/api/pages/${page.id}/notes`, {
      requestId: randomUUID(), pageVersion: 1, kind: 'highlight',
      anchor: { selector: { exact: 'Synthetic page', prefix: '', suffix: '', start: 0, end: 14 } },
    });
    assert.equal(f.sent.length, 0);

    // Comment Keep (askAgent: false) -> nobody told
    const keptRes = await f.post(`/api/pages/${page.id}/notes`, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', askAgent: false, text: 'Private margin note.',
    });
    const kept = await keptRes.json() as PageNote;
    assert.equal(kept.askAgent, false);
    assert.equal(f.sent.length, 0);

    // Comment Send (askAgent: true) -> sent to agent
    const sentRes = await f.post(`/api/pages/${page.id}/notes`, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', askAgent: true, text: 'Please clarify.',
    });
    const sentNote = await sentRes.json() as PageNote;
    assert.equal(sentNote.askAgent, true);
    assert.equal(f.sent.length, 1);

    // Feedback on page and native document -> never sends any message to any session
    const pageFb = await (await f.post(`/api/pages/${page.id}/notes`, {
      requestId: randomUUID(), pageVersion: 1, kind: 'feedback', text: 'Too dense.', reasons: ['unclear'],
    })).json() as PageNote;
    const docFb = await (await f.post(`/api/artifacts/${doc.id}/notes`, {
      requestId: randomUUID(), revision: doc.revision, kind: 'feedback', text: 'Missing example.', reasons: ['too-long'],
    })).json() as PageNote;
    assert.equal(pageFb.kind, 'feedback');
    assert.equal(docFb.kind, 'feedback');
    assert.equal(f.sent.length, 1, 'feedback on page and document sends zero messages');
  } finally { await f.close(); }
});

function sampleNote(patch: Partial<PageNote>): PageNote {
  return {
    id: 'n1', pageId: 'p1', store: 'page', pageVersion: 1, revision: null,
    anchor: { selector: { exact: 'passage', prefix: '', suffix: '', start: 0, end: 7 } },
    kind: 'ask', text: 'Quick check?', author: { kind: 'owner' },
    createdAt: '2026-11-27T12:00:00.000Z', replyTo: null, status: 'open',
    askAgent: true, askedAt: '2026-11-27T12:00:00.000Z', delivery: null,
    versions: [], links: [], ...patch,
  };
}

test('#606 noteMessage formats quick Ask distinctly from Comment', () => {
  const note = sampleNote({});
  const msg = noteMessage(
    { store: 'page', id: 'p1', title: 'Sample', url: 'http://127.0.0.1:47831/artifacts/p1', creator: `claude:${maker}`, latest: '1' },
    note,
    [note],
    { to: `claude:${maker}`, via: 'creator', owner: null },
  );
  assert.match(msg, /asked a quick question/i);
  assert.match(msg, /short answer/i);
  assert.match(msg, /Quick check\?/);
});

function mockState(overrides: Partial<PageNotesState> = {}): PageNotesState {
  const noop = () => {};
  return {
    place: { store: 'page', id: 'p1', pageVersion: 1 },
    notes: [], roots: [], asks: [], askRects: {},
    hiddenAsks: {}, hideAsk: noop, rememberAskRect: noop, dismissAsk: async () => {},
    frame: { marks: [], activeId: null, onSelect: noop, onMarkClick: noop, onTops: noop, onFigureClick: noop },
    showVersion: noop, reported: true,
    selection: null, setSelection: noop,
    draftKey: 'page:p1', draft: null, setDraft: noop,
    tops: {}, ends: {}, setEnds: noop, lefts: {}, setLefts: noop,
    missing: [], hidden: {}, active: null, setActive: noop,
    selectThread: noop, panelOpen: false, setPanelOpen: noop,
    showResolved: false, setShowResolved: noop,
    add: async () => { throw new Error('unused'); },
    reload: noop, error: null, resolvedCount: 0, observerFeedback: 0,
    ...overrides,
  } as PageNotesState;
}

test('#606 UI markup: SelectionBar renders 4 actions, InlineAsks renders inline answer with close, Comment draft offers Keep vs Send, Feedback copy says tonight review', () => {
  const barHtml = renderToStaticMarkup(createElement(I18nProvider, null,
    createElement(SelectionBar, {
      state: mockState({
        selection: { selector: { exact: 'hello', prefix: '', suffix: '', start: 0, end: 5 }, rect: { top: 40, bottom: 58, left: 20, right: 100 } },
      }),
    }),
  ));
  assert.match(barHtml, />Highlight</);
  assert.match(barHtml, />Ask</);
  assert.match(barHtml, />Comment</);
  assert.match(barHtml, />Feedback</);

  const askNote = sampleNote({
    id: 'ask-1', text: 'What is hello?',
    delivery: { state: 'delivered', at: '2026-11-27T12:00:01.000Z', to: 'claude:m', via: 'creator', code: null },
  });
  const askReply = sampleNote({
    id: 'ask-r1', kind: 'comment', anchor: null, text: 'A greeting.',
    author: { kind: 'agent', provider: 'claude', name: 'Maker', sessionId: 's1' },
    replyTo: 'ask-1', askAgent: false, askedAt: null,
  });
  const inlineHtml = renderToStaticMarkup(createElement(I18nProvider, null,
    createElement(SelectionBar, {
      state: mockState({
        notes: [askNote, askReply],
        asks: [askNote],
        ends: { 'ask-1': 120 },
      }),
    }),
  ));
  assert.match(inlineHtml, /data-inline-ask="ask-1"/);
  assert.match(inlineHtml, /What is hello\?/);
  assert.match(inlineHtml, /A greeting\./);
  assert.match(inlineHtml, /aria-label="Close answer"/);

  const draftHtml = renderToStaticMarkup(createElement(I18nProvider, null,
    createElement(WorkspaceProvider, null,
      createElement(NotesMargin, {
      state: mockState({
        draft: { selector: { exact: 'hello', prefix: '', suffix: '', start: 0, end: 5 }, top: 40, intent: 'comment' },
      }),
    }),
  )));
  assert.match(draftHtml, />Keep</);
  assert.match(draftHtml, />Send to the agent</);
  // #606 follow-up 1: Change it now is removed from DraftCard (stays on saved threads)
  assert.doesNotMatch(draftHtml, /Change it now/);

  // #606 follow-up 3: exact visible bar hints in EN and FR
  assert.match(barHtml, /class="note-bar__hint">Private</);
  assert.match(barHtml, /class="note-bar__hint">Answer here, not kept</);
  assert.match(barHtml, /class="note-bar__hint">Keep or send</);
  assert.match(barHtml, /class="note-bar__hint">Tonight(?:&#x27;|')s review, not sent</);
  assert.deepEqual(pageNotesEn.barHint, {
    highlight: 'Private',
    ask: 'Answer here, not kept',
    comment: 'Keep or send',
    feedback: "Tonight's review, not sent",
  });
  assert.deepEqual(pageNotesFr.barHint, {
    highlight: 'Privé',
    ask: 'Réponse ici, non gardée',
    comment: 'Garder ou envoyer',
    feedback: 'Revue du soir, non envoyé',
  });

  // Feedback copy in EN and FR
  assert.equal(pageNotesEn.feedback.sent, 'Kept for tonight\u2019s review');
  assert.equal(pageNotesFr.feedback.sent, 'Gardé pour la revue du soir');
});

test('#606 follow-up 1: Keep comments (ask_agent=0) are excluded from note-outbox candidates; blocked sends stay', async () => {
  const f = fixture();
  try {
    const page = f.publishPage('keep-outbox-606');
    const keptRes = await f.post(`/api/pages/${page.id}/notes`, {
      requestId: randomUUID(),
      pageVersion: 1,
      kind: 'comment',
      text: 'Private kept remark.',
      askAgent: false,
      anchor: { selector: { exact: 'Synthetic page passage', prefix: '', suffix: '', start: 0, end: 22 } },
    });
    assert.equal(keptRes.status, 200);
    assert.equal((await f.service.noteOutbox.snapshot()).count, 0, 'Keep must never appear as a comment to send');
    const batch = await f.service.noteOutbox.send(randomUUID());
    assert.equal(batch.receipts.length, 0);

    // Blocked sent comment still enters the outbox for retry
    const blocked = f.service.pageNotes.create(page.id, {
      requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Blocked send.', askAgent: true,
    }, { kind: 'owner' });
    f.service.pageNotes.setDelivery(blocked.id, { to: `claude:${maker}`, state: 'blocked', code: 'NATIVE_BUSY' });
    assert.equal((await f.service.noteOutbox.snapshot()).count, 1);
  } finally {
    await f.close();
  }
});

test('#606 follow-up 5: interactive figure bundle injects selection bridge when boardFigureToken is set', async () => {
  const f = fixture();
  const content = await startArtifactContent(f.service.artifacts, f.service.pages);
  try {
    const dir = mkdtempSync(join(tmpdir(), 'fig-bundle-606-'));
    writeFileSync(join(dir, 'document.json'), JSON.stringify({
      schema: 'master-board.document/1', lang: 'en',
      blocks: [{ type: 'interactive', id: 'fig1', title: 'KV diagram', entry: 'fig.html', minHeight: 160, maxHeight: 400, fallback: { text: 'KV diagram' } }],
    }));
    writeFileSync(join(dir, 'fig.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><p>Attention head 0</p></body></html>');
    const reg = f.service.artifacts.register({
      schema: 'master-board.artifact/1', id: 'fig-doc-606', title: 'Fig doc', kind: 'explanation',
      summary: 'Synthetic', document: 'document.json',
      creator: { provider: 'claude', nativeId: maker },
      project: 'atlas', links: [], questions: [], conceptIds: [],
    }, dir).artifact;
    rmSync(dir, { recursive: true, force: true });

    const withToken = await fetch(`${f.service.artifacts.contentOrigin}/bundles/${reg.id}/${reg.revision}/fig.html?theme=light&lang=en&boardFigureToken=tok123`);
    const htmlWith = await withToken.text();
    assert.ok(htmlWith.includes('data-board-figure-selection'), 'figure script injected when boardFigureToken is set');
    assert.ok(FIGURE_SELECTION_SCRIPT.includes('master-board.figure/1'));

    const withoutToken = await fetch(`${f.service.artifacts.contentOrigin}/bundles/${reg.id}/${reg.revision}/fig.html?theme=light`);
    const htmlWithout = await withoutToken.text();
    assert.ok(!htmlWithout.includes('data-board-figure-selection'), 'figure script omitted without boardFigureToken');
  } finally {
    await content.close();
    await f.close();
  }
});

test('#606 follow-up 6 & 7: 2-min Ask slow state, localized copy, and page-notes.mjs tool description', () => {
  const t0 = Date.parse('2026-11-27T12:00:00.000Z');
  const ask = sampleNote({ createdAt: '2026-11-27T12:00:00.000Z', askedAt: '2026-11-27T12:00:00.000Z' });
  assert.equal(ASK_SLOW_MS, 120_000);
  assert.equal(isAskSlow(ask, t0 + 119_999), false);
  assert.equal(isAskSlow(ask, t0 + 120_000), true);
  assert.equal(pageNotesEn.askCard.noAnswerYet, 'No answer yet');
  assert.equal(pageNotesFr.askCard.noAnswerYet, 'Pas encore de réponse');

  // Render slow Ask card without replies -> shows No answer yet
  const oldAsk = sampleNote({ id: 'ask-old', createdAt: '2020-01-01T00:00:00.000Z', askedAt: '2020-01-01T00:00:00.000Z', delivery: { state: 'queued', at: '2020-01-01T00:00:00.000Z', to: 'claude:m', via: 'creator', code: null } });
  const slowHtml = renderToStaticMarkup(createElement(I18nProvider, null,
    createElement(SelectionBar, { state: mockState({ notes: [oldAsk], asks: [oldAsk] }) }),
  ));
  assert.match(slowHtml, /No answer yet/);

  // Tool description names all four feedback settlers and explains NOTE_NOT_FOUND on closed Ask
  const toolSource = readFileSync(new URL('../scripts/page-notes.mjs', import.meta.url), 'utf8');
  assert.match(toolSource, /maker.*Tutor.*Board manager.*Skills editor/);
  assert.match(toolSource, /NOTE_NOT_FOUND.*closed a quick Ask/);
});

test('#606 final follow-ups: popover clamping near bottom, scroll-pane bar placement, hidden pending Ask re-opens on reply, and figure selection rate limit', () => {
  // 1. Feedback popover beside a near-bottom selection at 1291x1133 stays inside viewport (reasons + Save reachable).
  const beside = placeDraftPopover(
    { top: 1058, bottom: 1085, left: 0, right: 104 },
    320,
    { top: 0, bottom: 1133, left: 0, right: 719 },
    true,
    360,
    12,
  );
  assert.equal(beside.left, 116);
  assert.ok(beside.top + 320 <= 1133 - 8, `beside bottom ${beside.top + 320} stays inside viewport`);
  assert.ok(beside.top >= 8);

  // 2. Stacked Feedback popover near bottom flips above selection without overflowing bottom.
  const stacked = placeDraftPopover(
    { top: 769, bottom: 823, left: 16, right: 358 },
    357,
    { top: 0, bottom: 844, left: 0, right: 390 },
    true,
    360,
    12,
  );
  assert.ok(stacked.top + 357 <= 769, `stacked popover flips above selection (${stacked.top + 357} <= 769)`);
  assert.ok(stacked.top >= 8);

  // 3. Inbox right pane bar measured against scroll pane: below selection at scrollTop=0 (never covers selection), flips above near scroll bottom.
  const inboxTop = placeAnchoredBar(
    { top: 80, bottom: 103, left: 26, right: 120 },
    623,
    125,
    { top: 0, bottom: 798, left: 0, right: 639 },
    6,
  );
  assert.ok(inboxTop.top >= 103 + 6, `inbox top bar (${inboxTop.top}) stays strictly below selection bottom 103`);
  assert.ok(inboxTop.top + 125 <= 798);

  const inboxBottom = placeAnchoredBar(
    { top: 1940, bottom: 1965, left: 26, right: 120 },
    623,
    125,
    { top: 1200, bottom: 1998, left: 0, right: 639 },
    6,
  );
  assert.ok(inboxBottom.top + 125 <= 1940 - 6, `inbox bottom bar flips above selection (${inboxBottom.top + 125} <= 1934)`);
  assert.ok(inboxBottom.top >= 1200);

  // 4. Hidden pending Ask stays hidden while reply count is 0, and re-opens once a reply arrives.
  const pendingAsk = sampleNote({ id: 'ask-pending' });
  const hiddenHtml = renderToStaticMarkup(createElement(I18nProvider, null,
    createElement(SelectionBar, { state: mockState({ notes: [pendingAsk], asks: [pendingAsk], hiddenAsks: { [pendingAsk.id]: 0 } }) }),
  ));
  assert.ok(!hiddenHtml.includes('data-inline-ask'), 'pending Ask closed via Escape stays hidden while unanswered');

  const reply = sampleNote({ id: 'ask-reply', kind: 'reply', replyTo: pendingAsk.id, text: 'Answer arrived', author: { kind: 'agent', provider: 'claude', sessionId: maker, name: 'Tutor' } });
  const reopenedHtml = renderToStaticMarkup(createElement(I18nProvider, null,
    createElement(SelectionBar, { state: mockState({ notes: [pendingAsk, reply], asks: [pendingAsk], hiddenAsks: { [pendingAsk.id]: 0 } }) }),
  ));
  assert.match(reopenedHtml, /Answer arrived/, 'hidden pending Ask re-opens automatically when reply arrives');

  // 5. Figure selection messages share the same sliding-window rate limit as size messages.
  const bucket: number[] = [];
  for (let i = 0; i < RATE_MAX; i++) assert.equal(allowFigureMessage(bucket, 10_000 + i), true);
  assert.equal(allowFigureMessage(bucket, 10_000 + RATE_MAX), false, 'message above RATE_MAX inside RATE_WINDOW is dropped');
  assert.equal(allowFigureMessage(bucket, 10_000 + RATE_WINDOW + 1), true, 'message allowed again after RATE_WINDOW elapses');
});
