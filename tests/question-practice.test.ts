import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { lastSeenOf, practiceProblem, PRACTICE_NEEDS_PAGE, PRACTICE_NO_CONTEXT, PRACTICE_TUTOR_ONLY, type PracticeContext } from '../server/question-practice';
import { isPracticeDocument, practiceLine, seenAgo } from '../shared/practice';
import { ticketDocument } from '../scripts/ticket-question.mjs';
import { MIN_SCREEN_BOXES, PICTURE_FIDELITY } from '../server/question-live';
import type { NativeDocument } from '../shared/native-documents';

// #350: synthetic pages, documents and cards only; no real data dir, no native session.
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const PAGE = `<!doctype html><html><body><h1>Rubric grading</h1><p>A grader reads each rubric line and gives it points.</p>
<section data-mb-step="score"><svg data-mb-fidelity="drawing" data-mb-why="The eight rubric lines as marks, before any grade" viewBox="0 0 400 200"><rect width="80" height="40"/></svg><p>Which score does this answer get?</p></section>
<section data-mb-step="bare"><p>Only words here.</p></section>
<section data-mb-step="chips"><img data-mb-fidelity="real" src="${PNG}" alt="The rubric"><button data-mb-chip="r1">Rubric line</button></section></body></html>`;
const NO_TEXT_PAGE = `<!doctype html><html><body><section data-mb-step="score"><svg data-mb-fidelity="drawing" data-mb-why="The eight rubric lines as marks, before any grade" viewBox="0 0 400 200"><rect width="80" height="40"/></svg></section></body></html>`;
const DOC: NativeDocument = { schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'heading', id: 'grade', level: 2, text: 'Grade one answer' },
  { type: 'image', id: 'rubric', src: 'media/rubric.svg', width: 800, height: 400, alt: 'Eight rubric lines' },
  { type: 'text', id: 'how', markdown: 'The grader marks each line met or not met.' },
  { type: 'question', id: 'ask', questionId: 'score' },
  { type: 'heading', id: 'early', level: 2, text: 'Asked too early' },
  { type: 'image', id: 'rubric2', src: 'media/rubric.svg', width: 800, height: 400, alt: 'Eight rubric lines' },
  { type: 'question', id: 'ask2', questionId: 'score2' },
  { type: 'text', id: 'late', markdown: 'The explanation comes after the question.' },
  { type: 'heading', id: 'prose', level: 2, text: 'Prose first' },
  { type: 'text', id: 'p1', markdown: 'Words before any figure.' },
  { type: 'heading', id: 'busy', level: 2, text: 'A variant with a mechanism' },
  { type: 'image', id: 'obj', src: 'media/rubric.svg', width: 800, height: 400, alt: 'The object' },
  { type: 'image', id: 'mech', src: 'media/rubric.svg', width: 800, height: 400, alt: 'The mechanism' },
] } as unknown as NativeDocument;

const practice = (extra: Record<string, unknown> = {}) => ({ course: { id: 'HealthBench', lesson: 'From rubric to score', step: 'rubric-to-score' }, kind: 'new',
  sizeOfAnswer: 'a score and one sentence', minutes: 6, capabilityId: 'evals:rubric-to-score', taskId: 'hb-rubric-score-n1', sealed: true, ...extra });
const card = (link: string | null, p: Record<string, unknown> | null = practice(), extra: Record<string, unknown> = {}) => ({ document: {
  schema: 'board.question/1', format: 'open', purpose: 'practice', title: 'Score one graded answer', ask: 'Which score does this answer get, and why?',
  ...(link ? { comesFrom: `The HealthBench course, lesson 2: http://127.0.0.1:47831${link}` } : {}), accepts: { text: true }, ...(p ? { practice: p } : {}), ...extra } });
const ctx = (over: Partial<PracticeContext> = {}): PracticeContext => ({ role: 'tutor', page: id => ({ rubric: PAGE, plain: NO_TEXT_PAGE } as Record<string, string>)[id] ?? null,
  document: id => id === 'course' ? DOC : null, attempts: () => [], lastSeen: () => null, now: Date.parse('2026-11-17T20:00:00Z'), ...over });
