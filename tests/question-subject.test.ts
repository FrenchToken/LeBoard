import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { hasPicture, regionHtml } from '../server/question-live';
import { scenesPerOption } from '../shared/question-preview';
import { CARD_STANDARD, CHECKS_RULE } from '../scripts/screen-rule.mjs';
import { ticketDocument, ticketTool } from '../scripts/ticket-question.mjs';
import { readFileSync } from 'node:fs';

// #273: synthetic pages and cards only; no real data dir, no native session.
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const apply = `<script>window.masterBoard = { apply({ part, option }) { document.querySelector('[data-mb-step="' + part + '"]').dataset.choice = option; } };</script>`;
const UI_PAGE = `<!doctype html><html><body>
<section data-mb-step="rail"><h2>Rail</h2><img data-mb-fidelity="real" src="${PNG}" alt="Rail today"><figure data-mb-fidelity="variant"><img src="${PNG}" alt="Rail after" width="640" height="360"><figcaption>Mock on the real screen</figcaption></figure></section>
<section data-mb-step="phone"><div class="mock" data-mb-screen data-mb-fidelity="variant"><p>Maquette sur ton vrai écran</p><div class="bar">Agent name</div><nav><button>A</button><button>B</button></nav><ul><li>One</li><li>Two</li></ul><div class="card"><div class="row"></div><div class="row"></div></div></div></section>
${apply}</body></html>`;
const WORDS_PAGE = `<!doctype html><html><body>
<section data-mb-step="rail"><p>The rail drops the helper line.</p><svg width="16" height="16"><circle r="4"/></svg></section>
<section data-mb-step="phone"><p>Pin moves into the menu.</p></section>${apply}</body></html>`;
const SYSTEM_PAGE = `<!doctype html><html><body>
<section data-mb-step="rail"><svg data-mb-fidelity="drawing" data-mb-why="The order of the two hops, which no screen shows" viewBox="0 0 400 200"><rect width="80" height="40"/></svg></section>
<section data-mb-step="phone" data-mb-fidelity="real"><pre>POST /jobs → 202 {"id":"j1"}</pre></section>${apply}</body></html>`;
const option = (part: string, id: string) => ({ id, label: id, preview: { choice: `${part}=${id}` } });
const parts = () => ['rail', 'phone'].map(id => ({ id, step: id, ask: `Keep the ${id} change?`, options: [option(id, 'keep'), option(id, 'drop')] }));
const card = (page: string | null, extra: Record<string, unknown> = {}) => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision',
  title: 'Keep or drop each change', ask: 'Keep or drop each change, then send once.', comesFrom: 'A synthetic redesign.', standsNow: 'The mock-up is published.',
  ...(page ? { context: [{ type: 'text', md: `See http://127.0.0.1:47831/artifacts/${page}#rail.` }] } : {}),
  accepts: { text: true }, parts: page ? parts() : parts().map(({ step, ...p }) => p), ...extra });
const pages: Record<string, string> = { ui: UI_PAGE, words: WORDS_PAGE, system: SYSTEM_PAGE };

test('regions and pictures are read from static HTML (the practice step still reads them)', () => {
  assert.match(regionHtml(UI_PAGE, 'rail')!, /^<section data-mb-step="rail">[\s\S]*<\/section>$/);
  assert.equal(regionHtml('<div data-mb-step="a"><div>x</div><img src="y"></div><div data-mb-step="b"></div>', 'a'), '<div data-mb-step="a"><div>x</div><img src="y"></div>', 'nested tags of the same name are balanced');
  assert.equal(regionHtml(UI_PAGE, 'nope'), null);
  assert.equal(regionHtml('<div data-mb-step="rail-x"></div>', 'rail'), null, 'a step is matched whole');
  assert.ok(hasPicture(regionHtml(UI_PAGE, 'rail')!)); assert.ok(hasPicture(regionHtml(UI_PAGE, 'phone')!), 'data-mb-screen marks a rendered mock');
  assert.equal(hasPicture(regionHtml(WORDS_PAGE, 'rail')!), false, 'a 16 px icon is not a picture of a screen');
  assert.equal(hasPicture('<img src="x" width="150" height="400">'), false);
});

