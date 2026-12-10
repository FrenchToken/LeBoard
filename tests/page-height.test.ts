import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { withPageLinks } from '../server/artifact-content';

test('page height follows content in both directions, preserving margins, overflow and card slots', () => {
  const html = withPageLinks('<!doctype html><html><head></head><body></body></html>');
  assert.match(html, /html,body\{height:auto!important;min-height:0!important\}/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
  const handlers = new Map<string, ((event?: any) => void)[]>();
  const messages: any[] = [], observed: unknown[] = [];
  let resize!: () => void;
  const body = { offsetHeight: 240, scrollHeight: 240, getBoundingClientRect: () => ({ top: 8 }) };
  const root = { scrollHeight: 2400 };
  const slot = { isConnected: true, previousElementSibling: null as unknown, style: {}, setAttribute() {}, getBoundingClientRect: () => ({ top: 120 }) };
  const step = { after: () => { slot.previousElementSibling = step; } };
  const parent = { postMessage: (message: unknown) => messages.push(message) };
  runInNewContext(script, { parent, scrollY: 0, getComputedStyle: () => ({ marginBottom: '8px' }),
    addEventListener: (type: string, handler: (event?: any) => void) => handlers.set(type, [...handlers.get(type) ?? [], handler]),
    document: { body, documentElement: root, getElementById: () => step, createElement: () => slot },
    ResizeObserver: class { constructor(callback: () => void) { resize = callback; } observe(node: unknown) { observed.push(node); } },
  });
  handlers.get('load')![0]();
  assert.equal(messages.at(-1).height, 256, 'the frame viewport does not set a minimum');
  body.offsetHeight = body.scrollHeight = 2240; resize();
  assert.equal(messages.at(-1).height, 2256);
  body.offsetHeight = body.scrollHeight = 240; resize();
  assert.equal(messages.at(-1).height, 256, 'closing the fold restores the original height');
  body.scrollHeight = 400; resize();
  assert.equal(messages.at(-1).height, 416, 'overflowing content remains reachable');
  for (const handler of handlers.get('message')!) handler({ source: parent, data: { type: 'master-board:slots', slots: [{ id: 'step', height: 100 }] } });
  assert.equal(messages.at(-1).slots.step, 120);
  assert.deepEqual(observed, [root, body]);
});
