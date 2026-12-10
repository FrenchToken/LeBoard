import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentSession } from '../shared/contracts';
import { NativeChat } from '../server/native-chat';
import { NativeApps } from '../server/native-apps';
import { NativeRpcError } from '../server/native-rpc';
import { runCodexChat, type ChatRpcFactory, type NativeDriver, type NativeDriverInput } from '../server/native-chat-drivers';
import { changedFiles, composerAction, foldSummary } from '../src/lib/chatWhileWorking';

async function until(check:()=>boolean|Promise<boolean>) {
  for(let i=0;i<150;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,10));}
  assert.ok(await check(),'Synthetic turn reached its expected state');
}

test('the primary action follows the server capability and the explicit queue shortcut',()=>{
  for(const delivery of ['steer','queue','after-tool'] as const){
    assert.equal(composerAction({running:true,hasText:true,delivery}),delivery);
    assert.equal(composerAction({running:true,hasText:false,delivery}),'stop');
    assert.equal(composerAction({running:true,hasText:true,delivery,queue:true}),'queue');
  }
  assert.equal(composerAction({running:false,hasText:true,delivery:'steer'}),'send');
  assert.equal(composerAction({running:true,hasText:true}),'queue');
  assert.equal(composerAction({running:false,hasText:true,queue:true}),'queue');
});

test('a folded turn counts completed file evidence, tools, and exact elapsed seconds',()=>{
  const activity=[
    {id:'read',kind:'tool' as const,title:'Read',detail:'',status:'completed' as const},
    {id:'edit',kind:'tool' as const,title:'Edit',detail:'',status:'completed' as const,files:['src/sample.ts','src/sample.ts']},
    {id:'failed',kind:'tool' as const,title:'Edit',detail:'',status:'failed' as const,files:['src/unchanged.ts']},
    ...Array.from({length:11},(_,i)=>({id:`tool-${i}`,kind:'tool' as const,title:'Read',detail:'',status:'completed' as const})),
  ];
  assert.equal(foldSummary({startedAt:'2026-01-01T00:00:00Z',finishedAt:'2026-01-01T00:02:05Z',activity}),'Worked for 2m 05s · 14 tools · 1 file');
  assert.deepEqual(changedFiles(activity),['src/sample.ts']);
  assert.equal(foldSummary({startedAt:'unknown',finishedAt:null,activity:[]}), 'Worked · 0 tools');
});

/** A native RPC peer in memory. It never spawns a process or opens a socket. */
class Peer {
  calls:{method:string;params:any}[]=[];
  notify!:(method:string,params:any)=>void;
  nativeId='';
  turnId=randomUUID();
  outcome:'accepted'|'rejected'|'uncertain'='accepted';
  onSteer:(()=>Promise<void>)|null=null;
  approvalAnswer:any;
  answer!:(method:string,params:any,signal:AbortSignal)=>Promise<unknown>;
  factory:ChatRpcFactory=(_directory,notify,answer)=>{
    this.notify=notify;this.answer=answer;
    return {child:{},exited:new Promise(()=>{}),initialize:async()=>{},close:async()=>{},request:async(method,params:any)=>{
      this.calls.push({method,params});
      if(method==='thread/resume'){this.nativeId=params.threadId;return {thread:{id:params.threadId},model:'gpt-6.1-sol',reasoningEffort:'max'};}
      if(method==='turn/start')return {turn:{id:this.turnId}};
      if(method==='turn/steer'){
        await this.onSteer?.();
        if(this.outcome==='rejected')throw new NativeRpcError('NATIVE_RPC_REFUSED');
        if(this.outcome==='uncertain')throw new NativeRpcError('NATIVE_RPC_TIMEOUT');
        return {turnId:this.turnId};
      }
      if(method==='turn/interrupt'){queueMicrotask(()=>this.finish('interrupted'));return {};}
      return {};
    }};
  };
  finish(status='completed'){this.notify('turn/completed',{threadId:this.nativeId,turn:{id:this.turnId,status}});}
}

