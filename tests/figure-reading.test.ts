import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

type Item = { name: string; expected?: boolean };
type Rule = { pass?: number | string | null; forbid?: string[] };
type Verdict = { status: 'pass' | 'fail' | 'warn'; text: string };
const window = { Fig: {} as {
  highlight: (code: string, language?: string) => string;
  rankVerdict: (items: Item[], rule?: Rule) => Verdict;
} };
vm.runInNewContext(readFileSync(new URL('../shared/kits/figure@4/reading.js', import.meta.url), 'utf8'), {
  window, document: { readyState: 'loading', addEventListener() {} },
});
const { highlight, rankVerdict } = window.Fig;
const plain = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_, entity: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[entity]!);

test('the local tokenizer round-trips all languages, whitespace, and escaped hostile code', () => {
  const samples = {
    python: 'from math import sqrt\n\nif True:\n\tprint("<script>&</script>")  # note\n',
    json: '{\n  "enabled": true,\n  "value": null\n}\n',
    typescript: 'export const value: string = "<tag>"; // note\n/* first\nsecond */\n',
    shell: '# note\nif true; then\n  echo "hello"\nfi\n',
    diff: '--- a/sample\n+++ b/sample\n@@ -1 +1 @@\n-old\n+new\n same\n',
    text: '<script>alert("sample")</script>\n  spaced & raw\n',
  };
  for (const [language, source] of Object.entries(samples)) {
    const html = highlight(source, language);
    assert.equal(plain(html), source, language);
    assert.doesNotMatch(html, /<script>|<tag>/);
    if (language !== 'text') assert.match(html, /<span class="tok-/);
    for (const line of html.split('\n')) assert.equal((line.match(/<span/g) ?? []).length, (line.match(/<\/span>/g) ?? []).length, 'tokens close at each line');
  }
  assert.equal(highlight('x < y', 'unknown'), 'x &lt; y');
  assert.equal(highlight('x < y', 'constructor'), 'x &lt; y');
  assert.equal(plain(highlight('a\r\nb\rc', 'text')), 'a\nb\nc');
});

test('multiline strings keep their state, and comments inside strings stay strings', () => {
  const python = highlight('"""first\n# still a string\nlast"""\n# comment\nreturn False', 'python');
  assert.match(python, /tok-string"># still a string/);
  assert.match(python, /tok-comment"># comment/);
  assert.match(python, /tok-keyword">return/);
  assert.equal((highlight('"# plain" # real', 'python').match(/tok-comment/g) ?? []).length, 1);
  assert.match(highlight('const x = `first\n// still a string`;', 'typescript'), /tok-string">\/\/ still a string/);
  assert.doesNotMatch(highlight('gift returnValue', 'python'), /tok-keyword/);
  assert.match(highlight('+added\n-removed', 'diff'), /tok-add[\s\S]*tok-remove/);
});

test('rank rules cover exact rank, top three, missing results, and an empty expected list', () => {
  const items = [{ name: 'first' }, { name: 'expected', expected: true }, { name: 'third' }];
  assert.equal(rankVerdict(items, { pass: 1 }).status, 'fail');
  assert.match(rankVerdict(items, { pass: 1 }).text, /ranked 2.*top 1/);
  assert.equal(rankVerdict(items, { pass: 3 }).status, 'pass');
  assert.equal(rankVerdict([{ name: 'expected', expected: true }], { pass: '1' }).status, 'pass');
  assert.equal(rankVerdict([{ name: 'other' }], { pass: 3 }).status, 'fail');
  assert.equal(rankVerdict([], { pass: 3 }).status, 'fail');
  assert.equal(rankVerdict([], { pass: 0 }).status, 'pass');
  assert.equal(rankVerdict(items, { pass: 0 }).status, 'fail');
  assert.match(rankVerdict(items, { pass: 0 }).text, /expected an empty list; received 3 results/);
});

test('forbidden identifiers use exact matches and fail regardless of a passing rank', () => {
  const items = [{ name: 'safe', expected: true }, { name: 'blocked' }];
  assert.equal(rankVerdict(items, { pass: 1, forbid: ['blocked'] }).status, 'fail');
  assert.match(rankVerdict(items, { forbid: ['blocked'] }).text, /blocked must not appear; it is ranked 2/);
  assert.equal(rankVerdict(items, { forbid: ['block'] }).status, 'pass');
  assert.equal(rankVerdict([], { forbid: ['blocked'] }).status, 'pass');
  assert.equal(rankVerdict([{ name: 'blocked', expected: true }, { name: 'other', expected: true }], { pass: 3, forbid: ['blocked'] }).status, 'fail', 'a leak fails even with ambiguous expected rows');
  assert.equal(rankVerdict(items, { pass: '', forbid: ['blocked'] }).status, 'fail', 'a leak fails even with an invalid rank');
});

test('missing, invalid, and ambiguous rank rules never produce a pass', () => {
  for (const pass of ['', 'no', '-1', 1.5, '1.0', '1e2', 101, Infinity, NaN]) assert.equal(rankVerdict([], { pass }).status, 'warn');
  assert.equal(rankVerdict([]).status, 'warn');
  assert.equal(rankVerdict([{ name: 'a', expected: true }, { name: 'b', expected: true }], { pass: 3 }).status, 'warn');
});

test('the synthetic sample uses the reading kit and four fictional cases', () => {
  const sample = readFileSync(new URL('../docs/samples/figure4-cases.html', import.meta.url), 'utf8');
  assert.match(sample, /data-board-kit="figure@4"/);
  assert.equal((sample.match(/class="case"/g) ?? []).length, 4);
  assert.equal((sample.match(/class="case-result"/g) ?? []).length, 4);
  for (const value of ['data-pass="1"', 'data-pass="3"', 'data-pass="0"', 'data-forbid=']) assert.ok(sample.includes(value));
  assert.doesNotMatch(sample, /fetch\(/);
});
