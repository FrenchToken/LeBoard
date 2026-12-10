import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareTileMessages } from '../src/lib/agentPreview';

test('prepareTileMessages collapses /compact boilerplate and deduplicates consecutive repeats', () => {
  const items = prepareTileMessages([
    { id: '1', role: 'user', text: '/compact Keep what the next turn needs: decisions, open actions...', createdAt: '2026-11-28T10:00:00Z' },
    { id: '2', role: 'user', text: '/compact Keep what the next turn needs: decisions, open actions...', createdAt: '2026-11-28T09:58:00Z' },
    { id: '3', role: 'assistant', text: 'Rien à changer ce matin.', createdAt: '2026-11-28T09:00:00Z' },
  ], true, 3);

  assert.equal(items.length, 2);
  assert.equal(items[0].kind, 'compact');
  assert.equal(items[0].text, 'Contexte compacté');
  assert.equal(items[0].repeat, 2);
  assert.equal(items[1].kind, 'message');
  assert.equal(items[1].text, 'Rien à changer ce matin.');
});

test('prepareTileMessages flags billing/subscription alerts and collapses duplicates', () => {
  const err = "Claude Code can't use your Claude subscription, usually because a payment is past due";
  const items = prepareTileMessages([
    { id: 'a', role: 'assistant', text: err, createdAt: '2026-11-30T13:25:00Z' },
    { id: 'b', role: 'assistant', text: err, createdAt: '2026-11-30T13:18:00Z' },
  ], false, 3);

  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'alert');
  assert.equal(items[0].repeat, 2);
});
