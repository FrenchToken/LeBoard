import test from 'node:test';
import assert from 'node:assert/strict';
import { ContentBlockSchema } from '../server/decision-card';
import { PartSchema } from '../server/question-parts';
import { runInNewContext } from 'node:vm';
import { buildBoardCanvasDoc, canvasPeekRequest } from '../shared/board-canvas';
import { referencePeekRequest } from '../src/components/DecisionCard';
import type { InputRequest } from '../shared/attention';

test('file references share one parser for validation and Source Peek', () => {
  const item = { title: 'Example', url: 'file:///tmp/one%20file.md#L12', quote: 'exact text', note: 'Source lines.', checked: '2026-11-25' };
  const block = (url: string) => ({ type: 'references', items: [{ ...item, url }] });
  assert.equal(ContentBlockSchema.safeParse(block(item.url)).success, true);
  assert.deepEqual(referencePeekRequest(item), { kind: 'file', path: '/tmp/one file.md', line: 12, quote: 'exact text' });
  assert.deepEqual(referencePeekRequest({ ...item, url: 'file:///tmp/sample.md:18' }), { kind: 'file', path: '/tmp/sample.md', line: 18, quote: 'exact text' });
  for (const url of ['file://remote/tmp/sample.md', 'file:///tmp/../sample.md', 'file:///tmp/%2e%2e/sample.md', 'file:///tmp/%00sample.md']) {
    assert.equal(ContentBlockSchema.safeParse(block(url)).success, false);
    assert.equal(referencePeekRequest({ ...item, url }), null);
  }
});

test('board:peek accepts local file, artifact and source citations', () => {
  assert.deepEqual(canvasPeekRequest({ type: 'board:peek', file: '/tmp/example.md', line: '8', quote: 'row' }),
    { kind: 'file', path: '/tmp/example.md', line: 8, quote: 'row' });
  assert.deepEqual(canvasPeekRequest({ type: 'board:peek', href: '/artifacts/figure#step-2' }),
    { kind: 'page', pageId: 'figure', section: 'step-2', quote: undefined });
  assert.equal(canvasPeekRequest({ type: 'board:peek', href: '/sources/source-1' })?.kind, 'source');
  assert.equal(canvasPeekRequest({ type: 'board:peek', href: 'https://example.com/' }), null);
  assert.equal(canvasPeekRequest({ type: 'other', href: 'file:///tmp/example.md' }), null);
});

test('the live canvas bridge forwards local anchor clicks and leaves external links alone', () => {
  const html = buildBoardCanvasDoc({ html: '', mode: 'live', theme: 'light' });
  const bridge = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
  const posted: unknown[] = [];
  const listeners: Record<string, (event: unknown) => void> = {};
  class Anchor {
    constructor(private attributes: Record<string, string>) {}
    closest() { return this; }
    getAttribute(key: string) { return this.attributes[key] ?? null; }
  }
  runInNewContext(bridge, { Element: Anchor, window: { addEventListener() {} }, setTimeout() {},
    parent: { postMessage: (message: unknown) => posted.push(message) },
    document: { addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; } },
  });
  let prevented = 0;
  for (const href of ['file:///tmp/sample.md#L4', '/artifacts/sample#step', '/sources/sample', 'https://example.com/']) {
    listeners.click({ target: new Anchor({ href }), preventDefault: () => prevented++ });
  }
  assert.equal(prevented, 3);
  assert.deepEqual(posted.map(message => canvasPeekRequest(message)?.kind), ['file', 'page', 'source']);
});

test('part previews validate against the options of their own part', () => {
  const scene = { steps: ['Show the example.'] };
  const part = { id: 'filter', ask: 'Which filter?', options: [{ id: 'keep', label: 'Keep' }, { id: 'drop', label: 'Drop' }],
    preview: { today: scene, options: { keep: scene } } };
  assert.deepEqual(PartSchema.parse(part).preview, part.preview);
  assert.equal(PartSchema.safeParse({ ...part, preview: { today: scene, options: { other: scene } } }).success, false);
});
