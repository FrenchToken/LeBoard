import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {serve} from '@hono/node-server';
import {BoardStore} from '../server/store';
import {BoardService} from '../server/service';
import {createApi} from '../server/app';
import {KnowledgeChangeStore} from '../server/knowledge-changes';
import type {KnowledgeActor,KnowledgeEntity} from '../shared/knowledge-changes';

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'knowledge-api-')),learning=join(root,'learning'),parent=randomUUID(),token=randomBytes(32).toString('hex');
  const project=join(root,'.claude/projects/synthetic');mkdirSync(project,{recursive:true});mkdirSync(learning);
  writeFileSync(join(project,`${parent}.jsonl`),'');
  const db=new BoardStore(join(root,'board.sqlite')),service=new BoardService({home:root,dataDir:root,port:47831,demo:false,config:{sessionRoots:[],personal:{learningRoot:learning,agentsEnabled:false}}},db);
  writeFileSync(service.inputCredential.file,JSON.stringify({url:'http://127.0.0.1:47831',token}));
  service.native.reference=async()=>null;
  const app=createApi(service),identity=(call:string,id=parent)=>({provider:'claude' as const,parentSessionId:id,toolUseId:call});
  // A native tool row carries the call's own arguments, as Claude Code records them. A proof given before its call waits for it.
  const inputs=new Map<string,unknown>(),armed=new Map<string,{id:string;child?:string}>();
  function write(call:string,id:string,child:string|undefined,input:unknown){
    const path=child?join(project,id,'subagents',`agent-${child}.jsonl`):join(project,`${id}.jsonl`);
    if(child)mkdirSync(join(project,id,'subagents'),{recursive:true});
    appendFileSync(path,JSON.stringify({type:'assistant',sessionId:id,timestamp:new Date().toISOString(),...(child?{agentId:child,isSidechain:true}:{}),message:{content:[{type:'tool_use',id:call,name:'mcp__master_board__board_knowledge_write',input}]}})+'\n');
  }
  function proof(call:string,id=parent,child?:string){
    if(inputs.has(call))write(call,id,child,inputs.get(call));else armed.set(call,{id,child});
  }
  const record=(call:string,input:unknown)=>{inputs.set(call,input);const a=armed.get(call);if(a){armed.delete(call);write(call,a.id,a.child,input);}};
  const post=(action:string,input:unknown,call:string,id=parent,headers:Record<string,string>={})=>(record(call,input),app.request('http://127.0.0.1:47831/input-api/knowledge/'+action,
    {method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...headers},body:JSON.stringify({identity:identity(call,id),input})}));
  async function close(){
    service.inputDelivery.stop();service.workDelivery.stop();service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);
    db.close();rmSync(root,{recursive:true,force:true});
  }
  return {root,learning,parent,token,project,db,service,app,identity,proof,record,post,close};
}
const create=()=>({action:'apply',requestId:randomUUID(),entity:{kind:'addition',id:'topic-one'},op:'create',expectedRevision:null,reason:'Create a synthetic topic.',
  value:{title:'Retries',hint:'API_PRIVATE_HINT',solution:'API_PRIVATE_SOLUTION',reference:'API_PRIVATE_REFERENCE'}});
const uiActor:KnowledgeActor={role:'tutor',agentName:'Tutor',provider:'claude',nativeSessionId:'10000000-0000-4000-8000-000000000001'};

test('the UI knowledge feed returns only public fields, including nested actor and entity allowlists',async()=>{
  const f=fixture();try{
    const result=f.service.knowledge.write(uiActor,{requestId:randomUUID(),entity:{kind:'tree-topic',id:'retries'},op:'create',expectedRevision:null,reason:'Reviewed the topic.',
      value:{hint:'UI_PRIVATE_HINT',answer:'UI_PRIVATE_ANSWER',reference:'UI_PRIVATE_REFERENCE'}});
    const event=result.event,planted={...event,hint:'UI_PRIVATE_HINT',answer:'UI_PRIVATE_ANSWER',reference:'UI_PRIVATE_REFERENCE',
      source:{text:'UI_PRIVATE_SOURCE'},actor:{...event.actor,answer:'UI_PRIVATE_NESTED_ANSWER'},entity:{...event.entity,hint:'UI_PRIVATE_NESTED_HINT'}};
    f.db.db.prepare('UPDATE knowledge_changes SET payload=? WHERE event_id=?').run(JSON.stringify(planted),event.eventId);
    const response=await f.app.request('/api/knowledge/changes');assert.equal(response.status,200);const page=await response.json();
    assert.deepEqual(page,{events:[{eventId:event.eventId,at:event.at,actor:{role:'tutor',agentName:'Tutor',provider:'claude'},entity:{kind:'tree-topic',id:'retries'},
      op:'create',revisionAfter:result.revision,reason:'Reviewed the topic.',target:'/apprendre/savoir/retries'}],nextBefore:null,hasMore:false});
    assert.doesNotMatch(JSON.stringify(page),/UI_PRIVATE_|nativeSessionId|requestId|revisionBefore|source|diagnostics/);
  }finally{await f.close();}
});

