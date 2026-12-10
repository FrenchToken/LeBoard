import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { CompanionStore, CompanionError } from '../server/companion-store';
import { CompanionService, type CompanionDriver } from '../server/companion';
import { CompanionContexts, visibleCompanionHistory } from '../server/companion-context';
import { CompanionOutput, companionCommand } from '../server/companion-native';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { demoSnapshot } from '../server/demo';
import type { InputRequest } from '../shared/attention';
import type { CompanionSendInput } from '../shared/companion';

const original='11111111-1111-4111-8111-111111111111';
const own='22222222-2222-4222-8222-222222222222';
const runtime={home:'/unused',dataDir:'/unused',port:47831,demo:false,config:{sessionRoots:[]}};
const question=():InputRequest=>({id:'q1',revision:1,contentHash:'a'.repeat(64),document:{schema:'board.question/1',format:'predict',purpose:'practice',title:'Read the lease check',ask:'What does this condition prove?',why:'Understand the check before changing it.',context:[{type:'code',lang:'ts',source:'const ownsLease = currentOwner === workerId;'}],accepts:{text:true}},follows:null,origin:'board-tool',kind:'question',asker:{sessionId:`codex:${original}`,attribution:'confirmed-transcript'},text:'What does this condition prove?',context:null,options:[],allowText:true,askedAt:'2026-10-21T10:00:00Z',evidence:{source:'synthetic',ref:'tool1',observedAt:'2026-10-21T10:00:00Z'},closed:null,answer:null,waitingClient:null,routes:[]});
function fixture(){
  let q=question();
  const session={...demoSnapshot().sessions[0],id:`codex:${original}`,nativeId:original};
  const sources={snapshot:async()=>demoSnapshot(),question:()=>structuredClone(q),thread:()=>null,session:async()=>({session,messages:[
    {id:'1',role:'user' as const,text:("Explain this check. sk-" + "syntheticSECRET12345678"),createdAt:'2026-10-21T09:00:00Z'},
    {id:'2',role:'assistant' as const,text:'The code compares the stored owner with the current worker.',createdAt:'2026-10-21T09:01:00Z'},
    {id:'3',role:'system' as const,text:'PRIVATE_TOOL_OUTPUT',createdAt:'2026-10-21T09:02:00Z',activity:{type:'tool' as const,title:'Read'}},
  ],truncated:false})};
  return {sources,update:()=>{q={...q,revision:2,text:'A changed question'};},current:()=>q};
}
const eventually=async(check:()=>boolean)=>{for(let n=0;n<100;n++){if(check())return;await new Promise(r=>setTimeout(r,5));}assert.ok(check(),'Condition did not settle');};

test('context contains displayed code and bounded visible history, with secrets and tool payloads removed',async()=>{
  const f=fixture(),contexts=new CompanionContexts(f.sources),context=await contexts.capture({kind:'question',id:'q1'});
  assert.match(context.text,/currentOwner === workerId/);
  assert.match(context.text,/\[redacted\]/);
  assert.doesNotMatch(context.text,/syntheticSECRET|PRIVATE_TOOL_OUTPUT/);
  assert.equal(context.messageCount,2);assert.equal(context.questionRevision,1);
  assert.equal(context.sourceSessionId,`codex:${original}`);
  assert.equal((await contexts.capture({kind:'question',id:'q1'})).revision,context.revision);
  f.update();assert.notEqual((await contexts.capture({kind:'question',id:'q1'})).revision,context.revision);
  const missing=visibleCompanionHistory(null);assert.equal(missing.messages,0);assert.equal(missing.truncated,true);
});

test('one durable first message, immutable retries, explicit provider segments, and restart interruption',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const store=new CompanionStore(db),input={requestId:randomUUID(),provider:'codex' as const,text:'Explain the question',context:{kind:'question' as const,id:'q1'}};
    const first=store.create(input);
    assert.equal(store.create(input).created,false);assert.equal(store.detail(first.conversation.id).turns.length,1);
    assert.throws(()=>store.create({...input,provider:'claude'}),/COMPANION_REQUEST_CONFLICT/);
    const next:CompanionSendInput={requestId:randomUUID(),provider:'codex',text:'Go on',context:null,expectedSegmentId:first.turn.segmentId};
    assert.throws(()=>store.begin(first.conversation.id,next),/COMPANION_BUSY/);
    store.running(first.turn.id);store.native(first.turn.id,own);store.progress(first.turn.id,'A partial explanation.');
    // A second instance must not mark a living writer as interrupted.
    store.recover();assert.equal(store.turn(first.turn.id).status,'running');
    db.prepare('UPDATE companion_turns SET owner_pid=NULL WHERE id=?').run(first.turn.id);store.recover();
    assert.equal(store.turn(first.turn.id).status,'interrupted');assert.equal(store.turn(first.turn.id).reply,'A partial explanation.');
    const second=store.begin(first.conversation.id,{...next,provider:'claude'});
    assert.notEqual(second.turn.segmentId,first.turn.segmentId);assert.equal(second.turn.nativeId,null);
    assert.equal(store.get(first.conversation.id).segments.at(-1)?.seed.kind,'chat-copy');
    store.finish(second.turn.id,'completed');
    assert.throws(()=>store.begin(first.conversation.id,{...next,requestId:randomUUID()}),/COMPANION_SEGMENT_CHANGED/);
  }finally{db.close();}
});

