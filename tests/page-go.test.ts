import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService, PAGE_GO_AFTER_MS, PAGE_GO_FIRST_RUN } from '../server/service';
import { createApi } from '../server/app';
import { DECIDE_WITHOUT_CARD } from '../server/page-policy';
import { tabOf, type InputRequest } from '../shared/attention';
import { linkedPageIds } from '../shared/page-questions';
import { rawDataInCard } from '../shared/plain-card';

/*
 * #111 checks 6 and 7: a decision page is seen only through a card. Publishing one without a card warns the agent,
 * and after 5 minutes the Inbox shows it as "Waiting for your go". A temp HOME and database; demo: false with agents,
 * the Reader and GitHub off. Nothing touches ~/.claude, ~/.codex or the real Board.
 */
const ORIGIN = 'http://127.0.0.1:47831';
const writer = randomUUID();
const page = { project: 'none', purpose: 'decide', origin: 'work', reason: 'asked', html: '<!doctype html><html><body><h1>Launch review layout</h1><p>Two layouts.</p></body></html>' };

function fixture(existing?: string) {
  const root = existing ?? mkdtempSync(join(tmpdir(), 'page-go-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } }, store);
  service.github.forView = async () => ({ tickets: [], project: {}, statuses: [], fetchedAt: new Date().toISOString(), stale: false }) as never;
  let token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) { token = randomBytes(32).toString('hex'); writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token })); }
  const app = createApi(service);
  // As at service start: the safety net's start is written before any new page.
  service.cleanupStalePageGo();
  const publish = async (input: Record<string, unknown>) => {
    const response = await app.request(`${ORIGIN}/artifact-api/publish`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ source: { provider: 'claude', sessionId: writer, path: null }, input: { ...page, ...input } }) });
    const text = await response.text(); assert.equal(response.status, 200, text); return JSON.parse(text);
  };
  const creator = { sessionId: `claude:${writer}`, parent: writer, toolUseId: 'toolu_synthetic', attribution: 'confirmed-transcript' as const };
  const stop = async () => {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.questionAnswers.shutdown(), service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close();
  };
  return { root, store, service, publish, creator, stop, async close() { await stop(); rmSync(root, { recursive: true, force: true }); } };
}
const nets = (service: BoardService) => service.attention.list().filter(r => r.pageGo);
const card = (pageId: string) => ({ schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Pick a launch layout', ask: 'Which layout ships?',
  accepts: { text: true }, context: [{ type: 'text', md: `See [the page](http://127.0.0.1:47831/artifacts/${pageId}).` }] });

test('#111 check 6: a decision page without a card returns the warning; with a card it does not', async () => {
  const f = fixture();
  try {
    const first = await f.publish({ title: 'Launch review layout' });
    assert.ok(first.warnings?.includes(DECIDE_WITHOUT_CARD));
    assert.match(DECIDE_WITHOUT_CARD, /^Owner will not see this\. Post a card with board_ask_ticket that links this page\./);
    // An explanation page gets no such warning.
    const explain = await f.publish({ title: 'How the launch queue works', purpose: 'explain' });
    assert.ok(!(explain.warnings ?? []).includes(DECIDE_WITHOUT_CARD));
    // Once a card links the page, a republish is not warned.
    f.service.attention.ask(f.creator, { requestId: randomUUID(), document: card(first.id) });
    const again = await f.publish({ id: first.id, title: 'Launch review layout', html: page.html.replace('Two', 'Three') });
    assert.equal(again.version, 2);
    assert.ok(!(again.warnings ?? []).includes(DECIDE_WITHOUT_CARD));
  } finally { await f.close(); }
});

