import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanKickoffMarkdown, formatKickoffProposal, matchesKickoffScope } from '../src/lib/kickoffFormat';

test('cleanKickoffMarkdown strips table prefixes, bold wrappers, backticks, and broken links', () => {
  assert.equal(
    cleanKickoffMarkdown('| 12 | **Fail** | Worker verifies `folder:` evidence. [Evidenc…'),
    'Fail — Worker verifies folder: evidence.',
  );
  assert.equal(
    cleanKickoffMarkdown('**Retry queue follow-up (`src/worker/retry.ts:42`)**:'),
    'Retry queue follow-up (src/worker/retry.ts:42)',
  );
  assert.equal(
    cleanKickoffMarkdown('Support all kinds (`alpha`, `beta`, `ga…'),
    'Support all kinds (alpha, beta…',
  );
});

test('formatKickoffProposal removes redundant targetRef prefix and splits headline vs detail without duplication', () => {
  const formatted = formatKickoffProposal({
    targetRef: '~/query.ts',
    title: '~/query.ts: | 12 | **Fail** | Worker verifies `folder:` evidence and displays it. Confirming that follow…',
    summary: '| 12 | **Fail** | Worker verifies `folder:` evidence and displays it. Confirming that follow-up returned and left it pending because checks only record document IDs. [Evidence](~/query.ts:34)',
    evidenceSnippet: '| 12 | **Fail** | Worker verifies `folder:` evidence and displays it. Confirming that follow-up returned and left it pending because checks only record document IDs. [Evidenc…',
  });

  assert.equal(formatted.headline, 'Fail — Worker verifies folder: evidence and displays it.');
  assert.ok(formatted.detail);
  assert.match(formatted.detail, /Confirming that follow-up returned/);
  assert.ok(!formatted.headline.includes('~/query.ts:'));
  assert.ok(!formatted.headline.includes('**'));
  assert.ok(!formatted.headline.includes('| 12 |'));
});

test('formatKickoffProposal suppresses duplicate snippet when it repeats the title verbatim', () => {
  const formatted = formatKickoffProposal({
    targetRef: 'src/worker/retry.ts',
    title: '**Retry queue follow-up (`src/worker/retry.ts:42`)**:',
    summary: '**Retry queue follow-up (`src/worker/retry.ts:42`)**:',
    evidenceSnippet: '**Retry queue follow-up (`src/worker/retry.ts:42`)**:',
  });

  assert.equal(formatted.headline, 'Retry queue follow-up (src/worker/retry.ts:42)');
  assert.equal(formatted.detail, null);
});

test('matchesKickoffScope matches normalized project names cleanly', () => {
  assert.equal(matchesKickoffScope({ projectRef: 'alpha-app' }, null), true);
  assert.equal(matchesKickoffScope({ projectRef: 'alpha-app' }, 'Alpha App'), true);
  assert.equal(matchesKickoffScope({ projectRef: 'alpha' }, 'beta'), false);
  assert.equal(matchesKickoffScope({ projectRef: null }, 'Alpha App'), false);
});
