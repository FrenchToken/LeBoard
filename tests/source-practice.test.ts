import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SourceLibrary } from '../server/sources';
import { SourcePractice, PracticeError } from '../server/source-practice';
import { Nouveau, observerNouveau, type NouveauSources } from '../server/nouveau';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

/* #445 practice rows. Synthetic sources and values only; a temporary learning folder and database. */
const ID = '2026-01-01-sample-lab-post-on-verification';
const TEXT = [
  'If a change can modify the check that judges it, the check is broken.',
  'Run the grader in a clean sandbox before every review.',
  'Write the rule down where the reviewer can read it.',
  'A review of a small change needs no ceremony.',
  'Plan the week on Monday.',
].join('\n\n');
const rows = [
  { section: 'Judge', quote: 'If a change can modify the check that judges it, the check is broken.', ourRule: 'The skill and its outputs change in one session.', match: 'differs', weDo: 'We edit the check and the output together.' },
  { section: 'Sandbox', quote: 'Run the grader in a clean sandbox before every review.', ourRule: null, match: 'none', weDo: null },
  { section: 'Write rules', quote: 'Write the rule down where the reviewer can read it.', ourRule: 'Rules live in skills.', match: 'same', weDo: 'Same.' },
  { section: 'Small', quote: 'A review of a small change needs no ceremony.', ourRule: 'We review small changes too.', match: 'partly', weDo: 'We keep a short review.' },
  { section: 'Invented', quote: 'This sentence is not in the source at all.', ourRule: 'x', match: 'differs', weDo: 'y' },
  { section: 'Planning', quote: 'Plan the week on Monday.', ourRule: 'z', match: 'differs', weDo: 'We plan on Sunday.' },
];
function learning(file: unknown = { publisher: 'Sample Lab', rows }) {
  const root = mkdtempSync(join(tmpdir(), 'practice-'));
  const dir = join(root, 'knowledge', 'sources', ID);
  mkdirSync(join(dir, 'versions'), { recursive: true });
  const sha = createHash('sha256').update(TEXT).digest('hex');
  writeFileSync(join(dir, 'versions', `${sha}.md`), TEXT);
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ id: ID, title: 'Sample lab post on verification', kind: 'post', url: 'https://example.com/post', author: 'Sample Lab Team', current: sha, versions: [{ sha256: sha, file: `versions/${sha}.md` }] }));
  writeFileSync(join(dir, 'practice.json'), JSON.stringify(file));
  return { root, library: new SourceLibrary(() => root), dir, close: () => rmSync(root, { recursive: true, force: true }) };
}
const HEADERS = { 'content-type': 'application/json', origin: 'http://127.0.0.1:47831', 'x-master-board-action': 'local' };
const at = (n: number) => new Date(Date.parse('2026-11-19T10:00:00Z') + n * 60_000);

test('#445 import: every valid row is stored once, a re-import adds none, and the file never overwrites his decision', () => {
  const l = learning();
  try {
    let now = 0;
    const practice = new SourcePractice(new DatabaseSync(':memory:'), () => at(now++));
    assert.deepEqual(practice.importAll(l.library), { sources: 1, added: 6, updated: 0, skipped: 0 });
    assert.deepEqual(practice.importAll(l.library), { sources: 1, added: 0, updated: 6, skipped: 0 });
    assert.equal(practice.all().length, 6);
    const judge = practice.all().find(row => row.section === 'Judge')!;
    assert.equal(judge.publisher, 'Sample Lab');
    assert.equal(judge.quote, rows[0].quote, 'the quote is stored exactly');
    assert.equal(judge.found, true);
    assert.equal(practice.all().find(row => row.section === 'Invented')!.found, false, 'a quote the source does not hold is marked');
    practice.decide(judge.id, { decision: 'declined' });
    practice.importAll(l.library);
    assert.equal(practice.get(judge.id)!.decision, 'declined', 'a re-import keeps his decision');
  } finally { l.close(); }
});

