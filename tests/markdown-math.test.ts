import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../src/i18n';
import { Markdown, loadMath } from '../src/components/Markdown';

const html = (text: string) => renderToStaticMarkup(createElement(I18nProvider, null, createElement(Markdown, { text })));
const formulas = (markup: string) => (markup.match(/class="katex"/g) ?? []).length;

test.before(async () => { assert.ok(await loadMath(), 'KaTeX loads from the local package'); });

test('inline and display math render with KaTeX, in each delimiter form', () => {
  const inline = html('Le produit scalaire vaut \\(a_1b_1 + a_2b_2\\), soit $x^2$ ici.');
  assert.equal(formulas(inline), 2);
  assert.doesNotMatch(inline, /\\\(|\\\)/);
  assert.match(inline, /<annotation encoding="application\/x-tex">a_1b_1 \+ a_2b_2<\/annotation>/);
  const display = html('Avant\n\n$$\n\\sum_{i=1}^{n} a_i b_i\n$$\n\nAprès');
  assert.match(display, /<div class="md-math md-math--block"><span class="katex-display">/);
  assert.match(html('\\[ E = mc^2 \\]'), /md-math--block/);
  // A formula right under a paragraph line is still its own block.
  assert.match(html('La somme :\n$$\\sum x$$'), /<p class="md-p">La somme :<\/p><div class="md-math md-math--block">/);
  // Inline display math inside a sentence.
  assert.match(html('Soit $$x = 1$$ alors.'), /md-math--display/);
});

test('dollars that are not math stay text, and code keeps its TeX as written', () => {
  for (const text of ['It costs $5 and $10.', 'From $10-$20 a month.', 'A lone $ sign', 'Price: $ 5 $ total']) {
    assert.equal(formulas(html(text)), 0, text);
  }
  assert.match(html('Escaped \\$x\\$ stays.'), /Escaped \$x\$ stays\./);
  const code = html('Run `echo $HOME $x$` and `\\(a\\)`.\n\n```tex\n$$ \\frac{a}{b} $$\n```');
  assert.equal(formulas(code), 0);
  assert.match(code, /<code class="md-code">echo \$HOME \$x\$<\/code>/);
  assert.match(code, /<pre><code>\$\$ \\frac\{a\}\{b\} \$\$<\/code><\/pre>/);
});

test('untrusted TeX is escaped and never becomes a link or raw HTML', () => {
  const unsafe = html('$\\href{javascript:alert(1)}{x}$ and \\(\\htmlClass{evil}{y}\\) and $<img src=x onerror=alert(1)>$');
  assert.doesNotMatch(unsafe, /<a /);
  assert.doesNotMatch(unsafe, /<img/);
  assert.doesNotMatch(unsafe, /class="evil"/);
  // A parse error is shown in place rather than breaking the message.
  assert.match(html('Broken $\\frac{a$ formula'), /katex-error/);
});

test('tables, lists, links and emphasis still render, including a table right after a sentence', () => {
  const table = html('Voici le tableau :\n| Terme | Valeur |\n|---|---:|\n| $a_1$ | **3** |\n| b | `x` |');
  assert.match(table, /<p class="md-p">Voici le tableau :<\/p><div class="md-table"><table>/);
  assert.match(table, /<th style="text-align:right">Valeur<\/th>/);
  assert.equal(formulas(table), 1);
  assert.match(table, /<strong>3<\/strong>/);
  // Inside a paragraph, a line with a stray pipe starts a table only when its delimiter row has as many cells.
  assert.doesNotMatch(html('Then:\nchoose a | b | c\n|---|---|'), /<table>/);
  const rest = html('- **un** point\n- [lien](https://example.com) et *italique*');
  assert.match(rest, /<ul class="md-list"><li><strong>un<\/strong> point<\/li>/);
  assert.match(rest, /<a class="md-link" href="https:\/\/example.com" target="_blank" rel="noreferrer noopener">lien<\/a>/);
  assert.match(rest, /<em>italique<\/em>/);
});