async function fixture(provider:'codex'|'claude'='codex') {
  const root=await mkdtemp(join(tmpdir(),'mb-chat-working-')),db=new DatabaseSync(':memory:');
  const nativeId=randomUUID(),id=`${provider}:${nativeId}`,path=join(root,'synthetic.jsonl');
  await writeFile(path,'{"type":"user","text":"Synthetic context"}\n');
  const session={id,nativeId,provider,directory:root,title:'Synthetic chat',spawnedBy:null} as AgentSession;
  const peers:Peer[]=[];let owner:'none'|'desktop'='none';let claudeInput:NativeDriverInput|undefined;
  const driver:NativeDriver=async input=>{
    if(provider==='codex'){const peer=new Peer();peers.push(peer);return runCodexChat(input,peer.factory);}
    claudeInput=input;
    return new Promise(resolve=>input.signal.addEventListener('abort',()=>resolve({status:'interrupted'}),{once:true}));
  };
  const chat=new NativeChat(db,{home:root,dataDir:root,demo:false,port:0,config:{sessionRoots:[]}},new NativeApps(root),{
    reference:async target=>target===id?{session,path}:null,settings:async()=>({sandbox:'read-only'}),
    owner:async()=>({owner,reason:owner==='none'?null:'NATIVE_OWNED_ELSEWHERE',pids:[]}),
    blocked:()=>false,retained:()=>{},openTerminal:async()=>{throw Error('No native open in this fixture');},
  },driver);
  return {root,db,id,chat,peers,setOwner:(next:'none'|'desktop')=>{owner=next;},claude:()=>claudeInput,
    begin:async()=>{await chat.dispatch(id,{requestId:randomUUID(),text:'Synthetic first message'});await until(async()=>(await chat.snapshot(id)).turn?.status==='running');},
    close:async()=>{await chat.shutdown();db.close();await rm(root,{recursive:true,force:true});}};
}

test('Codex steer uses the native active turn, keeps request identity, and is delivered once',async()=>{
  const f=await fixture();try{
    assert.equal((await f.chat.snapshot(f.id)).delivery,'queue');
    await f.begin();await until(async()=>(await f.chat.snapshot(f.id)).delivery==='steer');
    const input={requestId:randomUUID(),text:'Use the synthetic staging data'};
    const receipts=await Promise.all([f.chat.dispatch(f.id,input),f.chat.dispatch(f.id,input)]);
    assert.deepEqual(receipts[0],receipts[1]);assert.equal(receipts[0].outcome,'accepted');assert.equal(receipts[0].delivery,'steer');
    const calls=f.peers[0].calls.filter(call=>call.method==='turn/steer');assert.equal(calls.length,1);
    assert.equal(calls[0].params.expectedTurnId,f.peers[0].turnId);
    assert.equal(calls[0].params.clientUserMessageId,input.requestId);
    assert.equal((await f.chat.snapshot(f.id)).turn?.steers?.[0].status,'accepted');
    assert.equal((await f.chat.snapshot(f.id)).queue.length,0);
    await assert.rejects(f.chat.dispatch(f.id,{...input,text:'Different text'}),/NATIVE_REQUEST_CONFLICT/);
    assert.equal((await f.chat.dispatch(f.id,input)).outcome,'accepted');
  }finally{await f.close();}
});

