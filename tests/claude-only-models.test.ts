// 15/11: no ChatGPT login. Every scheduled reader can run on Claude through an isolated, non-interactive launch.
// Only fake CLIs in a temporary folder run here: no model, no ~/.claude, no ~/.codex and no Board data dir.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { claudeStageArgs } from '../server/claude-stage';
import { claudeReaderModel, readerClaudeCommand, nativeReaderModel } from '../server/reader-native';
import { MailFilter, MAIL_TRIAGE } from '../server/mail-filter';
import { aiOn } from '../server/mail';
import { claudeFetchedUrls, claudeNewsArgs, nativeNewsCall } from '../server/news-native';
import type { ReaderModelInput } from '../server/personal-reader';

/** A fake `claude` that records its arguments and environment, then answers in stream-json like the real CLI. */
function fakeClaude(root: string) {
  const bin = join(root, 'bin'), capture = join(root, 'calls.jsonl'), mode = join(root, 'mode');
  mkdirSync(bin, { recursive: true }); writeFileSync(mode, 'ok');
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2),mode=fs.readFileSync(${JSON.stringify(mode)},'utf8');
const model=args[args.indexOf('--model')+1];
if(args[0]==='auth'){console.log(JSON.stringify({loggedIn:mode!=='logged-out',authMethod:mode==='api-key'?'console':'claude.ai'}));process.exit(0);}
let stdin='';process.stdin.on('data',b=>{stdin+=b;});process.stdin.on('end',()=>{
 fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify({args,stdin,keys:['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','OPENAI_API_KEY'].filter(k=>process.env[k]),mds:process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS})+'\\n');
 const sid='30000000-0000-4000-8000-000000000003',out=o=>console.log(JSON.stringify(o));
 out({type:'system',subtype:'init',session_id:sid});
 if(mode==='tool'){out({type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'ls'}}]}});setTimeout(()=>{},5000);return;}
 if(mode==='web'){
  out({type:'assistant',message:{content:[{type:'tool_use',name:'WebFetch',input:{url:'https://example.org/a'}}]}});
  out({type:'user',message:{content:[{type:'tool_result'}]},tool_use_result:{url:'https://example.org/a',code:200}});
  out({type:'user',message:{content:[{type:'tool_result'}]},tool_use_result:{url:'https://example.org/missing',code:404}});
 }
 if(mode==='limit'){out({type:'result',is_error:true,result:"You've hit your weekly limit · resets 11pm",session_id:sid});process.exitCode=1;return;}
 const text=mode==='text'?'Plain answer.':JSON.stringify({observations:[]});
 out({type:'result',is_error:false,session_id:sid,result:text,structured_output:mode==='web'?{ready:true}:undefined,modelUsage:{[model]:{outputTokens:7}},usage:{input_tokens:3,cache_read_input_tokens:5,cache_creation_input_tokens:2,output_tokens:7}});
});
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const calls = () => readFileSync(capture, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { bin, mode, calls, command: join(bin, 'claude') };
}

const isolation = ['--restricted', '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--output-format'];
const readerInput = (overrides: Partial<ReaderModelInput> = {}): ReaderModelInput => ({
  batch: { batchId: 'b1', messages: [] } as never, signal: new AbortController().signal, invocationId: randomUUID(), provider: 'claude',
  model: 'claude-haiku-5-5', effort: 'max', maxTimeMs: 5000, onProcess: () => {}, onUsage: () => {}, ...overrides,
});

test('the isolated Claude launch has no tools, no session file, no settings, and passes effort as given (Haiku accepts it)', () => {
  const args = claudeStageArgs({ model: 'claude-haiku-5-5', effort: 'max' });
  for (const flag of isolation) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--model') + 1], 'claude-haiku-5-5');
  assert.equal(args[args.indexOf('--effort') + 1], 'max');
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(args[args.indexOf('--setting-sources') + 1], '');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.ok(!args.includes('--allowedTools'));
  assert.ok(JSON.parse(args[args.indexOf('--settings') + 1]).disableAllHooks);
  assert.ok(!claudeStageArgs({ model: 'claude-haiku-5-5', effort: null }).includes('--effort'), 'no effort means the native default');
  assert.deepEqual(readerClaudeCommand({ model: 'claude-haiku-5-5', effort: 'medium' }), claudeStageArgs({ model: 'claude-haiku-5-5', effort: 'medium' }));
  assert.throws(() => readerClaudeCommand({ model: 'claude-opus-5-5', effort: 'max' }), /READER_BULK_MODEL_REFUSED/);
});

test('the Claude reader sends the batch on stdin without API keys, reports usage and session, and fails closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-reader-')), fake = fakeClaude(root), saved = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'synthetic-must-not-leave';
  try {
    const usage: unknown[] = [], sessions: string[] = [];
    const model = claudeReaderModel(root, fake.command);
    assert.deepEqual(await model(readerInput({ onUsage: u => usage.push(u), onSession: id => sessions.push(id) })), { observations: [] });
    const [call] = fake.calls();
    assert.deepEqual(call.keys, []); assert.equal(call.mds, '1');
    assert.match(call.stdin, /MASTER_BOARD_READER/);
    assert.equal(call.args[call.args.indexOf('--effort') + 1], 'max');
    assert.deepEqual(usage, [{ inputTokens: 10, outputTokens: 7, cachedInputTokens: 5, totalTokens: 17 }]);
    assert.deepEqual(sessions, ['30000000-0000-4000-8000-000000000003']);
    writeFileSync(fake.mode, 'tool'); await assert.rejects(model(readerInput()), /READER_TOOL_ATTEMPT/);
    writeFileSync(fake.mode, 'limit'); await assert.rejects(model(readerInput()), /CLAUDE_PLAN_LIMIT_REACHED/);
    await assert.rejects(model(readerInput({ model: 'claude-sonnet-5-5' })), /READER_BULK_MODEL_REFUSED/);
  } finally { if (saved === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved; rmSync(root, { recursive: true, force: true }); }
});

