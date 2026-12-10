import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { OutputVotesStore, VoteInputSchema, ratingReviewId } from '../server/output-votes';
import { FeedbackReviewRoutine, FeedbackReviewWriteSchema } from '../server/feedback-review';
import type { FeedbackReviewItem, FeedbackReviewPayload } from '../shared/feedback-review';
import { VOTE_WORD_MAX } from '../shared/output-votes';
import { AttentionError, type Caller } from '../server/attention';

const ORIGIN = 'http://127.0.0.1:47831';
const LOCAL_HEADERS = { 'content-type': 'application/json', Origin: ORIGIN, 'x-master-board-action': 'local' };
const parent = '3cd6dc0b-2ab0-45d8-91b5-649bda9c3938';
const caller: Caller = { sessionId: `claude:${parent}`, parent, toolUseId: 'toolu_votes', attribution: 'confirmed-transcript' };
const pageSource = { provider: 'claude' as const, sessionId: parent, path: null };

function makeBoard(extraConfig: Record<string, unknown> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'output-votes-'));
  mkdirSync(join(home, 'learning', 'editor'), { recursive: true });
  writeFileSync(join(home, 'learning', 'editor', '.session-id'), `${parent}\n`);
  const db = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47831, config: { sessionRoots: [], projects: [{ id: 'master-board', label: 'La Régie' }], personal: { learningRoot: join(home, 'learning'), memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] }, ...extraConfig } as never, demo: false }, db);
  const app = createApi(service);
  return {
    home, db, service, app,
    close: () => { db.close(); rmSync(home, { recursive: true, force: true }); },
  };
}

test('#605 store schema holds only (kind, id, version, vote, word, at) with word <= 40 chars and PK upsert/delete', () => {
  const db = new BoardStore(':memory:');
  try {
    const store = new OutputVotesStore(db.db);
    const cols = (db.db.prepare("PRAGMA table_info(output_votes)").all() as { name: string }[]).map(c => c.name);
    assert.deepEqual(cols, ['kind', 'id', 'version', 'vote', 'word', 'at'], 'no file copies or content columns');

    // Rejects words over 40 chars and invalid kind/vote.
    assert.equal(VoteInputSchema.safeParse({ kind: 'blog-post', id: 'page:p1', version: '1', vote: 'up', word: 'a'.repeat(VOTE_WORD_MAX) }).success, true);
    assert.throws(() => store.record({ kind: 'blog-post', id: 'page:p1', version: '1', vote: 'up', word: 'a'.repeat(VOTE_WORD_MAX + 1) }), (e: { code?: string }) => e.code === 'VOTE_WORD_TOO_LONG');
    assert.equal(VoteInputSchema.safeParse({ kind: 'not-a-kind', id: 'page:p1', version: '1', vote: 'up' }).success, false);

    // Upsert replaces in place; vote: null removes.
    const first = store.record({ kind: 'blog-post', id: 'page:p1', version: '1', vote: 'up', word: 'concret' });
    assert.equal(first.vote?.vote, 'up');
    assert.equal(first.vote?.word, 'concret');
    const updated = store.record({ kind: 'blog-post', id: 'page:p1', version: '1', vote: 'down', word: 'verbeux' });
    assert.equal(updated.vote?.vote, 'down');
    assert.equal(updated.vote?.word, 'verbeux');
    assert.deepEqual(store.counts({ kind: 'blog-post', id: 'page:p1', version: '1' }), { up: 0, down: 1 });

    // Separate version keeps its own vote.
    store.record({ kind: 'blog-post', id: 'page:p1', version: '2', vote: 'up', word: 'clair' });
    assert.deepEqual(store.counts({ kind: 'blog-post' }), { up: 1, down: 1 });

    // Clear removes only that version.
    assert.equal(store.record({ kind: 'blog-post', id: 'page:p1', version: '1', vote: null }).vote, null);
    assert.equal(store.get('blog-post', 'page:p1', '1'), null);
    assert.equal(store.get('blog-post', 'page:p1', '2')?.word, 'clair');
  } finally {
    db.close();
  }
});

