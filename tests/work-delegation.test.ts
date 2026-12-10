import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {codexDelegation} from '../server/work-delegation';
import {BoardService} from '../server/service';
import {BoardStore} from '../server/store';
import {demoSnapshot} from '../server/demo';
const parent='11111111-1111-4111-8111-111111111111',child='22222222-2222-4222-8222-222222222222',other='33333333-3333-4333-8333-333333333333';
const sid=(id:string)=>'codex:'+id;
async function native(edges=true){
 const home=await mkdtemp(join(tmpdir(),'work-delegation-'));await mkdir(join(home,'.codex'));
 const db=new DatabaseSync(join(home,'.codex/state_5.sqlite'));
 db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,source TEXT);');
 for(const id of [parent,child,other])db.prepare('INSERT INTO threads VALUES(?,?)').run(id,id===child?JSON.stringify({subagent:{thread_spawn:{parent_thread_id:parent}}}):'cli');
 if(edges){db.exec('CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT)');db.prepare('INSERT INTO thread_spawn_edges VALUES(?,?)').run(parent,child);}
 return {home,db,close:async()=>{db.close();await rm(home,{recursive:true,force:true});}};
}
test('only the exact native edge proves delegation; conflicting parents and guardian sessions are rejected',async()=>{
 const f=await native();try{
  assert.equal((await codexDelegation(f.home,sid(parent),sid(child))).source,'Codex thread_spawn_edges');
  await assert.rejects(codexDelegation(f.home,sid(other),sid(child)),/WORK_DELEGATION_UNCONFIRMED/);
  await assert.rejects(codexDelegation(f.home,'claude:'+parent,sid(child)),/WORK_DELEGATION_UNCONFIRMED/);
  f.db.prepare('UPDATE threads SET source=? WHERE id=?').run(JSON.stringify({subagent:{thread_spawn:{parent_thread_id:other}}}),child);
  await assert.rejects(codexDelegation(f.home,sid(parent),sid(child)),/WORK_DELEGATION_UNCONFIRMED/);
  f.db.prepare('UPDATE threads SET source=? WHERE id=?').run(JSON.stringify({subagent:{other:'guardian'}}),child);
  await assert.rejects(codexDelegation(f.home,sid(parent),sid(child)),/WORK_DELEGATION_UNCONFIRMED/);
 }finally{await f.close();}
});
test('older native source metadata is supported; a shared branch or folder is never a delegation',async()=>{
 const f=await native(false);try{
  assert.equal((await codexDelegation(f.home,sid(parent),sid(child))).source,'Codex threads.source.subagent.thread_spawn');
  f.db.prepare('UPDATE threads SET source=? WHERE id=?').run(JSON.stringify({cwd:'/same',branch:'same',parent:parent}),child);
  await assert.rejects(codexDelegation(f.home,sid(parent),sid(child)),/WORK_DELEGATION_UNCONFIRMED/);
 }finally{await f.close();}
});
test('the verified coordinator assigns its child without moving itself, retains proof, and ends explicitly',async()=>{
 const f=await native(),store=new BoardStore(':memory:'),service=new BoardService({home:f.home,dataDir:f.home,port:0,demo:false,config:{sessionRoots:[]}},store);
 const snapshot=demoSnapshot(),a={...snapshot.tickets[0],id:'local:A'},b={...snapshot.tickets[1],id:'local:B'};
 snapshot.tickets=[a,b];snapshot.sessions=[parent,child,other].map(id=>({...snapshot.sessions[0],id:sid(id),nativeId:id,provider:'codex'}));snapshot.inputRequests=[];snapshot.threads=[];
 service.snapshot=async()=>snapshot;
 const caller={sessionId:sid(parent),parent,toolUseId:'native-parent-tool',attribution:'confirmed-transcript' as const};
 const start=(ticket:string,sessionId?:string)=>({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket,sessionId});
 try{
  const own=await service.mutateNativeWork(caller,start(a.id));
  await assert.rejects(service.mutateNativeWork(caller,start(b.id,sid(child))),/WORK_DELEGATION_ROLE_REQUIRED/);
  const input={...start(b.id,sid(child)),role:'reviewer'},delegated=await service.mutateNativeWork(caller,input);
  assert.equal(delegated.assignment.source.kind,'delegation');assert.equal(delegated.assignment.source.actorSessionId,sid(parent));assert.equal(delegated.assignment.source.delegationEvidence?.source,'Codex thread_spawn_edges');
  assert.equal(service.work.active(sid(parent))?.id,own.assignment.id);assert.equal(service.work.active(sid(child))?.id,delegated.assignment.id);
  assert.deepEqual(await service.mutateNativeWork(caller,input),delegated);
  const view=await service.workSnapshot();assert.equal(view.tickets[1].agents[0].coordinator?.sessionId,sid(parent));assert.equal(view.tickets[1].agents[0].status,'unknown');
  const ended=await service.mutateNativeWork(caller,{action:'end',requestId:randomUUID(),assignmentId:delegated.assignment.id,expectedRevision:1});assert.equal(ended.assignment.endReason,'completed');
  assert.equal(service.work.active(sid(parent))?.id,own.assignment.id);
  const self=await service.mutateNativeWork({...caller,sessionId:sid(child),parent:child},start(b.id));
  await assert.rejects(service.mutateNativeWork(caller,{action:'end',requestId:randomUUID(),assignmentId:self.assignment.id,expectedRevision:1}),/WORK_OWNER/);
 }finally{service.workDelivery.stop();service.inputDelivery.stop();service.channel.stop();store.close();await f.close();}
});