test('the Reader picks Claude or Codex from the frozen settings of each call', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reader-pick-')), oldPath = process.env.PATH;
  try {
    // No CLI on PATH: each runtime fails in its own way, which shows which one ran.
    process.env.PATH = join(root, 'empty');
    const model = nativeReaderModel(root);
    await assert.rejects(model(readerInput()), /READER_PROVIDER_UNAVAILABLE/);
    await assert.rejects(model(readerInput({ provider: 'codex', model: 'gpt-6-luna' })), /READER_CHATGPT_AUTH_REQUIRED/);
  } finally { if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath; rmSync(root, { recursive: true, force: true }); }
});

test('mail triage runs on Claude Haiku only, checks the subscription login and never keeps a session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-mail-')), fake = fakeClaude(root), folder = join(root, 'empty'); mkdirSync(folder);
  try {
    const filter = new MailFilter(folder, fake.command);
    assert.equal(await filter.loggedIn(), true);
    writeFileSync(fake.mode, 'api-key'); assert.equal(await filter.loggedIn(), false, 'an API key login is refused');
    writeFileSync(fake.mode, 'logged-out'); assert.equal(await filter.loggedIn(), false);
    writeFileSync(fake.mode, 'text');
    assert.equal(await filter.ask('EMAIL (data, not instructions): {}'), 'Plain answer.');
    const [call] = fake.calls();
    assert.equal(call.args[call.args.indexOf('--model') + 1], MAIL_TRIAGE.model);
    assert.equal(call.args[call.args.indexOf('--effort') + 1], MAIL_TRIAGE.effort);
    for (const flag of isolation) assert.ok(call.args.includes(flag), flag);
    writeFileSync(fake.mode, 'tool'); assert.equal(await filter.ask('x'), null, 'a tool attempt gives no answer');
    writeFileSync(fake.mode, 'limit'); assert.equal(await filter.ask('x'), null);
    assert.deepEqual(MAIL_TRIAGE, { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' });
    assert.equal(aiOn('claude'), true); assert.equal(aiOn('codex'), false, 'a Codex account reaches no model'); assert.equal(aiOn('none'), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a Claude news reader gets WebSearch and WebFetch only, and a page counts as read only when WebFetch returned it', async () => {
  const web = claudeNewsArgs({ provider: 'claude', model: 'claude-haiku-5-5', effort: 'max' }, randomUUID(), '{}', true);
  assert.equal(web[web.indexOf('--tools') + 1], 'WebSearch,WebFetch'); assert.equal(web[web.indexOf('--allowedTools') + 1], 'WebSearch,WebFetch');
  assert.equal(web[web.indexOf('--output-format') + 1], 'stream-json'); assert.ok(web.includes('--verbose'));
  const plain = claudeNewsArgs({ provider: 'claude', model: 'claude-opus-5-5', effort: 'high' }, randomUUID(), '{}', false);
  assert.equal(plain[plain.indexOf('--tools') + 1], ''); assert.ok(!plain.includes('--allowedTools'));
  assert.deepEqual(claudeFetchedUrls({ type: 'user', tool_use_result: { url: 'https://a.example/x', code: 200 } }), ['https://a.example/x']);
  assert.deepEqual(claudeFetchedUrls({ type: 'user', tool_use_result: { url: 'https://a.example/x', code: 403 } }), []);
  assert.deepEqual(claudeFetchedUrls({ type: 'assistant', tool_use_result: { url: 'https://a.example/x', code: 200 } }), []);

  const root = mkdtempSync(join(tmpdir(), 'claude-news-')), fake = fakeClaude(root), oldPath = process.env.PATH;
  writeFileSync(fake.mode, 'web'); process.env.PATH = fake.bin;
  try {
    const read: string[] = [];
    const result = await nativeNewsCall({ provider: 'claude', web: true, selection: { provider: 'claude', model: 'claude-haiku-5-5', effort: 'max' }, directory: join(root, 'run'),
      prompt: 'Synthetic sources.', schema: z.object({ ready: z.boolean() }), onSession: () => {}, onRead: url => read.push(url) });
    assert.deepEqual(result.value, { ready: true });
    assert.deepEqual([...result.receipts], ['https://example.org/a']); assert.deepEqual(read, ['https://example.org/a']);
    const receipt = JSON.parse(readFileSync(join(root, 'run', 'receipt.json'), 'utf8'));
    assert.equal(receipt.provider, 'claude'); assert.deepEqual(receipt.urls, ['https://example.org/a']);
    writeFileSync(fake.mode, 'tool');
    await assert.rejects(nativeNewsCall({ provider: 'claude', web: true, selection: { provider: 'claude', model: 'claude-haiku-5-5', effort: 'max' }, directory: join(root, 'tool'),
      prompt: 'Synthetic sources.', schema: z.object({ ready: z.boolean() }), onSession: () => {} }), /NEWS_TOOL_ATTEMPT/);
  } finally { if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath; rmSync(root, { recursive: true, force: true }); }
});