test('#605 HTTP /api/votes: owner saves and reloads; observer sees counts only and cannot vote; private counts stay masked', async () => {
  const b = makeBoard({ projects: [{ id: 'master-board', label: 'La Régie' }, { id: 'secret-proj', label: 'Secret', private: true }] });
  try {
    const pubPage = b.service.pages.publish({ id: 'pub-page', title: 'Synthetic public', project: 'master-board', purpose: 'explain', origin: 'work', outputKind: 'blog-post', html: '<article><h1>Hello</h1><p>Body.</p></article>' } as never, pageSource);
    const privPage = b.service.pages.publish({ id: 'priv-page', title: 'Synthetic private', project: 'secret-proj', purpose: 'explain', origin: 'work', outputKind: 'blog-post', html: '<article><h1>Private</h1></article>' } as never, pageSource);

    // Bad origin or observer POST refused with 403.
    const body = JSON.stringify({ kind: 'blog-post', id: `page:${pubPage.id}`, version: '1', vote: 'up', word: 'concret' });
    assert.equal((await b.app.request('/api/votes', { method: 'POST', body })).status, 403);
    assert.equal((await b.app.request('/api/votes?observer=1', { method: 'POST', headers: { ...LOCAL_HEADERS, cookie: 'mb_observer=1' }, body })).status, 403);

    // Owner POST saves and returns vote + counts.
    const saved = await (await b.app.request('/api/votes', { method: 'POST', headers: LOCAL_HEADERS, body })).json();
    assert.equal(saved.observer, false);
    assert.equal(saved.vote.vote, 'up');
    assert.equal(saved.vote.word, 'concret');
    assert.deepEqual(saved.counts, { up: 1, down: 0 });

    // Owner GET returns vote + word.
    const q = `kind=blog-post&id=${encodeURIComponent(`page:${pubPage.id}`)}&version=1`;
    const ownerGet = await (await b.app.request(`/api/votes?${q}`)).json();
    assert.equal(ownerGet.observer, false);
    assert.equal(ownerGet.vote.word, 'concret');
    assert.deepEqual(ownerGet.counts, { up: 1, down: 0 });

    // Observer GET (query or cookie) gets counts only, never vote or word.
    for (const [url, init] of [[ `/api/votes?${q}&observer=1`, {} ], [ `/api/votes?${q}`, { headers: { cookie: 'mb_observer=1' } } ]] as const) {
      const obs = await (await b.app.request(url, init)).json();
      assert.equal(obs.observer, true);
      assert.equal(obs.vote, null, `${url}: observer never receives vote/word`);
      assert.equal(obs.items, undefined, `${url}: observer never receives items`);
      assert.deepEqual(obs.counts, { up: 1, down: 0 }, `${url}: observer sees counts`);
    }

    // Vote on private project target: observer sees 0/0.
    await b.app.request('/api/votes', {
      method: 'POST', headers: LOCAL_HEADERS,
      body: JSON.stringify({ kind: 'blog-post', id: `page:${privPage.id}`, version: '1', vote: 'down', word: 'long' }),
    });
    const privObs = await (await b.app.request(`/api/votes?kind=blog-post&id=${encodeURIComponent(`page:${privPage.id}`)}&version=1&observer=1`)).json();
    assert.deepEqual(privObs.counts, { up: 0, down: 0 });
  } finally {
    b.close();
  }
});

