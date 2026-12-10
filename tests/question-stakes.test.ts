import test from 'node:test';
import assert from 'node:assert/strict';
import { shownStakes, stakesOf, stakesProblem } from '../shared/question-stakes';

const exists = (id: string) => id === 'atlas-cache-epoch';
const practice = (md: string) => ({ document: { schema: 'board.question/1', format: 'open', purpose: 'practice', title: 'Where does the hash change?', ask: 'Which step changes it?', context: [{ type: 'text', md }], accepts: { text: true } } });

test('stakes: decision is a blocker, practice is participation, a plain question needs a page link to participate', () => {
  assert.equal(stakesOf({ document: { purpose: 'decision' } }), 'blocker');
  assert.equal(stakesOf({ document: { purpose: 'practice' } }), 'participation');
  assert.equal(stakesOf({ document: { purpose: 'practice', ticket: { stakes: 'blocker' } } }), 'blocker');
  assert.equal(stakesOf({ question: 'Merge now?' }), 'blocker');
  assert.equal(stakesOf({ question: 'See http://127.0.0.1:47831/artifacts/atlas-cache-epoch' }), 'participation');
});

test('a participation card without a page is accepted; a link to a missing page is refused', () => {
  assert.equal(stakesProblem(practice('One short line of context.'), exists), null);
  assert.equal(stakesProblem({ document: { purpose: 'practice', ticket: { stakes: 'participation', mode: 'understand' } } }, exists), null);
  assert.match(stakesProblem(practice('Open http://127.0.0.1:47831/artifacts/no-such-page'), exists)!, /does not exist/);
  assert.equal(stakesProblem(practice('Open http://127.0.0.1:47831/artifacts/atlas-cache-epoch#step-3'), exists), null);
  assert.equal(stakesProblem({ document: { purpose: 'decision' } }, exists), null);
  assert.equal(stakesProblem({ document: { purpose: 'decision', action: 'calendar-access' } }, exists), null);
});

test('an old practice card with no page shows no stakes line, never a wrong one', () => {
  assert.equal(shownStakes({ document: { purpose: 'practice', ticket: { mode: 'design' } } }), null);
  assert.equal(shownStakes(practice('Open http://127.0.0.1:47831/artifacts/atlas-cache-epoch')), 'participation');
  assert.equal(shownStakes({ document: { purpose: 'decision' } }), 'blocker');
});

test('a ticket card that names participation shows it, with or without a page', () => {
  assert.equal(shownStakes({ document: { purpose: 'practice', ticket: { stakes: 'participation', mode: 'understand' } } }), 'participation');
});