test('#445 search: « review » returns the rows where we differ or have no rule first, each with its quote and source link', () => {
  const l = learning();
  try {
    const practice = new SourcePractice(new DatabaseSync(':memory:'));
    practice.importAll(l.library);
    const found = practice.search({ query: 'review' });
    assert.equal(found.kind, 'practice');
    const order = found.rows.map(row => row.match);
    assert.deepEqual(order, [...order].sort((a, b) => ['differs', 'none', 'partly', 'same'].indexOf(a) - ['differs', 'none', 'partly', 'same'].indexOf(b)));
    assert.deepEqual(order.slice(0, 2), ['differs', 'none'], 'the rows we differ on or have no rule for come first');
    assert.ok(found.rows.every(row => row.quote && row.url.startsWith(`/sources/${ID}#q=`) && row.sourceTitle));
    assert.ok(!found.rows.some(row => row.section === 'Planning'), 'an unrelated row is not returned');
    assert.equal(practice.search({ topics: ['check'] }).rows.some(row => row.section === 'Sandbox'), true, 'a topic reaches its family');
    assert.equal(practice.search({}).rows.length, 6, 'no query: every row');
  } finally { l.close(); }
});

test('#445 touch, line, decide: one line per touched row; Ignorer removes it; a second touch does not bring it back', () => {
  const l = learning();
  try {
    let now = 0;
    const practice = new SourcePractice(new DatabaseSync(':memory:'), () => at(now++));
    practice.importAll(l.library);
    assert.deepEqual(practice.lines(), [], 'a search without touch raises nothing');
    practice.search({ topics: ['review'] });
    assert.deepEqual(practice.lines(), []);
    practice.search({ topics: ['review'], touch: true });
    const lines = practice.lines();
    assert.deepEqual(lines.map(row => row.section).sort(), ['Judge', 'Sandbox'], 'only differs or none, and only quotes the source holds');
    const first = lines[0].touchedAt;
    practice.search({ topics: ['review'], touch: true });
    assert.equal(practice.get(lines[0].id)!.touchedAt, first, 'the first touch time stays');
    practice.decide(lines[0].id, { decision: 'declined' });
    assert.equal(practice.lines().length, 1);
    practice.search({ topics: ['review'], touch: true });
    assert.equal(practice.lines().length, 1, 'a declined row never surfaces again');
    assert.throws(() => practice.decide(lines[0].id, { decision: 'adopted', words: 'x' }), (e: unknown) => e instanceof PracticeError && e.code === 'PRACTICE_ALREADY_DECIDED');
    assert.throws(() => practice.decide(lines[1].id, { decision: 'partly' }), /words/i);
    const adopted = practice.decide(lines[1].id, { decision: 'partly', words: 'Only the sandbox part.' });
    assert.deepEqual([adopted.decision, adopted.words], ['partly', 'Only the sandbox part.']);
    assert.deepEqual(practice.lines(), []);
    assert.equal(practice.search({ topics: ['review'], touch: true }).rows.find(row => row.id === lines[1].id)!.words, 'Only the sandbox part.', 'an agent reads his words');
  } finally { l.close(); }
});

test('#445 import accepts a bare array, skips malformed rows and a file that is not rows', () => {
  const l = learning(rows.slice(0, 2).concat([{ section: 'Bad', quote: '', match: 'maybe' } as never]));
  try {
    const practice = new SourcePractice(new DatabaseSync(':memory:'));
    assert.deepEqual(practice.importAll(l.library), { sources: 1, added: 2, updated: 0, skipped: 1 });
  } finally { l.close(); }
  const none = learning({ unrelated: true });
  try { assert.deepEqual(new SourcePractice(new DatabaseSync(':memory:')).importAll(none.library), { sources: 0, added: 0, updated: 0, skipped: 0 }); } finally { none.close(); }
});

test('#445 Nouveau: a touched row is one « pour toi » line quoted exactly; the decision removes it; observer mode hides a private one', () => {
  const l = learning();
  try {
    const practice = new SourcePractice(new DatabaseSync(':memory:'), () => at(1));
    practice.importAll(l.library);
    practice.search({ topics: ['review'], touch: true });
    const nouveau = new Nouveau(new DatabaseSync(':memory:'), () => at(5));
    const sources = (): NouveauSources => ({ asked: [], cards: [], entries: [], deliveries: [], doneReads: {}, assignments: [], projects: [], practice: practice.lines() });
    const view = nouveau.snapshot(sources());
    const line = view.items.find(item => item.kind === 'practice' && item.practice?.quote === rows[0].quote)!;
    assert.deepEqual([line.title, line.forYou, line.action, line.practice!.weDo, line.practice!.source], [rows[0].quote, true, 'practice', rows[0].weDo, 'Sample lab post on verification']);
    assert.equal(view.items.filter(item => item.kind === 'practice').length, 2);
    practice.decide(line.practice!.id, { decision: 'declined' });
    assert.equal(nouveau.snapshot(sources()).items.filter(item => item.kind === 'practice').length, 1);
  } finally { l.close(); }
  const hidden = learning({ publisher: 'Sample Lab', rows: [{ ...rows[0], weDo: 'Secret words here' }] });
  try {
    const practice = new SourcePractice(new DatabaseSync(':memory:'), () => at(1));
    practice.importAll(hidden.library); practice.search({ topics: ['check'], touch: true });
    const nouveau = new Nouveau(new DatabaseSync(':memory:'), () => at(5));
    const view = nouveau.snapshot({ asked: [], cards: [], entries: [], deliveries: [], doneReads: {}, assignments: [], projects: [], practice: practice.lines() });
    const seen = observerNouveau({ ...view, items: view.items.map(item => ({ ...item, private: true })) }).items[0];
    assert.deepEqual([seen.title, seen.url, seen.practice], ['', '', undefined]);
  } finally { hidden.close(); }
});