test('#605 board_examples resolves immutable versioned snapshots across pages, documents, cards, /matin, and /reprise without file copies', async () => {
  const b = makeBoard();
  try {
    // 1. HTML page: vote on v1, republish v2 -> board_examples still returns v1 HTML text!
    const pageV1 = b.service.pages.publish({ id: 'pin-page', title: 'Versioned explainer', project: 'master-board', purpose: 'explain', origin: 'work', outputKind: 'blog-post', html: '<!doctype html><html><body><article><h1>Explainer</h1><p>Unique alpha marker v1.</p></article></body></html>' } as never, pageSource);
    b.service.outputVotes.record({ kind: 'blog-post', id: `page:${pageV1.id}`, version: '1', vote: 'up', word: 'concret' });
    b.service.pages.publish({ id: 'pin-page', title: 'Versioned explainer', project: 'master-board', purpose: 'explain', origin: 'work', outputKind: 'blog-post', html: '<!doctype html><html><body><article><h1>Explainer</h1><p>Completely rewritten beta v2.</p></article></body></html>' } as never, pageSource);

    const pageExamples = await b.service.examples({ kind: 'blog-post' });
    assert.deepEqual(pageExamples.counts, { up: 1, down: 0 });
    assert.equal(pageExamples.examples.length, 1);
    assert.equal(pageExamples.examples[0].version, '1');
    assert.equal(pageExamples.examples[0].word, 'concret');
    assert.match(pageExamples.examples[0].snapshot ?? '', /Unique alpha marker v1/);
    assert.doesNotMatch(pageExamples.examples[0].snapshot ?? '', /Completely rewritten beta v2/);

    // 2. Native document: vote on rev1, republish rev2 -> board_examples resolves rev1 text!
    const bundle1 = join(b.home, 'doc-v1');
    mkdirSync(bundle1, { recursive: true });
    writeFileSync(join(bundle1, 'document.json'), JSON.stringify({
      schema: 'master-board.document/1', lang: 'en', outputKind: 'course-step', lead: 'Lead rev one.',
      blocks: [{ type: 'text', id: 'p1', markdown: 'Course rev one unique text.' }],
    }));
    const reg1 = b.service.artifacts.register({
      schema: 'master-board.artifact/1', id: 'pin-doc', title: 'Course step', kind: 'course',
      summary: 'Synthetic.', document: 'document.json', creator: { provider: 'claude' as const, nativeId: parent }, links: [], conceptIds: [], questions: [],
    }, bundle1);
    const rev1 = reg1.artifact;
    b.service.outputVotes.record({ kind: 'course-step', id: `artifact:${rev1.id}`, version: rev1.revision, vote: 'up', word: 'clair' });
    const bundle2 = join(b.home, 'doc-v2');
    mkdirSync(bundle2, { recursive: true });
    writeFileSync(join(bundle2, 'document.json'), JSON.stringify({
      schema: 'master-board.document/1', lang: 'en', outputKind: 'course-step', lead: 'Lead rev two.',
      blocks: [{ type: 'text', id: 'p1', markdown: 'Course rev two replaced.' }],
    }));
    b.service.artifacts.register({
      schema: 'master-board.artifact/1', id: 'pin-doc', title: 'Course step', kind: 'course',
      summary: 'Synthetic.', document: 'document.json', creator: { provider: 'claude' as const, nativeId: parent }, links: [], conceptIds: [], questions: [],
    }, bundle2);

    const docExamples = await b.service.examples({ kind: 'course-step' });
    assert.equal(docExamples.examples.length, 1);
    assert.equal(docExamples.examples[0].version, rev1.revision);
    assert.match(docExamples.examples[0].snapshot ?? '', /Course rev one unique text/);
    assert.doesNotMatch(docExamples.examples[0].snapshot ?? '', /Course rev two replaced/);

    // 3. Inbox card: vote on rev 1, revise to rev 2 -> board_examples resolves rev 1 ask!
    const card = b.service.attention.ask(caller, { requestId: randomUUID(), question: 'Card ask revision one unique.' });
    b.service.outputVotes.record({ kind: 'card', id: card.id, version: '1', vote: 'down', word: 'abstrait' });
    b.service.attention.revise(card.id, caller, 1, { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Revised', ask: 'Card ask revision two replaced.', accepts: { text: true }, options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }] });
    const cardExamples = await b.service.examples({ kind: 'card', vote: 'down' });
    assert.equal(cardExamples.examples.length, 1);
    assert.equal(cardExamples.examples[0].version, '1');
    assert.match(cardExamples.examples[0].snapshot ?? '', /Card ask revision one unique/);
    assert.doesNotMatch(cardExamples.examples[0].snapshot ?? '', /Card ask revision two replaced/);

    // 4. Morning brief (/matin): seed news_edition_attempts and resolve snapshot.
    const newsPayload = {
      id: 'news-2026-11-27', date: '2026-11-27', attempt: 1,
      brief: { lede: { fr: 'Lede du matin synthétique.', en: 'Synthetic morning lede.' }, stories: [] },
    };
    b.db.db.prepare("INSERT INTO news_edition_attempts(edition_id,attempt,payload) VALUES(?,?,?)")
      .run('news-2026-11-27', 1, JSON.stringify(newsPayload));
    b.service.outputVotes.record({ kind: 'morning-brief', id: 'news-2026-11-27', version: '1', vote: 'up', word: 'net' });
    const matinExamples = await b.service.examples({ kind: 'morning-brief' });
    assert.equal(matinExamples.examples.length, 1);
    assert.match(matinExamples.examples[0].snapshot ?? '', /Lede du matin synthétique/);

    // 5. Work brief (/reprise): seed work_brief_attempts and resolve snapshot.
    const startedAt = '2026-11-27T07:10:00.000Z';
    const workPayload = {
      id: 'work-2026-11-27', date: '2026-11-27', sourceDate: '2026-11-26', startedAt,
      summary: { fr: 'Résumé reprise synthétique.', en: 'Synthetic work brief summary.' }, topics: [],
    };
    b.db.db.prepare("INSERT INTO work_brief_attempts(date,started_at,payload) VALUES(?,?,?)")
      .run('2026-11-27', startedAt, JSON.stringify(workPayload));
    b.service.outputVotes.record({ kind: 'work-brief', id: '2026-11-27', version: startedAt, vote: 'up', word: 'utile' });
    const workExamples = await b.service.examples({ kind: 'work-brief' });
    assert.equal(workExamples.examples.length, 1);
    assert.match(workExamples.examples[0].snapshot ?? '', /Résumé reprise synthétique/);

    // 6. MCP HTTP route POST /input-api/examples requires local bearer token and returns same payload.
    const token = randomBytes(32).toString('hex');
    writeFileSync(b.service.inputCredential.file, JSON.stringify({ url: ORIGIN, token }));
    const unauth = await b.app.request(`${ORIGIN}/input-api/examples`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'blog-post' }),
    });
    assert.equal(unauth.status, 403);
    const res = await b.app.request(`${ORIGIN}/input-api/examples`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: parent, toolUseId: 'toolu_ex' }, input: { kind: 'blog-post', vote: 'up', limit: 5 } }),
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.examples.length, 1);
    assert.equal(json.examples[0].word, 'concret');
  } finally {
    b.close();
  }
});

