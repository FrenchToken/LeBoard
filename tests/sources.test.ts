import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapProjectItems } from '../server/github';
import { nativeTranscript, withinRoot } from '../server/native-sessions';
import { isLoopbackUrl } from '../server/config';

test('GitHub Projects statuses and unassigned tickets remain independent of session state', () => {
  const tickets = mapProjectItems([{ id: 'PVT_one', title: 'Une tâche', status: 'À vérifier ensemble', content: { type: 'Issue', number: 42, state: 'OPEN', repository: 'example/demo', url: 'https://github.com/example/demo/issues/42', body: 'Source' } }, { id: 'PVT_two', title: 'Brouillon', content: { type: 'DraftIssue', body: 'Idée' } }]);
  assert.equal(tickets[0].status, 'À vérifier ensemble');
  assert.equal(tickets[1].status, 'Sans statut');
  assert.deepEqual(tickets[0].threadIds, []);
  assert.equal(tickets[1].number, null);
});

test('native transcript projection excludes hidden reasoning, tools and injected context', () => {
  const codex = nativeTranscript('codex', [
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>private</environment_context>' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', channel: 'analysis', content: [{ type: 'text', text: 'hidden' }] } },
    { type: 'response_item', payload: { type: 'function_call_output', output: 'secret tool output' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Bonjour' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', channel: 'final', content: [{ type: 'output_text', text: 'Salut' }] } },
  ]);
  assert.deepEqual(codex.map(m => m.text), ['Bonjour', 'Salut']);
  const claude = nativeTranscript('claude', [{ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private' }, { type: 'tool_use', input: 'secret' }, { type: 'text', text: 'Visible' }] } }]);
  assert.deepEqual(claude.map(m => m.text), ['Visible']);
});

test('configured session roots do not include prefix-lookalikes and relay URLs stay local', () => {
  assert.equal(withinRoot('/workspace/project/sub', ['/workspace/project']), true);
  assert.equal(withinRoot('/workspace/project-other', ['/workspace/project']), false);
  assert.equal(isLoopbackUrl('http://127.0.0.1:3005'), true);
  for (const url of ['https://cloud.example', 'http://localhost.evil', 'http://user:password@localhost:3005', 'file:///tmp/relay']) assert.equal(isLoopbackUrl(url), false);
});
