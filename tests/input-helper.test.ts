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
test('real MCP helper returns before transcript flush, keeps tokens per call, and enforces owner operations', { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-helper-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  const app = createApi(service), server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  service.runtime.port = address.port;
  await writeFile(service.inputCredential.file, JSON.stringify({ url: base, token: randomBytes(32).toString('hex') }));
  const project = join(home, '.claude/projects/synthetic'), children = join(project, parent, 'subagents');
  await mkdir(children, { recursive: true }); await writeFile(join(project, `${parent}.jsonl`), '');
  const helper = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', service.inputCredential.file], {
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: parent }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: helper.stdout });
  const pending = new Map<number, (response: any) => void>(); let sequence = 0;
  lines.on('line', line => { const response = JSON.parse(line); pending.get(response.id)?.(response); pending.delete(response.id); });
  const rpc = (method: string, params: unknown) => new Promise<any>((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error('MCP did not return before transcript flush')); }, 5000);
    pending.set(id, response => { clearTimeout(timer); resolve(response.result); });
    helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name: string, args: unknown, toolUseId: string) => {
    const result = await rpc('tools/call', { name, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId } });
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const proof = async (child: string, id: string, name: string, input: unknown = {}) => {
    await writeFile(join(children, `agent-${child}.jsonl`), JSON.stringify({ type: 'assistant', sessionId: parent, agentId: child, isSidechain: true, timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id, name: `mcp__master_board__${name}`, input }] } }) + '\n');
  };
  try {
    const tools = (await rpc('tools/list', {})).tools;
    assert.ok(tools.find((tool:any)=>tool.name==='board_work'));
    assert.deepEqual(tools.find((tool:any)=>tool.name==='board_ask_human').inputSchema.properties.answerIn.enum,['chat']);
    assert.ok(tools.find((tool: any) => tool.name === 'board_await_answer').inputSchema.properties.token);
    const input = { requestId: randomUUID(), question: 'Use the synthetic example?', answerIn:'chat', waitSeconds: 45 };
    const first = await call('board_ask_human', input, 'ask-a');
    assert.equal(first.status, 'verifying'); assert.match(first.token, /^[a-f0-9]{64}$/);
    assert.equal(service.attention.list().length, 0);
    await proof('a', 'ask-a', 'board_ask_human', input); await service.inputDelivery.verify();
    await proof('b', 'poll-b', 'board_await_answer', { questionId: first.questionId, waitSeconds: 0 });
    // The same helper handles A and B. Knowing A's ID must not retrieve its token from a cache.
    await assert.rejects(call('board_await_answer', { questionId: first.questionId, waitSeconds: 0 }, 'poll-b'), /QUESTION_OWNER/);
    const waiting = await call('board_await_answer', { questionId: first.questionId, token: first.token, waitSeconds: 0 }, 'poll-a-unwritten');
    assert.equal(waiting.status, 'pending'); assert.equal(waiting.token, first.token);
    assert.equal(waiting.answerIn,'chat');assert.match(waiting.instruction,/board_link_answer/);
    assert.ok(!waiting.url.includes(first.token));
    const doc = { schema: 'board.question/1', format: 'open', purpose: 'decision', subject: 'other', comesFrom: 'A synthetic test.', standsNow: 'Nothing runs.', title: 'Synthetic revision', ask: 'Which synthetic example?', why: 'Choose a test fixture.', accepts: { text: true } };
    await proof('b', 'revise-b', 'board_revise_question', { questionId: first.questionId, revision: 1, document: doc });
    await assert.rejects(call('board_revise_question', { questionId: first.questionId, revision: 1, document: doc }, 'revise-b'), /QUESTION_OWNER/);
    const revised = await call('board_revise_question', { questionId: first.questionId, token: first.token, revision: 1, document: doc }, 'revise-a-unwritten');
    assert.equal(revised.revision, 2);
    assert.equal(revised.answerIn,'chat');
    const publicSnapshot = await (await fetch(`${base}/api/requests`)).text();
    assert.ok(!publicSnapshot.includes(first.token)); assert.ok(JSON.parse(publicSnapshot).incidents);
    assert.equal(JSON.parse(publicSnapshot).requests.find((r:any)=>r.id===first.questionId).answerIn,'chat');
    assert.equal((await(await fetch(`${base}/api/requests/${encodeURIComponent(first.questionId)}`)).json()).answerIn,'chat');
    const answer = { requestId: randomUUID(), revision: revised.revision, contentHash: revised.contentHash, route: 'tool-response', text: 'Use fixture A.' };
    const saved = await fetch(`${base}/api/requests/${encodeURIComponent(first.questionId)}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'x-master-board-action': 'local' }, body: JSON.stringify(answer) });
    assert.equal(saved.status, 200);
    const received = await call('board_await_answer', { questionId: first.questionId, token: first.token }, 'collect-a-unwritten');
    assert.equal(received.status, 'answered'); assert.equal(received.answer, 'Use fixture A.');
    assert.equal(service.attention.get(first.questionId).answer?.collected?.evidence, 'tool-client');
    // One multi-part card returns one structured tool result after one Send.
    const partsDoc={...doc,title:'Two synthetic parts',parts:[{id:'q1',ask:'Keep the first limit?',options:[{id:'keep',label:'Keep it'},{id:'remove',label:'Remove it'}]},{id:'q2',ask:'Set the second limit.'}]};
    const partsInput={requestId:randomUUID(),document:partsDoc,waitSeconds:0};
    const multi=await call('board_ask_human',partsInput,'ask-parts');
    await proof('a','ask-parts','board_ask_human',partsInput);await service.inputDelivery.verify();
    const card=service.attention.get(multi.questionId);
    service.attention.saveDraft(card.id,{revision:1,contentHash:card.contentHash,part:{id:'q1',choice:'keep'}});
    const beforeSend=await call('board_await_answer',{questionId:card.id,token:multi.token,waitSeconds:0},'parts-draft');
    assert.equal(beforeSend.status,'pending');assert.equal(beforeSend.parts,undefined);
    const partsSend={requestId:randomUUID(),revision:1,contentHash:card.contentHash,route:'tool-response',parts:[{id:'q1',choice:'keep',text:'A note.'},{id:'q2',text:'Use two.'}]};
    const partsSaved=await fetch(`${base}/api/requests/${encodeURIComponent(card.id)}/answer`,{method:'POST',headers:{'Content-Type':'application/json',Origin:base,'x-master-board-action':'local'},body:JSON.stringify(partsSend)});
    assert.equal(partsSaved.status,200);
    const partsReceived=await call('board_await_answer',{questionId:card.id,token:multi.token,waitSeconds:0},'collect-parts');
    assert.equal(partsReceived.status,'answered');assert.equal(partsReceived.parts.length,2);
    assert.deepEqual(partsReceived.parts[0],{id:'q1',choice:'keep',label:'Keep it',text:'A note.',skipped:false});
    assert.match(partsReceived.answer,/2\. \[q2\]/);
    // A separate pending question has its own token and can be cancelled only after proof.
    const secondInput = { requestId: randomUUID(), document:{...doc,title:'Another example'},answerIn:'chat' };
    const second = await call('board_ask_human', secondInput, 'ask-second');
    await proof('a', 'ask-second', 'board_ask_human', secondInput); await service.inputDelivery.verify();
    assert.equal(service.attention.get(second.questionId).answerIn,'chat');
    await proof('b', 'cancel-b', 'board_cancel_question', { questionId: second.questionId });
    await assert.rejects(call('board_cancel_question', { questionId: second.questionId }, 'cancel-b'), /QUESTION_OWNER/);
    // B replaying its own await call id to cancel A's card is not even a confirmed call.
    await assert.rejects(call('board_cancel_question', { questionId: second.questionId }, 'poll-b'), /UNCONFIRMED_CALLER/);
    await assert.rejects(call('board_cancel_question', { questionId: second.questionId, token: first.token }, 'cancel-wrong-token'), /QUESTION_TOKEN/);
    const cancelled = await call('board_cancel_question', { questionId: second.questionId, token: second.token }, 'cancel-a-unwritten');
    assert.equal(cancelled.closed.by, 'source-cancelled');
    const task=service.store.createTask('Synthetic work assignment');
    const worker=`claude:${parent}:agent:a`;
    service.snapshot=async()=>({...demoSnapshot(),tickets:[task],sessions:[{id:worker} as any],inputRequests:[],threads:[]});
    const work={action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:task.id};
    const pendingWork=await call('board_work',work,'work-a');
    assert.equal(pendingWork.status,'verifying');assert.equal(pendingWork.requestId,work.requestId);assert.match(pendingWork.token,/^[a-f0-9]{64}$/);
    assert.equal(service.work.list().length,0);
    await proof('a','work-a','board_work',work);await service.workDelivery.verify();
    const applied=await call('board_work',{action:'receipt',requestId:work.requestId,token:pendingWork.token},'receipt-a-unwritten');
    assert.equal(applied.status,'applied');assert.equal(applied.receipt.assignment.sessionId,worker);
    const workView=await (await fetch(`${base}/api/work`)).json();assert.equal(workView.tickets[0].agents[0].status,'unknown');
    const ticketWork=await (await fetch(`${base}/api/tickets/${encodeURIComponent(task.id)}/work`)).json();assert.equal(ticketWork.agents[0].assignmentId,work.assignmentId);
    const sessionWork=await (await fetch(`${base}/api/sessions/${encodeURIComponent(worker)}/work`)).json();assert.equal(sessionWork.tickets[0].ticketId,task.id);
    await proof('b','work-b','board_work',{action:'receipt',requestId:work.requestId,token:pendingWork.token});
    await assert.rejects(call('board_work',{action:'receipt',requestId:work.requestId,token:pendingWork.token},'work-b'),/WORK_OWNER/);
    const publicWork=await (await fetch(`${base}/api/work/assignments`)).text();assert.ok(!publicWork.includes(pendingWork.token));
    const end={action:'end',requestId:randomUUID(),assignmentId:work.assignmentId,expectedRevision:1,endReason:'unassigned'};
    assert.equal((await fetch(`${base}/api/work/assignments`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(end)})).status,403);
    const unassigned=await fetch(`${base}/api/work/assignments`,{method:'POST',headers:{'Content-Type':'application/json',Origin:base,'x-master-board-action':'local'},body:JSON.stringify(end)});
    assert.equal(unassigned.status,200);assert.equal((await unassigned.json()).assignment.lifecycle,'ended');service.workDelivery.stop();
  } finally {
    helper.stdin.end(); helper.kill(); lines.close(); service.inputDelivery.stop();
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close(); await rm(home, { recursive: true, force: true });
  }
});
