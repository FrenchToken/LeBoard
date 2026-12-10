import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PAGE_LIVE_PARTS, PAGE_NOTES } from '../server/page-notes-script';
import { PartSchema } from '../server/question-parts';
import { AttentionStore } from '../server/attention';
import { BoardStore } from '../server/store';
import { postPartChoice, placeParts } from '../src/lib/liveParts';
import { createColumnStore } from '../src/lib/columns';
import type { QuestionDocument, QuestionPart } from '../shared/attention';

const part: QuestionPart = { id: 'chip', ask: 'How should chips look?', options: [
  { id: 'filled', label: 'Filled', preview: { choice: 'chip=filled' } },
  { id: 'outline', label: 'Outline', preview: { choice: 'chip=outline' } },
] };

function frame() {
  const listeners: Record<string, ((event: any) => void)[]> = {};
  const messages: any[] = [], work: (() => void)[] = [], elements: any[] = [];
  const parent = { postMessage: (message: unknown) => messages.push(message) };
  const window: { scrollY: number; masterBoard?: { apply: (choice: any) => void } } = { scrollY: 10 };
  // #398 (PR #410): the step box also scans the text lines above the region, so the page's document needs a body, a text walker and a range.
  // The synthetic page has no text node and no heading: `intro` and `prev` are null and `lines` is empty.
  const document = { documentElement: {}, body: {}, createTreeWalker: () => ({ nextNode: () => null }), createRange: () => ({}), querySelectorAll: (selector: string) => elements.filter(element => element.attrs[selector.slice(1, -1)] != null)
    .map(element => Object.assign(element, { getAttribute: (name: string) => element.attrs[name] ?? null })),
    getElementById: (id: string) => elements.find(element => element.id === id) ?? null };
  const addEventListener = (name: string, listener: (event: any) => void) => (listeners[name] ??= []).push(listener);
  const fire = (name: string, event: any = {}) => listeners[name]?.forEach(listener => listener(event));
  const flush = () => { for (let limit = 20; work.length && limit > 0; limit--) work.shift()!(); assert.equal(work.length, 0); };
  const observer = class { constructor(readonly callback: () => void) {} observe() { this.callback(); } };
  new Function('window', 'document', 'parent', 'addEventListener', 'requestAnimationFrame', 'ResizeObserver', 'NodeFilter', PAGE_LIVE_PARTS)(
    window, document, parent, addEventListener, (callback: () => void) => { work.push(callback); return 1; }, observer, { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 });
  return { window, messages, elements, fire, flush, send: (data: unknown, source: unknown = parent) => { fire('message', { source, data }); flush(); } };
}

test('a preview posts the choice only; ordinary options and absent frames have no side effect', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const document: QuestionDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic live choices',
      ask: 'Choose both settings.', comesFrom: 'Compare a synthetic screen.', standsNow: 'The screen is a preview.',
      accepts: { text: true }, parts: [part, { id: 'paper', ask: 'Which paper?' }] };
    const request = store.ask({ sessionId: 'claude:synthetic-live', attribution: 'confirmed-transcript' } as any, { requestId: randomUUID(), document });
    const before = store.draft(request.id);
    const messages: unknown[] = [];
    const target = { postMessage: (data: unknown, origin: string) => { assert.equal(origin, '*'); messages.push(data); } };
    postPartChoice(target, part, part.options![1]);
    assert.deepEqual(messages, [{ type: 'master-board:choice', partId: 'chip', optionId: 'outline' }]);
    postPartChoice(target, part, { id: 'ordinary', label: 'Ordinary' });
    postPartChoice(target, part, { id: 'forged', label: 'Forged', preview: { choice: 'paper=plain' } });
    postPartChoice(null, part, part.options![0]);
    assert.equal(messages.length, 1);
    assert.deepEqual(store.draft(request.id), before);
    assert.equal(store.get(request.id).answer, null);
    assert.equal(store.mailbox(request.asker as any).unread.length, 0);
  } finally { db.close(); }
});

