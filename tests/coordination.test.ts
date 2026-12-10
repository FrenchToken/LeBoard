import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { AgentChannel } from '../server/channel';
import { CoordinationService } from '../server/coordination';
import { companionCommand } from '../server/companion-native';
import type { CompanionTurn } from '../shared/companion';
import type { HappierBridge } from '../server/bridge';
import { parse } from 'smol-toml';
const turn=():CompanionTurn=>({id:randomUUID(),requestId:randomUUID(),conversationId:randomUUID(),segmentId:randomUUID(),provider:'claude',nativeId:null,text:'Ask a reviewer to inspect this synthetic idea.',context:null,reply:'',status:'running',error:null,createdAt:new Date().toISOString(),completedAt:null});
const tick=()=>new Promise(r=>setTimeout(r,10));

test('a delegated native turn has one worker, real message receipts, a reply and no duplicate launch',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'board-coordinate-')),store=new BoardStore(':memory:');
 const runtime={config:{sessionRoots:[]},home:directory,dataDir:directory,demo:true,port:1234};
 const channel=new AgentChannel(store,runtime,{} as HappierBridge);let calls=0,release!:()=>void;
 const gate=new Promise<void>(resolve=>release=resolve);let coord!:CoordinationService;
 coord=new CoordinationService(runtime,store.db,channel,async()=>{},async input=>{
  calls++;const nativeId=randomUUID();input.onSession(nativeId);await gate;
  const token=JSON.parse(await readFile(input.channelConfig!,'utf8')).token,id=channel.authenticate(token)!;
  const message=channel.retrieve(id)[0];assert.equal(message.text,'Compare the supplied alternatives.');
  coord.send(id,{to:(message.from as {sessionId:string}).sessionId,text:'Reviewed with one tradeoff.',requestId:randomUUID(),inReplyTo:message.id});
  input.onText('Review complete.');return {nativeId,text:'Review complete.'};
 });
 try{
  const origin=turn(),parent=await coord.prepare(origin);
  const input={name:'Reviewer',provider:'codex' as const,task:'Compare the supplied alternatives.',requestId:randomUUID()};
  const [a,b]=await Promise.all([coord.start(parent.actorId,input),coord.start(parent.actorId,input)]);
  assert.equal(a.agent.id,b.agent.id);assert.equal(coord.agents().length,1);assert.equal(channel.board().messages.length,1);
  assert.equal(channel.nativePeers(parent.actorId).length,2);
  runtime.demo=false;await channel.drain();await tick();assert.equal(calls,1);
  assert.equal(coord.agent(a.agent.id).status,'running');
  assert.equal(coord.workObservations()[0].sessionId,coord.agent(a.agent.id).sessionId);assert.equal(coord.workObservations()[0].state,'working');
  assert.throws(()=>coord.releaseNative('codex',coord.agent(a.agent.id).nativeId!),/still managed/);
  await channel.drain();assert.equal(calls,1);
  release();for(let i=0;i<100&&coord.agent(a.agent.id).status==='running';i++)await tick();
  assert.equal(coord.agent(a.agent.id).status,'idle');assert.equal(channel.get(input.requestId)?.delivery?.state,'replied');
  assert.deepEqual(coord.workObservations(),[]);
  const snap=coord.snapshot(origin.conversationId);assert.equal(snap.actions.length,1);assert.equal(snap.messages.length,2);
  assert.equal(snap.messages[1].from.kind,'agent');assert.equal(snap.messages[1].inReplyTo,input.requestId);
  coord.renameNative('codex',coord.agent(a.agent.id).nativeId!,'Named reviewer');
  assert.equal(coord.agent(a.agent.id).name,'Named reviewer');assert.ok(channel.nativePeers(parent.actorId).some(p=>p.name==='Named reviewer'));
  coord.renameNative('codex',coord.agent(a.agent.id).nativeId!,null);assert.equal(coord.agent(a.agent.id).name,'Reviewer');
  runtime.demo=true;
  const human={text:'Saved before native handoff',requestId:randomUUID()},saved=coord.humanMessage(a.agent.id,human);
  coord.releaseNative('codex',coord.agent(a.agent.id).nativeId!);assert.equal(coord.agent(a.agent.id).status,'external');
  assert.equal(coord.humanMessage(a.agent.id,human).id,saved.id);
  assert.throws(()=>coord.humanMessage(a.agent.id,{text:'No competing owner',requestId:randomUUID()}),/native terminal/);
 }finally{release();await coord.shutdown();channel.stop();store.close();await rm(directory,{recursive:true,force:true});}
});