test('#605 + #607 evening review: a day’s votes join feedback-review as kind: rating with counts.ratings and valid summary noteIds', async () => {
  const b = makeBoard();
  try {
    const page = b.service.pages.publish({ id: 'rev-page', title: 'Explainer for review', project: 'master-board', purpose: 'explain', origin: 'work', outputKind: 'blog-post', html: '<article><h1>Explainer</h1><p>Body</p></article>' } as never, pageSource);
    const card = b.service.attention.ask(caller, { requestId: randomUUID(), question: 'Should we keep the synthetic option?' });
    const pageVote = b.service.outputVotes.record({ kind: 'blog-post', id: `page:${page.id}`, version: '1', vote: 'up', word: 'concret' }).vote!;
    b.service.outputVotes.record({ kind: 'card', id: card.id, version: '1', vote: 'down', word: 'flou' });

    let now = Date.parse('2026-11-27T22:31:00Z'); // 23:31 Paris
    b.service.feedbackReviews.setClock(() => now);
    const items = (include: string[]) => (b.service as unknown as { feedbackReviewItems(include: string[]): Promise<FeedbackReviewItem[]> }).feedbackReviewItems(include);
    const routine = new FeedbackReviewRoutine(b.service.feedbackReviews, { enabled: () => true, editorReady: () => true, items, now: () => now });

    const run = await routine.tick();
    assert.ok(run);
    assert.equal(run.outcome, 'running');
    const rows = b.db.db.prepare("SELECT id,payload FROM personal_agent_events WHERE role='editor' AND type='feedback-review' ORDER BY rowid").all() as { id: string; payload: string }[];
    assert.equal(rows.length, 1);
    const payload = JSON.parse(rows[0].payload).payload as FeedbackReviewPayload;
    assert.equal(payload.counts.feedback, 0);
    assert.equal(payload.counts.ratings, 2);
    const ratings = payload.items.filter(item => item.kind === 'rating');
    assert.equal(ratings.length, 2);
    const pageItem = ratings.find(r => r.outputKind === 'blog-post');
    const cardItem = ratings.find(r => r.outputKind === 'card');
    assert.ok(pageItem && cardItem);
    assert.equal(pageItem.vote, 'up');
    assert.equal(pageItem.word, 'concret');
    assert.equal(pageItem.version, '1');
    assert.equal(pageItem.noteId, ratingReviewId(pageVote));
    assert.equal(cardItem.vote, 'down');
    assert.equal(cardItem.word, 'flou');

    // Deterministic rating UUIDs pass FeedbackReviewWriteSchema and writeSummary!
    const writeBody = {
      day: '2026-11-27',
      causes: [{ line: 'Reviewed two output ratings.', outcome: 'no-change' as const, noteIds: ratings.map(r => r.noteId) }],
    };
    assert.equal(FeedbackReviewWriteSchema.safeParse(writeBody).success, true);
    const done = b.service.feedbackReviews.writeSummary(writeBody, () => false);
    assert.equal(done.outcome, 'done');

    // Next night does not re-emit already-taken ratings.
    now += 86400_000;
    const nextRun = await routine.tick();
    assert.equal(nextRun?.outcome, 'empty');
  } finally {
    b.close();
  }
});

