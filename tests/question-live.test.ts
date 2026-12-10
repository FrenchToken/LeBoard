import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { AttentionStore } from '../server/attention';
import { PARTS_RULE, CHECKS_RULE } from '../scripts/screen-rule.mjs';
import { ticketDocument, ticketTool } from '../scripts/ticket-question.mjs';
import { publishArtifactTool } from '../scripts/page-publish.mjs';

// Synthetic pages and cards only: no real data dir, no native session.
const LIVE_PAGE = `<!doctype html><html><body>
<section data-mb-step="chip"><b class="chip">chip</b></section>
<section data-mb-step="paper"><p>paper</p></section>
<script>window.masterBoard = { apply({ part, option }) { document.querySelector('[data-mb-step="' + part + '"]').dataset.choice = option; } };</script>
</body></html>`;
const DEAD_PAGE = '<!doctype html><html><body><h1>Mock-up</h1><p>Keep or drop each row.</p></body></html>';
const option = (part: string, id: string, preview = true) => ({ id, label: id, ...(preview ? { preview: { choice: `${part}=${id}` } } : {}) });
const parts = (preview = true) => [
  { id: 'chip', step: 'chip', ask: 'Keep the chip?', options: [option('chip', 'keep', preview), option('chip', 'drop', preview)] },
  { id: 'paper', step: 'paper', ask: 'Keep the paper?', options: [option('paper', 'keep'), option('paper', 'drop')] },
];
const card = (page: string, extra: Record<string, unknown> = {}) => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other',
  title: 'Keep or drop each row', ask: 'Keep or drop each row, then send once.', comesFrom: 'A synthetic redesign.',
  standsNow: 'The mock-up is published.', context: [{ type: 'text', md: `See http://127.0.0.1:47831/artifacts/${page}#chip.` }],
  accepts: { text: true }, parts: parts(), ...extra });
const textOnly = (extra: Record<string, unknown> = {}) => card('none', { context: undefined, parts: parts().map(({ step, ...p }) => p), ...extra });

test('liveExempt is stored on the card; a ticket blocker carries it and a participation card cannot', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const request = store.ask({ sessionId: 'claude:synthetic-live-guard', attribution: 'confirmed-transcript' } as any,
      { requestId: randomUUID(), document: card('dead', { liveExempt: 'Which provider: nothing changes on screen.' }) as never });
    assert.equal(store.get(request.id).document?.liveExempt, 'Which provider: nothing changes on screen.');
  } finally { db.close(); }
  const blocker = { stakes: 'blocker', mode: 'design', subject: 'providers', title: 'Which provider?', goal: 'Pick a provider.', answerUse: 'I wire it.',
    ask: 'Which provider?', learning: 'none', page: 'http://127.0.0.1:47831/artifacts/dead#chip', comesFrom: 'A synthetic case.', standsNow: 'Nothing runs.' };
  assert.equal(ticketDocument({ ...blocker, parts: parts(), liveExempt: 'No visual effect.' }).liveExempt, 'No visual effect.');
  assert.throws(() => ticketDocument({ ...blocker, stakes: 'participation', learning: 'low', liveExempt: 'x' }), /liveExempt/);
});

test('#597: the tools describe how parts switch a page and say the Board checks no form', () => {
  assert.ok(ticketTool.description.includes(PARTS_RULE), 'board_ask_ticket describes the mechanism');
  assert.ok(ticketTool.description.includes(CHECKS_RULE), 'board_ask_ticket says what the Board refuses');
  assert.doesNotMatch(ticketTool.description + publishArtifactTool.description, /QUESTION_NOT_LIVE|QUESTION_PICTURE_FIDELITY|QUESTION_UI_WORDS_ONLY/);
  assert.ok(ticketTool.inputSchema.properties.liveExempt);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'question-live-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'X-Master-Board-Input-Version': '2' };
  const identity = { provider: 'claude', parentSessionId: randomUUID(), toolUseId: 'synthetic-call' };
  return { service,
    publish: async (input: Record<string, unknown>) => (await app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers,
      body: JSON.stringify({ source: { provider: 'claude', sessionId: 'synthetic-worker', path: null }, input: { project: 'atlas', origin: 'work', reason: 'question', topics: ['sandbox'], answers: 'Which rows stay?', ...input } }) })).json(),
    revise: (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/input-api/revise', { method: 'POST', headers, body: JSON.stringify({ identity, input }) }),
    ask: (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/input-api/ask', { method: 'POST', headers, body: JSON.stringify({ identity, input: { requestId: randomUUID(), ...input } }) }),
    close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('#597: a decision card on a dead page, without a subject, is posted with no warning; publish gives no live warning', async () => {
  const f = fixture();
  try {
    const dead = await f.publish({ id: 'dead', title: 'Dead mock-up', purpose: 'decide', needs: 'decide', html: DEAD_PAGE });
    assert.equal((dead.warnings ?? []).some((w: string) => /QUESTION_/.test(w)), false, 'publish gives no card warning');
    await f.publish({ id: 'live', title: 'Live mock-up', purpose: 'decide', needs: 'decide', html: LIVE_PAGE });
    const ticket = { stakes: 'blocker', mode: 'design', subject: 'redesign', title: 'Keep or drop each row', goal: 'Settle the redesign.', answerUse: 'I build it.',
      ask: 'Keep or drop each row?', learning: 'none', page: 'http://127.0.0.1:47831/artifacts/dead#chip', comesFrom: 'A synthetic redesign.', standsNow: 'Nothing runs.', parts: parts() };
    for (const input of [{ document: card('dead') }, { document: card('live', { parts: parts(false), subject: undefined }) }, { document: card('live') },
      { document: textOnly() }, { ticket }]) {
      const response = await f.ask(input);
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.warnings, undefined, JSON.stringify(body.warnings));
    }
  } finally { f.close(); }
});