// #316: a data-mb-screen box counts only when it is drawn. The fixtures copy the tag structure of real pages
// (a text-only box that was posted, and mocks that passed review); the text is generic.
const TEXT_BOX = `<section data-mb-step="wiki"><h2>Wiki</h2><div data-mb-screen style="min-height:200px;min-width:300px;padding:16px">
<div><b>Option one.</b> <i>Plain words</i> about the first way.<br><i>More words.</i></div>
<div><b>Option two.</b> <i>Plain words</i> about the second way.<br><i>More words.</i></div></div></section>`;
const PAGE_IN_PAGE = `<section data-mb-step="wiki"><div data-mb-screen><div class="app"><aside><nav><a>Home</a><a>Pages</a></nav></aside>
<div class="main"><div class="top"><h1>Title</h1><button>Edit</button></div><article><h2>Section</h2><p>Text.</p><p>Text.</p></article>
<div class="side"><svg viewBox="0 0 40 20"><g><line x1="0" y1="0" x2="10" y2="10"/><polyline points="0,0 5,5"/><path d="M0 0"/></g></svg></div></div></div></div></section>`;
const WORK_MOCK = `<section data-mb-step="agents"><div data-mb-screen><div class="lane"><div class="head"><span>Lane</span><b>3</b></div>
<div class="item"><span class="dot"></span><span>Item</span></div><div class="item"><span class="dot"></span><span>Item</span></div></div>
<div class="lane"><div class="head"><span>Lane</span></div><div class="item"><span>Item</span><code>x</code></div></div>
<div class="lane"><div class="head"><span>Lane</span></div><div class="item"><span class="dot"></span><span>Item</span></div></div></div></section>`;
const AUDIT_MOCK = `<section data-mb-step="files"><div data-mb-screen><div class="bar"><b>Files</b><button>Add</button></div>
<div class="list"><div class="row"><p>Name</p><span>2 KB</span></div><div class="row"><p>Name</p><span>4 KB</span></div><div class="row"><p>Name</p></div>
<div class="row"><p>Name</p></div><div class="row"><p>Name</p></div></div><div class="foot"><p>Footer</p></div></div></section>`;

test('#316: a data-mb-screen box with text only is not a picture; drawn mocks are', () => {
  assert.equal(hasPicture(TEXT_BOX), false, 'two paragraphs in a box are words');
  for (const [name, mock] of Object.entries({ PAGE_IN_PAGE, WORK_MOCK, AUDIT_MOCK })) {
    assert.ok(hasPicture(mock), `${name} is a drawn mock`);
  }
  assert.ok(hasPicture('<div data-mb-screen><p>Caption</p><img src="x"></div>'), 'an image inside the box is a picture');
  assert.equal(hasPicture('<div data-mb-screen><p>Words</p><svg width="16" height="16"></svg></div>'), false, 'an icon does not draw the option');
  assert.equal(hasPicture('<div data-mb-screen-note><div></div></div>'), false, 'the attribute name is matched whole');
});

test('#595: scenesPerOption tells when every option has its own scene on the card (the Inbox layout reads it)', () => {
  const screen = (id: string) => ({ html: `<div style="width:100%;height:400px">Practice page, ${id}</div>` });
  const options = [{ id: 'under', label: 'Send under the field' }, { id: 'today', label: 'Keep today' }];
  const single = { subject: 'ui', parts: undefined, options, preview: { today: screen('today'), options: { under: screen('under'), today: screen('today') } } };
  assert.equal(scenesPerOption(single as never, true), true);
  const missing = { ...single, preview: { today: screen('today'), options: { under: screen('under') } } };
  assert.equal(scenesPerOption(missing as never, true), false);
  const drawn = { ...single, preview: { today: { draw: { nodes: [] } }, options: { under: { draw: { nodes: [{ id: 'a', kind: 'server', label: 'A' }] } }, today: { draw: { nodes: [] } } } } };
  assert.equal(scenesPerOption(drawn as never, true), false);
  assert.equal(scenesPerOption(drawn as never, false), true);
});

