import assert from 'node:assert/strict';
import test from 'node:test';
import { highlightRanges, makeDoc, search, snippetAround, withinOneEdit } from '../src/lib/searchIndex';

/* #556: the ranking of the palette search. Synthetic titles only. */

const items = (titles: string[]) => titles.map((title, index) => ({ item: title, doc: makeDoc(`id${index}`, title) }));
const order = (query: string, titles: string[]) => search(query, items(titles)).map(entry => entry.item);

test('title prefix beats word start, word start beats substring, substring beats a typo', () => {
  const titles = ['Review of sandbox sizing', 'Why sandboxes fail', 'The unsandboxed run', 'Sandbax plan for the quarter'];
  assert.deepEqual(order('sandbox', titles), ['Why sandboxes fail', 'Review of sandbox sizing', 'The unsandboxed run', 'Sandbax plan for the quarter']);
  // « Sandbox sizing » starts with the query: first.
  assert.equal(order('sandbox', ['Learn sandbox', 'Sandbox sizing', 'Re-sandbox'])[0], 'Sandbox sizing');
});

test('accents and case never matter, in the query or in the title', () => {
  assert.deepEqual(order('ete', ['Bilan de l’été', 'Autre chose']), ['Bilan de l’été']);
  assert.deepEqual(order('ÉTÉ', ['bilan de l’ete']), ['bilan de l’ete']);
  assert.deepEqual(order('reunion', ['Réunion équipe']), ['Réunion équipe']);
});

test('one typo is found for words of 5 letters or more, not for shorter words', () => {
  assert.deepEqual(order('infrence', ['Inference at scale']), ['Inference at scale']);
  assert.deepEqual(order('inferecne', ['Inference at scale']), ['Inference at scale'], 'a swap of two letters is one typo');
  assert.deepEqual(order('sandbx', ['Sandbox sizing']), ['Sandbox sizing']);
  assert.deepEqual(order('cat', ['cut it']), [], 'no fuzzy under 5 letters');
  assert.deepEqual(order('abcd', ['abxd']), [], 'no fuzzy under 5 letters');
  assert.deepEqual(order('inferxxce', ['Inference at scale']), [], 'two typos are too many');
});

test('every word of the query must match, in any order', () => {
  assert.deepEqual(order('third sandbox', ['Why the third sandbox waits', 'The sandbox']), ['Why the third sandbox waits']);
  assert.deepEqual(order('sandbox third', ['Why the third sandbox waits']), ['Why the third sandbox waits']);
});

test('keywords find an item, below every title match', () => {
  const list = [{ item: 'keyword', doc: makeDoc('a', 'Unrelated title', 'quarterly budget') }, { item: 'typo', doc: makeDoc('b', 'Budgeet notes') }, { item: 'title', doc: makeDoc('c', 'Budget') }];
  assert.deepEqual(search('budget', list).map(entry => entry.item), ['title', 'typo', 'keyword']);
});

test('a boost never lifts an item over a better tier', () => {
  const list = [{ item: 'boosted substring', doc: makeDoc('a', 'The unsandboxed run', '', 150) }, { item: 'plain prefix', doc: makeDoc('b', 'Sandbox sizing', '', 0) }];
  assert.deepEqual(search('sandbox', list).map(entry => entry.item), ['plain prefix', 'boosted substring']);
  const same = [{ item: 'plain', doc: makeDoc('a', 'Sandbox one') }, { item: 'recent', doc: makeDoc('b', 'Sandbox one', '', 100) }];
  assert.equal(search('sandbox', same)[0].item, 'recent', 'inside a tier the boost orders');
});

test('withinOneEdit', () => {
  assert.ok(withinOneEdit('abcde', 'abcde'));
  assert.ok(withinOneEdit('abcde', 'abcdef'));
  assert.ok(withinOneEdit('abcde', 'abde'));
  assert.ok(withinOneEdit('abcde', 'abxde'));
  assert.ok(withinOneEdit('abcde', 'abdce'));
  assert.ok(!withinOneEdit('abcde', 'abxye'));
  assert.ok(!withinOneEdit('abcde', 'abcdefg'));
});

test('highlight ranges point into the original text, accents ignored', () => {
  const text = 'Le bilan de l’été et le BILAN suivant';
  const ranges = highlightRanges(text, 'bilan');
  assert.deepEqual(ranges.map(([a, b]) => text.slice(a, b)), ['bilan', 'BILAN']);
  const accented = highlightRanges('Les étés chauds', 'etes');
  assert.deepEqual(accented.map(([a, b]) => 'Les étés chauds'.slice(a, b)), ['étés']);
  assert.deepEqual(highlightRanges('nothing here', 'zzz'), []);
});

test('a snippet starts shortly before the first match, so a one-line row shows it', () => {
  const text = 'Sandbox sizing review The measurement shows the zeppelin allocation grows with each tenant.';
  const cut = snippetAround(text, 'zeppelin');
  assert.ok(cut.startsWith('… ') && cut.includes('zeppelin') && cut.indexOf('zeppelin') < 45, cut);
  assert.equal(snippetAround('A zeppelin early', 'zeppelin'), 'A zeppelin early');
  assert.equal(snippetAround(text, 'absent'), text);
});

test('speed: a typed query answers in under 100 ms with 2,000 items', () => {
  const stems = ['sandbox', 'inference', 'rollout', 'planning', 'budget', 'cluster', 'evaluation', 'retrieval', 'tokenizer', 'gradient', 'réunion', 'été', 'projet', 'bibliothèque'];
  const list = Array.from({ length: 2000 }, (_, index) => {
    const title = `${stems[index % stems.length]} ${stems[(index * 7 + 3) % stems.length]} note ${index}`;
    return { item: title, doc: makeDoc(`id${index}`, title, `summary of ${stems[(index * 5) % stems.length]} work item ${index}`, index % 9 === 0 ? 60 : 0) };
  });
  const queries = ['s', 'sand', 'sandbox', 'inferecne', 'reunion plan', 'bibliotheque', 'zzzzzz', 'budget note 19', 'gradiant'];
  let worst = 0;
  for (let round = 0; round < 5; round++) {
    for (const query of queries) {
      const start = performance.now();
      const found = search(query, list);
      worst = Math.max(worst, performance.now() - start);
      if (query === 'sandbox') assert.ok(found.length > 100);
    }
  }
  console.log(`search over 2,000 items: worst ${worst.toFixed(2)} ms over ${queries.length * 5} queries`);
  assert.ok(worst < 100, `worst query took ${worst} ms`);
});