const refused = (input: ReturnType<typeof card>, c = ctx()) => practiceProblem(input, c);

test('practice cards: who counts as practice', () => {
  assert.ok(isPracticeDocument({ purpose: 'practice' }));
  assert.ok(isPracticeDocument({ purpose: 'practice', ticket: { stakes: 'participation', mode: 'understand' } }));
  assert.equal(isPracticeDocument({ purpose: 'decision' }), false, 'a decision is not practice');
  assert.equal(isPracticeDocument({ purpose: 'practice', ticket: { stakes: 'blocker', mode: 'design' } }), false, 'a ticket blocker is not practice');
  // #395: understand and build are practice whatever learning or stakes say; design stays exempt.
  assert.ok(isPracticeDocument({ purpose: 'practice', learning: 'none', ticket: { stakes: 'participation', mode: 'understand' } }), 'understand with learning none');
  assert.ok(isPracticeDocument({ purpose: 'practice', learning: 'none', ticket: { stakes: 'participation', mode: 'build' } }), 'build with learning none');
  assert.ok(isPracticeDocument({ purpose: 'practice', ticket: { stakes: 'blocker', mode: 'build' } }), 'a build blocker is a contradiction, treated as practice');
  assert.equal(isPracticeDocument({ purpose: 'practice', learning: 'none', ticket: { stakes: 'participation', mode: 'design' } }), false, 'design stays exempt');
  assert.equal(isPracticeDocument({ action: 'x', ticket: { mode: 'understand' } } as never), false, 'a card with an action is never practice');
  assert.equal(isPracticeDocument({ purpose: 'practice', ticket: { stakes: 'participation', mode: 'design' } }), false, 'a Design request is not practice');
  assert.equal(isPracticeDocument({ purpose: 'practice', learning: 'none' }), false, 'no learning: not practice');
  assert.equal(isPracticeDocument({ purpose: 'practice', learning: 'none', practice: {} }), true, 'practice fields always make it practice');
  assert.equal(isPracticeDocument({ purpose: 'practice', action: 'calendar-access' }), false);
});

test('the guard refuses a bare practice card and accepts a page with its course', () => {
  // Only the Tutor posts practice.
  const coach = refused(card('/artifacts/rubric#score'), ctx({ role: 'coach' }));
  assert.equal(coach?.code, PRACTICE_TUTOR_ONLY); assert.match(coach!.error, /Only the Tutor posts practice\. Send the Tutor the real case \(what happened, the object, what he would learn\); do not ask him yourself\./); assert.doesNotMatch(coach!.error, /live/); assert.match(coach!.error, /cours/);
  assert.equal(refused(card('/artifacts/rubric#score'), ctx({ role: null }))?.code, PRACTICE_TUTOR_ONLY);
  // Bare text: no page, a page without step, a page that does not exist.
  const bare = refused(card(null, null));
  assert.equal(bare?.code, PRACTICE_NEEDS_PAGE); assert.match(bare!.error, /lives in a course page/); assert.match(bare!.error, /cours/);
  assert.match(refused(card('/artifacts/rubric'))!.error, /no step of it/);
  const onlyChip = refused(card(null, practice({ kind: 'reprise', recalls: [{ ref: 'http://127.0.0.1:47831/artifacts/rubric#score', label: 'rubric lines' }] })));
  assert.equal(onlyChip?.code, PRACTICE_NEEDS_PAGE, 'a recall chip is not the page the card opens');
  assert.match(refused(card('/artifacts/missing#score'))!.error, /does not exist/);
  assert.match(refused(card('/bibliotheque/nope#grade'))!.error, /not a native document/);
  // A page at a step, but no course reference.
  const noCourse = refused(card('/artifacts/rubric#score', null));
  assert.equal(noCourse?.code, PRACTICE_NO_CONTEXT); assert.match(noCourse!.error, /no practice fields/);
  const partial = refused(card('/artifacts/rubric#score', practice({ course: { id: 'HealthBench' }, minutes: 25, sealed: false })));
  assert.match(partial!.error, /practice\.course\.lesson/); assert.match(partial!.error, /practice\.minutes/); assert.match(partial!.error, /practice\.sealed/);
  // Accepted: a Board page and a native document, each at a step that starts with a figure.
  assert.equal(refused(card('/artifacts/rubric#score')), null);
  assert.equal(refused(card('/bibliotheque/course#grade')), null);
  // Decisions and non-practice cards are unaffected, even with no page.
  assert.equal(practiceProblem({ document: { purpose: 'decision', title: 'x', ask: 'y' } }, ctx({ role: null })), null);
  assert.equal(practiceProblem({ document: { purpose: 'practice', ticket: { stakes: 'participation', mode: 'design' } } }, ctx({ role: null })), null);
  assert.equal(practiceProblem({ question: 'Did your mail connect?' }, ctx({ role: null })), null);
});

