import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyPrivateWords, isCareerText, privateTextMatcher } from '../shared/private-text';
import { testPrivateWords } from './private-patterns';

const matcher = privateTextMatcher({ words: ["Zorbax", "Équokla", "zorbax+quoklax"], phrases: ["zephrax quoklax"], allow: ["Zorbax SDK"] });
test('local names match whole Unicode words, paths, punctuation and case', () => {
  for (const text of ["Zorbax notes", "/tmp/Zorbax/plan", "Équokla’s calendar", "zorbax+quoklax meeting", "The zephrax quoklax"]) assert.equal(matcher(text), true, text);
  for (const text of ["Zorbaxch", "PréÉquokla", 'AAAB', "Zorbax SDK retries"]) assert.equal(matcher(text), false, text);
});
test('allow entries exempt only their span; another private match still masks the row', () => {
  assert.equal(matcher("Zorbax SDK with Équokla"), true);
  assert.equal(matcher("Zorbax SDK then Zorbax call"), true);
});
test("ordinary work stays visible and listed private words stay private", () => {
  const match = privateTextMatcher(testPrivateWords());
  for (const text of ['Compaction résumé', 'réseau timeout', 'OpenAI provider retries', 'network policy', 'CVaR calculation', 'Cohere provider timeout']) assert.equal(match(text), false, text);
  for (const text of ["zephyr Acme", "Acme zephyr", "zephyr call", "zephyr", "zephyr", "zephyr"]) assert.equal(match(text), true, text);
});
test('the code holds no private rule: an empty rule set masks nothing', () => {
  const none = privateTextMatcher(emptyPrivateWords());
  for (const text of ["zephyr Acme", "zephyr call", "zephyr", "https://zephyr/acme", 'career']) assert.equal(none(text), false, text);
  assert.deepEqual(emptyPrivateWords(), { words: [], phrases: [], allow: [], patterns: [] });
});
test('a pattern is a regular expression source from the local rules; an invalid one is ignored by the matcher', () => {
  const match = privateTextMatcher({ words: [], phrases: [], allow: [], patterns: ['\\bquokka\\b', '(unclosed'] });
  assert.equal(match('a Quokka note'), true);
  assert.equal(match('quokkas'), false);
});
test('default matcher contains no personal configuration', () => {
  assert.equal(isCareerText("Zorbax notes"), false);
  assert.equal(isCareerText('OpenAI provider retries'), false);
});
