import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { PracticeSchema } from '../server/role-inbox';

/*
 * figure@3's questions. The tests have no browser, so a small DOM below runs the
 * real kit file. A kit version never changes once released: a bug found later
 * costs a new version, so its behaviour is pinned here. The look (CSS, phone
 * width, dark mode) is not checked here.
 */

const KIT = readFileSync(new URL('../shared/kits/figure@3/figure.js', import.meta.url), 'utf8');

class El {
  children: El[] = []; parent: El | null = null; attrs = new Map<string, string>(); listeners = new Map<string, (() => void)[]>();
  id = ''; className = ''; textContent = ''; value = ''; hidden = false; disabled = false; placeholder = ''; type = ''; maxLength = 0;
  style = { minWidth: '' };
  constructor(public tag: string) {}
  get parentNode() { return this.parent; }
  private get classes() { return this.className.split(' ').filter(Boolean); }
  classList = {
    add: (name: string) => { if (!this.classes.includes(name)) this.className = [...this.classes, name].join(' '); },
    toggle: (name: string, on: boolean) => { this.className = this.classes.filter(c => c !== name).concat(on ? [name] : []).join(' '); },
    contains: (name: string) => this.classes.includes(name),
  };
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string) { return this.attrs.has(name); }
  toggleAttribute(name: string, on: boolean) { if (on) this.attrs.set(name, ''); else this.attrs.delete(name); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
  insertBefore(node: El, ref: El | null) { node.remove(); node.parent = this; this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, node); return node; }
  appendChild(node: El) { return this.insertBefore(node, null); }
  append(...nodes: (El | string)[]) { for (const node of nodes) { if (typeof node !== 'string') { this.appendChild(node); continue; } const text = new El('#text'); text.textContent = node; this.appendChild(text); } }
  after(node: El) { const siblings = this.parent!.children; this.parent!.insertBefore(node, siblings[siblings.indexOf(this) + 1] ?? null); }
  matches(selector: string) {
    const attr = selector.match(/^\[([\w-]+)(?:="(.*)")?\]$/);
    if (attr) return attr[2] === undefined ? this.attrs.has(attr[1]) : this.attrs.get(attr[1]) === attr[2];
    if (selector[0] === '.') return this.classes.includes(selector.slice(1));
    if (selector[0] === '#') return this.id === selector.slice(1);
    return this.tag === selector;
  }
  closest(selector: string): El | null { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  querySelectorAll(selector: string): El[] { return this.children.flatMap(c => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]); }
  querySelector(selector: string): El | null { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type: string, listener: () => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
  click() { if (!this.disabled) for (const listener of this.listeners.get('click') ?? []) listener(); }
  focus() {}
  get text(): string { return this.textContent + this.children.map(c => c.text).join(''); }
}

type Practice = { type: string; figure: string; chosen: number[]; correct: boolean; hints: number; revealed: boolean };
type FigApi = { id: string; answer: (i: number) => void; seek: (t: number) => void };

function page({ storage = new Map<string, string>(), readyState = 'complete', kit = 'figure@3', reduced = false } = {}) {
  const html = new El('html'), head = new El('head'), body = new El('body');
  html.append(head, body);
  const loaded: (() => void)[] = [], posted: Practice[] = [], warnings: string[] = [];
  const frames = new Map<number, (now: number) => void>();
  const observers: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
  let frameId = 0;
  const document = {
    readyState, currentScript: null as El | null,
    createElement: (tag: string) => new El(tag),
    getElementById: (id: string) => html.querySelector(`#${id}`),
    querySelector: (selector: string) => html.querySelector(selector),
    querySelectorAll: (selector: string) => html.querySelectorAll(selector),
    addEventListener: (type: string, listener: () => void) => { if (type === 'DOMContentLoaded') loaded.push(listener); },
  };
  const window: Record<string, unknown> = {
    document, console: { warn: (text: string) => warnings.push(text) }, location: { pathname: '/pages/one/1' },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } },
    requestAnimationFrame: (callback: (now: number) => void) => { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame: (id: number) => frames.delete(id), performance: { now: () => 0 },
    matchMedia: () => ({ matches: reduced }),
    getComputedStyle: (element: El) => ({ fontSize: element.getAttribute('font-size') || '16px' }),
    IntersectionObserver: class { constructor(callback: typeof observers[number]) { observers.push(callback); } observe() {} },
    parent: { postMessage: (event: unknown) => posted.push(JSON.parse(JSON.stringify(event))) },
  };
  window.window = window;
  vm.runInNewContext(kit === 'figure@3' ? KIT : readFileSync(new URL(`../shared/kits/${kit}/figure.js`, import.meta.url), 'utf8'), window);
  const script = (parent = body) => { const tag = new El('script'); parent.appendChild(tag); document.currentScript = tag; return tag; };
  return {
    body, head, document, posted, warnings, storage, script, frames,
    intersect: (isIntersecting: boolean) => observers.forEach(callback => callback([{ isIntersecting }])),
    advance: (now: number) => { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(now)); },
    finishLoading: () => loaded.forEach(listener => listener()),
    Check: window.Check as (cfg: unknown) => FigApi,
    Fig: window.Fig as { create: (id: string, cfg: unknown) => FigApi },
    figs: window.__figs as FigApi[],
  };
}