test('the step starts with a figure, a new step explains first, and chips live only on a reprise', () => {
  assert.match(refused(card('/artifacts/rubric#bare'))!.error, /holds no figure/);
  assert.match(refused(card('/artifacts/rubric#nope'))!.error, /no data-mb-step="nope"/);
  assert.match(refused(card('/artifacts/plain#score'))!.error, /kind new: no explanation/);
  assert.match(refused(card('/bibliotheque/course#prose'))!.error, /first block after heading "prose" is text, not a figure/);
  assert.match(refused(card('/bibliotheque/course#early'))!.error, /question block comes before the explanation/);
  assert.match(refused(card('/bibliotheque/course#missing'))!.error, /no heading "missing"/);
  const chip = { ref: '/artifacts/rubric#score', label: 'a rubric line has points' };
  assert.match(refused(card('/artifacts/rubric#score', practice({ recalls: [chip] })))!.error, /kind new: no recall chips/);
  assert.match(refused(card('/artifacts/rubric#chips'))!.error, /kind new: the region "chips" has recall chips/);
  const answered = ctx({ attempts: () => [{ at: '2026-11-10T09:00:00Z', taskId: 'hb-rubric-score-n1' }], lastSeen: () => '2026-11-16T09:00:00Z' });
  assert.match(refused(card('/artifacts/rubric#score', practice({ kind: 'reprise' })), answered)!.error, /kind reprise: give 1 to 3 recall chips/);
  assert.equal(refused(card('/artifacts/rubric#chips', practice({ kind: 'reprise', recalls: [chip] })), answered), null, 'a reprise may show chips');
  assert.match(refused(card('/artifacts/rubric#score', practice({ kind: 'reprise', recalls: [chip, chip, chip, chip] })), answered)!.error, /1 to 3 recall chips/);
  assert.match(refused(card('/artifacts/rubric#score', practice({ kind: 'variant', taskId: 'n2', recalls: [chip] })), answered)!.error, /kind variant: no recall chips/);
  assert.match(refused(card('/bibliotheque/course#busy', practice({ kind: 'variant', taskId: 'n2' })), answered)!.error, /holds a mechanism/);
});

test('the kind follows what the Board recorded', () => {
  const at = (iso: string, taskId = 'hb-rubric-score-n1') => ctx({ attempts: () => [{ at: iso, taskId }] });
  assert.match(refused(card('/artifacts/rubric#score'), at('2026-11-10T09:00:00Z'))!.error, /kind new, but he answered capability "evals:rubric-to-score" on 2026-11-10: use reprise/);
  const variant = (extra: Record<string, unknown> = {}) => card('/artifacts/rubric#score', practice({ kind: 'variant', taskId: 'hb-rubric-score-n2', ...extra }));
  assert.match(refused(variant())!.error, /no answer is recorded/);
  assert.match(refused(variant(), at('2026-11-17T09:00:00Z'))!.error, /kind variant 11 h after his last answer.*due 24 h after his Send \(2026-11-18T09:00:00\.000Z\)/);
  assert.match(refused(variant(), at('2026-11-05T09:00:00Z'))!.error, /last saw "evals:rubric-to-score" 12 days ago \(more than 7\): use reprise/);
  assert.match(refused(variant({ taskId: 'hb-rubric-score-n1' }), at('2026-11-15T09:00:00Z'))!.error, /reuses taskId/);
  assert.equal(refused(variant(), at('2026-11-15T09:00:00Z')), null, 'two days after his Send, on a new task: a variant');
});