test('#111 check 7: after 5 minutes a decision page with no card shows once in the Inbox; its answer goes to the creator; a real card replaces it', async () => {
  const f = fixture();
  try {
    const published = await f.publish({ title: 'Launch review layout' });
    const created = Date.parse(f.service.pages.get(published.id).createdAt);
    assert.deepEqual(f.service.sweepPageGo(created + PAGE_GO_AFTER_MS - 1000), [], 'not before 5 minutes');
    const [id] = f.service.sweepPageGo(created + PAGE_GO_AFTER_MS + 1000);
    assert.ok(id);
    assert.deepEqual(f.service.sweepPageGo(created + PAGE_GO_AFTER_MS + 60_000), [], 'one item, never asked twice');
    const net = f.service.attention.get(id);
    assert.equal(tabOf(net), 'owe');
    assert.equal(net.document?.title, 'Ton go sur une page');
    assert.deepEqual(rawDataInCard(net.document), [], '#610: no raw data in the card the Board writes');
    assert.deepEqual(net.pageGo, { pageId: published.id, version: 1 });
    assert.equal(net.asker.sessionId, `claude:${writer}`, 'asked for the page creator');
    assert.deepEqual(linkedPageIds(net), [published.id], 'the Inbox opens the page beside the card');
    assert.equal(net.importance, 'important');
    assert.equal(f.service.pageHasCard(published.id), false, 'the safety net is not the agent card');
    // His free-text answer goes to the creator session through the normal answer delivery.
    const answered = f.service.attention.answer(id, { requestId: randomUUID(), revision: net.revision, contentHash: net.contentHash, route: 'tool-response', text: 'Go with layout two.' });
    assert.equal(answered.answer?.deliveredTo, `claude:${writer}`);
    const delivery = f.service.store.db.prepare('SELECT payload FROM question_answer_deliveries WHERE question_id=?').get(id) as { payload: string } | undefined;
    assert.equal(JSON.parse(delivery!.payload).target, `claude:${writer}`);

    // A second page: the creator posts a real card before he answers. The card replaces the safety net.
    const second = await f.publish({ title: 'Launch review colours' });
    const [secondNet] = f.service.sweepPageGo(Date.parse(f.service.pages.get(second.id).createdAt) + PAGE_GO_AFTER_MS + 1000);
    assert.ok(secondNet);
    const real = f.service.attention.ask(f.creator, { requestId: randomUUID(), document: card(second.id) });
    const forPage = (pageId: string) => f.service.attention.list().filter((r: InputRequest) => tabOf(r) === 'owe' && linkedPageIds(r).includes(pageId));
    assert.deepEqual(forPage(second.id).map(r => r.id), [real.id], 'one item, not two');
    assert.throws(() => f.service.attention.get(secondNet), /REQUEST_NOT_FOUND/);
    assert.deepEqual(f.service.sweepPageGo(Date.now() + 60 * 60_000), [], 'a page with a card never gets a safety net again');
    // An answered safety net stays: his answer is kept.
    assert.equal(nets(f.service).length, 1);
    assert.equal(nets(f.service)[0].answer?.text, 'Go with layout two.');
  } finally { await f.close(); }
});

/*
 * Live defect after #206: the first sweep on the installed Board asked about old decision pages from earlier days.
 * The safety net now covers only pages first published after it started, and a one-time cleanup removes the stale cards.
 */

test('#111 cutoff: an old decision page never gets a card; a new one gets one after 5 minutes', async () => {
  const f = fixture();
  try {
    const start = Date.parse(f.service.pageGoStart());
    // A decision page first published before the start (an older day).
    const old = f.service.pages.publish({ id: 'old-launch-choice', title: 'Old launch choice', project: 'none', purpose: 'decide', origin: 'work', html: '<p>Old.</p>' } as never,
      { provider: 'claude', sessionId: writer, path: null }, new Date(start - 24 * 60 * 60_000));
    assert.ok(Date.parse(f.service.pages.get(old.id).createdAt) < start);
    const fresh = await f.publish({ title: 'Launch review layout' });
    const asked = f.service.sweepPageGo(Date.parse(f.service.pages.get(fresh.id).createdAt) + PAGE_GO_AFTER_MS + 1000);
    assert.equal(asked.length, 1);
    assert.deepEqual(f.service.attention.get(asked[0]).pageGo?.pageId, fresh.id);
    assert.deepEqual(nets(f.service).map(r => r.pageGo!.pageId), [fresh.id], 'the old page gets nothing');
    // The start is written once and kept.
    assert.equal(f.service.pageGoStart(Date.now() + 86_400_000), new Date(start).toISOString());
  } finally { await f.close(); }
});

