import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { PAGE_OUTLINE_SCRIPT } from '../server/page-outline-script';
import { questionsAtHeadings } from '../shared/page-outline';
import { pageOutlineQuestions } from '../src/lib/pageOutline';

test('the page outline assigns stable unique ids, keeps authored anchors, updates and scrolls through the parent', () => {
  const messages: any[] = [], listeners: Record<string, (event: any) => void> = {};
  let mutation: (() => void) | undefined;
  const body = {};
  const parent = { postMessage: (message: unknown) => messages.push(message) };
  const headings = ['h2', 'h3', 'h2'].map((tag, i) => ({ id: i === 0 ? 'intro' : '', tagName: tag.toUpperCase(), textContent: i ? 'Repeated title' : 'Intro',
    parentElement: body, getClientRects: () => [1], getBoundingClientRect: () => ({ top: i * 300 }) }));
  const document = { body, documentElement: {}, readyState: 'complete', querySelectorAll: () => headings, getElementById: (id: string) => headings.find(heading => heading.id === id) };
  runInNewContext(PAGE_OUTLINE_SCRIPT, { document, parent, scrollY: 0, addEventListener: (name: string, fn: any) => { listeners[name] = fn; },
    requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
    MutationObserver: class { constructor(fn: () => void) { mutation = fn; } observe() {} }, ResizeObserver: class { observe() {} },
  });
  const items = messages.find(message => message.type === 'master-board:outline').items;
  assert.deepEqual(Array.from(items, (item: any) => item.id), ['intro', 'mb-repeated-title', 'mb-repeated-title-2']);
  assert.deepEqual(Array.from(items, (item: any) => item.level), [2, 3, 2]);
  headings[1].textContent = 'Changed title'; mutation!();
  assert.equal(headings[1].id, 'mb-repeated-title');
  assert.equal(messages.filter(message => message.type === 'master-board:outline').at(-1).items[1].text, 'Changed title');
  listeners.message({ source: {}, data: { type: 'master-board:scroll-to', id: 'intro' } });
  assert.equal(messages.filter(message => message.type === 'master-board:outline-target').length, 0);
  listeners.message({ source: parent, data: { type: 'master-board:scroll-to', id: headings[2].id } });
  assert.equal(messages.at(-1).top, 600);
  listeners.message({ source: parent, data: { type: 'master-board:outline-viewport', top: 600 } });
  assert.equal(messages.at(-1).id, headings[2].id);
});
test('part questions keep their anchors and answered state under the first matching heading', () => {
  const request = { id: 'input:sample', text: '', document: { context: [{ type: 'text', md: '[Read](/artifacts/sample)' }], parts: [
    { id: 'a', ask: 'Check A', step: 'step-a' }, { id: 'b', ask: 'Check B', step: 'step-b' },
  ] }, answer: { parts: [{ id: 'a', label: 'Saved' }] } };
  const questions = pageOutlineQuestions([request] as never, 'sample');
  assert.equal(questions[0].answered, true); assert.equal(questions[1].answered, false);
  const headings = [{ id: 'title-a', level: 2, text: 'A', top: 0, anchors: ['step-a'] }, { id: 'detail-a', level: 3, text: 'Detail', top: 20, anchors: ['step-a'] }, { id: 'title-b', level: 2, text: 'B', top: 200, anchors: ['step-b'] }];
  const grouped = questionsAtHeadings(headings, [...questions, questions[0]]);
  assert.equal(grouped.get('title-a')?.length, 1); assert.equal(grouped.has('detail-a'), false);
  assert.equal(grouped.get('title-b')?.[0].answered, false);
});