test('lastSeen is the latest of the page opening and his answers about it', () => {
  const seen = { pageSeen: (id: string) => id === 'rubric' ? '2026-11-05T09:00:00Z' : null, documentRead: (id: string) => id === 'course' ? '2026-11-01T09:00:00Z' : null,
    answered: (path: string) => path === '/artifacts/rubric' ? '2026-11-08T09:00:00Z' : null };
  assert.equal(lastSeenOf('http://127.0.0.1:47831/artifacts/rubric#score', seen), '2026-11-08T09:00:00Z');
  assert.equal(lastSeenOf('/bibliotheque/course#grade', seen), '2026-11-01T09:00:00Z');
  assert.equal(lastSeenOf('/artifacts/other', seen), null);
  assert.equal(lastSeenOf('not a link', seen), null);
  const now = Date.parse('2026-11-17T09:00:00Z');
  assert.equal(seenAgo('2026-11-05T09:00:00Z', now), 'seen 12 days ago');
  assert.equal(seenAgo('2026-11-05T09:00:00Z', now, true), 'vu il y a 12 jours');
  assert.equal(seenAgo(null, now), null);
  assert.equal(practiceLine({ ...practice({ kind: 'reprise', recalls: [{ ref: '/artifacts/rubric', label: 'rubric grading' }] }) } as never), 'HealthBench · From rubric to score · recalls: rubric grading · 6 min');
  assert.equal(practiceLine(practice() as never, true), 'HealthBench · From rubric to score · 6 min');
});