test('#605 privacy: private cards are excluded from board_examples and evening review, keeping counts only', async () => {
  const b = makeBoard();
  try {
    const publicCard = b.service.attention.ask(caller, { requestId: randomUUID(), question: 'Public card question text.' });
    const privateTicketCard = b.service.attention.ask(caller, {
      requestId: randomUUID(),
      document: {
        schema: 'board.question/1', format: 'choose', purpose: 'decision',
        title: "zephyr ticket card title",
        ask: 'Secret ticket card body that must never leak.',
        accepts: { text: true },
        options: [{ id: 'a', label: 'Keep' }, { id: 'b', label: 'Drop' }],
        ticket: { mode: 'design', subject: 'Private topic', goal: 'Check', answerUse: 'Apply', private: true },
      },
    });
    const privateTopCard = b.service.attention.ask(caller, { requestId: randomUUID(), question: 'Top-level private card body.' });
    // Simulate a stored payload carrying top-level private: true as well.
    for (const table of ['input_requests', 'input_revisions'] as const) {
      const col = table === 'input_requests' ? 'id' : 'question_id';
      const row = b.db.db.prepare(`SELECT payload FROM ${table} WHERE ${col}=?`).get(privateTopCard.id) as { payload: string };
      const next = { ...JSON.parse(row.payload), private: true };
      b.db.db.prepare(`UPDATE ${table} SET payload=? WHERE ${col}=?`).run(JSON.stringify(next), privateTopCard.id);
    }

    b.service.outputVotes.record({ kind: 'card', id: publicCard.id, version: '1', vote: 'up', word: 'clair' });
    b.service.outputVotes.record({ kind: 'card', id: privateTicketCard.id, version: '1', vote: 'down', word: 'secret-word-1' });
    b.service.outputVotes.record({ kind: 'card', id: privateTopCard.id, version: '1', vote: 'down', word: 'secret-word-2' });

    // board_examples excludes private cards from examples[] while keeping aggregate counts.
    const examples = await b.service.examples({ kind: 'card' });
    assert.deepEqual(examples.counts, { up: 1, down: 2 });
    assert.equal(examples.examples.length, 1);
    assert.equal(examples.examples[0].id, publicCard.id);
    const serializedExamples = JSON.stringify(examples);
    assert.doesNotMatch(serializedExamples, /zephyr ticket card title|Secret ticket card body|Top-level private card body|secret-word-/);

    // Observer GET on a private card returns 0/0.
    const privObs = await (await b.app.request(`/api/votes?kind=card&id=${encodeURIComponent(privateTicketCard.id)}&version=1&observer=1`)).json();
    assert.deepEqual(privObs.counts, { up: 0, down: 0 });

    // Evening review excludes private cards completely from items (no title, id, or word).
    const now = Date.parse('2026-11-27T22:31:00Z');
    b.service.feedbackReviews.setClock(() => now);
    const items = (include: string[]) => (b.service as unknown as { feedbackReviewItems(include: string[]): Promise<FeedbackReviewItem[]> }).feedbackReviewItems(include);
    const routine = new FeedbackReviewRoutine(b.service.feedbackReviews, { enabled: () => true, editorReady: () => true, items, now: () => now });
    const run = await routine.tick();
    assert.equal(run?.outcome, 'running');
    const rows = b.db.db.prepare("SELECT payload FROM personal_agent_events WHERE role='editor' AND type='feedback-review'").all() as { payload: string }[];
    assert.equal(rows.length, 1);
    assert.doesNotMatch(rows[0].payload, /zephyr ticket card title|Secret ticket card body|Top-level private card body|secret-word-/);
    const payload = JSON.parse(rows[0].payload).payload as FeedbackReviewPayload;
    assert.equal(payload.counts.ratings, 1);
    assert.equal(payload.items.length, 1);
    assert.equal(payload.items[0].kind, 'rating');
    if (payload.items[0].kind === 'rating') assert.equal(payload.items[0].id, publicCard.id);
  } finally {
    b.close();
  }
});