test('assistant resumes its own ID, freezes each context receipt, and never answers the source question',async()=>{
  const db=new DatabaseSync(':memory:'),store=new CompanionStore(db),f=fixture();
  const calls:Parameters<CompanionDriver>[0][]=[];
  const driver:CompanionDriver=async input=>{calls.push(input);input.onSession(input.sessionId??own);input.onText('An explanation, not a submitted answer.');return {nativeId:input.sessionId??own,text:'An explanation, not a submitted answer.'};};
  const ownership:string[]=[];
  const service=new CompanionService(runtime,store,f.sources,async(_,id)=>{ownership.push(id);},driver);
  try{
    const first=service.create({requestId:randomUUID(),provider:'codex',text:'Help me understand',context:{kind:'question',id:'q1'}});
    await eventually(()=>store.turn(first.turn.id).status==='completed');
    const receipt=store.turn(first.turn.id).context!;f.update();
    assert.equal(receipt.questionRevision,1);assert.equal(store.turn(first.turn.id).context?.revision,receipt.revision);
    const second=service.send(first.conversation.id,{requestId:randomUUID(),provider:'codex',text:'Please explain the comparison',context:null,expectedSegmentId:first.turn.segmentId});
    await eventually(()=>store.turn(second.turn.id).status==='completed');
    assert.equal(calls[0].sessionId,null);assert.equal(calls[1].sessionId,own);assert.deepEqual(ownership,[own]);
    assert.ok(calls.every(call=>call.sessionId!==original));assert.equal(f.current().answer,null);
    assert.match(calls[0].instructions!,/No action, file or page tools/);assert.doesNotMatch(calls[0].prompt,/MASTER_BOARD_COMPANION|No action/);assert.match(calls[0].prompt,/Help me understand$/);assert.doesNotMatch(calls[0].prompt,/PRIVATE_TOOL_OUTPUT|syntheticSECRET/);
  }finally{await service.shutdown();db.close();}
});

test('Stop keeps the chat busy until its own run settles and cannot stop a later turn',async()=>{
  const db=new DatabaseSync(':memory:'),store=new CompanionStore(db),f=fixture();let started=false;
  const driver:CompanionDriver=input=>new Promise((_,reject)=>{input.onSession(own);input.onText('Partial');started=true;input.signal.addEventListener('abort',()=>setTimeout(()=>reject(new CompanionError('COMPANION_STOPPED')),20));});
  const service=new CompanionService(runtime,store,f.sources,async()=>{},driver);
  try{
    const first=service.create({requestId:randomUUID(),provider:'codex',text:'Explain',context:null});await eventually(()=>started);
    assert.equal(service.stop(first.conversation.id,first.turn.id).error,'COMPANION_STOPPING');
    const next:CompanionSendInput={requestId:randomUUID(),provider:'codex',text:'Next',context:null,expectedSegmentId:first.turn.segmentId};
    assert.throws(()=>service.send(first.conversation.id,next),/COMPANION_BUSY/);
    await eventually(()=>store.turn(first.turn.id).status==='interrupted');
    assert.equal(store.turn(first.turn.id).reply,'Partial');
    const second=store.begin(first.conversation.id,next);service.stop(first.conversation.id,first.turn.id);
    assert.equal(store.get(first.conversation.id).activeTurnId,second.turn.id);store.finish(second.turn.id,'interrupted');
  }finally{await service.shutdown();db.close();}
});

