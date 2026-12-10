import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import {demoSnapshot} from '../server/demo';

const parent = '20000000-0000-4000-8000-000000000002';
test('real MCP helper: a chat answer linked with board_link_answer comes back answered from board_await_answer', { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-link-helper-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  const app = createApi(service), server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  service.runtime.port = address.port;
  // #350: only the Tutor posts practice, at a step of a course page whose first thing is a figure. The parent session is the Tutor.
  service.personalAgents.db.prepare('INSERT INTO personal_agents VALUES(?,?,?) ON CONFLICT(role) DO UPDATE SET native_id=excluded.native_id').run('tutor', parent, '{}');
  service.pages.publish({ id: 'synthetic-retention', title: 'Synthetic retention', html: '<html><body><p>A synthetic retention policy keeps records for a fixed period.</p><section data-mb-step="period"><svg data-mb-fidelity="drawing" data-mb-why="The retention period as a span on a time line" viewBox="0 0 400 200"><rect width="80" height="40"/></svg><p>Which period?</p></section></body></html>', project: 'learning', purpose: 'explain', origin: 'work' }, { provider: 'claude', sessionId: randomUUID(), path: null });
  await writeFile(service.inputCredential.file, JSON.stringify({ url: base, token: randomBytes(32).toString('hex') }));
  const project = join(home, '.claude/projects/synthetic'), path = join(project, `${parent}.jsonl`);
  await mkdir(project, { recursive: true });
  const rows: any[] = [];
  const flush = () => writeFile(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const toolUse = (id: string, name: string, input: unknown = {}) => ({ type: 'assistant', uuid: `a-${id}`, sessionId: parent, timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id, name: `mcp__master_board__${name}`, input }] } });
  await flush();
  const helper = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', service.inputCredential.file], {
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: parent }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: helper.stdout });
  const pending = new Map<number, (response: any) => void>(); let sequence = 0;
  lines.on('line', line => { const response = JSON.parse(line); pending.get(response.id)?.(response); pending.delete(response.id); });
  const rpc = (method: string, params: unknown) => new Promise<any>((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error('MCP did not return')); }, 8000);
    pending.set(id, response => { clearTimeout(timer); done(response.result); });
    helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name: string, args: unknown, toolUseId: string) => {
    rows.push(toolUse(toolUseId, name, args)); await flush();
    const result = await rpc('tools/call', { name, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId } });
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  try {
    assert.ok((await rpc('tools/list', {})).tools.find((tool: any) => tool.name === 'board_link_answer'));
    const asked = await call('board_ask_human', { requestId: randomUUID(), answerIn:'chat', document:{schema:'board.question/1',format:'open',purpose:'practice',title:'Synthetic retention example',ask:'Which period did the synthetic policy specify?',context:[{type:'text',md:'Open http://127.0.0.1:47831/artifacts/synthetic-retention#period'}],accepts:{text:true},practice:{course:{id:'Synthetic course',lesson:'Retention',step:'retention-period'},kind:'new',sizeOfAnswer:'a period',minutes:2,capabilityId:'synthetic:retention-period',taskId:'synthetic-retention-1',sealed:true}}, waitSeconds: 0 }, 'ask-1');
    if (asked.status === 'verifying') await service.inputDelivery.verify();
    const card = service.attention.list()[0]; assert.ok(card);
    assert.equal(card.answerIn,'chat');
    rows.push({ type: 'user', uuid: 'h-7', sessionId: parent, timestamp: new Date(Date.parse(card.askedAt) + 1000).toISOString(), message: { role: 'user', content: '7 days' } });
    const linked = await call('board_link_answer', { questionId: card.id, token: asked.token, revision: card.revision, quote: '7 days' }, 'link-1');
    assert.equal(linked.chatAnswer?.text ?? service.attention.get(card.id).chatAnswer?.text, '7 days');
    await call('board_link_answer', { questionId: card.id, token: asked.token, revision: card.revision, quote: '7 days' }, 'link-retry');
    const events=service.personalAgents.snapshot('tutor').events.filter(e=>e.type==='work-answer');
    assert.equal(events.length,1);assert.deepEqual(events[0].payload,{questionId:card.id,revision:card.revision});
    assert.doesNotMatch(JSON.stringify(events),/7 days/);
    const awaited = await call('board_await_answer', { questionId: card.id, token: asked.token, waitSeconds: 0 }, 'await-1');
    assert.equal(awaited.status, 'answered'); assert.equal(awaited.answer, '7 days'); assert.equal(awaited.source, 'chat'); assert.equal(awaited.nativeMessageId, 'h-7');
    const inferredId='native:synthetic-inferred';
    service.attention.import({...card,id:inferredId,origin:'native',answer:null,chatAnswer:null,conversationAnswer:null,
      closed:{at:new Date().toISOString(),by:'source-resolved',inferred:true}});
    const history=await(await fetch(`${base}/api/inputs/history`)).json();
    assert.equal(history.rows.find((r:any)=>r.id===card.id).outcome,'answered-in-chat');
    assert.equal(history.rows.find((r:any)=>r.id===card.id).answerIn,'chat');
    assert.equal(history.rows.find((r:any)=>r.id===inferredId).outcome,'closed-by-chat-message');
    assert.equal(history.rows.find((r:any)=>r.id===inferredId).answerText,null);
  } finally {
    helper.kill(); server.close(); store.close(); await rm(home, { recursive: true, force: true });
  }
});
