import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JSONContent } from '@tiptap/core';
import { blockMarkdown, loadRich, parseMarkdownNodes, serializeRich } from '../src/lib/richMarkdown';

/*
 * #358: the rich body editor writes Markdown back byte for byte. Five fixtures keep the structure of five real ticket
 * bodies (headings, nested lists, task lists, tables, quotes, made-up `<tags>`), with every word replaced by a
 * generic one. The edit cases change the editor's document as a click and a few keys would.
 */

const FIXTURES = join(import.meta.dirname, 'fixtures/rich-markdown');
const fixtures = readdirSync(FIXTURES).filter(name => name.endsWith('.md')).sort();

/** Every construct the Board writes, in the Board's style. */
const ALL = [
  '## Problem',
  '',
  'A first paragraph with **bold**, *italic*, `code`, ~~gone~~ and a [link](https://example.org/a).',
  'A second line in the same paragraph.',
  '',
  '### Steps',
  '',
  '1. Open the page.',
  '2. Click the text.',
  '   - A nested point',
  '',
  '- [ ] Write the test',
  '- [x] Read the spec',
  '',
  '> A quoted line.',
  '',
  '```ts',
  'const answer = 42;',
  '```',
  '',
  '| Check | State |',
  '| --- | :---: |',
  '| No layout shift | Open |',
  '| Byte-equal save | Done |',
  '',
  '---',
  '',
  'See https://example.org/b and #12.',
  '',
].join('\n');

function load(body: string) {
  const loaded = loadRich(body);
  assert.ok(loaded.ok, `refused: ${loaded.ok ? '' : loaded.reason}`);
  return loaded;
}
const nodesOf = (doc: JSONContent) => structuredClone(doc.content ?? []);
const text = (value: string, marks?: JSONContent['marks']): JSONContent => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });

test('the five neutral fixtures and the full sample write back byte for byte', () => {
  assert.equal(fixtures.length, 5);
  for (const name of fixtures) {
    const body = readFileSync(join(FIXTURES, name), 'utf8');
    const { doc, plan } = load(body);
    assert.equal(serializeRich(plan, nodesOf(doc)), body, name);
  }
  const { doc, plan } = load(ALL);
  assert.equal(serializeRich(plan, nodesOf(doc)), ALL);
});

test('odd spacing, CRLF and an empty body round trip exactly', () => {
  for (const body of ['', '\n', 'One line', '\n\n# Title\n\n\n\nText after three blank lines\n\n\n', 'Title\r\n\r\n- a\r\n- b\r\n', '|a|b|\n|-|-|\n|1|2|\n']) {
    const { doc, plan } = load(body);
    assert.equal(serializeRich(plan, nodesOf(doc)), body, JSON.stringify(body));
  }
});

test('a body the editor cannot show as written is refused with its reason', () => {
  assert.deepEqual(loadRich('Text<br>more'), { ok: false, reason: 'html' });
  assert.deepEqual(loadRich('<details><summary>More</summary>\n\nHidden\n</details>\n'), { ok: false, reason: 'html' });
  assert.deepEqual(loadRich('Before\n\n<!-- a note for agents -->\n'), { ok: false, reason: 'html' });
  assert.deepEqual(loadRich('![A chart](https://example.org/c.png)'), { ok: false, reason: 'image' });
  assert.deepEqual(loadRich('See [the spec][spec].\n\n[spec]: https://example.org/spec\n'), { ok: false, reason: 'definitions' });
  assert.deepEqual(loadRich('Mixed\r\nline\nendings'), { ok: false, reason: 'line-endings' });
  // A made-up tag is text on the Board and stays text in the editor.
  assert.equal(load('Shows "via <parent>" under the name.\n').plan.blocks.length, 1);
});

test('an edit rewrites only the block it touches', () => {
  const { doc, plan } = load(ALL);
  const nodes = nodesOf(doc);
  // He types in the paragraph after "See".
  const last = nodes.findIndex(node => node.type === 'paragraph' && JSON.stringify(node).includes('See '));
  nodes[last] = paragraph(text('See the new page.'));
  const out = serializeRich(plan, nodes);
  assert.equal(out, ALL.replace('See https://example.org/b and #12.', 'See the new page.'));
});

