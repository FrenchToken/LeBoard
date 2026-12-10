import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { regionFidelity, MIN_SCREEN_BOXES } from '../server/question-live';
import { PICTURE_RULE } from '../scripts/screen-rule.mjs';
import { boardTools } from '../scripts/board-tools.mjs';

// #395: regionFidelity reads data-mb-fidelity (a practice step still uses it). #597: decision cards and decide pages are
// no longer checked. Synthetic pages and cards only; no real data dir.
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const apply = `<script>window.masterBoard = { apply({ part, option }) { document.querySelector('[data-mb-step="' + part + '"]').dataset.choice = option; } };</script>`;
const page = (rail: string, phone: string) => `<!doctype html><html><body><section data-mb-step="rail">${rail}</section><section data-mb-step="phone">${phone}</section>${apply}</body></html>`;
const REAL = `<img data-mb-fidelity="real" src="${PNG}" alt="Rail today">`;
const VARIANT = `<figure data-mb-fidelity="variant"><img src="${PNG}" alt="Rail after"><figcaption>Mock on the real screen</figcaption></figure>`;
const DRAWING = `<svg data-mb-fidelity="drawing" data-mb-why="The order of the three loads, which no screen shows" viewBox="0 0 600 200"><rect width="80" height="40"/></svg>`;
/** An HTML mock drawn with 8 or more element boxes: before #395 it passed the guard alone. */
const BOX_MOCK = `<div data-mb-screen>${'<div class="row"><button>A</button></div>'.repeat(MIN_SCREEN_BOXES)}</div>`;
const pages: Record<string, string> = {
  declared: page(REAL + VARIANT, `<pre data-mb-fidelity="real">POST /jobs → 202 {"id":"j1"}</pre>${DRAWING}`),
  bare: page(`<img src="${PNG}" alt="Rail today"><img src="${PNG}" alt="Rail after">`, `<img src="${PNG}" alt="Phone today"><pre>POST /jobs → 202 {"id":"j1"}</pre>`),
  boxes: page(BOX_MOCK, REAL),
};
const option = (part: string, id: string) => ({ id, label: id, preview: { choice: `${part}=${id}` } });
const parts = () => ['rail', 'phone'].map(id => ({ id, step: id, ask: `Keep the ${id} change?`, options: [option(id, 'keep'), option(id, 'drop')] }));
const card = (pageId: string, extra: Record<string, unknown> = {}) => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision',
  title: 'Keep or drop each change', ask: 'Keep or drop each change, then send once.', comesFrom: 'A synthetic redesign.', standsNow: 'The mock-up is published.',
  context: [{ type: 'text', md: `See http://127.0.0.1:47831/artifacts/${pageId}#rail.` }], accepts: { text: true }, parts: parts(), subject: 'ui', ...extra });

test('regionFidelity: real, variant with its label and drawing with its why pass; the region can declare for all', () => {
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail">${REAL}${VARIANT}${DRAWING}</section>`), []);
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail" data-mb-fidelity="real"><img src="${PNG}"><table><tr><td>row</td></tr></table></section>`), [], 'the region declares for every picture in it');
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail"><p>Words only.</p><svg width="16" height="16"></svg></section>`), [], 'an icon is not a picture to declare');
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail"><img data-mb-fidelity="variant" src="${PNG}"><p>Maquette sur ton vrai écran</p></section>`), [], 'the French label counts');
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail">${REAL}<script>const s = '<svg width="600"></svg><pre>';</script></section>`), [], 'script text is not a picture');
});