test('board_ask_ticket carries practice fields and a native document page', () => {
  const base = { stakes: 'participation', mode: 'understand', subject: 'rubric grading', title: 'Score one graded answer', goal: 'Read a rubric score.', answerUse: 'The Tutor records it.',
    ask: 'Which score does this answer get?', competence: 'core:evals', page: 'http://127.0.0.1:47831/bibliotheque/course#grade' };
  const doc = ticketDocument({ ...base, practice: practice() });
  assert.equal(doc.purpose, 'practice'); assert.deepEqual(doc.practice, practice()); assert.equal(doc.ticket?.page, base.page);
  assert.throws(() => ticketDocument({ ...base, stakes: 'blocker', practice: practice() }), /practice` belongs to a participation card/);
  assert.throws(() => ticketDocument({ ...base, page: 'http://127.0.0.1:47831/elsewhere/x' }), /native document/);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'question-practice-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'X-Master-Board-Input-Version': '2' };
  const tutor = randomUUID(), other = randomUUID();
  // The Tutor's main-agent identity, as the personal-agent registry records it.
  service.personalAgents.db.prepare('INSERT INTO personal_agents VALUES(?,?,?) ON CONFLICT(role) DO UPDATE SET native_id=excluded.native_id').run('tutor', tutor, '{}');
  const project = join(root, '.claude/projects/synthetic');
  mkdirSync(project, { recursive: true });
  const call = (session: string, action: string, input: Record<string, unknown>) => {
    const toolUseId = `toolu_${randomUUID()}`, tool = input.ticket ? 'board_ask_ticket' : 'board_ask_human';
    appendFileSync(join(project, `${session}.jsonl`), JSON.stringify({
      type: 'assistant', sessionId: session, timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__master_board__${tool}`, input }] },
    }) + '\n');
    return app.request(`http://127.0.0.1:47831/input-api/${action}`, { method: 'POST', headers,
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: session, toolUseId }, input }) });
  };
  return { service, tutor, other, root, app, headers,
    publish: (id: string, html: string) => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers,
      body: JSON.stringify({ source: { provider: 'claude', sessionId: tutor, path: null }, input: { id, title: id, html, project: 'learning', origin: 'work', reason: 'question', purpose: 'teach', topics: ['evals'], answers: 'Which score?' } }) }),
    ask: (session: string, input: Record<string, unknown>) => call(session, 'ask', { requestId: randomUUID(), ...input }),
    lastSeen: (ref: string) => app.request(`http://127.0.0.1:47831/api/practice/last-seen?ref=${encodeURIComponent(ref)}`),
    document: (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/artifact-api/document', { method: 'POST', headers,
      body: JSON.stringify({ source: { provider: 'claude', sessionId: tutor }, input }) }),
    close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('the ask route refuses practice cards on the server and leaves decisions alone', async () => {
  const f = fixture();
  try {
    assert.equal((await f.publish('rubric', PAGE)).status, 200);
    const expect = async (session: string, input: Record<string, unknown>, status: number, code: string | null) => {
      const response = await f.ask(session, input), text = await response.text();
      assert.equal(response.status, status, text);
      if (code) assert.equal(JSON.parse(text).code, code);
      else assert.doesNotMatch(text, /PRACTICE/);
    };
    // The 19:03 card: a practice card with no page, from the Coach or any agent.
    await expect(f.other, card(null, null), 403, PRACTICE_TUTOR_ONLY);
    await expect(f.other, card('/artifacts/rubric#score'), 403, PRACTICE_TUTOR_ONLY);
    await expect(f.tutor, card(null, null), 400, PRACTICE_NEEDS_PAGE);
    await expect(f.tutor, card('/artifacts/rubric#score', null), 400, PRACTICE_NO_CONTEXT);
    await expect(f.tutor, card('/artifacts/rubric#score'), 200, null);
    // A ticket practice card goes through the same guard.
    const ticket = { stakes: 'participation', mode: 'understand', subject: 'rubric grading', title: 'Score one graded answer', goal: 'Read a rubric score.', answerUse: 'The Tutor records it.',
      ask: 'Which score does this answer get?', competence: 'core:evals' };
    await expect(f.other, { ticket }, 403, PRACTICE_TUTOR_ONLY);
    // #395: understand and build are practice even with learning none; a non-Tutor cannot escape the guard.
    await expect(f.other, { ticket: { ...ticket, learning: 'none', competence: undefined } }, 403, PRACTICE_TUTOR_ONLY);
    await expect(f.tutor, { ticket }, 400, PRACTICE_NEEDS_PAGE);
    await expect(f.tutor, { ticket: { ...ticket, page: 'http://127.0.0.1:47831/artifacts/rubric#score', practice: practice() } }, 200, null);
    // Decisions and Design requests are unchanged for every agent.
    await expect(f.other, { document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Keep the filter', ask: 'Keep it?', accepts: { text: true },
      options: [{ id: 'keep', label: 'Keep' }, { id: 'drop', label: 'Drop' }] } }, 200, null);
    await expect(f.other, { ticket: { ...ticket, mode: 'design', learning: 'low', competence: undefined } }, 200, null);
    // lastSeen reads the page's opening.
    const page = f.service.pages.get('rubric');
    f.service.pages.markRead('rubric', page.versions[0].version);
    const seen = await (await f.lastSeen('/artifacts/rubric#score')).json();
    assert.ok(Date.parse(seen.lastSeen['/artifacts/rubric#score']) > Date.now() - 60_000, JSON.stringify(seen));
    // board_document get says when he last saw the document.
    const doc = { schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'heading', id: 'grade', level: 2, text: 'Grade one answer' }, { type: 'text', id: 'how', markdown: 'Each line has points.' }] };
    const published = await f.document({ action: 'publish', id: 'rubric-course', title: 'Rubric course', project: 'none', document: doc });
    assert.equal(published.status, 200, await published.clone().text());
    assert.equal((await (await f.document({ action: 'get', id: 'rubric-course' })).json()).lastSeen, null);
    f.service.artifacts.preferences('rubric-course', { read: true });
    assert.ok(Date.parse((await (await f.document({ action: 'get', id: 'rubric-course' })).json()).lastSeen) > Date.now() - 60_000);
  } finally { f.close(); }
});

