import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanHarnessUserText, parseT3UserMessage, shouldCollapsePrompt } from '../src/lib/t3MessageFormat';

test('parseT3UserMessage turns delegated task notifications into collapsible disclosures', () => {
  const raw =
    'Delegated task node:delegated-task:command%3Amcp%3A1234 (Fact check draft) [completed]. Use task_status with taskId node:delegated-task:command%3Amcp%3A1234 to read the result.';
  const parsed = parseT3UserMessage(raw);
  assert.equal(parsed.kind, 'delegated-task');
  if (parsed.kind !== 'delegated-task') return;
  assert.equal(parsed.title, 'Fact check draft');
  assert.equal(parsed.status, 'completed');
  assert.equal(parsed.summary, '');
  assert.ok(parsed.body.includes('task_status'));
});

test('cleanHarnessUserText extracts user_request and strips harness boilerplate', () => {
  const raw = `<t3_code_instructions>internal</t3_code_instructions>
<user_request>
Fix the composer border
<t3_context version="1">meta</t3_context>
[Attached image "shot.png" is saved at: /tmp/shot.png]
</user_request><runtime_info>meta</runtime_info>`;
  assert.equal(cleanHarnessUserText(raw), 'Fix the composer border');
  const parsed = parseT3UserMessage(raw);
  assert.deepEqual(parsed, { kind: 'prompt', text: 'Fix the composer border' });
});

test('shouldCollapsePrompt flags only long or multi-line prompts', () => {
  assert.equal(shouldCollapsePrompt('Short prompt'), false);
  assert.equal(shouldCollapsePrompt('a'.repeat(901)), true);
  assert.equal(shouldCollapsePrompt(Array.from({ length: 16 }, (_, i) => `line ${i}`).join('\n')), true);
});