// Claude Desktop owns this metadata. A shared directory or a caller-supplied parent never grants authority.
import {writeFile} from 'node:fs/promises';
import {claudeDelegation} from '../server/work-delegation';
async function desktop(){
 const home=await mkdtemp(join(tmpdir(),'work-claude-parent-')),folder=join(home,'Library/Application Support/Claude/claude-code-sessions',randomUUID(),randomUUID());
 await mkdir(folder,{recursive:true});
 const local=(id:string)=>'local_'+id;
 const row=async(id:string,from?:string,extra:Record<string,unknown>={})=>writeFile(join(folder,local(id)+'.json'),JSON.stringify({sessionId:local(id),cliSessionId:id,backend:{kind:'local'},...(from?{spawnedFrom:{sessionId:local(from)}}:{}),...extra}));
 await row(parent);await row(child,parent);await row(other);
 return {home,folder,row,close:()=>rm(home,{recursive:true,force:true})};
}
test('Claude delegation accepts only a unique current local spawn edge, not another parent, a fork or a rotated ID',async()=>{
 const f=await desktop(),sid=(id:string)=>'claude:'+id;
 try{
  assert.equal((await claudeDelegation(f.home,sid(parent),sid(child))).source,'Claude Desktop spawnedFrom');
  await assert.rejects(claudeDelegation(f.home,sid(other),sid(child)),/WORK_OWNER/);
  await assert.rejects(claudeDelegation(f.home,'codex:'+parent,sid(child)),/WORK_OWNER/);
  await f.row(child,parent,{spawnedFrom:{sessionId:'local_'+parent,userFork:true}});
  await assert.rejects(claudeDelegation(f.home,sid(parent),sid(child)),/WORK_OWNER/);
  await f.row(child,parent,{backend:{kind:'remote'}});
  await assert.rejects(claudeDelegation(f.home,sid(parent),sid(child)),/WORK_OWNER/);
  await f.row(child,parent);await f.row(parent,undefined,{cliSessionId:other,priorCliSessionIds:[parent]});
  await assert.rejects(claudeDelegation(f.home,sid(parent),sid(child)),/WORK_OWNER/);
 }finally{await f.close();}
});
test('Claude coordinator starts, declares and ends its child assignment; unrelated sessions get WORK_OWNER',async()=>{
 const f=await desktop(),store=new BoardStore(':memory:'),service=new BoardService({home:f.home,dataDir:f.home,port:0,demo:false,config:{sessionRoots:[]}},store);
 const snapshot=demoSnapshot(),sid=(id:string)=>'claude:'+id,ticket=snapshot.tickets[0];
 snapshot.sessions=[parent,child,other].map(id=>({...snapshot.sessions[0],id:sid(id),nativeId:id,provider:'claude'}));snapshot.inputRequests=[];
 service.snapshot=async()=>snapshot;
 const caller={sessionId:sid(parent),parent,toolUseId:'claude-parent-tool',attribution:'confirmed-transcript' as const};
 try{
  const start={action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:ticket.id,role:'implementer',sessionId:sid(child)};
  const receipt=await service.mutateNativeWork(caller,start);
  assert.equal(receipt.assignment.source.delegationEvidence?.source,'Claude Desktop spawnedFrom');
  assert.equal(service.work.active(sid(parent)),null);
  assert.deepEqual(await service.mutateNativeWork(caller,start),receipt);
  const input={action:'declare',requestId:randomUUID(),assignmentId:receipt.assignment.id,expectedRevision:1,state:'blocked',reason:'Synthetic input needed'};
  await assert.rejects(service.mutateNativeWork({...caller,sessionId:sid(other),parent:other},input),/WORK_OWNER/);
  const declared=await service.mutateNativeWork(caller,input);assert.equal(declared.assignment.declaration?.state,'blocked');
  const view=await service.workSnapshot();assert.equal(view.tickets.find(t=>t.ticket.id===ticket.id)?.agents[0].sessionId,sid(child));
  const end=await service.mutateNativeWork(caller,{action:'end',requestId:randomUUID(),assignmentId:receipt.assignment.id,expectedRevision:2});assert.equal(end.assignment.lifecycle,'ended');
 }finally{service.workDelivery.stop();service.inputDelivery.stop();service.channel.stop();store.close();await f.close();}
});