// #395: a practice step's figure declares data-mb-fidelity, with the same check and hint as a decision region.
const stepPage = (figure: string) => `<!doctype html><html><body><p>A grader reads each rubric line and gives it points.</p><section data-mb-step="score">${figure}<p>Which score?</p></section></body></html>`;
const BOX_MOCK = `<div data-mb-screen>${'<div class="row"><button>A</button></div>'.repeat(MIN_SCREEN_BOXES)}</div>`;
const STEP_PAGES: Record<string, string> = {
  boxes: stepPage(BOX_MOCK),
  bare: stepPage(`<svg viewBox="0 0 400 200"><rect width="80" height="40"/></svg>`),
  chart: stepPage(`<svg data-mb-fidelity="real" viewBox="0 0 400 200"><rect width="80" height="40"/></svg>`),
  label: stepPage(`<img data-mb-fidelity="variant" src="${PNG}" alt="The rubric">`),
  labelled: stepPage(`<figure data-mb-fidelity="variant"><img src="${PNG}" alt="The rubric"><figcaption>Maquette sur ton vrai écran</figcaption></figure>`),
};
const steps = ctx({ page: id => STEP_PAGES[id] ?? null });

test('#395: a practice step figure declares its fidelity; 8 element boxes alone no longer pass', () => {
  const boxes = refused(card('/artifacts/boxes#score'), steps)!;
  assert.equal(boxes.code, PICTURE_FIDELITY);
  const lines = boxes.error.split('\n');
  assert.equal(lines[0], 'QUESTION_PICTURE_FIDELITY: each picture in a decision region declares what it is: data-mb-fidelity="real", "variant" or "drawing".');
  assert.equal(lines[1], 'Practice step /artifacts/boxes#score: its figure follows the same rule as a decision region.');
  assert.equal(lines[2], 'Missing: region "score": 1 picture (<div data-mb-screen>) without data-mb-fidelity.');
  assert.match(lines[3], /a chart of real data is real too: the word says where the content comes from, not how the image is made/);
  assert.match(refused(card('/artifacts/bare#score'), steps)!.error, /region "score": 1 picture \(<svg>\) without data-mb-fidelity/);
  assert.match(refused(card('/artifacts/label#score'), steps)!.error, /a variant has no visible label/);
  assert.equal(refused(card('/artifacts/chart#score'), steps), null, 'a chart of real data declared real');
  assert.equal(refused(card('/artifacts/labelled#score'), steps), null, 'a labelled variant');
  // The other practice checks come first; a native document step has no HTML and is not read for fidelity.
  assert.equal(refused(card('/artifacts/boxes#score', null), steps)!.code, PRACTICE_NO_CONTEXT);
  assert.equal(refused(card('/bibliotheque/course#grade'), steps), null);
});

test('#395: a stored practice card on a page without declarations still loads and is answered; a new one is refused', async () => {
  const f = fixture();
  try {
    assert.equal((await f.publish('boxes', STEP_PAGES.boxes)).status, 200);
    const refusedPost = await f.ask(f.tutor, card('/artifacts/boxes#score'));
    assert.equal(refusedPost.status, 400); assert.equal((await refusedPost.json()).code, PICTURE_FIDELITY);
    // A card stored before #395 (written straight to the store, as an older Board did).
    const asker = { sessionId: `claude:${f.tutor}`, attribution: 'confirmed-transcript' } as any;
    const old = f.service.attention.ask(asker, { requestId: randomUUID(), ...card('/artifacts/boxes#score') } as never);
    const loaded = f.service.attention.get(old.id);
    assert.equal((loaded.document as any).practice.taskId, 'hb-rubric-score-n1');
    const answered = f.service.attention.answer(old.id, { requestId: randomUUID(), revision: loaded.revision, contentHash: loaded.contentHash, route: 'tool-response', text: 'Six points: two lines are not met.' } as never);
    assert.equal(answered.answer?.text, 'Six points: two lines are not met.');
  } finally { f.close(); }
});