test('the UI feed pages newest first, including tied timestamps and events appended between reads',async()=>{
  const f=fixture();try{
    const store=new KnowledgeChangeStore(f.db.db,f.learning,{now:()=> '2026-10-29T19:00:00.000Z'});
    const append=(id:string)=>store.write(uiActor,{requestId:randomUUID(),entity:{kind:'tree-topic',id},op:'create',expectedRevision:null,reason:'Reviewed.',value:{}}).event.eventId;
    const ids=Array.from({length:5},(_,i)=>append('topic-'+i));
    const read=async(query:string)=>{const response=await f.app.request('/api/knowledge/changes'+query);assert.equal(response.status,200);return response.json();};
    const one=await read('?limit=2');assert.deepEqual(one.events.map((e:any)=>e.eventId),ids.slice(3).reverse());assert.equal(one.hasMore,true);
    const added=append('new-arrival');
    const two=await read(`?limit=2&before=${one.nextBefore}`);assert.deepEqual(two.events.map((e:any)=>e.eventId),[ids[2],ids[1]]);assert.equal(two.hasMore,true);
    const three=await read(`?limit=2&before=${two.nextBefore}`);assert.deepEqual(three.events.map((e:any)=>e.eventId),[ids[0]]);assert.equal(three.hasMore,false);assert.equal(three.nextBefore,null);
    assert.deepEqual((await read('?limit=1')).events.map((e:any)=>e.eventId),[added]);
    assert.deepEqual((await read('?before=1')).events,[]);
    assert.equal(store.changes().events.length,6,'Reading never adds an event');
  }finally{await f.close();}
});

test('UI event targets use their own entity or pinned owner, never source text or a later owner',async()=>{
  const f=fixture();try{
    const write=(entity:KnowledgeEntity,value:Record<string,unknown>)=>f.service.knowledge.write(uiActor,{requestId:randomUUID(),entity,op:'create',expectedRevision:null,reason:'Reviewed.',value});
    const layer=write({kind:'learning-layer',id:'retries'},{}),path=write({kind:'path',id:'course-one'},{}),root=write({kind:'theme-tree',id:'library'},{});
    const done=write({kind:'done-event',id:'step-one'},{pathId:'course-one',stepId:'verify-retries'});
    const addition=write({kind:'addition',id:'addition-one'},{artifactId:'lesson-one',answer:'UI_PRIVATE_ANSWER'});
    const revised=f.service.knowledge.write(uiActor,{requestId:randomUUID(),entity:addition.entity,op:'update',expectedRevision:addition.revision,reason:'Reassigned the owner.',value:{artifactId:'lesson-two'}});
    const retracted=f.service.knowledge.write(uiActor,{requestId:randomUUID(),entity:addition.entity,op:'retract',expectedRevision:revised.revision,reason:'Retract the addition.'});
    const figure=write({kind:'figure-observation',id:'figure-one'},{artifactId:'lesson-one'});
    const unlinked=write({kind:'addition',id:'unlinked'},{source:{artifactId:'evidence-source'},artifactId:{answer:'UI_PRIVATE_ANSWER'}});
    // Direct artifact events can be read without expanding the generic C8 writer's accepted kinds.
    const artifact={...root.event,eventId:randomUUID(),requestId:randomUUID(),entity:{kind:'artifact',id:'lesson:one'}};
    f.db.db.prepare('INSERT INTO knowledge_changes(event_id,request_id,at,kind,entity_id,payload) VALUES(?,?,?,?,?,?)')
      .run(artifact.eventId,artifact.requestId,artifact.at,'artifact',artifact.entity.id,JSON.stringify(artifact));
    const page=await (await f.app.request('/api/knowledge/changes')).json();
    const targets=Object.fromEntries(page.events.map((e:any)=>[e.eventId,e.target]));
    for(const [id,target] of [[layer.event.eventId,'/apprendre/savoir/retries'],[path.event.eventId,'/apprendre/savoir?path=course-one'],[root.event.eventId,null],
      [done.event.eventId,'/apprendre/savoir?path=course-one'],[addition.event.eventId,'/bibliotheque/lesson-one'],[revised.event.eventId,'/bibliotheque/lesson-two'],
      [retracted.event.eventId,'/bibliotheque/lesson-two'],[figure.event.eventId,'/bibliotheque/lesson-one'],[unlinked.event.eventId,null],[artifact.eventId,'/bibliotheque/lesson%3Aone']])assert.equal(targets[id!],target);
    assert.doesNotMatch(JSON.stringify(page),/UI_PRIVATE_|evidence-source/);
  }finally{await f.close();}
});