for(const outcome of ['rejected','uncertain'] as const)test(`a ${outcome} Codex steer ${outcome==='rejected'?'queues once':'stays uncertain without a retry'}`,async()=>{
  const f=await fixture();try{
    await f.begin();await until(async()=>(await f.chat.snapshot(f.id)).delivery==='steer');
    f.peers[0].outcome=outcome;
    const input={requestId:randomUUID(),text:'Synthetic correction'};
    const receipt=await f.chat.dispatch(f.id,input);
    const snapshot=await f.chat.snapshot(f.id);
    assert.equal(receipt.delivery,outcome==='rejected'?'queue':'steer');
    assert.equal(receipt.outcome,outcome==='rejected'?'accepted':'uncertain');
    assert.equal(snapshot.queue.length,outcome==='rejected'?1:0);
    assert.equal(snapshot.turn?.steers?.length??0,outcome==='rejected'?0:1);
    assert.deepEqual(await f.chat.dispatch(f.id,input),receipt);
    assert.equal(f.peers[0].calls.filter(call=>call.method==='turn/steer').length,1);
    f.peers[0].finish();
    await until(async()=>outcome==='rejected'?f.peers.length===2:(await f.chat.snapshot(f.id)).turn?.status==='completed');
    assert.equal(f.peers.length,outcome==='rejected'?2:1);
    // Re-open the durable store with no running engine: uncertainty still cannot become a queue entry.
    if(outcome==='uncertain'){
      const row=f.db.prepare('SELECT payload FROM native_chat_operations WHERE id=?').get(input.requestId) as {payload:string};
      assert.equal(JSON.parse(row.payload).outcome,'uncertain');
      assert.equal((await f.chat.snapshot(f.id)).queue.length,0);
    }
  }finally{await f.close();}
});

test('explicit queue, edit withdrawal, remove, reload and send-now preserve each message',async()=>{
  const f=await fixture();try{
    await f.begin();await until(async()=>(await f.chat.snapshot(f.id)).delivery==='steer');
    const queued={requestId:randomUUID(),text:'Synthetic queued message',delivery:'queue' as const};
    await f.chat.dispatch(f.id,queued);
    assert.equal(f.peers[0].calls.filter(call=>call.method==='turn/steer').length,0);
    assert.equal((await f.chat.snapshot(f.id)).queue[0].text,queued.text);
    const stored=f.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(f.id) as {payload:string};
    assert.equal(JSON.parse(stored.payload).queue[0].text,queued.text);
    await f.chat.dequeue(f.id,queued.requestId,true);
    assert.equal((await f.chat.snapshot(f.id)).queue.length,0,'Edit withdraws before returning text to the composer');
    await assert.rejects(f.chat.dequeue(f.id,queued.requestId,true),/NATIVE_QUEUE_ITEM_GONE/,'A second editor cannot create another copy');
    const edited={requestId:randomUUID(),text:'Synthetic edited message'};
    await f.chat.enqueue(f.id,edited);
    await Promise.all([f.chat.sendQueued(f.id,edited.requestId),f.chat.sendQueued(f.id,edited.requestId)]);
    assert.equal((await f.chat.snapshot(f.id)).queue.length,0);
    assert.equal(f.peers[0].calls.filter(call=>call.method==='turn/steer').length,1);
    await f.chat.enqueue(f.id,{requestId:randomUUID(),text:'Remove this synthetic message'});
    const removable=(await f.chat.snapshot(f.id)).queue[0];
    await f.chat.dequeue(f.id,removable.id);assert.equal((await f.chat.snapshot(f.id)).queue.length,0);
  }finally{await f.close();}
});

test('Claude stays in queue mode, including when Desktop holds the session',async()=>{
  const f=await fixture('claude');try{
    await f.begin();assert.equal((await f.chat.snapshot(f.id)).delivery,'queue');
    await f.chat.dispatch(f.id,{requestId:randomUUID(),text:'Synthetic next message'});
    assert.equal((await f.chat.snapshot(f.id)).queue.length,1);
    assert.equal(f.claude()?.text,'Synthetic first message');
    await f.chat.stop(f.id,(await f.chat.snapshot(f.id)).turn!.id,randomUUID());
    await until(async()=>(await f.chat.snapshot(f.id)).turn?.status==='interrupted');
    f.setOwner('desktop');assert.equal((await f.chat.snapshot(f.id)).delivery,'queue');
  }finally{await f.close();}
});

