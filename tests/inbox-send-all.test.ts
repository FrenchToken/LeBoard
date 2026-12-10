import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InputRequest } from '../shared/attention';
import { plainDraftAnswer } from '../src/lib/inboxSendAll';

const at = '2026-01-01T00:00:00Z';
const request: InputRequest = {
  id: 'q1', revision: 1, contentHash: 'hash', follows: null, origin: 'board-tool', kind: 'decision',
  asker: { sessionId: 'synthetic', attribution: 'connection' }, text: 'Ready to ship?', context: null,
  options: [], allowText: true, askedAt: at, evidence: { source: 'test', ref: 'q1', observedAt: at },
  closed: null, answer: null, routes: [], waitingClient: null,
  document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Ready to ship?', ask: 'Choose one.',
    accepts: { text: true, code: true },
    options: [{ id: 'go', label: 'Go' }, { id: 'not-yet', label: 'Not yet', needsNote: true }],
  },
};
const draft = { revision: 1, contentHash: 'hash', choice: 'not-yet', step: null, text: '', code: '' };

test('Send all leaves a choice that needs a note out of the batch until the note is filled in', () => {
  for (const fields of [draft, { ...draft, text: '  \n\t' }, { ...draft, code: 'sample()' }]) {
    assert.deepEqual(plainDraftAnswer(request, fields), { fields: null, noteNeeded: true });
  }
  assert.deepEqual(plainDraftAnswer(request, { ...draft, text: '  Fix the title.\n' }), {
    fields: { choice: 'not-yet', text: 'Fix the title.' }, noteNeeded: false,
  });
  assert.deepEqual(plainDraftAnswer(request, { ...draft, choice: 'go' }), {
    fields: { choice: 'go' }, noteNeeded: false,
  });
});