const adam = {
  id: 'adam-state',
  question: 'Adam trains a model. How many extra numbers does it keep for each parameter?',
  options: ['0', '1', '2', '4'],
  answer: 2,
  hints: ['Adam tracks the mean of the gradient.', 'It also tracks the mean of the squared gradient.'],
  explain: 'Two: m and v.',
  wrong: ['Plain SGD keeps no state.', 'SGD with momentum keeps only m.', null, 'Counts m and v twice.'],
};
const listed = (root: { querySelector: El['querySelector'] }) => root.querySelector('.fig-wrong')?.children.map(item => item.text) ?? null;
const everyConfusion = ['0: Plain SGD keeps no state.', '1: SGD with momentum keeps only m.', '4: Counts m and v twice.'];

test('Check: the hint ladder keeps the confusions hidden, then the third wrong choice lists every wrong option under explain', () => {
  const p = page();
  p.script();
  const api = p.Check(adam);
  assert.equal(p.figs[0], api, 'a check appears in window.__figs');
  assert.equal(listed(p.body), null);
  api.answer(0);
  assert.equal(p.body.querySelector('.fig-hint')!.textContent, `Hint 1: ${adam.hints[0]}`);
  assert.equal(listed(p.body), null);
  api.answer(1);
  assert.equal(p.body.querySelector('.fig-hint')!.textContent, `Hint 2: ${adam.hints[1]}`);
  assert.equal(listed(p.body), null);
  assert.equal(p.posted.length, 0, 'no practice event before the end');
  api.answer(3);
  assert.equal(p.body.querySelector('.fig-predict-r')!.textContent, 'Not quite. Two: m and v.');
  assert.deepEqual(listed(p.body), everyConfusion);
  const panel = p.body.querySelector('.fig-predict')!;
  assert.ok(panel.children.indexOf(p.body.querySelector('.fig-wrong')!) > panel.children.indexOf(p.body.querySelector('.fig-predict-r')!), 'the list comes under explain');
  assert.equal(p.body.querySelector('.fig-skip'), null);
  assert.equal(p.posted.length, 1);
  const { type, ...practice } = p.posted[0];
  assert.equal(type, 'master-board:practice');
  assert.deepEqual([practice.figure, practice.chosen, practice.correct, practice.hints, practice.revealed], ['adam-state', [0, 1, 3], false, 2, false]);
  assert.doesNotThrow(() => PracticeSchema.parse({ version: 1, ...practice }), 'the event is the one the Board records');
  api.answer(2);
  assert.equal(p.posted.length, 1, 'the end is final');
  assert.equal(p.body.querySelector('svg') ?? p.body.querySelector('canvas'), null, 'a check draws nothing');
});

test('figure@4 never autoplays and a reader-triggered step settles within 150 ms', () => {
  const p = page({ kit: 'figure@4' });
  const root = new El('figure'); root.id = 'calm-step'; p.body.append(root);
  const times: number[] = [];
  p.Fig.create(root.id, { duration: 8, steps: [{ at: 4, label: 'First' }, { at: 8, label: 'Next' }], draw: (s: { t: number }) => times.push(s.t) });
  p.intersect(true);
  assert.equal(p.frames.size, 0);
  assert.equal(times.at(-1), 0);
  root.querySelector('.fig-play')!.click();
  p.advance(75);
  assert.equal(times.at(-1), 2);
  p.advance(150);
  assert.equal(times.at(-1), 4);
  assert.equal(p.frames.size, 0);
  root.querySelector('.fig-play')!.click();
  p.intersect(false);
  assert.equal(p.frames.size, 0, 'leaving the viewport pauses a started step');
});

