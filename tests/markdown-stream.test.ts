import test from 'node:test';
import assert from 'node:assert/strict';
import { installMiniDom, type MiniElement } from './mini-dom';

/*
 * #471: a streamed reply re-renders only its last block (T3 Code, markdownStreamBlocks.ts), and the page reads the same
 * as when the whole text is rendered at once.
 */

// The app modules load as in the other render tests (no window); only react-dom/client sees the small document.
const { createElement, act } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { I18nProvider } = await import('../src/i18n');
const { Markdown, probeMarkdownBlocks } = await import('../src/components/Markdown');
const { splitMarkdownBlocks } = await import('../src/lib/markdownBlocks');
const document = installMiniDom();
const { createRoot } = await import('react-dom/client');

const html = (text: string, stream: boolean) => renderToStaticMarkup(createElement(I18nProvider, null, createElement(Markdown, { text, stream })));

/**
 * A reply of 30 blocks of every kind the parser knows, with blank lines inside lists and fences. A list after a blank
 * line stays with the block before it (the cut is cautious), so each list here opens on its own line of text.
 */
function reply(): string {
  const kinds = [
    (i: number) => `Paragraph ${i} says what the step does, with \`code ${i}\` and **bold ${i}**.`,
    (i: number) => `## Heading ${i}`,
    (i: number) => `Steps ${i}:\n- item ${i}.a\n\n- item ${i}.b\n  continued\n\n  second paragraph of ${i}.b`,
    (i: number) => `Order ${i}:\n1. first ${i}\n2. second ${i}`,
    (i: number) => `> quote ${i}\n> more ${i}`,
    (i: number) => `| Day | Rows ${i} |\n| --- | ---: |\n| Monday | ${i} |`,
    (i: number) => `\`\`\`ts\nconst a${i} = 1;\n\nconst b${i} = 2;\n\`\`\``,
    (i: number) => `---`,
    (i: number) => `$$\nx_${i} = 1\n$$`,
    (i: number) => `Checks ${i}:\n- [x] done ${i}\n- [ ] open ${i}`,
  ];
  return Array.from({ length: 30 }, (_, i) => kinds[i % kinds.length](i)).join('\n\n');
}

test('the blocks of a reply join back to it, and render exactly as the whole text', () => {
  const samples = [
    reply(),
    'a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf',
    'Intro\n- one\n\n- two\n\nAfter the list',
    '> one\n\n> two',
    'Para\n\n    indented code-like line\n\nend',
    '```\nunclosed fence\n\nstill code',
    '1. a\n\n   nested para\n\n2. b\n\nText',
    '- a\n  ```\n  x\n\n  y\n  ```\n\nz',
    'Line with a table\n| a | b |\n| - | - |\n| 1 | 2 |\n\nnext',
  ];
  for (const text of samples) {
    const blocks = splitMarkdownBlocks(text);
    assert.equal(blocks.join(''), text);
    assert.equal(html(text, true), html(text, false), text.slice(0, 40));
  }
  assert.equal(splitMarkdownBlocks(reply()).length, 30, 'a 30-block reply is cut into 30 pieces');
  assert.deepEqual(splitMarkdownBlocks('a <!-- note\n\nstill note --> b'), ['a <!-- note\n\nstill note --> b'], 'a comment keeps the text whole');
});

test('while a 30-block reply streams, only its last block renders again', async () => {
  const full = reply();
  const blocks = splitMarkdownBlocks(full);
  const container = document.createElement('div') as unknown as MiniElement;
  const root = createRoot(container as never);
  const renders: string[] = [];
  probeMarkdownBlocks(text => renders.push(text));
  try {
    // The reply up to its last block, then the last block word by word.
    const head = blocks.slice(0, -1).join('');
    const tail = blocks.at(-1)!;
    await act(async () => { root.render(createElement(I18nProvider, null, createElement(Markdown, { text: head, stream: true }))); });
    assert.equal(renders.length, blocks.length - 1, 'the first render draws each block once');
    const words = tail.split(/(?<= )/);
    let text = head;
    for (const word of words) {
      renders.length = 0;
      text += word;
      await act(async () => { root.render(createElement(I18nProvider, null, createElement(Markdown, { text, stream: true }))); });
      // Only the block being written renders: the 29 before it keep their text, so React skips them.
      assert.deepEqual(renders, [splitMarkdownBlocks(text).at(-1)], 'one render per update, the last block');
    }
    assert.equal(text, full);
    // Once more with a word in the last block: exactly one render, the last block.
    renders.length = 0;
    await act(async () => { root.render(createElement(I18nProvider, null, createElement(Markdown, { text: `${full} end`, stream: true }))); });
    assert.deepEqual(renders, [splitMarkdownBlocks(`${full} end`).at(-1)]);
    assert.match(container.textContent, /open 29 end$/, 'the page shows the new word');
    assert.match(container.textContent, /Paragraph 0 says/, 'and still the first block');
  } finally {
    probeMarkdownBlocks(null);
    await act(async () => { root.unmount(); });
  }
});

test('the same reply without streaming renders as one tree, as before', async () => {
  const renders: string[] = [];
  probeMarkdownBlocks(text => renders.push(text));
  try {
    html(reply(), false);
    assert.equal(renders.length, 0, 'a finished message never goes through the stream blocks');
  } finally { probeMarkdownBlocks(null); }
});