// Claude Code in-process sub-agents (Agent tool): `claude:<P>:agent:<A>`, proven by the native transcript under P only.
import {unlink} from 'node:fs/promises';
import {NativeSessions} from '../server/native-sessions';
import {claudeSubagentDelegation} from '../server/work-delegation';
const agentId='a1b2c3d4e5f6';
async function subagents(){
 const home=await mkdtemp(join(tmpdir(),'work-claude-subagent-')),project=join(home,'.claude/projects/-tmp-subagent-proj'),cwd='/tmp/subagent-proj',at=new Date().toISOString();
 await mkdir(join(project,parent,'subagents'),{recursive:true});
 const lines=(rows:unknown[])=>rows.map(r=>JSON.stringify(r)).join('\n')+'\n';
 for(const id of [parent,other])await writeFile(join(project,id+'.jsonl'),lines([{type:'user',sessionId:id,cwd,timestamp:at,uuid:randomUUID(),message:{role:'user',content:'Coordinate the ticket'}}]));
 const transcript=join(project,parent,'subagents',`agent-${agentId}.jsonl`);
 await writeFile(transcript,lines([
  {type:'user',sessionId:parent,agentId,isSidechain:true,cwd,timestamp:at,uuid:randomUUID(),message:{role:'user',content:'Build the obsolete action'}},
  {type:'assistant',sessionId:parent,agentId,isSidechain:true,cwd,timestamp:at,uuid:randomUUID(),message:{role:'assistant',model:'claude-opus-5-5',content:[{type:'text',text:'Working on it'}]}},
 ]));
 await writeFile(transcript.replace(/\.jsonl$/,'.meta.json'),JSON.stringify({description:'Build to-do obsolete action',toolUseId:'toolu_parent_1',spawnDepth:1}));
 return {home,transcript,close:()=>rm(home,{recursive:true,force:true})};
}
// The service adds its own data folders to the roots, so name the fixture's folder too.
const subRuntime=(home:string)=>({home,dataDir:home,port:0,demo:false,config:{sessionRoots:['/tmp/subagent-proj']}});
test('Claude Code sub-agent delegation needs the exact parent and its transcript under that parent',async()=>{
 const f=await subagents(),native=new NativeSessions(subRuntime(f.home) as any),lookup=(id:string)=>native.reference(id);
 const csid=(id:string)=>'claude:'+id,childId=`claude:${parent}:agent:${agentId}`;
 try{
  const proof=await claudeSubagentDelegation(f.home,csid(parent),childId,lookup);
  assert.equal(proof.source,'Claude Code subagent transcript');assert.equal(proof.ref,`${csid(parent)}->${childId}`);
  await assert.rejects(claudeSubagentDelegation(f.home,csid(other),childId,lookup),/WORK_OWNER/);
  await assert.rejects(claudeSubagentDelegation(f.home,'codex:'+parent,childId,lookup),/WORK_OWNER/);
  await assert.rejects(claudeSubagentDelegation(f.home,`${childId}`,childId,lookup),/WORK_OWNER/);
  // The same agent id under another parent has no transcript there.
  await assert.rejects(claudeSubagentDelegation(f.home,csid(other),`claude:${other}:agent:${agentId}`,lookup),/WORK_OWNER/);
  for(const bad of [`claude:${parent}:agent:`,`claude:${parent}:agent:../x`,`claude:not-a-uuid:agent:${agentId}`,`claude:${parent}:agent:${agentId}:agent:x`])
   await assert.rejects(claudeSubagentDelegation(f.home,csid(parent),bad,lookup),/WORK_OWNER/);
  await assert.rejects(claudeSubagentDelegation(f.home,csid(parent),`claude:${parent}:agent:missing1`,lookup),/WORK_OWNER/);
  // An index read before the file was removed is not proof.
  await unlink(f.transcript);
  await assert.rejects(claudeSubagentDelegation(f.home,csid(parent),childId,lookup),/WORK_OWNER/);
 }finally{await f.close();}
});
test('a Claude Code coordinator declares and ends its sub-agent; the card row names the child, its model and parent',async()=>{
 const f=await subagents(),store=new BoardStore(':memory:'),service=new BoardService(subRuntime(f.home),store);
 const snapshot=demoSnapshot(),ticket=snapshot.tickets[0],childId=`claude:${parent}:agent:${agentId}`,csid=(id:string)=>'claude:'+id;
 try{
  snapshot.sessions=(await service.native.list(true)).filter(s=>[csid(parent),csid(other),childId].includes(s.id));snapshot.inputRequests=[];snapshot.threads=[];
  assert.equal(snapshot.sessions.length,3);
  service.snapshot=async()=>snapshot;
  const caller={sessionId:csid(parent),parent,toolUseId:'claude-parent-tool',attribution:'confirmed-transcript' as const};
  const start={action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:ticket.id,role:'implementer',sessionId:childId};
  await assert.rejects(service.mutateNativeWork({...caller,sessionId:csid(other),parent:other},{...start,requestId:randomUUID()}),/WORK_OWNER/);
  const receipt=await service.mutateNativeWork(caller,start);
  assert.equal(receipt.assignment.sessionId,childId);assert.equal(receipt.assignment.source.kind,'delegation');
  assert.equal(receipt.assignment.source.actorSessionId,csid(parent));assert.equal(receipt.assignment.source.delegationEvidence?.source,'Claude Code subagent transcript');
  assert.equal(service.work.active(csid(parent)),null);
  const view=await service.workSnapshot(),row=view.tickets.find(t=>t.ticket.id===ticket.id)!.agents.find(a=>a.sessionId===childId)!;
  assert.equal(row.name,'Build to-do obsolete action');assert.equal(row.provider,'claude');assert.equal(row.model,'claude-opus-5-5');
  assert.equal(row.status,'unknown');assert.equal(row.parent?.sessionId,csid(parent));assert.equal(row.coordinator?.sessionId,csid(parent));assert.equal(row.role,'implementer');
  const declare={action:'declare',requestId:randomUUID(),assignmentId:receipt.assignment.id,expectedRevision:1,state:'blocked',reason:'Synthetic input needed'};
  await assert.rejects(service.mutateNativeWork({...caller,sessionId:csid(other),parent:other},declare),/WORK_OWNER/);
  // The child declares its own work through its own identity.
  const own=await service.mutateNativeWork({...caller,sessionId:childId,toolUseId:'claude-child-tool'},declare);assert.equal(own.assignment.declaration?.state,'blocked');
  const end=await service.mutateNativeWork(caller,{action:'end',requestId:randomUUID(),assignmentId:receipt.assignment.id,expectedRevision:2});
  assert.equal(end.assignment.lifecycle,'ended');
 }finally{service.workDelivery.stop();service.inputDelivery.stop();service.channel.stop();store.close();await f.close();}
});