test('the UI feed keeps the local read guard, bounds its query and handles an empty journal',async()=>{
  const f=fixture();try{
    const response=await f.app.request('/api/knowledge/changes');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(await response.json(),{events:[],nextBefore:null,hasMore:false});
    assert.equal((await f.app.request('http://evil.example/api/knowledge/changes')).status,403);
    for(const query of ['limit=0','limit=101','limit=1.5','limit=bad','before=0','before=-1','before=bad','before=9007199254740992','after=1'])
      assert.equal((await f.app.request('/api/knowledge/changes?'+query)).status,400,query);
  }finally{await f.close();}
});

test('A4d: another connected agent reads confirmed actor/session, entity and both revisions without private content',async()=>{
  const f=fixture();try{
    const input=create();f.proof('create');
    const response=await f.post('write',input,'create');assert.equal(response.status,200);
    const first=(await response.json()).result;
    assert.deepEqual(first.event.actor,{role:'agent',agentName:`Claude ${f.parent}`,provider:'claude',nativeSessionId:f.parent});
    assert.equal(first.event.revisionBefore,null);assert.equal(first.event.revisionAfter,first.revision);
    f.proof('update');const update={...input,requestId:randomUUID(),op:'correct',expectedRevision:first.revision,reason:'Clarify the topic.',value:{title:'Retries clarified'}};
    const updated=await f.post('write',update,'update');assert.equal(updated.status,200);const second=(await updated.json()).result;
    const peer=randomUUID(),peerToken=f.service.channel.enrollNative('peer','Peer reviewer','codex','synthetic');f.service.channel.bindNative('peer',peer);
    const read=await f.app.request('http://127.0.0.1:47831/agent-api/knowledge/changes',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+peerToken,'x-master-board-native-id':peer},
      body:JSON.stringify({entity:input.entity,actor:{provider:'claude',nativeSessionId:f.parent},from:first.event.at,to:new Date(Date.now()+1000).toISOString()})});
    assert.equal(read.status,200);const page=await read.json();assert.equal(page.events.length,2);
    assert.equal(page.events[1].revisionBefore,first.revision);assert.equal(page.events[1].revisionAfter,second.revision);
    assert.deepEqual(page.events[1].entity,input.entity);assert.equal(page.current.revision,second.revision);
    assert.doesNotMatch(JSON.stringify(page),/API_PRIVATE_HINT|API_PRIVATE_SOLUTION|API_PRIVATE_REFERENCE/);
    f.proof('retry');assert.deepEqual((await(await f.post('write',input,'retry')).json()).result,first);
    assert.equal(f.service.knowledge.get(input.entity as any)!.revision,second.revision,'Replaying create never restores its old revision');
  }finally{await f.close();}
});

test('agent writes reject actor injection, identity changes and browser access without adding an event',async()=>{
  const f=fixture();try{
    const input=create();f.proof('create');assert.equal((await f.post('write',input,'create')).status,200);
    f.proof('forged');const injected=await f.post('write',{...input,requestId:randomUUID(),actor:{role:'tutor',agentName:'Forged',provider:'codex',nativeSessionId:randomUUID()}},'forged');
    assert.equal(injected.status,400);
    const other=randomUUID();f.proof('other',other);
    const conflict=await f.post('write',input,'other',other);assert.equal(conflict.status,409);assert.equal((await conflict.json()).code,'KNOWLEDGE_REQUEST_CONFLICT');
    assert.equal((await f.post('changes',{},'read',f.parent,{Origin:'https://example.test'})).status,403);
    assert.equal((await f.post('changes',{},'read',f.parent,{Authorization:'Bearer '+'0'.repeat(64)})).status,403);
    assert.equal(f.service.knowledge.changes().events.length,1);
    const noProof=await f.post('write',{...create(),entity:{kind:'tree-topic',id:'pending'}},'not-flushed');
    assert.equal((await noProof.json()).status,'verifying');assert.equal(f.service.knowledge.get({kind:'tree-topic',id:'pending'}),null);
  }finally{await f.close();}
});