test('#605 + #607 evening review: a changed vote (👍→👎 or a new word) on the same version is reviewed again', async () => {
  const b = makeBoard();
  try {
    const page = b.service.pages.publish({ id: 're-vote-page', title: 'Re-voted page', project: 'master-board', purpose: 'explain', origin: 'work', outputKind: 'blog-post', html: '<article><h1>Body</h1></article>' } as never, pageSource);
    let now = Date.parse('2026-11-27T18:00:00Z');
    b.service.outputVotes.setClock(() => new Date(now).toISOString());
    b.service.feedbackReviews.setClock(() => now);
    const items = (include: string[]) => (b.service as unknown as { feedbackReviewItems(include: string[]): Promise<FeedbackReviewItem[]> }).feedbackReviewItems(include);
    const routine = new FeedbackReviewRoutine(b.service.feedbackReviews, { enabled: () => true, editorReady: () => true, items, now: () => now });

    // Day 1: 👍 concret
    const v1 = b.service.outputVotes.record({ kind: 'blog-post', id: `page:${page.id}`, version: '1', vote: 'up', word: 'concret' }).vote!;
    now = Date.parse('2026-11-27T22:31:00Z');
    const run1 = await routine.tick();
    assert.equal(run1?.outcome, 'running');
    b.service.feedbackReviews.writeSummary({ day: '2026-11-27', causes: [{ line: 'Reviewed initial up vote.', outcome: 'no-change', noteIds: [ratingReviewId(v1)] }] }, () => false);

    // Day 2: unchanged -> empty
    now = Date.parse('2026-11-28T22:31:00Z');
    assert.equal((await routine.tick())?.outcome, 'empty');

    // Day 3: flipped 👍→👎 on the SAME version -> new ratingReviewId -> reviewed again!
    now = Date.parse('2026-11-29T12:00:00Z');
    const v2 = b.service.outputVotes.record({ kind: 'blog-post', id: `page:${page.id}`, version: '1', vote: 'down', word: 'long' }).vote!;
    assert.notEqual(ratingReviewId(v2), ratingReviewId(v1));
    now = Date.parse('2026-11-29T22:31:00Z');
    const run3 = await routine.tick();
    assert.equal(run3?.outcome, 'running');
    assert.deepEqual(run3?.itemIds, [ratingReviewId(v2)]);
    b.service.feedbackReviews.writeSummary({ day: '2026-11-29', causes: [{ line: 'Reviewed flipped down vote.', outcome: 'no-change', noteIds: [ratingReviewId(v2)] }] }, () => false);

    // Day 4: same 👎 vote, new word on the SAME version -> new ratingReviewId -> reviewed again!
    now = Date.parse('2026-11-30T12:00:00Z');
    const v3 = b.service.outputVotes.record({ kind: 'blog-post', id: `page:${page.id}`, version: '1', vote: 'down', word: 'dense' }).vote!;
    assert.notEqual(ratingReviewId(v3), ratingReviewId(v2));
    // Even with the same timestamp, vote/word changes still alter the hash.
    assert.notEqual(ratingReviewId({ ...v3, vote: 'up' }), ratingReviewId(v3));
    assert.notEqual(ratingReviewId({ ...v3, word: 'court' }), ratingReviewId(v3));
    assert.notEqual(ratingReviewId({ ...v3, at: '2026-11-30T12:00:01.000Z' }), ratingReviewId(v3));

    now = Date.parse('2026-11-30T22:31:00Z');
    const run4 = await routine.tick();
    assert.equal(run4?.outcome, 'running');
    assert.deepEqual(run4?.itemIds, [ratingReviewId(v3)]);
  } finally {
    b.close();
  }
});

