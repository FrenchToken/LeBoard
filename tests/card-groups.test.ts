import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionRows, firstSentence, groupItemLine, groupItemName, isSmallCard, needsHisFix, plainJobName, plainLinks, smallCardTitle } from '../src/lib/cardGroups';

const card = (id: string, sessionId: string) => ({ id, asker: { sessionId }, text: '' }) as never;

test('one row per decision; one card left stays a group', () => {
  const rows = decisionRows([card('a', 'claude:x'), card('b', 'board:work-reconciler'), card('c', 'board:work-reconciler'), card('d', 'board:workflow-repair')]);
  assert.deepEqual(rows.map(row => row.kind === 'card' ? (row.request as { id: string }).id : `${row.key}:${row.requests.length}`), ['a', 'tickets:2', 'routines:1']);
});

test('a line says what he must do, not what the Board thinks', () => {
  const routine = { why: 'Access is refused.', context: [{ type: 'text', md: '**Failure:** x\n\n**Plan:** Allow Calendar in System Settings. Then check again.' }] } as never;
  assert.equal(groupItemLine(routine, 'routines'), 'Allow Calendar in System Settings.');
  assert.equal(groupItemLine({ why: 'Access is refused. More.' } as never, 'routines'), 'Access is refused.');
  const ticket = { context: [{ type: 'text', md: 'Ticket: T.\n\nWorker: no turn for 3 days.\n\nYour choice records a review decision.' }] } as never;
  assert.equal(groupItemLine(ticket, 'tickets'), 'Worker: no turn for 3 days.');
  assert.equal(groupItemName({ text: '' } as never, { title: 'Morning brief is still broken', ask: '' } as never, 'routines'), 'Morning brief');
  assert.equal(firstSentence('x'.repeat(300), 10).length, 10);
});

test('a job has a name he knows, and a routine only he can repair comes first', () => {
  assert.equal(plainJobName('org.example.codex-baseline-refresh'), 'Codex baseline refresh');
  assert.equal(plainJobName('Morning brief'), 'Morning brief');
  assert.equal(needsHisFix({ ask: 'This needs you: allow Calendar. Then click "Check again".' } as never), true);
  assert.equal(needsHisFix({ ask: 'Re-run it, or ignore it?' } as never), false);
});


 
test('a small card is one line and its buttons, and its size says it', () => {
  const small = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Mail connected?', ask: 'Did your mail account connect?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], accepts: { text: true } } as never;
  assert.equal(isSmallCard(small), true);
  const withPicture = { ...(small as object), preview: { today: { html: 'x' }, options: {} } } as never;
  assert.equal(isSmallCard(withPicture), false, 'an agent that needs a picture has a full card');
  assert.equal(isSmallCard({ ...(small as object), context: [{ type: 'text', md: 'steps' }] } as never), false);
  // Sol found a pop-up that said "Apply the change?" and hid "permanent deletion of the backups".
  assert.equal(isSmallCard({ ...(small as object), why: 'This deletes the backups.' } as never), false, 'what the agent wrote stays visible');
  assert.equal(isSmallCard({ ...(small as object), standsNow: 'Production account.' } as never), false);
  assert.equal(isSmallCard({ ...(small as object), options: [{ id: 'yes', label: 'Yes', consequence: 'Deletes the backups.' }, { id: 'no', label: 'No' }] } as never), false);
  assert.equal(isSmallCard({ ...(small as object), options: [{ id: 'yes', label: 'Yes', recommended: { reason: 'r' } }, { id: 'no', label: 'No' }] } as never), false);
  assert.equal(smallCardTitle({ title: 'Did your mail connect?', ask: 'Did your mail connect?' }), null);
  assert.equal(smallCardTitle({ title: 'US account', ask: 'Did the previous account connect?' }), 'US account', 'whole words: us is not in previous');
  assert.equal(smallCardTitle({ title: 'Delete the production backups', ask: 'Apply the change?' }), 'Delete the production backups', 'a title that adds to the question shows');
  assert.equal(isSmallCard({ ...(small as object), purpose: 'practice' } as never), false, 'a learning question stays on its page');
});

test('a work summary reads as words, not as link code', () => {
  assert.equal(plainLinks('Resume [key revocation](codex:01a19910-aac0) with Google, then [tracking](claude:ad6a3cdd).'), 'Resume key revocation with Google, then tracking.');
  assert.equal(plainLinks('Nothing to change.'), 'Nothing to change.');
});