test('real MCP commands confirm a delayed caller, return the first receipt on retry, and expose a metadata-only read',async()=>{
  const f=fixture(),server=serve({fetch:f.app.fetch,hostname:'127.0.0.1',port:0});await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const url=`http://127.0.0.1:${address.port}`;writeFileSync(f.service.inputCredential.file,JSON.stringify({url,token:f.token}));
  const helper=spawn(process.execPath,[resolve('scripts/human-input.mjs'),'--config',f.service.inputCredential.file],{env:{...process.env,CLAUDE_CODE_SESSION_ID:f.parent},stdio:['pipe','pipe','pipe']});
  const lines=createInterface({input:helper.stdout}),waiting=new Map<number,(value:any)=>void>();let sequence=0;
  lines.on('line',line=>{const value=JSON.parse(line);waiting.get(value.id)?.(value.result);waiting.delete(value.id);});
  function rpc(method:string,params:unknown):Promise<any>{return new Promise((resolve,reject)=>{
    const id=++sequence,timer=setTimeout(()=>{waiting.delete(id);reject(Error('Knowledge MCP timed out'));},8000);
    waiting.set(id,value=>{clearTimeout(timer);resolve(value);});helper.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  });}
  async function call(name:string,args:unknown,toolUseId:string){
    f.record(toolUseId,args);
    const result=await rpc('tools/call',{name,arguments:args,_meta:{'claudecode/toolUseId':toolUseId}});
    if(result.isError)throw Error(result.content[0].text);return JSON.parse(result.content[0].text);
  }
  try{
    const tools=(await rpc('tools/list',{})).tools;assert.ok(tools.find((t:any)=>t.name==='board_knowledge_changes').annotations.readOnlyHint);
    assert.equal(tools.find((t:any)=>t.name==='board_knowledge_write').inputSchema.oneOf[0].properties.actor,undefined);
    const input=create(),pending=await call('board_knowledge_write',input,'write-pending');
    assert.equal(pending.status,'verifying');assert.match(pending.token,/^[a-f0-9]{64}$/);assert.equal(f.service.knowledge.changes().events.length,0);
    f.proof('write-pending');
    const applied=await call('board_knowledge_write',{action:'receipt',requestId:input.requestId,token:pending.token},'receipt-unwritten');
    assert.equal(applied.status,'applied');assert.equal(applied.result.event.actor.nativeSessionId,f.parent);
    assert.equal(f.db.db.prepare('SELECT input FROM knowledge_pending_writes WHERE request_id=?').get(input.requestId)!.input,null);
    const retry=await call('board_knowledge_write',input,'retry-pending');assert.equal(retry.status,'verifying');
    f.proof('retry-pending');
    const recovered=await call('board_knowledge_write',{action:'receipt',requestId:input.requestId,token:retry.token},'retry-receipt-unwritten');
    assert.deepEqual(recovered.result,applied.result);assert.equal(f.service.knowledge.changes().events.length,1);
    const page=await call('board_knowledge_changes',{entity:input.entity,actor:{nativeSessionId:f.parent}},'read-unwritten');
    assert.equal(page.events.length,1);assert.equal(page.events[0].actor.nativeSessionId,f.parent);
    assert.doesNotMatch(JSON.stringify(page),new RegExp(`${pending.token}|API_PRIVATE_HINT|API_PRIVATE_SOLUTION|API_PRIVATE_REFERENCE`));
    f.proof('other-child',f.parent,'sibling');
    await assert.rejects(call('board_knowledge_write',input,'other-child'),/KNOWLEDGE_REQUEST_CONFLICT/);
    assert.equal(f.service.knowledge.changes().events.length,1);
  }finally{
    helper.stdin.end();helper.kill();lines.close();if('closeAllConnections' in server)server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));await f.close();
  }
});