test('automatic results cannot launch workers, and native mail stays inside its conversation',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'board-coordinate-')),store=new BoardStore(':memory:');
 const runtime={config:{sessionRoots:[]},home:directory,dataDir:directory,demo:true,port:1234};
 const channel=new AgentChannel(store,runtime,{} as HappierBridge),coord=new CoordinationService(runtime,store.db,channel,async()=>{});
 try{
  const a=turn(),b=turn(),pa=await coord.prepare(a),pb=await coord.prepare(b);
  assert.throws(()=>coord.send(pa.actorId,{to:pb.actorId,text:'No cross-scope message',requestId:randomUUID()}),/another conversation/);
  const auto={...a,id:randomUUID(),origin:{kind:'agent-result' as const,messageId:randomUUID(),agentId:'managed:test',agentName:'Worker'}};
  await coord.prepare(auto);
  await assert.rejects(coord.start(pa.actorId,{name:'Unexpected',provider:'claude',task:'Do work',requestId:randomUUID()}),/human-requested/);
 }finally{await coord.shutdown();store.close();await rm(directory,{recursive:true,force:true});}
});

test('restart marks an in-flight native run uncertain and never replays its task',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'board-coordinate-')),store=new BoardStore(':memory:');
 const runtime={config:{sessionRoots:[]},home:directory,dataDir:directory,demo:true,port:1234};
 const channel=new AgentChannel(store,runtime,{} as HappierBridge);let calls=0;
 const first=new CoordinationService(runtime,store.db,channel,async()=>{});
 try{
  const p=await first.prepare(turn()),task={name:'Worker',provider:'codex' as const,task:'Only once',requestId:randomUUID()};
  const {agent}=await first.start(p.actorId,task),runId=randomUUID();
  store.db.prepare('INSERT INTO coordination_runs VALUES(?,?,?,?,?,?,NULL)').run(runId,agent.id,task.requestId,99999999,'running',new Date().toISOString());
  store.db.prepare('UPDATE coordination_agents SET payload=? WHERE id=?').run(JSON.stringify({...agent,status:'running',activeRunId:runId}),agent.id);
  const recovered=new CoordinationService(runtime,store.db,channel,async()=>{},async()=>{calls++;throw Error('must not run');});
  runtime.demo=false;await channel.drain();assert.equal(calls,0);
  assert.equal(channel.get(task.requestId)?.delivery?.state,'uncertain');assert.equal(recovered.agent(agent.id).status,'interrupted');
  assert.deepEqual(recovered.workObservations(),[]);
  await recovered.shutdown();
 }finally{await first.shutdown();store.close();await rm(directory,{recursive:true,force:true});}
});

test('native tool configuration is invocation-scoped and permits only the mailbox capability',()=>{
 const args=companionCommand('codex',null,{},'Pilot','/tmp/private config.json');
 const value=args.find(x=>x.startsWith('mcp_servers.master_board='))!;
 const parsed=parse(value) as any,server=parsed.mcp_servers.master_board;
 assert.deepEqual(server.enabled_tools,['board_agents','board_messages','board_receive','board_send','board_room_read','board_room_post']);
 assert.equal(server.tools.board_send.approval_mode,'approve');assert.equal(server.required,true);
 assert.ok(args.includes('shell_tool'));assert.ok(args.includes('approval_policy="never"'));assert.ok(args.includes('read-only'));
 const claude=companionCommand('claude',null,{},'Pilot','/tmp/private.json');
 assert.ok(claude.includes('--restricted'));assert.ok(claude.includes('--strict-mcp-config'));assert.equal(claude[claude.indexOf('--tools')+1],'');
 assert.equal(claude[claude.indexOf('--allowedTools')+1].includes('Bash'),false);
});
