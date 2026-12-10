import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type Server, type RequestListener } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const event = { hook_event_name: 'PostToolUse', session_id: '10000000-0000-4000-8000-000000000001', transcript_path: '/synthetic/main.jsonl' };
const runHook = (input: unknown, config: string, shim?: { program: string; env: Record<string, string> }) =>
  new Promise<{ code: number | null; stdout: string; stderr: string; elapsed: number }>((done, reject) => {
    const start = performance.now(), script = resolve('scripts/hooks/board-answers.py');
    const child = spawn('python3', shim ? ['-c', shim.program, script] : [script], {
      env: { ...process.env, MASTER_BOARD_INPUT_TOOL: config, PYTHONDONTWRITEBYTECODE: '1', ...shim?.env }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });child.stderr.on('data', data => { stderr += data; });
    child.once('error', reject);child.once('close', code => done({ code, stdout, stderr, elapsed: performance.now() - start }));
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
async function fixture(handler?: RequestListener) {
  const home = await mkdtemp(join(tmpdir(), 'board-hook-')), config = join(home, 'input-tool.json');
  const server: Server = createServer(handler);
  try { server.listen(0, '127.0.0.1');await once(server, 'listening'); }
  catch (error) { server.close();await rm(home, { recursive: true, force: true });throw error; }
  const address = server.address();assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  await writeFile(config, JSON.stringify({ url, token: 'a'.repeat(64) }), { mode: 0o600 });
  const run = (input: unknown = event, path = config) => runHook(input, path);
  const close = async () => { server.closeAllConnections();await new Promise<void>(done => server.close(() => done()));await rm(home, { recursive: true, force: true }); };
  return { server, home, config, url, run, close };
}

test('hook logic also runs with a stdlib transport stand-in, without a listener or real Board', async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-hook-offline-')), config = join(home, 'input-tool.json'), calls = join(home, 'calls.jsonl');
  await writeFile(config, JSON.stringify({ url: 'http://127.0.0.1:47919', token: 'a'.repeat(64) }), { mode: 0o600 });
  const program = [
    'import io, json, os, runpy, sys, time, urllib.request',
    'flushed = False',
    'output = sys.stdout',
    'class Output:',
    '    def write(self, text): return output.write(text)',
    '    def flush(self):',
    '        global flushed',
    '        flushed = True',
    '        output.flush()',
    'sys.stdout = Output()',
    'def send(self, request, timeout=None):',
    '    with open(os.environ["HOOK_TEST_CALLS"], "a") as out: out.write(json.dumps({"url": request.full_url, "body": json.loads(request.data), "flushed":flushed,"timeout":timeout}) + "\\n")',
    '    if os.environ["HOOK_TEST_MODE"] == "down": raise OSError("Synthetic offline Board")',
    '    if os.environ["HOOK_TEST_MODE"] == "slow": time.sleep(5)',
    '    if request.full_url.endswith("/ack"):',
    '        if os.environ["HOOK_TEST_MODE"] == "ack-down": raise OSError("Synthetic lost ack")',
    '        if os.environ["HOOK_TEST_MODE"] == "slow-ack": time.sleep(5)',
    '        return io.BytesIO(b\'{"confirmed":0}\')',
    '    return io.BytesIO(json.dumps({"items": [{"kind":"answer","offerId":"20000000-0000-4000-8000-000000000002"}], "context": "Synthetic saved answer."}).encode())',
    'urllib.request.OpenerDirector.open = send',
    'runpy.run_path(sys.argv[1], run_name="__main__")',
  ].join('\n');
  try {
    const run = (input: unknown, mode = 'ok') => runHook(input, config, { program, env: { HOOK_TEST_CALLS: calls, HOOK_TEST_MODE: mode } });
    const success = await run(event);assert.equal(success.code, 0);assert.equal(success.stderr, '');
    assert.deepEqual(JSON.parse(success.stdout), { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Synthetic saved answer.' } });
    const firstCalls=(await readFile(calls,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(firstCalls.length,2);assert.equal(firstCalls[0].flushed,false);assert.equal(firstCalls[1].flushed,true);
    assert.equal(firstCalls[1].url,'http://127.0.0.1:47919/input-api/answers/ack');
    assert.deepEqual(firstCalls[1].body,{sessionId:event.session_id,transcriptPath:event.transcript_path,offerIds:['20000000-0000-4000-8000-000000000002']});
    assert.ok(firstCalls[1].timeout < firstCalls[0].timeout,'ack only gets the remaining deadline');
    for (const mode of ['down', 'slow']) {
      const result = await run(event, mode);assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);assert.ok(result.elapsed < 2000, String(result.elapsed));
    }
    for(const mode of ['ack-down','slow-ack']){
      const result=await run(event,mode);assert.equal(result.code,0);assert.equal(result.stderr,'');
      assert.equal(JSON.parse(result.stdout).hookSpecificOutput.additionalContext,'Synthetic saved answer.');assert.ok(result.elapsed<2000,String(result.elapsed));
    }
    const before = await readFile(calls, 'utf8');
    const {flushed,timeout,...first}=JSON.parse(before.split('\n')[0]);
    assert.deepEqual(first, { url: 'http://127.0.0.1:47919/input-api/answers/fresh',
      body: { provider: 'claude', sessionId: event.session_id, transcriptPath: event.transcript_path } });
    for (const input of ['invalid JSON', { ...event, agent_id: 'synthetic-child' }, { ...event, agent_id: null }, { ...event, agent_type: 'worker' },
      { ...event, transcript_path: '/synthetic/subagents/child.jsonl' }]) {
      const result = await run(input);assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);
    }
    const missing = await runHook(event, join(home, 'missing.json'));
    assert.deepEqual([missing.code, missing.stdout, missing.stderr], [0, '', '']);
    assert.equal(await readFile(calls, 'utf8'), before, 'subagents make no transport call');
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('PostToolUse hook posts native identity and prints only the additional context JSON', async () => {
  const calls: { url?: string; method?: string; auth?: string; body: unknown }[] = [], offerId='20000000-0000-4000-8000-000000000002';
  const context = `Synthetic saved answer.\n[master-board offer ${offerId}]\nSettle it with board_mailbox settle.`;
  const f = await fixture((req, res) => {
    let text = '';req.on('data', data => { text += data; });req.on('end', () => {
      calls.push({ url: req.url, method: req.method, auth: req.headers.authorization, body: JSON.parse(text) });
      res.setHeader('Content-Type', 'application/json');res.end(JSON.stringify(req.url?.endsWith('/ack')?{confirmed:0}:{ answers: [{ kind:'answer',offerId,questionId: 'synthetic' }], context }));
    });
  });
  try {
    const result = await f.run();assert.equal(result.code, 0);assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: context } });
    assert.deepEqual(calls, [{ url: '/input-api/answers/fresh', method: 'POST', auth: `Bearer ${'a'.repeat(64)}`,
      body: { provider: 'claude', sessionId: event.session_id, transcriptPath: event.transcript_path } },
      {url:'/input-api/answers/ack',method:'POST',auth:`Bearer ${'a'.repeat(64)}`,body:{sessionId:event.session_id,transcriptPath:event.transcript_path,offerIds:[offerId]}}]);
  } finally { await f.close(); }
});

test('subagent hook input never calls the Board', async () => {
  let calls = 0;const f = await fixture((_req, res) => { calls++;res.end('{}'); });
  try {
    for (const input of [{ ...event, agent_id: 'synthetic-child' }, { ...event, agent_type: 'worker' },
      { ...event, agent_id: null }, { ...event, transcript_path: '/synthetic/subagents/child.jsonl' }]) {
      const result = await f.run(input);assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);
    }
    assert.equal(calls, 0);
  } finally { await f.close(); }
});

test('Board down, bad input and missing config fail silently in under two seconds', async () => {
  const f = await fixture();await new Promise<void>(done => f.server.close(() => done()));
  try {
    for (const [input, config] of [[event, f.config], ['invalid JSON', f.config], [event, join(f.home, 'missing.json')]] as const) {
      const result = await f.run(input, config);assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);assert.ok(result.elapsed < 2000, String(result.elapsed));
    }
  } finally { await f.close(); }
});

test('the hook has one total deadline even if the server trickles bytes', async () => {
  const timers = new Set<ReturnType<typeof setInterval>>();
  const f = await fixture((_req, res) => {
    res.setHeader('Content-Type', 'application/json');res.write('{');
    const timer = setInterval(() => res.write(' '), 100);timers.add(timer);
    res.once('close', () => { clearInterval(timer);timers.delete(timer); });
  });
  try {
    const result = await f.run();assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);assert.ok(result.elapsed < 2000, String(result.elapsed));
  } finally { for (const timer of timers) clearInterval(timer);await f.close(); }
});

test('empty replies, HTTP errors and redirects produce no hook output', async () => {
  let mode = 'empty', calls = 0;
  const f = await fixture((req, res) => {
    calls++;
    if (mode === 'redirect') { res.writeHead(302, { Location: f.url + '/elsewhere' });res.end(); }
    else if (mode === 'error') { res.writeHead(500);res.end('Synthetic failure'); }
    else res.end(JSON.stringify({ answers: [], context: '' }));
  });
  try {
    for (mode of ['empty', 'error', 'redirect']) {
      const result = await f.run();assert.deepEqual([result.code, result.stdout, result.stderr], [0, '', '']);
    }
    assert.equal(calls, 3, 'a redirect must not forward the credential');
  } finally { await f.close(); }
});