test('#605 board_mailbox refuses old feedbackReply with FEEDBACK_REPLY_REMOVED', async () => {
  const b = makeBoard();
  try {
    const token = randomBytes(32).toString('hex');
    writeFileSync(b.service.inputCredential.file, JSON.stringify({ url: ORIGIN, token }));
    const feedbackReply = { questionId: 'input:abc', feedbackId: randomUUID(), text: 'Fixed.', rule: 'ask-owner' };

    const res = await b.app.request(`${ORIGIN}/input-api/mailbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        identity: { provider: 'claude', parentSessionId: parent, toolUseId: 'toolu_old_fb' },
        input: { feedbackReply },
      }),
    });
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.code, 'FEEDBACK_REPLY_REMOVED');
    assert.match(json.hint ?? '', /evening review/i);

    await assert.rejects(
      () => b.service.applyInputOperation('mailbox', { feedbackReply }, caller, () => {}),
      (err: unknown) => err instanceof AttentionError && err.code === 'FEEDBACK_REPLY_REMOVED' && /evening review/i.test(err.hint ?? ''),
    );
  } finally {
    b.close();
  }
});

import { pageEndEn } from '../src/i18n/pageEnd.en';
import { pageEndFr } from '../src/i18n/pageEnd.fr';

test('vote feedback placeholder invites tailored explanation in EN and FR', () => {
  assert.match(pageEndEn.voteWord, /Why?/);
  assert.match(pageEndFr.voteWord, /Pourquoi ?/);
});
