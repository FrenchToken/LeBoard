import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../src/i18n';
import { loadMath } from '../src/components/Markdown';
import { NightText } from '../src/components/NightText';

const html = (text: string, plain = false) => renderToStaticMarkup(createElement(I18nProvider, null, createElement(NightText, { text, plain })));
test.before(async () => { assert.ok(await loadMath(), 'KaTeX loads'); });

test('#504: a night text with TeX renders KaTeX, inline and display', () => {
  assert.equal((html('Cost is $O(N^2)$ here.').match(/class="katex"/g) ?? []).length, 1);
  assert.match(html('Before\n\n$$\\sum_i x_i$$\n\nAfter'), /md-math--block/);
  assert.match(html('Choice $\\sqrt{p(1-p)/n}$', true), /class="katex"/);
});

test('#504: raw HTML shows as text, never as an element', () => {
  const out = html('<script>alert(1)</script> and <img src=x onerror=alert(1)>');
  assert.doesNotMatch(out, /<script|<img/);
  assert.match(out, /&lt;script&gt;/);
});

test('#504: a plain text adds no block wrapper beyond one paragraph; an option loses its links', () => {
  assert.match(html('Plain text.'), /^<div class="md md--night"><p class="md-p">Plain text\.<\/p><\/div>$/);
  assert.doesNotMatch(html('See [the page](https://example.com/x)', true), /<a /);
});
