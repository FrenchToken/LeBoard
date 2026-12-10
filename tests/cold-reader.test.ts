import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import {
  COLD_READER_BUSY_NOTE,
  COLD_READER_REFUSED,
  COLD_READER_RETRY_LIMIT_NOTE,
  COLD_READER_UNAVAILABLE_NOTE,
  ColdReader,
  htmlToPlainText,
  runColdReaderWithClaude,
  sanitizeCardForColdReader,
  shouldColdRead,
  type ColdReaderRunnerInput,
} from '../server/cold-reader';
import { COLD_READER_MODEL } from '../server/routine-stage-settings';
import { emptyPrivateWords, setPrivateWords, setPrivateWordsReader } from '../shared/private-text';
import { boardTools } from '../scripts/board-tools.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cold-reader-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = {
    home: root,
    dataDir: root,
    port: 47831,
    demo: false,
    config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } },
  };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'X-Master-Board-Input-Version': '2' };
  const legacyHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const parentSessionId = randomUUID();
  const identity = { provider: 'claude' as const, parentSessionId, toolUseId: 'synthetic-call' };
  const projectDir = join(root, '.claude/projects/synthetic');
  mkdirSync(projectDir, { recursive: true });
  const transcriptPath = join(projectDir, `${parentSessionId}.jsonl`);
  writeFileSync(transcriptPath, '');

  const prove = (toolUseId: string, name: string, input: unknown, session = parentSessionId) => {
    const file = join(projectDir, `${session}.jsonl`);
    appendFileSync(file, JSON.stringify({
      type: 'assistant',
      sessionId: session,
      timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__master_board__${name}`, input }] },
    }) + '\n');
  };

  return {
    root,
    service,
    identity,
    prove,
    publishPage: (id: string, html: string, extra: Record<string, unknown> = {}) =>
      app.request('http://127.0.0.1:47831/artifact-api/publish', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          source: { provider: 'claude', sessionId: `claude:${parentSessionId}`, path: null },
          input: {
            id,
            title: `Page ${id}`,
            html,
            project: 'atlas',
            origin: 'work',
            reason: 'question',
            purpose: 'decide',
            needs: 'decide',
            topics: ['sandbox'],
            answers: 'Which option?',
            ...extra,
          },
        }),
      }),
    ask: (input: Record<string, unknown>, requestId = randomUUID(), opts?: { identity?: typeof identity; legacy?: boolean }) =>
      app.request('http://127.0.0.1:47831/input-api/ask', {
        method: 'POST',
        headers: opts?.legacy ? legacyHeaders : headers,
        body: JSON.stringify({ identity: opts?.identity ?? identity, input: { requestId, ...input } }),
      }),
    revise: (input: Record<string, unknown>, opts?: { identity?: typeof identity }) =>
      app.request('http://127.0.0.1:47831/input-api/revise', {
        method: 'POST',
        headers,
        body: JSON.stringify({ identity: opts?.identity ?? identity, input }),
      }),
    close: () => {
      service.inputDelivery.stop();
      service.workDelivery.stop();
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const unclearCard = () => ({
  schema: 'board.question/1',
  format: 'choose',
  purpose: 'decision',
  subject: 'other',
  title: 'Pick one',
  ask: 'Option A or B?',
  context: [{ type: 'text', md: 'See the plan.' }],
  options: [
    { id: 'a', label: 'Option A' },
    { id: 'b', label: 'Option B' },
  ],
  accepts: { text: true },
});

const clearFactCard = () => ({
  schema: 'board.question/1',
  format: 'choose',
  purpose: 'decision',
  kind: 'fact',
  title: 'Compte ChatGPT : quelle adresse ?',
  ask: 'Quelle adresse utilises-tu pour ce compte ?',
  options: [
    { id: 'perso', label: 'Mon adresse perso' },
    { id: 'work', label: 'Mon adresse pro' },
    { id: 'unknown', label: 'Je ne sais plus' },
  ],
  accepts: { text: true },
});

test('shouldColdRead skips ui screens, Tutor practice cards, and action cards, and reads all other cards', () => {
  assert.equal(shouldColdRead({ document: { subject: 'ui', purpose: 'decision' } }), false);
  assert.equal(shouldColdRead({ document: { purpose: 'practice', learning: 'high' } }), false);
  assert.equal(shouldColdRead({ document: { purpose: 'practice', practice: { kind: 'new' } } }), false);
  assert.equal(shouldColdRead({ document: { purpose: 'decision', ticket: { mode: 'understand', stakes: 'participation' } } }), false);
  assert.equal(shouldColdRead({ document: { purpose: 'decision', ticket: { mode: 'build', stakes: 'participation' } } }), false);
  assert.equal(shouldColdRead({ document: { action: 'connect-calendar' } }), false);

  assert.equal(shouldColdRead({ document: { subject: 'other', purpose: 'decision' } }), true);
  assert.equal(shouldColdRead({ document: { subject: 'system', purpose: 'decision' } }), true);
  assert.equal(shouldColdRead({ document: { purpose: 'decision' } }), true);
  assert.equal(shouldColdRead({ document: { purpose: 'decision', ticket: { mode: 'design', stakes: 'blocker' } } }), true);
  assert.equal(shouldColdRead({ question: 'Merge this branch now?' }), true);
});

test('htmlToPlainText strips script/style and sanitizeCardForColdReader hides recommended and agentView', () => {
  const plain = htmlToPlainText('<html><head><style>.a{color:red}</style><script>alert(1)</script></head><body><h1>Plan</h1><p>Keep &amp; test.</p></body></html>');
  assert.equal(plain, 'Plan\nKeep & test.');

  const sanitized = sanitizeCardForColdReader({
    document: {
      ask: 'Which way?',
      options: [{ id: 'a', label: 'A', recommended: { reason: 'Hidden pick' } }],
      decision: { scenario: 'Test', lenses: [], agentView: { pick: 'a', reason: 'Secret' } },
    } as never,
  });
  const text = JSON.stringify(sanitized);
  assert.doesNotMatch(text, /Hidden pick/);
  assert.doesNotMatch(text, /agentView/);
  assert.match(text, /Which way\?/);
});

test('board_ask_human: pass posts card and logs model, time, cost; fail refuses with guessed[] and reason and never posts', async () => {
  const f = fixture();
  try {
    const seen: ColdReaderRunnerInput[] = [];
    f.service.coldReader.setRunner(async input => {
      seen.push(input);
      if (input.prompt.includes('Option A or B?')) {
        return {
          value: {
            answer: 'a',
            guessed: ['what A and B change', 'which plan'],
            contextServes: false,
            reason: 'The card names no plan and does not say what A or B changes.',
          },
          costUsd: 0.0042,
        };
      }
      return {
        value: {
          answer: 'perso',
          guessed: [],
          contextServes: true,
          reason: 'The question and options are self-contained.',
        },
        costUsd: 0.0025,
      };
    });

    const badId = randomUUID();
    const refused = await f.ask({ document: unclearCard() }, badId);
    assert.equal(refused.status, 400);
    const badBody = await refused.json() as { code: string; error: string; guessed: string[]; contextServes: boolean; reason: string };
    assert.equal(badBody.code, COLD_READER_REFUSED);
    assert.deepEqual(badBody.guessed, ['what A and B change', 'which plan']);
    assert.equal(badBody.contextServes, false);
    assert.match(badBody.error, /CARD_NOT_CLEAR_COLD/);
    assert.match(badBody.error, /what A and B change/);
    assert.match(badBody.error, /which plan/);
    assert.equal(f.service.attention.list().some(r => r.id === `input:${badId}`), false, 'refused card must never reach Inbox');

    const goodId = randomUUID();
    const accepted = await f.ask({ document: clearFactCard() }, goodId);
    assert.equal(accepted.status, 200, JSON.stringify(await accepted.clone().json()));

    // Repeat identical passing request (e.g. helper transcript-flush retry): uses pass cache, no second model call.
    const repeat = await f.ask({ document: clearFactCard() }, goodId);
    assert.equal(repeat.status, 200);
    assert.equal(seen.length, 2, 'retry of identical passing card does not re-run reader');

    const runs = f.service.coldReader.recent(10);
    assert.equal(runs.length, 2);
    assert.equal(runs[0].outcome, 'pass');
    assert.equal(runs[0].model, COLD_READER_MODEL.model);
    assert.equal(runs[0].costUsd, 0.0025);
    assert.equal(typeof runs[0].durationMs, 'number');
    assert.equal(runs[1].outcome, 'fail');
    assert.deepEqual(runs[1].verdict?.guessed, ['what A and B change', 'which plan']);
    assert.equal(runs[1].costUsd, 0.0042);
  } finally {
    f.close();
  }
});

test('board_ask_human: fail-open on timeout and reader error logs "not read cold: reader unavailable" and posts', async () => {
  const f = fixture();
  try {
    f.service.coldReader.setRunner(() => new Promise(() => {}), { timeoutMs: 25 });
    const timedOut = await f.ask({ document: clearFactCard() });
    assert.equal(timedOut.status, 200, JSON.stringify(await timedOut.clone().json()));

    f.service.coldReader.setRunner(async () => { throw new Error('reader process down'); }, { timeoutMs: 500 });
    const errored = await f.ask({ document: clearFactCard() });
    assert.equal(errored.status, 200, JSON.stringify(await errored.clone().json()));

    f.service.coldReader.setRunner(async () => ({ value: { wrong: true }, costUsd: null }), { timeoutMs: 500 });
    const malformed = await f.ask({ document: clearFactCard() });
    assert.equal(malformed.status, 200);

    const runs = f.service.coldReader.recent(10);
    assert.equal(runs.length, 3);
    assert.equal(runs[0].outcome, 'unavailable');
    assert.equal(runs[0].note, COLD_READER_UNAVAILABLE_NOTE);
    assert.equal(runs[1].outcome, 'unavailable');
    assert.equal(runs[1].note, COLD_READER_UNAVAILABLE_NOTE);
    assert.equal(runs[2].outcome, 'timeout');
    assert.equal(runs[2].note, COLD_READER_UNAVAILABLE_NOTE);
  } finally {
    f.close();
  }
});

test('ui and practice cards skip the cold reader completely', async () => {
  const f = fixture();
  try {
    let calls = 0;
    f.service.coldReader.setRunner(async () => {
      calls += 1;
      return { value: { answer: '', guessed: ['should never run'], contextServes: false, reason: 'should never run' }, costUsd: 0 };
    });

    const uiCard = {
      schema: 'board.question/1',
      format: 'choose',
      purpose: 'decision',
      subject: 'ui',
      title: 'Button placement',
      ask: 'Put Send under the input?',
      options: [{ id: 'under', label: 'Under' }, { id: 'today', label: 'Keep today' }],
      accepts: { text: true },
    };
    const uiRes = await f.ask({ document: uiCard });
    assert.equal(uiRes.status, 200, JSON.stringify(await uiRes.clone().json()));
    assert.equal(calls, 0, 'ui card must skip cold reader');

    const practiceCard = {
      schema: 'board.question/1',
      format: 'free',
      purpose: 'practice',
      learning: 'high',
      title: 'Explain cache invalidation',
      ask: 'What fails when two writers share a stale cache entry?',
      accepts: { text: true },
    };
    await f.ask({ document: practiceCard });
    assert.equal(calls, 0, 'practice card must skip cold reader');
  } finally {
    f.close();
  }
});

test('privacy: drops career pages, localOnly pages, and private project files; skips private cards unread', async () => {
  const f = fixture();
  try {
    // Seed a synthetic private keyword so zephyr-text matching is exercised without real personal terms.
    const testWords = { ...emptyPrivateWords(), words: ["secret-zephyr-token"] };
    setPrivateWordsReader(() => testWords);
    setPrivateWords(testWords);

    assert.equal((await f.publishPage('public-plan', '<!doctype html><body><p>PUBLIC_PLAN_TEXT</p></body>')).status, 200);
    assert.equal((await f.publishPage("zephyr-plan", '<!doctype html><body><p>CAREER_SECRET_BODY</p></body>', { project: 'career' })).status, 200);
    assert.equal((await f.publishPage('local-only-plan', '<!doctype html><body><p>LOCAL_ONLY_BODY</p></body>', { localOnly: true })).status, 200);

    const filesDir = join(f.root, 'files');
    mkdirSync(filesDir, { recursive: true });
    writeFileSync(join(filesDir, 'public.md'), 'PUBLIC_FILE_LINE\n');
    writeFileSync(join(filesDir, 'private.md'), 'PRIVATE_PROJECT_FILE_SECRET\n');
    writeFileSync(join(filesDir, 'private.csv'), 'col\nPRIVATE_CSV_SECRET\n');

    const pubProj = f.service.store.workProjects.create('Public Atlas', 'Public project.');
    const pubFile = f.service.store.workProjects.addLink(pubProj.id, { kind: 'file', ref: join(filesDir, 'public.md') }, 'owner');

    const privProj = f.service.store.workProjects.create('Private Vault', 'Hidden project.');
    f.service.store.workProjects.edit(privProj.id, { private: true }, privProj.revision);
    const privFile = f.service.store.workProjects.addLink(privProj.id, { kind: 'file', ref: join(filesDir, 'private.md') }, 'owner');
    const privCsv = f.service.store.workProjects.addLink(privProj.id, { kind: 'file', ref: join(filesDir, 'private.csv') }, 'owner');

    const prompts: string[] = [];
    f.service.coldReader.setRunner(async input => {
      prompts.push(input.prompt);
      return { value: { answer: 'a', guessed: [], contextServes: true, reason: 'Clear.' }, costUsd: 0.001 };
    });

    // Non-private card linking public + zephyr + localOnly pages and public + private project files.
    const mixedCard = {
      ...unclearCard(),
      context: [
        { type: 'text', md: "Read [pub](/artifacts/public-plan), [car](/artifacts/zephyr-plan), [loc](/artifacts/local-only-plan)." },
        { type: 'ref', kind: 'file-range', ref: `${pubProj.id}/${pubFile.linkId}`, range: '1-1' },
        { type: 'ref', kind: 'file-range', ref: `${privProj.id}/${privFile.linkId}`, range: '1-1' },
        { type: 'ref', kind: 'table-row', ref: `${privProj.id}/${privCsv.linkId}`, range: '1' },
      ],
    };
    const mixedRes = await f.ask({ document: mixedCard });
    assert.equal(mixedRes.status, 200, JSON.stringify(await mixedRes.clone().json()));
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /PUBLIC_PLAN_TEXT/);
    assert.match(prompts[0], /PUBLIC_FILE_LINE/);
    assert.doesNotMatch(prompts[0], /CAREER_SECRET_BODY/);
    assert.doesNotMatch(prompts[0], /LOCAL_ONLY_BODY/);
    assert.doesNotMatch(prompts[0], /PRIVATE_PROJECT_FILE_SECRET/);
    assert.doesNotMatch(prompts[0], /PRIVATE_CSV_SECRET/);

    // Private card 1: zephyr/private text in card fields -> skipped completely (posted unread).
    const careerCard = { ...unclearCard(), title: "Question about secret-zephyr-token", ask: "Should we keep secret-zephyr-token?" };
    const careerRes = await f.ask({ document: careerCard });
    assert.equal(careerRes.status, 200, JSON.stringify(await careerRes.clone().json()));
    assert.equal(prompts.length, 1, 'private-word card must skip cold reader');

    // Private card 2: ticket.private === true -> skipped completely (posted unread).
    const privTicketRes = await f.ask({
      ticket: {
        mode: 'design',
        stakes: 'blocker',
        private: true,
        subject: 'private decision',
        title: 'Private ticket decision',
        goal: 'Keep private choice off the reader.',
        answerUse: 'Sets the private approach.',
        comesFrom: 'Private goal.',
        standsNow: 'Draft.',
        context: [{ type: 'text', md: 'Private context line.' }],
        ask: 'Option A or B?',
        competence: 'core:system-design',
      },
    });
    assert.equal(privTicketRes.status, 200, JSON.stringify(await privTicketRes.clone().json()));
    assert.equal(prompts.length, 1, 'ticket.private card must skip cold reader');

    // Private card 3: ticket referencing a private local project -> skipped completely (posted unread).
    const privProjCard = await f.ask({
      ticket: {
        mode: 'design',
        stakes: 'blocker',
        ticket: privProj.slug,
        subject: 'hidden project decision',
        title: 'Decision for hidden project',
        goal: 'Keep private project work off the reader.',
        answerUse: 'Sets the project approach.',
        comesFrom: 'Project goal.',
        standsNow: 'Draft.',
        context: [{ type: 'text', md: 'Hidden project context line.' }],
        ask: 'Option A or B?',
        competence: 'core:system-design',
      },
    });
    assert.equal(privProjCard.status, 200, JSON.stringify(await privProjCard.clone().json()));
    assert.equal(prompts.length, 1, 'private local project card must skip cold reader');
  } finally {
    const blank = emptyPrivateWords();
    setPrivateWordsReader(() => blank);
    setPrivateWords(blank);
    f.close();
  }
});

test('limits: max 3 concurrent runs and max 5 failed reads per card per 10 minutes post unread and log', async () => {
  const f = fixture();
  try {
    // 1. Concurrency cap: 3 active runs block the 4th, which posts unread and logs 'limited'.
    const gates: Array<() => void> = [];
    let runnerCalls = 0;
    f.service.coldReader.setRunner(() => {
      runnerCalls += 1;
      return new Promise(resolve => {
        gates.push(() => resolve({ value: { answer: 'a', guessed: [], contextServes: true, reason: 'Clear.' }, costUsd: 0.001 }));
      });
    }, { maxConcurrent: 3 });

    const p1 = f.ask({ document: clearFactCard() });
    const p2 = f.ask({ document: clearFactCard() });
    const p3 = f.ask({ document: clearFactCard() });
    // Wait a microtask turn until all 3 have entered the runner.
    while (gates.length < 3) await new Promise(resolve => setImmediate(resolve));
    assert.equal(runnerCalls, 3);

    const fourth = await f.ask({ document: clearFactCard() });
    assert.equal(fourth.status, 200, '4th concurrent card must fail-open and post unread');
    assert.equal(runnerCalls, 3, '4th concurrent card must not invoke runner');
    const limitedBusy = f.service.coldReader.recent(1)[0];
    assert.equal(limitedBusy.outcome, 'limited');
    assert.equal(limitedBusy.note, COLD_READER_BUSY_NOTE);

    // Release slots; subsequent call runs normally again.
    for (const release of gates) release();
    const settled = await Promise.all([p1, p2, p3]);
    assert.deepEqual(settled.map(r => r.status), [200, 200, 200]);

    // 2. Per-card failure cap: 5 failures within 10 min refuse, 6th posts unread and logs 'limited'.
    let nowMs = 1_000_000;
    let failCalls = 0;
    f.service.coldReader.setRunner(async () => {
      failCalls += 1;
      return { value: { answer: 'a', guessed: ['missing context'], contextServes: false, reason: 'Still vague.' }, costUsd: 0.002 };
    }, { maxFailuresPerCard: 5, failureWindowMs: 10 * 60_000, now: () => nowMs });

    const cardId = randomUUID();
    for (let i = 1; i <= 5; i++) {
      const res = await f.ask({ document: { ...unclearCard(), ask: `Option A or B? (try ${i})` } }, cardId);
      assert.equal(res.status, 400, `attempt ${i} should be refused`);
    }
    assert.equal(failCalls, 5);

    const sixth = await f.ask({ document: { ...unclearCard(), ask: 'Option A or B? (try 6)' } }, cardId);
    assert.equal(sixth.status, 200, '6th attempt within 10 minutes must post unread');
    assert.equal(failCalls, 5, '6th attempt must not invoke runner');
    const limitedRetry = f.service.coldReader.recent(1)[0];
    assert.equal(limitedRetry.outcome, 'limited');
    assert.equal(limitedRetry.note, COLD_READER_RETRY_LIMIT_NOTE);

    // Advancing clock past the 10-minute window re-enables cold reading for the card.
    nowMs += 10 * 60_000 + 1;
    const afterWindow = await f.service.coldReader.check({
      action: 'ask',
      questionId: `input:${cardId}`,
      subject: 'other',
      card: { document: unclearCard() },
      linkedDocs: [],
    });
    assert.equal(afterWindow.outcome, 'fail');
    assert.equal(failCalls, 6);
  } finally {
    f.close();
  }
});

test('ordering: cold reader runs after caller identity and stale-revision checks so refused calls pay nothing', async () => {
  const f = fixture();
  try {
    let calls = 0;
    f.service.coldReader.setRunner(async () => {
      calls += 1;
      return { value: { answer: 'a', guessed: ['vague'], contextServes: false, reason: 'Vague.' }, costUsd: 0.01 };
    });

    // 1. Legacy ask with unconfirmed caller -> 409 UNCONFIRMED_CALLER, 0 reader calls.
    const unconfirmedLegacy = await f.ask({ document: unclearCard() }, randomUUID(), { legacy: true });
    assert.equal(unconfirmedLegacy.status, 409);
    assert.equal((await unconfirmedLegacy.json() as { code: string }).code, 'UNCONFIRMED_CALLER');
    assert.equal(calls, 0, 'unconfirmed legacy ask must not call cold reader');

    // 2. v2 ask from an unknown session (no transcript on disk) -> 0 reader calls.
    const unknownIdentity = { provider: 'claude' as const, parentSessionId: randomUUID(), toolUseId: 'unknown-call' };
    await f.ask({ document: unclearCard() }, randomUUID(), { identity: unknownIdentity });
    assert.equal(calls, 0, 'v2 ask with no session transcript must not call cold reader');

    // Seed a real card owned by f.identity and bump it to revision 2.
    const reqId = randomUUID();
    const askPayload = { requestId: reqId, document: clearFactCard() };
    f.prove('ask-seed', 'board_ask_human', askPayload);
    const created = f.service.attention.ask(
      { sessionId: `claude:${f.identity.parentSessionId}`, parent: f.identity.parentSessionId, toolUseId: 'ask-seed', attribution: 'confirmed-transcript' },
      askPayload,
    );
    f.service.attention.revise(
      created.id,
      { sessionId: `claude:${f.identity.parentSessionId}`, parent: f.identity.parentSessionId, toolUseId: 'rev-seed', attribution: 'confirmed-transcript' },
      1,
      clearFactCard(),
    );
    assert.equal(f.service.attention.get(created.id).revision, 2);

    // 3. Revise with bad token -> 403 QUESTION_TOKEN, 0 reader calls.
    const badToken = await f.revise({ questionId: created.id, token: '0'.repeat(64), revision: 2, document: unclearCard() });
    assert.equal(badToken.status, 403);
    assert.equal((await badToken.json() as { code: string }).code, 'QUESTION_TOKEN');
    assert.equal(calls, 0, 'bad token revise must not call cold reader');

    // 4. Revise from wrong owner (proven as another session) -> 403 QUESTION_OWNER, 0 reader calls.
    const otherSession = randomUUID();
    const wrongOwnerInput = { questionId: created.id, revision: 2, document: unclearCard() };
    f.prove('rev-other', 'board_revise_question', wrongOwnerInput, otherSession);
    const wrongOwner = await f.revise(wrongOwnerInput, { identity: { provider: 'claude', parentSessionId: otherSession, toolUseId: 'rev-other' } });
    assert.equal(wrongOwner.status, 403);
    assert.equal((await wrongOwner.json() as { code: string }).code, 'QUESTION_OWNER');
    assert.equal(calls, 0, 'wrong owner revise must not call cold reader');

    // 5. Revise with stale revision (1 when stored is 2), even from proven owner -> 409 STALE_QUESTION, 0 reader calls.
    const staleInput = { questionId: created.id, revision: 1, document: unclearCard() };
    f.prove('rev-stale', 'board_revise_question', staleInput);
    const stale = await f.revise(staleInput, { identity: { ...f.identity, toolUseId: 'rev-stale' } });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json() as { code: string }).code, 'STALE_QUESTION');
    assert.equal(calls, 0, 'stale revision must not call cold reader');

    // 6. Proven owner with current revision (2) DOES invoke cold reader and gets 400 CARD_NOT_CLEAR_COLD.
    const validInput = { questionId: created.id, revision: 2, document: unclearCard() };
    f.prove('rev-valid', 'board_revise_question', validInput);
    const valid = await f.revise(validInput, { identity: { ...f.identity, toolUseId: 'rev-valid' } });
    assert.equal(valid.status, 400);
    assert.equal((await valid.json() as { code: string }).code, COLD_READER_REFUSED);
    assert.equal(calls, 1, 'valid revise should invoke cold reader once');
  } finally {
    f.close();
  }
});

test('board_revise_question: refuses unclear revision and accepts clear revision; linked page text reaches reader', async () => {
  const f = fixture();
  try {
    const published = await f.publishPage('linked-plan', '<!doctype html><html><body><h2>Plan details</h2><p>Option A keeps a 5 GiB limit. Option B shares RAM across pods.</p></body></html>');
    assert.equal(published.status, 200);

    const prompts: string[] = [];
    f.service.coldReader.setRunner(async input => {
      prompts.push(input.prompt);
      if (input.prompt.includes('See the plan.') && !input.prompt.includes('5 GiB limit')) {
        return {
          value: { answer: 'a', guessed: ['which plan'], contextServes: false, reason: 'No link to the plan.' },
          costUsd: 0.003,
        };
      }
      return {
        value: { answer: 'a', guessed: [], contextServes: true, reason: 'The linked plan explains both options clearly.' },
        costUsd: 0.0035,
      };
    });

    const caller = { sessionId: `claude:${f.identity.parentSessionId}`, parent: f.identity.parentSessionId, toolUseId: 'seed-1', attribution: 'confirmed-transcript' as const };
    const created = f.service.attention.ask(caller, { requestId: randomUUID(), document: clearFactCard() });

    // Unclear revision is refused before touching the stored revision.
    const badInput = { questionId: created.id, revision: 1, document: unclearCard() };
    f.prove('rev-bad', 'board_revise_question', badInput);
    const badRev = await f.revise(badInput, { identity: { ...f.identity, toolUseId: 'rev-bad' } });
    assert.equal(badRev.status, 400);
    const badBody = await badRev.json() as { code: string; guessed: string[] };
    assert.equal(badBody.code, COLD_READER_REFUSED);
    assert.deepEqual(badBody.guessed, ['which plan']);
    assert.equal(f.service.attention.get(created.id).revision, 1);

    // Revised card with linked page passes and reader received the linked page's plain text.
    const linkedCard = {
      ...unclearCard(),
      context: [{ type: 'text', md: 'Read [the plan](/artifacts/linked-plan).' }],
    };
    const goodInput = { questionId: created.id, revision: 1, document: linkedCard };
    f.prove('rev-good', 'board_revise_question', goodInput);
    const goodRev = await f.revise(goodInput, { identity: { ...f.identity, toolUseId: 'rev-good' } });
    assert.equal(goodRev.status, 200, JSON.stringify(await goodRev.clone().json()));
    assert.equal(f.service.attention.get(created.id).revision, 2);
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /\/artifacts\/linked-plan/);
    assert.match(prompts[1], /Option A keeps a 5 GiB limit/);

    const runs = f.service.coldReader.recent(10);
    assert.equal(runs[0].action, 'revise');
    assert.equal(runs[0].outcome, 'pass');
    assert.deepEqual(runs[0].linkedDocs, ['/artifacts/linked-plan']);
  } finally {
    f.close();
  }
});

test('runColdReaderWithClaude invokes claude with json-schema, no tools, and extracts cost', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cold-reader-cli-'));
  try {
    const fakeClaude = join(root, 'fake-claude');
    const argsLog = join(root, 'args.json');
    writeFileSync(fakeClaude, `#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({
    type: 'result',
    is_error: false,
    total_cost_usd: 0.0051,
    modelUsage: { 'claude-sonnet-5-5': { inputTokens: 300, outputTokens: 40 } },
    structured_output: { answer: 'perso', guessed: [], contextServes: true, reason: 'Clear fact card.' }
  }));
});
`);
    chmodSync(fakeClaude, 0o755);

    const db = new BoardStore(join(root, 'board.sqlite')).db;
    const reader = new ColdReader(db, {
      dataDir: root,
      enabled: true,
      command: fakeClaude,
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      log: () => {},
    });
    const res = await reader.check({
      action: 'ask',
      questionId: 'input:test-1',
      subject: null,
      card: { document: clearFactCard() },
      linkedDocs: [],
    });
    assert.equal(res.outcome, 'pass');
    if (res.outcome === 'pass') {
      assert.equal(res.record.costUsd, 0.0051);
      assert.equal(res.verdict.answer, 'perso');
    }
    const { readFileSync } = await import('node:fs');
    const args = JSON.parse(readFileSync(argsLog, 'utf8')) as string[];
    assert.ok(args.includes('--json-schema'));
    assert.ok(args.includes('--tools'));
    assert.equal(args[args.indexOf('--tools') + 1], '');
    assert.ok(args.includes('--strict-mcp-config'));
    assert.equal(args[args.indexOf('--model') + 1], 'claude-sonnet-5-5');
    assert.equal(args[args.indexOf('--effort') + 1], 'medium');

    const direct = await runColdReaderWithClaude({
      dataDir: root,
      command: fakeClaude,
      prompt: 'test',
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      timeoutMs: 5000,
    });
    assert.equal(direct.costUsd, 0.0051);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tool descriptions document CARD_NOT_CLEAR_COLD on ask and revise tools', () => {
  const byName = new Map(boardTools().map(tool => [tool.name, tool.description]));
  for (const name of ['board_ask_human', 'board_revise_question', 'board_ask_ticket']) {
    const description = byName.get(name) ?? '';
    assert.match(description, /A card that is not about a screen is read cold first\./, `${name} missing cold-reader rule`);
    assert.match(description, /CARD_NOT_CLEAR_COLD/, `${name} missing refusal code`);
  }
});