test('#111 cleanup: removes only unanswered safety-net cards of pages before the start; keeps answered and normal cards; runs once', async () => {
  // An install where #206 already ran: the old sweep left cards for old pages. Simulate it on a database with no start row.
  const root = mkdtempSync(join(tmpdir(), 'page-go-'));
  const before = Date.parse(PAGE_GO_FIRST_RUN) - 3 * 86_400_000;
  let ids: { stale: string; answered: string; normal: string; after: string };
  {
    const f = fixture(root);
    // Drop the start row that the fixture wrote, as on the install before this fix.
    f.store.db.exec("DELETE FROM page_go_state");
    const source = { provider: 'claude' as const, sessionId: writer, path: null };
    const publishAt = (id: string, at: number) => f.service.pages.publish({ id, title: `Launch ${id}`, project: 'none', purpose: 'decide', origin: 'work', html: `<p>${id}</p>` } as never, source, new Date(at));
    const ask = (id: string) => f.service.attention.askPageGo({ page: { id, title: `Launch ${id}`, version: 1 }, creator: `claude:${writer}`, observedAt: PAGE_GO_FIRST_RUN });
    publishAt('stale-one', before); publishAt('answered-one', before); publishAt('normal-one', before);
    publishAt('after-one', Date.parse(PAGE_GO_FIRST_RUN) + 60 * 60_000);
    const stale = ask('stale-one')!, answeredNet = ask('answered-one')!, after = ask('after-one')!;
    f.service.attention.answer(answeredNet.id, { requestId: randomUUID(), revision: answeredNet.revision, contentHash: answeredNet.contentHash, route: 'tool-response', text: 'Go.' });
    const normal = f.service.attention.ask(f.creator, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Pick a launch date', ask: 'Which date?', accepts: { text: true } } });
    ids = { stale: stale.id, answered: answeredNet.id, normal: normal.id, after: after.id };
    await f.stop();
  }
  // The next start: the start row is written from the existing cards, then the cleanup runs once.
  const f = fixture(root);
  try {
    assert.equal(f.service.pageGoStart(), PAGE_GO_FIRST_RUN, 'an install that already ran starts at the first run');
    assert.throws(() => f.service.attention.get(ids.stale), /REQUEST_NOT_FOUND/, 'the stale unanswered card is gone');
    assert.equal(f.service.attention.get(ids.answered).answer?.text, 'Go.', 'an answered card stays');
    assert.ok(f.service.attention.get(ids.normal), 'a normal card stays');
    assert.ok(f.service.attention.get(ids.after).pageGo, 'a card for a page after the start stays');
    const recorded = f.store.db.prepare("SELECT value FROM page_go_state WHERE key='cleanup-1'").get() as { value: string };
    assert.equal(JSON.parse(recorded.value).removed, 1);
    // Idempotent: a new stale card made afterwards is not touched by a second run.
    f.service.pages.publish({ id: 'stale-two', title: 'Launch stale-two', project: 'none', purpose: 'decide', origin: 'work', html: '<p>2</p>' } as never,
      { provider: 'claude', sessionId: writer, path: null }, new Date(before));
    const late = f.service.attention.askPageGo({ page: { id: 'stale-two', title: 'Launch stale-two', version: 1 }, creator: `claude:${writer}`, observedAt: new Date().toISOString() })!;
    assert.deepEqual(f.service.cleanupStalePageGo(), [], 'the cleanup runs once');
    assert.ok(f.service.attention.get(late.id));
    // And the sweep never asks about the old pages again.
    assert.deepEqual(f.service.sweepPageGo(Date.now() + 86_400_000), []);
  } finally { await f.close(); }
});

test('#111 cleanup is one transaction: a failure keeps every card and the marker absent; the next start retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'page-go-'));
  const before = Date.parse(PAGE_GO_FIRST_RUN) - 3 * 86_400_000;
  let ids: string[];
  {
    const f = fixture(root);
    f.store.db.exec("DELETE FROM page_go_state");
    for (const id of ['stale-a', 'stale-b']) f.service.pages.publish({ id, title: `Launch ${id}`, project: 'none', purpose: 'decide', origin: 'work', html: `<p>${id}</p>` } as never,
      { provider: 'claude', sessionId: writer, path: null }, new Date(before));
    ids = ['stale-a', 'stale-b'].map(id => f.service.attention.askPageGo({ page: { id, title: `Launch ${id}`, version: 1 }, creator: `claude:${writer}`, observedAt: PAGE_GO_FIRST_RUN })!.id);
    // The second delete fails, as a SQLite error would.
    const remove = f.service.attention.removeOpenPageGo.bind(f.service.attention);
    let calls = 0;
    f.service.attention.removeOpenPageGo = (id: string) => { if (++calls === 2) throw Object.assign(new Error('SQLITE_BUSY'), { code: 'ERR_SQLITE_ERROR' }); return remove(id); };
    assert.throws(() => f.service.cleanupStalePageGo(), /SQLITE_BUSY/);
    for (const id of ids) assert.ok(f.service.attention.get(id).pageGo, 'both cards are kept after the rollback');
    assert.equal(f.store.db.prepare("SELECT 1 FROM page_go_state WHERE key='cleanup-1'").get(), undefined, 'no marker');
    f.service.attention.removeOpenPageGo = remove;
    await f.stop();
  }
  // The next start retries and removes both.
  const f = fixture(root);
  try {
    for (const id of ids) assert.throws(() => f.service.attention.get(id), /REQUEST_NOT_FOUND/);
    assert.equal(JSON.parse((f.store.db.prepare("SELECT value FROM page_go_state WHERE key='cleanup-1'").get() as { value: string }).value).removed, 2);
  } finally { await f.close(); }
});

test('#610 follow-up: a page title with raw data is replaced; « Pas encore » needs a note', async () => {
  const f = fixture();
  try {
    const published = await f.publish({ title: 'Owner: see plan.md:12 at 16:16 UTC' });
    const [id] = f.service.sweepPageGo(Date.parse(f.service.pages.get(published.id).createdAt) + PAGE_GO_AFTER_MS + 1000);
    const net = f.service.attention.get(id);
    assert.deepEqual(rawDataInCard(net.document), []);
    assert.match(net.document!.ask, /^Une page d’un agent attend ta décision\./);
    assert.equal(net.document!.options!.find(o => o.id === 'not-yet')?.needsNote, true);
    const base = { revision: net.revision, contentHash: net.contentHash, route: 'tool-response' as const };
    assert.throws(() => f.service.attention.answer(id, { ...base, requestId: randomUUID(), choice: 'not-yet' }), /NOTE_REQUIRED/);
    assert.throws(() => f.service.attention.answer(id, { ...base, requestId: randomUUID(), choice: 'not-yet', text: '   ' }), /NOTE_REQUIRED/);
    const ok = f.service.attention.answer(id, { ...base, requestId: randomUUID(), choice: 'not-yet', text: 'Shorter intro.' });
    assert.equal(ok.answer?.choice, 'not-yet');
  } finally { await f.close(); }
});