test('session approval is explicit and only offered by the native permission request',async()=>{
  const f=await fixture();try{
    await f.begin();await until(()=>f.peers.length===1&&f.peers[0].calls.some(call=>call.method==='turn/start'));
    const peer=f.peers[0];
    const answering=peer.answer('item/commandExecution/requestApproval',{threadId:peer.nativeId,command:'echo synthetic',availableDecisions:['accept','acceptForSession','decline']},new AbortController().signal);
    await until(async()=>(await f.chat.snapshot(f.id)).prompts.length===1);
    const state=await f.chat.snapshot(f.id),prompt=state.prompts[0];
    assert.equal(state.delivery,'queue');assert.equal(prompt.allowForSession,true);assert.equal(prompt.command,'echo synthetic');
    await f.chat.answer(f.id,{requestId:randomUUID(),turnId:state.turn!.id,promptId:prompt.id,decision:'allow',scope:'session'});
    assert.deepEqual(await answering,{decision:'acceptForSession'});
  }finally{await f.close();}
});

test('Codex commentary folds as one-line work and the final answer remains separate',async()=>{
  const f=await fixture();try{
    await f.begin();await until(async()=>(await f.chat.snapshot(f.id)).delivery==='steer');
    const peer=f.peers[0],threadId=peer.nativeId;
    peer.notify('item/started',{threadId,item:{id:'thought',type:'agentMessage',phase:'commentary'}});
    peer.notify('item/agentMessage/delta',{threadId,itemId:'thought',delta:'I will check the synthetic source.\nThen run its tests.'});
    peer.notify('item/completed',{threadId,item:{id:'thought',type:'agentMessage',phase:'commentary',text:'I will check the synthetic source.\nThen run its tests.'}});
    peer.notify('item/started',{threadId,item:{id:'final',type:'agentMessage',phase:'final_answer'}});
    peer.notify('item/agentMessage/delta',{threadId,itemId:'final',delta:'The synthetic change is ready.'});
    const state=await f.chat.snapshot(f.id);
    assert.equal(state.turn?.reply,'The synthetic change is ready.');
    assert.equal(state.turn?.activity.find(item=>item.id==='message:thought')?.title,'I will check the synthetic source.');
    assert.equal(state.turn?.activity.filter(item=>item.kind==='tool').length,0);
  }finally{await f.close();}
});

test('new settings wait for the next turn while an unchanged model can still steer',async()=>{
  const f=await fixture();try{
    await f.begin();await until(async()=>(await f.chat.snapshot(f.id)).delivery==='steer');
    const same=await f.chat.dispatch(f.id,{requestId:randomUUID(),text:'Keep the synthetic model',model:'gpt-6.1-sol',effort:'max'});
    assert.equal(same.delivery,'steer');
    // A known explicit model change must not be discarded by the steering RPC.
    await f.chat.dispatch(f.id,{requestId:randomUUID(),text:'Synthetic next model',model:'gpt-6-astra'});
    const state=await f.chat.snapshot(f.id);assert.equal(state.queue.length,1);assert.equal(state.queue[0].canSendNow,false);
    await assert.rejects(f.chat.sendQueued(f.id,state.queue[0].id),/NATIVE_BUSY/);
    assert.equal(f.peers[0].calls.filter(call=>call.method==='turn/steer').length,1);
  }finally{await f.close();}
});

test('a steer acknowledgement after shutdown stays uncertain and never touches the closed store',async()=>{
  const f=await fixture();let closed=false,release!:()=>void;
  try{
    await f.begin();await until(async()=>(await f.chat.snapshot(f.id)).delivery==='steer');
    f.peers[0].onSteer=()=>new Promise<void>(resolve=>{release=resolve;});
    const sent=f.chat.dispatch(f.id,{requestId:randomUUID(),text:'Synthetic message during shutdown'});
    await until(()=>Boolean(release));
    await f.close();closed=true;release();
    assert.equal((await sent).outcome,'uncertain');
  }finally{release?.();if(!closed)await f.close();}
});