test('figure@4 keeps Check evidence and changes reduced-motion steps at once', () => {
  const p = page({ kit: 'figure@4', reduced: true });
  p.script(); p.Check(adam).answer(2);
  assert.deepEqual(listed(p.body), everyConfusion);
  assert.equal(p.posted.length, 1);
  const root = new El('figure'); root.id = 'reduced-step'; p.body.append(root);
  const times: number[] = [];
  const api = p.Fig.create(root.id, { duration: 8, steps: [{ at: 4, label: 'First' }, { at: 8, label: 'Next' }], draw: (s: { t: number }) => times.push(s.t) });
  api.seek(0);
  root.querySelector('.fig-play')!.click();
  assert.equal(times.at(-1), 4);
  assert.equal(p.frames.size, 0);
});

test('figure@4 keeps even small authored SVG labels at 14 px and refits changed drawings', () => {
  const p = page({ kit: 'figure@4' });
  const root = new El('figure'), svg = new El('svg'), text = new El('text');
  root.id = 'small-label'; root.className = 'fig';
  Object.assign(svg, { viewBox: { baseVal: { width: 680 } } });
  text.setAttribute('font-size', '10'); svg.append(text); root.append(svg); p.body.append(root);
  const api = p.Fig.create(root.id, { draw() {} });
  assert.equal(svg.style.minWidth, '952px', 'a 10-unit label requires a drawing wider than its viewBox');
  assert.equal(root.querySelectorAll('.fig-canvas').length, 1);
  text.setAttribute('font-size', '15');
  (api as FigApi & { redraw: () => void }).redraw();
  assert.equal(svg.style.minWidth, '635px');
  assert.equal(root.querySelectorAll('.fig-canvas').length, 1, 'redrawing does not add another wrapper');
  Object.assign(svg, { getScreenCTM: () => ({ c: 0, d: 1 }) });
  Object.assign(text, { getScreenCTM: () => ({ c: 0, d: 0.5 }) });
  (api as FigApi & { redraw: () => void }).redraw();
  assert.equal(svg.style.minWidth, '1270px', 'a label scaled in its group also keeps its physical font size');
});

test('Check: the right answer and "Show the answer" both end the question and show the confusions', () => {
  const right = page();
  right.script();
  right.Check({ ...adam, wrong: ['a', 'b', 'never shown: this is the answer', 'c'] }).answer(2);
  assert.equal(right.body.querySelector('.fig-predict-r')!.textContent, 'Right. Two: m and v.');
  assert.deepEqual(listed(right.body), ['0: a', '1: b', '4: c']);
  assert.deepEqual([right.posted[0].chosen, right.posted[0].correct], [[2], true]);

  const shown = page();
  shown.script();
  shown.Check(adam);
  shown.body.querySelector('.fig-skip')!.click();
  assert.equal(shown.body.querySelector('.fig-predict-r')!.textContent, adam.explain);
  assert.deepEqual(listed(shown.body), everyConfusion);
  assert.deepEqual([shown.posted[0].chosen, shown.posted[0].correct, shown.posted[0].revealed], [[-1], false, true]);
});

test('a saved answer comes back with its confusions and sends nothing; a changed question is asked again', () => {
  const storage = new Map<string, string>();
  const first = page({ storage });
  first.script();
  first.Check(adam).answer(2);
  const again = page({ storage });
  again.script();
  again.Check(adam);
  assert.equal(again.body.querySelector('.fig-predict-r')!.textContent, 'Right. Two: m and v.');
  assert.deepEqual(listed(again.body), everyConfusion);
  assert.ok(again.body.querySelector('.fig-check')!.classList.contains('answered'));
  assert.ok(again.body.querySelectorAll('.fig-option').every(option => option.disabled));
  assert.equal(again.body.querySelector('.fig-skip'), null);
  assert.equal(again.posted.length, 0);

  const changed = page({ storage });
  changed.script();
  changed.Check({ ...adam, question: 'Another question?' });
  assert.equal(listed(changed.body), null);
  assert.equal(changed.body.querySelector('.fig-predict-r'), null);
});