test('native output exposes text only, preserves one identity, and builds constrained argument arrays',()=>{
  const texts:string[]=[],ids:string[]=[],parser=new CompanionOutput('claude',null,id=>ids.push(id),text=>texts.push(text));
  parser.event({type:'system',subtype:'init',session_id:own,account:'PRIVATE_ACCOUNT'});
  parser.event({type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'PRIVATE_THOUGHT'}}});
  parser.event({type:'assistant',message:{content:[{type:'thinking',thinking:'PRIVATE_THOUGHT'},{type:'text',text:'Visible answer'}]}});
  parser.event({type:'result',is_error:false,result:'Visible answer'});
  assert.equal(parser.text,'Visible answer');assert.deepEqual(ids,[own]);assert.ok(texts.every(t=>!t.includes('PRIVATE')));
  assert.throws(()=>parser.event({type:'system',subtype:'init',session_id:original}),/COMPANION_NATIVE_ID_CHANGED/);
  const codex=new CompanionOutput('codex',own,()=>{},text=>texts.push(text));
  codex.event({type:'thread.started',thread_id:own});codex.event({type:'item.completed',item:{type:'reasoning',text:'PRIVATE_THOUGHT'}});
  codex.event({type:'item.completed',item:{id:'reply',type:'agent_message',text:'Visible Codex answer'}});codex.event({type:'turn.completed'});
  assert.equal(codex.text,'Visible Codex answer');
  const cc=companionCommand('claude',null,{},'Assistant'),cx=companionCommand('codex',own,{},'Assistant');
  assert.equal(cc[cc.indexOf('--tools')+1],'');assert.ok(cc.includes('--strict-mcp-config'));assert.ok(cx.includes('read-only'));assert.ok(cx.includes('shell_tool'));
  assert.ok(!cx.some(a=>a.includes('bypass')));assert.equal(cx.at(-2),own);
  assert.throws(()=>companionCommand('codex','--last',{},'Assistant'),/COMPANION_INVALID_NATIVE_ID/);
});

test('companion API protects mutations, keeps safe retries, and returns an exact final reply',async()=>{
  const db=new BoardStore(':memory:'),service=new BoardService({...runtime,demo:true},db),app=createApi(service);
  const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
  const input={requestId:randomUUID(),provider:'codex',text:'Explain this page',context:null};
  try{
    assert.equal((await app.request('/api/companion/conversations',{method:'POST',headers:{...headers,Origin:'https://foreign.example'},body:JSON.stringify(input)})).status,403);
    assert.equal((await app.request('/api/companion/conversations',{method:'POST',headers,body:JSON.stringify({...input,context:{kind:'page',id:'/private/file'}})})).status,400);
    const first=await (await app.request('/api/companion/conversations',{method:'POST',headers,body:JSON.stringify(input)})).json() as any;
    const retry=await (await app.request('/api/companion/conversations',{method:'POST',headers,body:JSON.stringify(input)})).json() as any;
    assert.equal(retry.conversation.id,first.conversation.id);assert.equal(retry.created,false);
    await eventually(()=>service.companionStore.turn(first.turn.id).status==='completed');
    const update=await (await app.request(`/api/companion/turns/${first.turn.id}?from=99999`)).json() as any;
    assert.equal(update.reset,true);assert.match(update.delta,/Demo reply/);
    const detail=service.companionStore.detail(first.conversation.id);assert.equal(detail.turns.length,1);
  }finally{await service.companion.shutdown();await service.continuations.shutdown();db.close();}
});

test('a question child retains its containing conversation after demo registration resolves the native identity',async()=>{
  const db=new BoardStore(':memory:'),service=new BoardService({...runtime,demo:true},db);
  try{
    const snapshot=await service.snapshot();
    const child=snapshot.sessions.find(s=>s.id==='demo:claude-child')!;
    const parent=snapshot.sessions.find(s=>s.id===child.spawnedBy?.parentSessionId)!;
    assert.equal(child.spawnedBy?.parentNativeId,parent.nativeId);
    assert.equal(parent.nativeActions?.open.enabled,true);
  }finally{await service.companion.shutdown();await service.continuations.shutdown();db.close();}
});

test('opening a managed assistant through a bridge identity cannot create a competing writer',async()=>{
  const db=new BoardStore(':memory:'),service=new BoardService(runtime,db);
  try{
    const made=service.companionStore.create({requestId:randomUUID(),provider:'codex',text:'Synthetic ownership check',context:null});
    service.companionStore.native(made.turn.id,own);service.companionStore.finish(made.turn.id,'completed');
    service.native.list=async()=>[{...demoSnapshot().sessions[0],id:'bridge:managed',bridgeId:'managed',nativeId:own}];
    service.nativeActions.act=async()=>{throw Error('The native launcher must not be called');};
    await assert.rejects(()=>service.nativeAction('bridge:managed','open',randomUUID()),/COMPANION_MANAGED_SESSION/);
  }finally{await service.companion.shutdown();await service.continuations.shutdown();db.close();}
});