test('bold, a list item, a task and a link added in the editor save as standard Markdown', () => {
  const { doc, plan } = load('Intro\n\n- One\n');
  const nodes = nodesOf(doc);
  nodes[0] = paragraph(text('Intro with '), text('bold', [{ type: 'bold' }]), text(' and '), text('a link', [{ type: 'link', attrs: { href: 'https://example.org/x' } }]), text('.'));
  nodes[1].content!.push({ type: 'listItem', content: [paragraph(text('Two'))] });
  nodes.push({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [paragraph(text('Check it'))] }] });
  assert.equal(serializeRich(plan, nodes), 'Intro with **bold** and [a link](https://example.org/x).\n\n- One\n- Two\n\n- [ ] Check it\n');
});

test('a new paragraph, a heading and a table edit keep the Board style', () => {
  const { doc, plan } = load(ALL);
  const nodes = nodesOf(doc);
  const table = nodes.find(node => node.type === 'table')!;
  table.content![1].content![1] = { type: 'tableCell', attrs: { align: 'center' }, content: [paragraph(text('Done'))] };
  nodes.splice(1, 0, paragraph(text('A new line he typed.')));
  const out = serializeRich(plan, nodes);
  assert.ok(out.startsWith('## Problem\n\nA new line he typed.\n\nA first paragraph'), out.slice(0, 80));
  assert.ok(out.includes('| Check | State |\n| --- | :---: |\n| No layout shift | Done |\n| Byte-equal save | Done |'), out);
  // Everything else is the old text.
  assert.equal(out.replace('A new line he typed.\n\n', '').replace('| No layout shift | Done |', '| No layout shift | Open |'), ALL);
});

test('text that would become syntax is escaped, and only then', () => {
  assert.equal(blockMarkdown(paragraph(text('# not a heading'))), '\\# not a heading');
  assert.equal(blockMarkdown(paragraph(text('- not a list'))), '\\- not a list');
  assert.equal(blockMarkdown(paragraph(text('1. not a list'))), '1\\. not a list');
  assert.equal(blockMarkdown(paragraph(text('snake_case and 5 * 3 stay as written'))), 'snake_case and 5 * 3 stay as written');
  assert.equal(blockMarkdown(paragraph(text('a *star* typed as text'))), 'a \\*star\\* typed as text');
  assert.equal(blockMarkdown(paragraph(text('via <parent> & co'))), 'via \\<parent> & co');
  assert.equal(blockMarkdown({ type: 'heading', attrs: { level: 2 }, content: [text('1. One sentence')] }), '## 1. One sentence');
  assert.equal(blockMarkdown(paragraph(text('https://example.org/a', [{ type: 'link', attrs: { href: 'https://example.org/a' } }]))), 'https://example.org/a');
  assert.equal(blockMarkdown(paragraph()), '');
});

test('deleted and moved blocks keep the source of the ones left', () => {
  const body = '# One\n\nFirst.\n\n\nSecond.\n\nThird.\n';
  const { doc, plan } = load(body);
  const nodes = nodesOf(doc);
  assert.equal(serializeRich(plan, [nodes[0], nodes[2], nodes[3]]), '# One\n\nSecond.\n\nThird.\n');
  assert.equal(serializeRich(plan, [nodes[0], nodes[3], nodes[1]]), '# One\n\nThird.\n\nFirst.\n');
  assert.equal(serializeRich(plan, [{ type: 'paragraph' }]), '');
});

test('an edited block keeps the separators around it, as written (a heading line right above it)', () => {
  const body = '## Problem\nThe old line.\n- a list right under it\n\nEnd.\n';
  const { doc, plan } = load(body);
  const nodes = nodesOf(doc);
  nodes[1] = paragraph(text('The new line.'));
  assert.equal(serializeRich(plan, nodes), '## Problem\nThe new line.\n- a list right under it\n\nEnd.\n');
  // Split in two by Enter: the first part keeps the place, the second is a new paragraph.
  const split = nodesOf(doc);
  split.splice(1, 1, paragraph(text('The old')), paragraph(text('line.')));
  assert.equal(serializeRich(plan, split), '## Problem\nThe old\n\nline.\n- a list right under it\n\nEnd.\n');
  // A block moved to the top is never glued to the next one.
  assert.equal(serializeRich(plan, [nodes[2], nodes[0], nodes[3]]), '- a list right under it\n\n## Problem\n\nEnd.\n');
});

test('pasted Markdown becomes headings, lists and tables', () => {
  const nodes = parseMarkdownNodes('## Acceptance checks\n\n| Check | State |\n| --- | --- |\n| One | Open |\n\n- First\n- Second\n');
  assert.deepEqual(nodes.map(node => node.type), ['heading', 'table', 'bulletList']);
});