test('data-after-answer hides what is already there and what the page adds after an inline Check, until the end', () => {
  const p = page({ readyState: 'loading' });
  const before = new El('p'), after = new El('p');
  before.setAttribute('data-after-answer', adam.id);
  after.setAttribute('data-after-answer', adam.id);
  p.body.appendChild(before);
  p.script();
  const api = p.Check(adam);
  p.body.appendChild(after);
  p.finishLoading();
  assert.ok(before.hasAttribute('hidden') && after.hasAttribute('hidden'));
  api.answer(2);
  assert.ok(!before.hasAttribute('hidden') && !after.hasAttribute('hidden'));
});

test('Check renders in its mount (element or selector), or right after its script tag in order', () => {
  const p = page();
  const box = new El('div');
  box.id = 'box';
  p.body.appendChild(box);
  p.Check({ ...adam, id: 'by-element', mount: box });
  p.Check({ ...adam, id: 'by-selector', mount: '#box' });
  assert.deepEqual(box.children.map(c => c.id), ['by-element', 'by-selector']);
  const script = p.script();
  const next = new El('p');
  p.body.appendChild(next);
  p.Check({ ...adam, id: 'first' });
  p.Check({ ...adam, id: 'second' });
  assert.deepEqual(p.body.children.map(c => c.id || c.tag), ['box', 'script', 'first', 'second', 'p']);
  assert.equal(p.body.children[1], script);
  assert.deepEqual([...p.figs].map(f => f.id), ['by-element', 'by-selector', 'first', 'second']);
});

test('Check refuses what would lose the question or its evidence', () => {
  const p = page();
  p.script();
  assert.throws(() => p.Check({ ...adam, id: '' }), /id must have/);
  assert.throws(() => p.Check({ ...adam, id: 'x'.repeat(81) }), /id must have/);
  assert.throws(() => p.Check({ ...adam, question: '' }), /give a question/);
  assert.throws(() => p.Check({ ...adam, options: ['only'], answer: 0 }), /2 to 8 options/);
  assert.throws(() => p.Check({ ...adam, options: Array(9).fill('o'), answer: 0 }), /2 to 8 options/);
  assert.throws(() => p.Check({ ...adam, answer: 4 }), /answer must be an index/);
  assert.throws(() => p.Check({ ...adam, mount: '#missing' }), /no element #missing/);
  p.Check(adam);
  assert.throws(() => p.Check(adam), /already used/);
  p.document.currentScript = null;
  assert.throws(() => p.Check({ ...adam, id: 'no-script' }), /give a mount/);
  p.script(p.head);
  assert.throws(() => p.Check({ ...adam, id: 'in-head' }), /give a mount/);
});

test('a wrong array of another length shows no list; no wrong array behaves as figure@2', () => {
  const off = page();
  off.script();
  off.Check({ ...adam, wrong: ['one'] }).answer(2);
  assert.equal(listed(off.body), null);
  assert.equal(off.warnings.length, 1);
  assert.equal(off.posted.length, 1, 'the answer still counts');

  const none = page();
  none.script();
  none.Check({ ...adam, wrong: undefined }).answer(2);
  assert.equal(listed(none.body), null);
  assert.equal(none.warnings.length, 0);
});

test('a figure prediction uses the same question: predict.wrong, the panel before the caption, the state, the event', () => {
  const p = page();
  const root = new El('figure'), caption = new El('figcaption');
  root.id = 'fig-adam';
  root.appendChild(caption);
  p.body.appendChild(root);
  const after = new El('p');
  after.setAttribute('data-after-answer', 'fig-adam');
  p.body.appendChild(after);
  const states: { answered: boolean }[] = [];
  const { id: _id, ...predict } = adam;
  const api = p.Fig.create('fig-adam', { duration: 4, predict: { ...predict, at: 0 }, draw: (s: { answered: boolean }) => { states.push({ ...s }); } });
  assert.equal(root.querySelector('.fig-predict'), null, 'a figure asks when it reaches predict.at');
  root.querySelector('.fig-play')!.click();
  assert.equal(root.children[root.children.indexOf(caption) - 1], root.querySelector('.fig-predict'));
  assert.ok(after.hasAttribute('hidden'));
  api.answer(0);
  assert.equal(listed(root), null);
  api.answer(2);
  assert.deepEqual(listed(root), everyConfusion);
  assert.ok(!after.hasAttribute('hidden'));
  assert.deepEqual([p.posted.length, p.posted[0].figure, p.posted[0].chosen, p.posted[0].hints], [1, 'fig-adam', [0, 2], 1]);
  api.seek(1);
  assert.equal(states.at(-1)!.answered, true, 'draw sees the end of the question');
});