test('the card standard (#463), then what the Board refuses, open both tools; the ticket path stores the subject', () => {
  assert.ok(ticketTool.description.startsWith(CARD_STANDARD + ' ' + CHECKS_RULE));
  assert.ok(ticketTool.inputSchema.properties.decisionSubject);
  const helper = readFileSync(new URL('../scripts/board-tools.mjs', import.meta.url), 'utf8');
  assert.match(helper, /\{name:'board_ask_human',description:CARD_STANDARD\+' '\+CHECKS_RULE\+' Ask Owner/);
  const blocker = { stakes: 'blocker', mode: 'design', subject: 'redesign', title: 'Keep or drop', goal: 'Settle it.', answerUse: 'I build it.', ask: 'Keep or drop each change?',
    learning: 'none', page: 'http://127.0.0.1:47831/artifacts/ui#rail', comesFrom: 'A synthetic redesign.', standsNow: 'Nothing runs.', parts: parts() };
  assert.equal(ticketDocument({ ...blocker, decisionSubject: 'ui' }).subject, 'ui');
  assert.equal(ticketDocument(blocker).subject, undefined);
  assert.equal(ticketDocument({ ...blocker, kind: 'fact' }).kind, 'fact', '#492: a ticket fact card keeps its kind');
  assert.equal(ticketDocument(blocker).kind, undefined);
  assert.throws(() => ticketDocument({ ...blocker, kind: 'choice' }), /kind/);
  assert.throws(() => ticketDocument({ ...blocker, decisionSubject: 'screen' }), /decisionSubject/);
  assert.throws(() => ticketDocument({ ...blocker, stakes: 'participation', learning: 'low', parts: undefined, decisionSubject: 'ui' }), /decisionSubject/);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'question-subject-'));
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
    publish: (id: string, page: string) => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers,
      body: JSON.stringify({ source: { provider: 'claude', sessionId: 'synthetic-worker', path: null }, input: { id, title: id, html: page, project: 'atlas', origin: 'work', reason: 'question', purpose: 'decide', needs: 'decide', topics: ['sandbox'], answers: 'Which rows stay?' } }) }),
    revise: (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/input-api/revise', { method: 'POST', headers, body: JSON.stringify({ identity, input }) }),
    ask: (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/input-api/ask', { method: 'POST', headers, body: JSON.stringify({ identity, input: { requestId: randomUUID(), ...input } }) }),
    close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('#597: the ask route posts words-only screen cards and cards without a subject with no warning', async () => {
  const f = fixture();
  try {
    for (const [id, page] of Object.entries(pages)) assert.equal((await f.publish(id, page)).status, 200);
    const ticket = { stakes: 'blocker', mode: 'design', subject: 'redesign', title: 'Keep or drop', goal: 'Settle it.', answerUse: 'I build it.', ask: 'Keep or drop each change?',
      learning: 'none', page: 'http://127.0.0.1:47831/artifacts/words#rail', comesFrom: 'A synthetic redesign.', standsNow: 'Nothing runs.', parts: parts() };
    for (const input of [{ document: card('ui') }, { document: card(null, { subject: 'ui' }) }, { document: card('words', { subject: 'ui' }) },
      { document: card('words', { subject: 'system' }) }, { document: card('ui', { subject: 'ui' }) }, { ticket }, { ticket: { ...ticket, decisionSubject: 'ui' } }]) {
      const response = await f.ask(input), body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.warnings, undefined, JSON.stringify(body.warnings));
    }
  } finally { f.close(); }
});