test('a proved Antigravity Tutor can post practice and edit Claude Tutor cards', async () => {
  const f = fixture();
  try {
    assert.equal((await f.publish('rubric', PAGE)).status, 200);
    const tutor = randomUUID(), coach = randomUUID();
    const tutorDir = join(f.root, 'learning/tutor/subdir'), coachDir = join(f.root, 'learning/coach');
    for (const dir of [tutorDir, coachDir, join(f.root, '.t3/userdata')]) mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(f.root, '.t3/userdata/statev2.sqlite'));
    db.exec(`CREATE TABLE orchestration_v2_projection_provider_threads (provider_session_id TEXT, driver TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_provider_sessions (provider_session_id TEXT, driver TEXT, payload_json TEXT);`);
    for (const [id, cwd] of [[tutor, tutorDir + '/'], [coach, coachDir]]) {
      db.prepare("INSERT INTO orchestration_v2_projection_provider_threads VALUES (?,'antigravity',?)").run(id, JSON.stringify({ nativeThreadRef: { nativeId: id } }));
      db.prepare("INSERT INTO orchestration_v2_projection_provider_sessions VALUES (?,'antigravity',?)").run(id, JSON.stringify({ cwd }));
    }
    db.close();
    let step = 0;
    const request = async (id: string, action: string, tool: string, input: Record<string, unknown>, prove = true) => {
      const logs = join(f.root, '.gemini/antigravity/brain', id, '.system_generated/logs');
      mkdirSync(logs, { recursive: true });
      const toolUseId = `step-${++step}-1`;
      if (prove) appendFileSync(join(logs, 'transcript_full.jsonl'), JSON.stringify({
        step_index: step, type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: new Date().toISOString(),
        tool_calls: [{ name: 'call_mcp_tool', args: { ServerName: 'master_board', ToolName: tool, Arguments: input } }],
      }) + '\n');
      const response = await f.app.request(`http://127.0.0.1:47831/input-api/${action}`, { method: 'POST', headers: f.headers,
        body: JSON.stringify({ identity: { provider: 'gemini', parentSessionId: id, toolUseId }, input }) });
      return { status: response.status, body: await response.json() };
    };
    const old = f.service.attention.ask({ sessionId: `claude:${f.tutor}`, parent: f.tutor, toolUseId: 'old-card', attribution: 'confirmed-transcript' },
      { requestId: randomUUID(), question: 'A card from the Claude Tutor.' });
    const change = { questionId: old.id, revision: 1, document: {
      schema: 'board.question/1', format: 'open', purpose: 'decision', subject: 'other',
      title: 'Review the example', ask: 'Which example works?', accepts: { text: true },
    } };
    const refused = await request(coach, 'revise', 'board_revise_question', change);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'QUESTION_OWNER');
    const revised = await request(tutor, 'revise', 'board_revise_question', change);
    assert.equal(revised.status, 200, JSON.stringify(revised.body));
    assert.equal(f.service.attention.get(old.id).revision, 2);
    assert.equal((await request(tutor, 'cancel', 'board_cancel_question', { questionId: old.id })).status, 200);
    const practiceInput = { requestId: randomUUID(), ...card('/artifacts/rubric#score') };
    const refusedPractice = await request(coach, 'ask', 'board_ask_human', practiceInput);
    assert.equal(refusedPractice.status, 403);
    assert.equal(refusedPractice.body.code, 'PRACTICE_TUTOR_ONLY');
    const posted = await request(tutor, 'ask', 'board_ask_human', practiceInput);
    assert.equal(posted.status, 200, JSON.stringify(posted.body));
    assert.equal(f.service.attention.get(`input:${practiceInput.requestId}`).asker.role, 'tutor');
    const fakeTutor = await request(randomUUID(), 'ask', 'board_ask_human', { ...practiceInput, requestId: randomUUID() }, false);
    assert.equal(fakeTutor.status, 403);
    assert.equal(fakeTutor.body.code, 'UNCONFIRMED_CALLER');
  } finally { f.close(); }
});
