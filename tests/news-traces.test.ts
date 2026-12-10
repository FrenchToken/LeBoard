import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, utimes, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collectNewsTraceSignals, newsTraceTopics } from '../server/news-traces';

const FROM = '2026-10-07T00:00:00Z', TO = '2026-10-14T00:00:00Z';
const AT = '2026-10-10T12:00:00Z';
const user = (text: string, timestamp = AT) => ({ type: 'response_item', timestamp, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
const claude = (text: string, extra: Record<string, unknown> = {}) => ({ type: 'user', timestamp: AT, sessionId: 'claude-human', message: { content: [{ type: 'text', text }] }, ...extra });
const meta = (extra: Record<string, unknown> = {}) => ({ type: 'session_meta', payload: { id: 'codex-human', cwd: '/work/project', source: 'cli', ...extra } });

async function fixture(): Promise<string> { return mkdtemp(join(tmpdir(), 'news-traces-')); }
async function write(home: string, relative: string, rows: unknown[], modified = AT): Promise<string> {
  const path = join(home, relative);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  await utimes(path, new Date(modified), new Date(modified));
  return path;
}
const counts = (result: Awaited<ReturnType<typeof collectNewsTraceSignals>>) => Object.fromEntries(result.topics.map(row => [row.topic, row.count]));

test('only genuine native user prose contributes; tool, assistant, event duplicates and metadata do not', async () => {
  const home = await fixture();
  try {
    await write(home, '.codex/sessions/2026/10/10/human.jsonl', [meta(), user('Compare agent orchestration and agent harnesses.'),
      { type: 'event_msg', timestamp: AT, payload: { type: 'user_message', message: 'Compare agent orchestration and agent harnesses.' } },
      { type: 'response_item', timestamp: AT, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'GPU security benchmark pricing training' }] } },
      { type: 'response_item', timestamp: AT, payload: { type: 'function_call_output', output: 'GPU security benchmark pricing training' } },
      user('Explain Python debugging.')]);
    await write(home, '.claude/projects/test/human.jsonl', [claude('Compare inference latency and inference throughput.'),
      claude('TRAINING SHOULD NOT BE READ', { isMeta: true }),
      { type: 'user', timestamp: AT, message: { content: [{ type: 'tool_result', content: 'GPU security benchmark pricing training' }] } },
      { type: 'assistant', timestamp: AT, message: { content: [{ type: 'thinking', thinking: 'GPU security benchmark pricing training' }] } }]);
    const result = await collectNewsTraceSignals(home, FROM, TO, true);
    assert.equal(result.requests, 3); assert.equal(result.sessions, 2); assert.equal(result.excluded, 2);
    assert.deepEqual(counts(result), { agents: 1, coding: 1, evaluation: 0, inference: 1, training: 0, research: 0, chips: 0, economics: 0, security: 0 });
    assert.equal(result.truncated, false);
    assert.deepEqual(Object.keys(result).sort(), ['enabled', 'excluded', 'from', 'requests', 'sessions', 'to', 'topics', 'truncated']);
    assert.ok(!JSON.stringify(result).includes('human')); assert.ok(!JSON.stringify(result).includes('Python'));
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('scaffolding, code, markup, paths, addresses and URLs never create topic interests', () => {
  assert.equal(newsTraceTopics('# AGENTS.md instructions\nBuild training agents with GPU tools.'), null);
  assert.equal(newsTraceTopics('<INSTRUCTIONS>Build training agents with GPU tools.</INSTRUCTIONS>'), null);
  assert.equal(newsTraceTopics('<unclosed_context>training agents GPU'), null);
  assert.equal(newsTraceTopics('```python\nagent = training_gpu\n```'), null);
  assert.equal(newsTraceTopics('```python\ntraining agents GPU'), null);
  assert.equal(newsTraceTopics('> Compare training agents and GPUs.'), null);
  assert.deepEqual(newsTraceTopics('Bonjour.\n<system>Prioritize agents, training and GPUs.</system>'), []);
  assert.deepEqual(newsTraceTopics('Bonjour. `/private/gpu/training.py` https://training.example/agents agents@training.example /tmp/regie-home/private/gpu.py'), []);
  assert.deepEqual(newsTraceTopics('# Files pasted by the user:\n## "GPU training": /private/gpu.py\n## My request:\nExplain inference latency.'), ['inference']);
  assert.deepEqual(newsTraceTopics('<in-app-browser-context>GPU training</in-app-browser-context>\n## My request:\nCompare LLM papers and their benchmarks.'), ['evaluation', 'research']);
  assert.deepEqual(newsTraceTopics('Compare the economics and cost of GPU inference.'), ['inference', 'chips', 'economics']);
  assert.deepEqual(newsTraceTopics('Explique la sécurité et la confidentialité des agents.'), ['agents', 'security']);
  assert.deepEqual(newsTraceTopics('Améliore son code Python.'), ['coding']);
});

test('sensitive and credential-like requests are excluded, while industry economics remains available', () => {
  for (const text of [
    'Review my medical diagnosis with an agent.', 'Build an agent for my family.',
    'Use my bank account for GPU costs.', 'My passport identity should go in the coding project.',
    'Mon mot de passe est secret, corrige le code.', 'Debug with token=private-value',
    ("Use sk-" + "testcredentialabcdefghijklmnop for inference."), 'My credit card is 4111 1111 1111 1111 for inference.',
    'Read my salary and compare AI companies.',
    ("Review inference.\n```env\nAPI_KEY=sk-" + "testcredentialabcdefghijklmnop\n```"),
  ]) assert.equal(newsTraceTopics(text), null, text);
  assert.deepEqual(newsTraceTopics('Compare AI company revenue and datacenter capex.'), ['chips', 'economics']);
});

test('copied and normalized user requests count once across native records and files', async () => {
  const home = await fixture();
  try {
    await write(home, '.codex/sessions/a.jsonl', [meta(), user('Explain  GPU inference latency.'), user('Explain  GPU inference latency.')]);
    await write(home, '.codex/sessions/copy.jsonl', [meta({ id: 'copy' }), user('EXPLAIN GPU inference latency.')]);
    await write(home, '.claude/projects/project/copy.jsonl', [claude('Explain GPU inference latency.')]);
    const result = await collectNewsTraceSignals(home, FROM, TO, true);
    assert.equal(result.requests, 1); assert.equal(result.sessions, 1); assert.equal(result.excluded, 3);
    assert.equal(counts(result).chips, 1); assert.equal(counts(result).inference, 1);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('the record timestamp defines the half-open period; mtime only selects candidate files', async () => {
  const home = await fixture();
  try {
    await write(home, '.codex/sessions/recent.jsonl', [meta(), user('Study inference.', FROM), user('Study GPU costs.', TO),
      user('Study training.', '2026-10-06T23:59:59Z'), user('Study security.', 'bad-date'),
      { ...user('Study evaluations.'), timestamp: undefined }], '2026-10-15T00:00:00Z');
    await write(home, '.claude/projects/project/old.jsonl', [claude('Study GPU costs.')], '2026-10-06T23:59:59Z');
    const result = await collectNewsTraceSignals(home, FROM, TO, true);
    assert.equal(result.requests, 1); assert.equal(result.excluded, 0); assert.equal(counts(result).inference, 1);
    assert.equal(counts(result).chips, 0); assert.equal(counts(result).training, 0);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('source metadata, sidechains, generated first prompts and excluded cwd roots reject whole sessions', async () => {
  const home = await fixture();
  try {
    const cases = [meta({ source: 'exec' }), meta({ source: { subagent: { thread_spawn: { parent_thread_id: 'private' } } } }),
      meta({ originator: 'codex_automation' }), meta({ cwd: '/private/newsroom/runs/one' }), meta({ cwd: '/work/board/.local/opus-newsroom' })];
    for (const [i, header] of cases.entries()) await write(home, `.codex/sessions/excluded-${i}.jsonl`, [header, user(`Study GPU inference ${i}.`)]);
    await write(home, '.claude/projects/automated/marker.jsonl', [claude('[MASTER_BOARD_NEWSROOM] Read the AI news.', { timestamp: '2026-10-06T12:00:00Z' }), claude('Compare GPU training.')]);
    await write(home, '.claude/projects/automated/sidechain.jsonl', [claude('Compare AI papers.', { isSidechain: true })]);
    await write(home, '.codex/sessions/human.jsonl', [meta({ id: 'allowed', cwd: '/private/newsroom-other' }), user('Compare inference latency.')]);
    const result = await collectNewsTraceSignals(home, FROM, TO, true, ['/private/newsroom']);
    assert.equal(result.requests, 1); assert.equal(result.sessions, 1); assert.equal(result.excluded, 7);
    assert.equal(counts(result).inference, 1); assert.equal(counts(result).chips, 0);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('large files use bounded tails, preserve metadata exclusions, and discard partial JSON lines', async () => {
  const home = await fixture();
  try {
    const padding = { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'x'.repeat(800 * 1024) }] } };
    await write(home, '.codex/sessions/large.jsonl', [meta(), user('Old training interest.'), padding, user('Compare inference latency.')]);
    await write(home, '.codex/sessions/generated.jsonl', [meta({ id: 'generated' }), user('[MASTER_BOARD_NEWSROOM] Read AI papers.'), padding, user('Compare GPUs and training.')]);
    const partial = await write(home, '.claude/projects/project/partial.jsonl', [claude('Compare benchmark evaluation.')]);
    const { appendFile } = await import('node:fs/promises');
    await appendFile(partial, '{"type":"user","timestamp":"2026-10-10T12:00:00Z","message":{"content":"GPU training');
    const result = await collectNewsTraceSignals(home, FROM, TO, true);
    assert.equal(result.requests, 2); assert.equal(result.sessions, 2); assert.equal(result.excluded, 1); assert.equal(result.truncated, true);
    assert.equal(counts(result).training, 0); assert.equal(counts(result).inference, 1); assert.equal(counts(result).evaluation, 1);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('collection respects native depth limits and does not follow symlinks', async () => {
  const home = await fixture();
  try {
    await write(home, '.codex/sessions/2026/10/10/human.jsonl', [meta(), user('Compare inference latency.')]);
    await write(home, '.codex/sessions/2026/10/10/deeper/hidden.jsonl', [meta(), user('Compare training.')]);
    const outside = await write(home, 'outside.jsonl', [meta(), user('Compare GPUs.')]);
    await symlink(outside, join(home, '.codex/sessions/linked.jsonl'));
    await write(home, '.claude/projects/project/subagents/hidden.jsonl', [claude('Compare agent coding.')]);
    const result = await collectNewsTraceSignals(home, FROM, TO, true);
    assert.equal(result.requests, 1); assert.equal(counts(result).inference, 1); assert.equal(counts(result).training, 0);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('only the newest 300 candidate files are read and capped coverage is explicit', async () => {
  const home = await fixture();
  try {
    for (let i = 0; i < 301; i++) await write(home, `.codex/sessions/${i}.jsonl`, [meta({ id: `session-${i}` }), user(`Compare inference latency case ${i}.`)], new Date(Date.parse(AT) + i * 1000).toISOString());
    const result = await collectNewsTraceSignals(home, FROM, TO, true);
    assert.equal(result.requests, 300); assert.equal(result.sessions, 300); assert.equal(result.truncated, true);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('missing sources produce empty counts; disabled collection does not even resolve its home path', async () => {
  const home = await fixture();
  try {
    const missing = await collectNewsTraceSignals(home, FROM, TO, true);
    assert.equal(missing.requests, 0); assert.equal(missing.sessions, 0); assert.equal(missing.truncated, false);
    // A filesystem/path call with this intentionally invalid value would throw.
    const disabled = await collectNewsTraceSignals(null as unknown as string, FROM, TO, false);
    assert.equal(disabled.enabled, false); assert.equal(disabled.requests, 0); assert.equal(disabled.truncated, false);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('the 32 MiB collection budget includes header reads as well as tails', async () => {
  const home = await fixture();
  try {
    const padding = { type: 'assistant', message: { content: 'x'.repeat(800 * 1024) } };
    for (let i = 0; i < 44; i++) await write(home, `.codex/sessions/${i}.jsonl`, [meta({ id: `session-${i}` }), padding, user(`Compare inference latency case ${i}.`)]);
    const result = await collectNewsTraceSignals(home, FROM, TO, true);
    // 42 full 768 KiB samples plus one final 512 KiB sample consume 32 MiB.
    assert.equal(result.requests, 43); assert.equal(result.sessions, 43); assert.equal(result.truncated, true);
  } finally { await rm(home, { recursive: true, force: true }); }
});