test('#445 API: GET /api/practice searches, POST decide records his words, the tool route refuses an unproven caller, an observer cannot decide', async () => {
  const l = learning();
  const dir = mkdtempSync(join(tmpdir(), 'practice-api-'));
  const store = new BoardStore(join(dir, 'board.sqlite'));
  const service = new BoardService({ home: dir, dataDir: dir, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: l.root, agentsEnabled: false, reader: { enabled: false } } } }, store);
  const app = createApi(service);
  try {
    const search = await (await app.request('http://127.0.0.1:47831/api/practice?q=review')).json() as { kind: string; rows: { id: string; match: string }[] };
    assert.equal(search.kind, 'practice');
    assert.equal(search.rows[0].match, 'differs');
    const id = search.rows[0].id;
    const bad = await app.request(`http://127.0.0.1:47831/api/practice/${encodeURIComponent(id)}/decide`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ decision: 'adopted' }) });
    assert.equal(bad.status, 400);
    const observed = await app.request(`http://127.0.0.1:47831/api/practice/${encodeURIComponent(id)}/decide?observer=1`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ decision: 'declined' }) });
    assert.equal(observed.status, 403);
    const ok = await app.request(`http://127.0.0.1:47831/api/practice/${encodeURIComponent(id)}/decide`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ decision: 'adopted', words: 'Take all of it.' }) });
    assert.equal(ok.status, 200);
    assert.equal(service.practice.get(id)!.decision, 'adopted');
    const again = await app.request(`http://127.0.0.1:47831/api/practice/${encodeURIComponent(id)}/decide`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ decision: 'declined' }) });
    assert.equal(again.status, 409);
    const nouveau = await (await app.request('http://127.0.0.1:47831/api/nouveau')).json() as { items: { kind: string }[] };
    assert.equal(nouveau.items.some(item => item.kind === 'practice'), false, 'nothing was touched, so nothing surfaces');
  } finally {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.questionAnswers.shutdown(), service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(dir, { recursive: true, force: true }); l.close();
  }
});

test('#445 the board_practice tool is listed, installed and repaired like the other Board tools', async () => {
  const { practiceTool } = await import('../scripts/practice-tools.mjs');
  const { INPUT_TOOL_NAMES } = await import('../scripts/install-input-tools.mjs');
  const { boardToolSchema, boardTools } = await import('../scripts/board-tools.mjs');
  assert.equal(practiceTool.name, 'board_practice');
  assert.ok(INPUT_TOOL_NAMES.includes('board_practice'));
  assert.ok(boardTools().some((tool: { name: string }) => tool.name === 'board_practice'));
  assert.ok(boardToolSchema('board_practice'));
});

test('#445 cap: at most 3 lines per Paris day, differs first; the next day brings 3 more', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ section: `Check ${i}`, quote: `Plan the week on Monday.`, ourRule: 'x', match: i < 6 ? 'differs' : 'none', weDo: 'y' }));
  const l = learning({ publisher: 'Sample Lab', rows: many });
  try {
    let day = 0;
    const practice = new SourcePractice(new DatabaseSync(':memory:'), () => new Date(Date.parse('2026-11-19T10:00:00Z') + day * 86_400_000 + 60_000));
    practice.importAll(l.library);
    practice.search({ topics: ['check'], touch: true });
    practice.search({ topics: ['check'], touch: true });
    assert.equal(practice.lines().length, 3, 'two touches the same day: 3 lines');
    assert.ok(practice.lines().every(row => row.match === 'differs'));
    day = 1;
    practice.search({ topics: ['check'], touch: true });
    assert.equal(practice.lines().length, 6, 'the next day: 3 more');
  } finally { l.close(); }
});