test('regionFidelity: a bare picture, an unknown value, a drawing without its why and a variant without its label are named', () => {
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail"><img src="${PNG}"><pre>GET /</pre></section>`), ['region "rail": 2 pictures (<img>, <pre>) without data-mb-fidelity']);
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail"><img data-mb-fidelity="fake" src="${PNG}"></section>`), ['region "rail": data-mb-fidelity="fake" on <img> is not real, variant or drawing']);
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail"><svg data-mb-fidelity="drawing" data-mb-why="Boxes."></svg></section>`), ['region "rail": the drawing <svg> has no data-mb-why of 20 characters or more']);
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail"><svg data-mb-fidelity="drawing"></svg></section>`), ['region "rail": the drawing <svg> has no data-mb-why of 20 characters or more']);
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail"><img data-mb-fidelity="variant" src="${PNG}" alt="mock"></section>`), ['region "rail": a variant has no visible label « mock on the real screen » (or « maquette sur ton vrai écran »)'], 'alt text is not a visible label');
  assert.deepEqual(regionFidelity('phone', `<section data-mb-step="phone">${BOX_MOCK}</section>`), ['region "phone": 1 picture (<div data-mb-screen>) without data-mb-fidelity']);
  assert.deepEqual(regionFidelity('rail', `<section data-mb-step="rail"><img data-mb-fidelity-note="real" src="${PNG}"></section>`), ['region "rail": 1 picture (<img>) without data-mb-fidelity'], 'the attribute name is matched whole');
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'question-fidelity-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'X-Master-Board-Input-Version': '2' };
  const identity = { provider: 'claude', parentSessionId: randomUUID(), toolUseId: 'synthetic-call' };
  return { service, app,
    publish: (id: string, html: string, purpose = 'decide') => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers,
      body: JSON.stringify({ source: { provider: 'claude', sessionId: 'synthetic-worker', path: null }, input: { id, title: `Sample ${id}`, html, project: 'atlas', origin: 'work', reason: 'question', purpose, needs: 'decide', topics: ['sandbox'], answers: `Which rows stay in ${id}?`, newTopic: true } }) }),
    revise: (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/input-api/revise', { method: 'POST', headers, body: JSON.stringify({ identity, input }) }),
    ask: (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/input-api/ask', { method: 'POST', headers, body: JSON.stringify({ identity, input: { requestId: randomUUID(), ...input } }) }),
    close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('#597: undeclared pictures give no warning at publish or ask; a stored card still loads, revises and is answered', async () => {
  const f = fixture();
  try {
    for (const [id, html] of Object.entries(pages)) {
      const response = await f.publish(id, html); assert.equal(response.status, 200);
      assert.ok(!((await response.json()).warnings ?? []).some((w: string) => w.startsWith('QUESTION_')), `publish of ${id} gives no card warning`);
    }
    const ticket = { stakes: 'blocker', mode: 'design', subject: 'redesign', title: 'Keep or drop', goal: 'Settle it.', answerUse: 'I build it.', ask: 'Keep or drop each change?',
      learning: 'none', page: 'http://127.0.0.1:47831/artifacts/bare#rail', comesFrom: 'A synthetic redesign.', standsNow: 'Nothing runs.', parts: parts(), decisionSubject: 'ui' };
    for (const input of [{ document: card('bare') }, { document: card('boxes') }, { document: card('bare', { subject: 'system' }) }, { ticket }]) {
      const response = await f.ask(input), body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.warnings, undefined, JSON.stringify(body.warnings));
    }

    // A card stored before #395, linked to a page without declarations: it loads, revises and is answered as before.
    const asker = { sessionId: 'claude:synthetic-old-card', attribution: 'confirmed-transcript' } as any;
    const old = f.service.attention.ask(asker, { requestId: randomUUID(), document: card('bare') as never });
    const loaded = await f.app.request(`/api/requests/${encodeURIComponent(old.id)}`);
    assert.equal(loaded.status, 200);
    assert.deepEqual((await loaded.json()).document.parts.map((part: { id: string }) => part.id), ['rail', 'phone']);
    const oldRevision = await f.revise({ questionId: old.id, revision: 1, document: card('bare', { title: 'Revised old card' }) });
    const oldText = await oldRevision.text();
    // The card guards let it through; the next gate (the caller's native transcript) is not part of this test.
    assert.notEqual(oldRevision.status, 400, oldText); assert.doesNotMatch(oldText, /QUESTION_PICTURE_FIDELITY|WORDS_ONLY|NOT_LIVE/);
    const current = f.service.attention.get(old.id);
    const answered = f.service.attention.answer(old.id, { requestId: randomUUID(), revision: current.revision, contentHash: current.contentHash, route: 'tool-response',
      parts: [{ id: 'rail', choice: 'keep' }, { id: 'phone', choice: 'drop' }] } as never);
    assert.ok(answered.answer, 'the stored card takes its answer');
  } finally { f.close(); }
});

test('#597: the picture rule is said once where pages are made, with no check code; the ask tools say no fidelity rule', () => {
  const tools = new Map(boardTools({ managed: true }).map(tool => [tool.name, tool]));
  const publish = tools.get('board_publish_artifact')!.description as string;
  assert.equal(publish.split(PICTURE_RULE).length, 2, 'board_publish_artifact says the picture rule once');
  for (const name of ['board_publish_artifact', 'board_ask_human', 'board_ask_ticket']) {
    const description = tools.get(name)!.description as string;
    assert.doesNotMatch(description, /QUESTION_PICTURE_FIDELITY|QUESTION_NOT_LIVE|data-mb-fidelity/, `${name} states no form check`);
  }
  assert.match(PICTURE_RULE, /Publish real captures localOnly\.$/);
  const localOnly = (tools.get('board_publish_artifact')!.inputSchema as any).properties.localOnly;
  assert.equal(localOnly.type, 'boolean'); assert.match(localOnly.description, /never copies it to claude\.ai/);
});