test('preview choices validate against their own part and option and reject extra fields', () => {
  assert.deepEqual(PartSchema.parse(part), part);
  for (const choice of ['paper=outline', 'chip=filled=outline', 'chip=missing']) {
    assert.throws(() => PartSchema.parse({ ...part, options: [{ ...part.options![1], preview: { choice } }, part.options![0]] }), /preview.choice/);
  }
  assert.throws(() => PartSchema.parse({ ...part, options: [{ ...part.options![0], preview: { choice: 'chip=filled', script: 'x' } }, part.options![1]] }));
  assert.ok(PAGE_NOTES.includes(PAGE_LIVE_PARTS), 'every served page receives the listener');
});

test('the three MCP tools expose preview.choice in their document and ticket schemas without a server', () => {
  const root = mkdtempSync(join(tmpdir(), 'live-parts-schema-'));
  try {
    const config = join(root, 'input.json');
    writeFileSync(config, JSON.stringify({ url: 'http://127.0.0.1:1', token: 'synthetic-unused-token' }));
    const child = spawnSync(process.execPath, [resolve('scripts/human-input.mjs'), '--config', config], {
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n', encoding: 'utf8', timeout: 5000,
      env: { HOME: root, PATH: process.env.PATH },
    });
    assert.equal(child.status, 0, child.stderr);
    const tools = JSON.parse(child.stdout.trim()).result.tools;
    const properties = (name: string) => tools.find((tool: any) => tool.name === name).inputSchema.properties;
    for (const schema of [properties('board_ask_human').document, { properties: properties('board_ask_ticket') },
      properties('board_revise_question').document, properties('board_revise_question').ticket]) {
      const preview = schema.properties.parts.items.properties.options.items.properties.preview;
      assert.deepEqual(preview.required, ['choice']); assert.equal(preview.additionalProperties, false);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the frame calls apply first, clicks only the first tagged fallback, and ignores undeclared pages and foreign senders', () => {
  const f = frame(), applied: unknown[] = [], clicks: string[] = [];
  f.elements.push({ attrs: { 'data-mb-choice': 'chip=outline' }, click: () => clicks.push('first') },
    { attrs: { 'data-mb-choice': 'chip=outline' }, click: () => clicks.push('second') });
  f.window.masterBoard = { apply: value => applied.push(value) };
  f.send({ type: 'master-board:choice', partId: 'chip', optionId: 'outline' });
  assert.deepEqual(applied, [{ part: 'chip', option: 'outline' }]); assert.deepEqual(clicks, []);
  f.send({ type: 'master-board:choice', partId: 'chip', optionId: 'outline' }, {});
  assert.equal(applied.length, 1);
  delete f.window.masterBoard;
  f.send({ type: 'master-board:choice', partId: 'chip', optionId: 'outline' });
  assert.deepEqual(clicks, ['first']);
  f.elements.length = 0;
  f.send({ type: 'master-board:choice', partId: 'chip', optionId: 'outline' });
  assert.equal(f.messages.length, 0); assert.deepEqual(clicks, ['first']);
});

test('step-top uses the tagged element then the part step ID and reports missing or hidden steps honestly', () => {
  const f = frame(); let top = 90;
  f.elements.push({ id: 'chip-style', attrs: {}, getClientRects: () => [1], getBoundingClientRect: () => ({ top: 200 }) },
    { attrs: { 'data-mb-step': 'chip' }, getClientRects: () => [1], getBoundingClientRect: () => ({ top }) });
  f.send({ type: 'master-board:step-top', partId: 'chip', step: 'chip-style', serial: 3 });
  assert.deepEqual(f.messages.at(-1), { type: 'master-board:step-top', partId: 'chip', top: 100, serial: 3 });
  top = 140; f.fire('resize'); f.flush(); assert.equal(f.messages.at(-1).top, 150);
  top = 170; f.fire('scroll'); f.flush(); assert.equal(f.messages.at(-1).top, 180);
  f.elements.pop(); f.fire('load'); f.flush(); assert.equal(f.messages.at(-1).top, 210);
  f.elements[0].getClientRects = () => []; f.fire('resize'); f.flush(); assert.equal(f.messages.at(-1).top, null);
  f.send({ type: 'master-board:step-top', partId: 'missing' }); assert.equal(f.messages.at(-1).top, null);
});

test('scroll-to answers with the step box: the tagged element first, then the step ID; a missing step says null', () => {
  const f = frame();
  f.elements.push({ id: 'chip-style', attrs: {}, getClientRects: () => [1], getBoundingClientRect: () => ({ top: 200, height: 80, left: 4, width: 120 }) },
    { attrs: { 'data-mb-step': 'chip' }, getClientRects: () => [1], getBoundingClientRect: () => ({ top: 90, height: 240, left: 12, width: 300 }) });
  f.send({ type: 'master-board:scroll-to', partId: 'chip', step: 'chip-style', serial: 7 });
  assert.deepEqual(f.messages.at(-1), { type: 'master-board:step-box', partId: 'chip', top: 100, height: 240, left: 12, width: 300, intro: null, prev: null, lines: [], serial: 7 });
  f.elements.pop();
  f.send({ type: 'master-board:scroll-to', partId: 'chip', step: 'chip-style', serial: 8 });
  assert.deepEqual(f.messages.at(-1), { type: 'master-board:step-box', partId: 'chip', top: 210, height: 80, left: 4, width: 120, intro: null, prev: null, lines: [], serial: 8 });
  f.send({ type: 'master-board:scroll-to', partId: 'missing', serial: 9 });
  assert.deepEqual(f.messages.at(-1), { type: 'master-board:step-box', partId: 'missing', top: null, height: null, left: null, width: null, intro: null, prev: null, lines: [], serial: 9 });
  const count = f.messages.length;
  f.send({ type: 'master-board:scroll-to', partId: 'chip', serial: 10 }, {});
  f.send({ type: 'master-board:scroll-to', partId: '../bad', serial: 11 });
  assert.equal(f.messages.length, count, 'foreign senders and bad IDs get no answer');
});

test('parts follow step order without overlap; missing steps stack; the right width is remembered', () => {
  const parts = [{ id: 'go', ask: 'Go?' }, part, { id: 'paper', step: 'board', ask: 'Which paper?' }, { id: 'lost', ask: 'Missing?' }];
  const placed = placeParts(parts, { chip: 40, paper: 400 }, { chip: 200, paper: 100, go: 80, lost: 80 });
  assert.deepEqual(placed.positions, { chip: 40, paper: 400, go: 524, lost: 628 });
  const crowded = placeParts(parts, { chip: 40, paper: 200 }, { chip: 300, paper: 100, go: 80, lost: 80 }, 'paper');
  assert.equal(crowded.positions.paper, 200, 'the focused part stays at its step when a preceding question is too tall');
  assert.ok(crowded.positions.chip >= crowded.positions.paper + 100 + 24);
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const columns = createColumnStore(() => storage);
  assert.equal(columns.width('reader'), 420); columns.setWidth('reader', 480);
  assert.equal(createColumnStore(() => storage).width('reader'), 480);
});

test('a trusted click on the page\'s own data-mb-choice control tells the Board; the Board\'s own click does not echo', () => {
  const page = frame();
  const control = { getAttribute: (name: string) => (name === 'data-mb-choice' ? 'chip=outline' : null), closest: (selector: string) => (selector === '[data-mb-choice]' ? control : null) };
  const inside = { closest: (selector: string) => (selector === '[data-mb-choice]' ? control : null) };
  const outside = { closest: () => null };
  page.fire('click', { isTrusted: true, target: inside });
  assert.deepEqual(page.messages, [{ type: 'master-board:page-choice', partId: 'chip', optionId: 'outline' }]);
  page.fire('click', { isTrusted: false, target: inside });
  page.fire('click', { isTrusted: true, target: outside });
  page.fire('click', { isTrusted: true, target: { closest: () => ({ getAttribute: () => 'nochoice' }) } });
  assert.equal(page.messages.length, 1, 'a script click, a click elsewhere and a malformed value post nothing');
  // The Board's choice message clicks the control through the page; that click is not his, so nothing comes back.
  page.window.masterBoard = undefined;
  page.elements.push({ attrs: { 'data-mb-choice': 'chip=filled' }, click: () => page.fire('click', { isTrusted: false, target: inside }) });
  page.send({ type: 'master-board:choice', partId: 'chip', optionId: 'filled' });
  assert.equal(page.messages.length, 1);
});
