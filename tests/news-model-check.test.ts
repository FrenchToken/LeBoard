import test from 'node:test';
import assert from 'node:assert/strict';
import { newsModelCheck } from '../server/news-native';

test('the news model check refuses a swap, not a small auxiliary call', () => {
  const opus = 'claude-opus-5-5';
  assert.equal(newsModelCheck({ [opus]: { outputTokens: 9000 } }, opus).ok, true);
  assert.equal(newsModelCheck({ [`${opus}[1m]`]: { outputTokens: 9000 }, 'claude-haiku-5-5': { outputTokens: 40 } }, opus).ok, true, 'a session-title call by Haiku is fine');
  assert.deepEqual(newsModelCheck({ [opus]: { outputTokens: 9000 }, 'claude-haiku-5-5': { outputTokens: 40 } }, opus).others, ['claude-haiku-5-5']);
  assert.equal(newsModelCheck({ [opus]: { outputTokens: 1000 }, 'claude-sonnet-5-5': { outputTokens: 4000 } }, opus).ok, false, 'another model wrote most of it');
  assert.equal(newsModelCheck({ 'claude-sonnet-5-5': { outputTokens: 4000 } }, opus).ok, false, 'the chosen model never ran');
  assert.equal(newsModelCheck({}, opus).ok, false);
});
