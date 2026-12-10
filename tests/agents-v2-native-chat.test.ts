import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { NativeApps } from '../server/native-apps';
import { NativeChat, historyRevision } from '../server/native-chat';
import { PersonalAgentRuntime, PersonalAgentError, type PersonalAgentDriver } from '../server/personal-agent-runtime';
import type { NativeDriver } from '../server/native-chat-drivers';
import type { AgentSession } from '../shared/contracts';

function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
async function until(check:()=>boolean|Promise<boolean>){for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,5));}assert.ok(await check(),'condition did not settle');}
function fixture(nativeDriver:NativeDriver=async()=>({status:'completed'}),personalDriver:PersonalAgentDriver=async i=>({nativeId:i.nativeId,text:'Confirmed synthetic role reply'}),roleOpen=false,oneThread=false,live:{yieldWaitMs?:number}|null=null){
  const root=mkdtempSync(join(tmpdir(),'agents-v2-native-chat-')),dbPath=join(root,'board.sqlite'),path=join(root,'native.jsonl'),nativeId=randomUUID(),id='claude:'+nativeId;
  writeFileSync(path,'{"type":"user","text":"Synthetic prior native context"}\n');
  const stores:BoardStore[]=[],chats:NativeChat[]=[],roles:PersonalAgentRuntime[]=[];
  const config=[{role:'coach' as const,directory:root,nativeId,resume:true}];
  const runtime={home:root,dataDir:root,demo:false,port:47831,config:{sessionRoots:[]}};
  const session={id,nativeId,provider:'claude',directory:root,title:'Synthetic Coach',spawnedBy:null} as AgentSession;
  let inspect:()=>Promise<void>=async()=>{},openTerminal=async()=>({outcome:'opened',code:'NATIVE_OPENED'});
  function connection(){
    const store=new BoardStore(dbPath);stores.push(store);
    const personal=new PersonalAgentRuntime(store.db,config,personalDriver,{enabled:true,autoPump:Boolean(live),...(live?{oneThread:true,yieldWaitMs:live.yieldWaitMs}:{}),assertUnowned:()=>inspect()});roles.push(personal);
    const chat=new NativeChat(store.db,runtime,new NativeApps(root),{
      reference:async selected=>selected===id?{session,path}:null,
      settings:async()=>({sandbox:'read-only',claudePermission:'default'}),
      owner:async(_provider,_native,pids)=>{if(live)await new Promise(r=>setTimeout(r,20));return {owner:pids.size?'board':'none',reason:null,pids:[...pids]};},
      openTerminal:()=>openTerminal(),retained:()=>{},blocked:()=>false,
      ...(oneThread?{yieldRole:async(_provider:string,target:string)=>personal.yieldToHuman(target),turnEnded:(_provider:string,target:string)=>personal.threadFreed(target)}:{}),
      ...(roleOpen?{prepareOpen:async(_provider:string,target:string,requestId:string)=>{assert.equal(target,nativeId);await personal.prepareOpen('coach',target,requestId);}}:{}),
    },nativeDriver);chats.push(chat);return {store,personal,chat};
  }
  const first=connection();
  return {...first,root,path,nativeId,id,connection,
    setInspect:(f:()=>Promise<void>)=>{inspect=f;},setOpen:(f:()=>Promise<{outcome:string;code:string}>)=>{openTerminal=f;},
    message:async()=>({requestId:randomUUID(),text:'Synthetic human continuation',expectedHistoryRevision:await historyRevision(path)}),
    close:async()=>{await Promise.all([...chats.map(c=>c.shutdown()),...roles.map(r=>r.shutdown())]);stores.forEach(s=>s.close());rmSync(root,{recursive:true,force:true});}};
}
const mode=(mode:'managed'|'manual')=>({mode,requestId:randomUUID()});

test('idle role opens its exact conversation with explicit ownership transfer; a busy role never opens a second writer',async()=>{
 const entered=deferred(),release=deferred();let calls=0,opens=0;
 const f=fixture(undefined,async input=>{calls++;entered.resolve();await release.promise;return {nativeId:input.nativeId,text:'Done'};},true);
 try{
  f.setOpen(async()=>{opens++;return {outcome:'opened',code:'NATIVE_OPENED'};});
  assert.equal((await f.chat.snapshot(f.id)).destinations.iterm.enabled,true);
  assert.equal((await f.chat.snapshot(f.id)).canActivate,false);
  f.personal.humanMessage('coach',{requestId:randomUUID(),text:'Do one bounded turn'});const running=f.personal.pump('coach');await entered.promise;
  await assert.rejects(f.chat.open(f.id,{requestId:randomUUID(),target:'iterm',when:'after-turn'}),/PERSONAL_RUN_BUSY/);assert.equal(opens,0);
  release.resolve();await running;
  const request={requestId:randomUUID(),target:'iterm',when:'now'};
  assert.equal((await f.chat.open(f.id,request)).outcome,'opened');assert.equal(f.personal.snapshot('coach').mode,'manual');assert.equal(f.personal.snapshot('coach').nativeId,f.nativeId);
  await f.chat.open(f.id,request);assert.equal(opens,1);assert.equal(calls,1);
  f.setInspect(async()=>{throw new PersonalAgentError('NATIVE_OWNED_ELSEWHERE');});
  await assert.rejects(f.personal.setMode('coach',mode('managed')),/NATIVE_OWNED_ELSEWHERE/);assert.equal(f.personal.snapshot('coach').mode,'manual');
 }finally{release.resolve();await f.close();}
});

test('combined admission: managed Coach refuses generic chat, preserves queued human priority and duplicate receipts',async()=>{
  const entered=deferred(),release=deferred();let nativeCalls=0;const calls:string[][]=[];
  const f=fixture(async()=>{nativeCalls++;return {status:'completed'};},async input=>{
    calls.push(input.events.map(e=>e.type));if(calls.length===1){entered.resolve();await release.promise;}return {nativeId:input.nativeId,text:'Confirmed'};
  });
  try{
    assert.equal((await f.chat.snapshot(f.id)).reason,'NATIVE_MANAGED_ELSEWHERE');
    await assert.rejects(f.chat.activate(f.id,randomUUID()),/NATIVE_MANAGED_ELSEWHERE/);
    f.personal.humanMessage('coach',{requestId:randomUUID(),text:'First human message'});const running=f.personal.pump('coach');await entered.promise;
    const evidence={type:'evidence' as const,source:'fixture',key:'one',payload:{id:'proof'}};
    assert.equal(f.personal.enqueue('coach',evidence).id,f.personal.enqueue('coach',evidence).id);
    f.personal.enqueue('coach',{type:'important-news',source:'fixture',key:'news',payload:{id:'news'}});
    f.personal.humanMessage('coach',{requestId:randomUUID(),text:'Next human message'});
    await assert.rejects(f.chat.send(f.id,await f.message()),/PERSONAL_RUN_BUSY/);
    await assert.rejects(f.personal.setMode('coach',mode('manual')),/PERSONAL_RUN_BUSY/);
    release.resolve();await running;await f.personal.pump('coach');assert.deepEqual(calls[1],['human-message']);
    const second=f.connection();await second.personal.pump('coach');assert.deepEqual(calls[2],['evidence','important-news']);
    assert.equal(second.personal.snapshot('coach').events.length,4);assert.equal(nativeCalls,0);
    await second.personal.pump('coach');assert.equal(calls.length,3);
  }finally{release.resolve();await f.close();}
});

test('combined admission: chat claims during a managed-mode presence check; the delayed switch cannot start another writer',async()=>{
  const entered=deferred(),release=deferred(),inspected=deferred(),inspection=deferred();let nativeCalls=0,roleCalls=0,laneCalls=0;
  const f=fixture(async()=>{nativeCalls++;entered.resolve();await release.promise;return {status:'completed'};},async i=>{if(i.lane)laneCalls++;else roleCalls++;return {nativeId:i.nativeId,text:'Confirmed'};});
  try{
    await f.personal.setMode('coach',mode('manual'));await f.chat.activate(f.id,randomUUID());
    f.setInspect(async()=>{inspected.resolve();await inspection.promise;});
    const switchMode=f.personal.setMode('coach',mode('managed'));const refused=assert.rejects(switchMode,/NATIVE_BUSY/);await inspected.promise;
    await f.chat.send(f.id,await f.message());await entered.promise;
    inspection.resolve();await refused;assert.equal(f.personal.snapshot('coach').mode,'manual');
    // The manual role's background lane takes the event; the chatted conversation never gets a second writer.
    f.personal.enqueue('coach',{type:'evidence',source:'fixture',key:'pending',payload:{}});await f.personal.pump('coach');
    assert.equal(nativeCalls,1);assert.equal(roleCalls,0);assert.equal(laneCalls,1);
    release.resolve();await until(async()=>(await f.chat.snapshot(f.id)).turn?.status==='completed');
    await f.personal.setMode('coach',mode('managed'));
    f.personal.enqueue('coach',{type:'evidence',source:'fixture',key:'after',payload:{}});await f.personal.pump('coach');assert.equal(roleCalls,1);
  }finally{inspection.resolve();release.resolve();await f.close();}
});

test('combined admission: a stale ready snapshot cannot bypass a newly managed role',async()=>{
  const waiting=deferred(),release=deferred();let nativeCalls=0;
  const f=fixture(async()=>{nativeCalls++;return {status:'completed'};});
  try{
    await f.personal.setMode('coach',mode('manual'));const ready=await f.chat.activate(f.id,randomUUID());
    const snapshot=f.chat.snapshot.bind(f.chat);f.chat.snapshot=async()=>{waiting.resolve();await release.promise;return ready;};
    const sending=f.chat.send(f.id,await f.message()),refused=assert.rejects(sending,/NATIVE_MANAGED_ELSEWHERE/);await waiting.promise;
    await f.personal.setMode('coach',mode('managed'));release.resolve();await refused;f.chat.snapshot=snapshot;
    assert.equal(nativeCalls,0);assert.equal(f.store.db.prepare('SELECT count(*) n FROM native_chat_turns').get()!.n,0);
  }finally{release.resolve();await f.close();}
});

test('combined admission: another server connection preserves a live chat claim and refuses takeover',async()=>{
  const entered=deferred(),release=deferred();let calls=0;
  const f=fixture(async()=>{calls++;entered.resolve();await release.promise;return {status:'completed'};});
  try{
    await f.personal.setMode('coach',mode('manual'));await f.chat.activate(f.id,randomUUID());
    const message=await f.message(),turn=await f.chat.send(f.id,message);await entered.promise;
    const second=f.connection();assert.equal((await second.chat.snapshot(f.id)).turn?.id,turn.id);
    assert.equal((await second.chat.snapshot(f.id)).turn?.status,'running');
    assert.equal((await second.chat.send(f.id,message)).id,turn.id);
    await assert.rejects(second.chat.send(f.id,await f.message()),/NATIVE_BUSY/);
    await assert.rejects(second.personal.setMode('coach',mode('managed')),/NATIVE_BUSY/);assert.equal(calls,1);
    release.resolve();await until(async()=>(await second.chat.snapshot(f.id)).turn?.status==='completed');
    await second.personal.setMode('coach',mode('managed'));
  }finally{release.resolve();await f.close();}
});

test('combined restart: an orphan child and an unconfirmed turn block automatic ownership; only a fresh human continuation proceeds',async()=>{
  let calls=0;const f=fixture(async()=>{calls++;return {status:'completed'};});
  try{
    await f.personal.setMode('coach',mode('manual'));await f.chat.activate(f.id,randomUUID());
    const turn={id:randomUUID(),requestId:randomUUID(),sessionId:f.id,nativeId:f.nativeId,provider:'claude',status:'running',text:'Unconfirmed synthetic work',reply:'',activity:[],startedAt:new Date().toISOString(),finishedAt:null,error:null};
    f.store.db.prepare('INSERT INTO native_chat_turns(id,request_id,session_id,input_hash,payload,owner_pid,child_pids) VALUES(?,?,?,?,?,?,?)').run(turn.id,turn.requestId,f.id,'synthetic',JSON.stringify(turn),2147483647,JSON.stringify([process.pid]));
    const second=f.connection();assert.equal((await second.chat.snapshot(f.id)).turn?.status,'uncertain');
    await assert.rejects(second.chat.send(f.id,await f.message()),/NATIVE_OWNER_UNCERTAIN/);
    await assert.rejects(second.personal.setMode('coach',mode('managed')),/NATIVE_OWNER_UNCERTAIN/);assert.equal(calls,0);
    second.store.db.prepare("UPDATE native_chat_turns SET child_pids='[]' WHERE id=?").run(turn.id);
    await assert.rejects(second.personal.setMode('coach',mode('managed')),/NATIVE_OWNER_UNCERTAIN/);
    await second.chat.send(f.id,await f.message());await until(async()=>(await second.chat.snapshot(f.id)).turn?.status==='completed');
    await second.personal.setMode('coach',mode('managed'));assert.equal(calls,1);
  }finally{await f.close();}
});

test('combined handoff: pending terminal open survives a second connection and blocks managed mode',async()=>{
  const entered=deferred(),release=deferred();const f=fixture();
  try{
    await f.personal.setMode('coach',mode('manual'));f.setOpen(async()=>{entered.resolve();await release.promise;return {outcome:'opened',code:'NATIVE_OPENED'};});
    const opening=f.chat.open(f.id,{requestId:randomUUID(),target:'iterm',when:'now'});await entered.promise;
    const second=f.connection();await assert.rejects(second.personal.setMode('coach',mode('managed')),/NATIVE_HANDOFF_PENDING/);
    release.resolve();assert.equal((await opening).outcome,'opened');await second.personal.setMode('coach',mode('managed'));
  }finally{release.resolve();await f.close();}
});

test('combined handoff: legacy terminal preparation also reserves admission',async()=>{
  const entered=deferred(),release=deferred();const f=fixture();
  try{
    await f.personal.setMode('coach',mode('manual'));
    const opening=f.personal.execution.handoff('claude',f.nativeId,randomUUID(),async()=>{entered.resolve();await release.promise;return 'opened';});await entered.promise;
    await assert.rejects(f.personal.setMode('coach',mode('managed')),/NATIVE_HANDOFF_PENDING/);
    assert.equal((await f.chat.snapshot(f.id)).canActivate,false);
    release.resolve();assert.equal(await opening,'opened');await f.personal.setMode('coach',mode('managed'));
  }finally{release.resolve();await f.close();}
});

test('combined recovery: manual handoff cannot bypass an uncertain personal turn',async()=>{
  const f=fixture(undefined,async()=>{throw new PersonalAgentError('PERSONAL_RUN_INTERRUPTED');});
  try{
    f.personal.humanMessage('coach',{requestId:randomUUID(),text:'Synthetic request'});await f.personal.pump('coach');
    assert.equal(f.personal.snapshot('coach').status,'uncertain');
    await assert.rejects(f.personal.setMode('coach',mode('manual')),/PERSONAL_RUN_UNCERTAIN/);
    await assert.rejects(f.chat.activate(f.id,randomUUID()),/PERSONAL_RUN_UNCERTAIN/);
    await f.personal.resolve('coach',{runId:f.personal.snapshot('coach').lastRun!.id,requestId:randomUUID(),action:'confirm',note:'Synthetic inspection confirms completion'});
    await f.personal.setMode('coach',mode('manual'));assert.equal((await f.chat.activate(f.id,randomUUID())).canSend,true);
  }finally{await f.close();}
});

test('explicit external opening preserves uncertain work and the pending queue instead of confirming or retrying it',async()=>{
 let opens=0,calls=0;const f=fixture(undefined,async()=>{calls++;throw new PersonalAgentError('PERSONAL_RUN_INTERRUPTED');},true);
 try{
  f.personal.humanMessage('coach',{requestId:randomUUID(),text:'Unfinished request'});await f.personal.pump('coach');
  const before=f.personal.snapshot('coach');assert.equal(before.status,'uncertain');
  f.personal.enqueue('coach',{type:'evidence',source:'fixture',key:'pending',payload:{}});
  const events=f.personal.snapshot('coach').events;
  f.setOpen(async()=>{opens++;return {outcome:'opened',code:'NATIVE_OPENED'};});
  assert.equal((await f.chat.snapshot(f.id)).destinations.iterm.enabled,true);
  const request={requestId:randomUUID(),target:'iterm',when:'now'};
  assert.equal((await f.chat.open(f.id,request)).outcome,'opened');
  assert.equal(f.personal.snapshot('coach').mode,'manual');
  assert.equal(f.personal.snapshot('coach').lastRun?.status,'uncertain');
  assert.equal(f.personal.snapshot('coach').lastRun?.reply,before.lastRun?.reply);
  assert.deepEqual(f.personal.snapshot('coach').events,events);
  await f.chat.open(f.id,request);assert.equal(opens,1);assert.equal(calls,1);
  await assert.rejects(f.chat.activate(f.id,randomUUID()),/PERSONAL_RUN_UNCERTAIN/);
  await assert.rejects(f.personal.setMode('coach',mode('managed')),/PERSONAL_RUN_UNCERTAIN/);
  await f.personal.pump('coach');assert.equal(calls,1);
 }finally{await f.close();}
});

test('manual opening refuses a live orphan and a race where another owner appears during preparation',async()=>{
 const f=fixture(undefined,async()=>{throw new PersonalAgentError('PERSONAL_RUN_INTERRUPTED');},true);
 try{
  f.personal.humanMessage('coach',{requestId:randomUUID(),text:'Interrupted request'});await f.personal.pump('coach');
  const run=f.personal.snapshot('coach').lastRun!;run.childPid=process.pid;
  f.store.db.prepare('UPDATE personal_agent_runs SET payload=? WHERE id=?').run(JSON.stringify(run),run.id);
  await assert.rejects(f.chat.open(f.id,{requestId:randomUUID(),target:'iterm',when:'now'}),/PERSONAL_NATIVE_STILL_RUNNING/);
  assert.equal(f.personal.snapshot('coach').mode,'managed');
  run.childPid=null;f.store.db.prepare('UPDATE personal_agent_runs SET payload=? WHERE id=?').run(JSON.stringify(run),run.id);
  f.setInspect(async()=>{throw new PersonalAgentError('NATIVE_OWNED_ELSEWHERE');});
  await assert.rejects(f.chat.open(f.id,{requestId:randomUUID(),target:'iterm',when:'now'}),/NATIVE_OWNED_ELSEWHERE/);
  assert.equal(f.personal.snapshot('coach').mode,'managed');
 }finally{await f.close();}
});

test('concurrent retries of one role opening do not duplicate the handoff or native launch',async()=>{
 const f=fixture(undefined,undefined,true),entered=deferred(),release=deferred();let inspections=0,opens=0;
 try{
  f.setInspect(async()=>{if(++inspections===2)entered.resolve();await release.promise;});
  f.setOpen(async()=>{opens++;return {outcome:'opened',code:'NATIVE_OPENED'};});
  const request={requestId:randomUUID(),target:'iterm',when:'now'};
  const a=f.chat.open(f.id,request),b=f.chat.open(f.id,request);await entered.promise;release.resolve();
  await Promise.all([a,b]);assert.equal(opens,1);assert.equal(f.personal.snapshot('coach').mode,'manual');
  assert.equal((await f.chat.open(f.id,request)).outcome,'opened');assert.equal(opens,1);
 }finally{release.resolve();await f.close();}
});

test('one thread: you write to Coach from its chat; your message stops an automatic turn, whose events run again after it',async()=>{
  const entered=deferred(),ended=deferred();let chatRuns=0;const roleRuns:string[][]=[];
  const f=fixture(async()=>{chatRuns++;await ended.promise;return {status:'completed'};},async input=>{
    roleRuns.push(input.events.map(e=>e.type));
    if(roleRuns.length===1){entered.resolve();await new Promise((_resolve,reject)=>input.signal.addEventListener('abort',()=>reject(input.signal.reason)));}
    return {nativeId:input.nativeId,text:'Done'};
  },false,true);
  try{
    assert.equal((await f.chat.snapshot(f.id)).reason,null,'a role is a conversation like any other');
    f.personal.enqueue('coach',{type:'evidence',source:'fixture',key:'one',payload:{id:'proof'}});
    const automatic=f.personal.pump('coach');await entered.promise;
    assert.equal((await f.chat.snapshot(f.id)).reason,null,'an automatic turn does not hold your message back');
    await f.chat.activate(f.id,randomUUID());
    const sent=await f.chat.send(f.id,await f.message());
    assert.ok(sent);await automatic;
    assert.equal(f.personal.snapshot('coach').lastRun?.status,'resolved');
    assert.equal(f.personal.snapshot('coach').pendingCount,1,'its event waits');
    await assert.rejects(f.personal.pump('coach'),/NATIVE_BUSY/,'nothing runs beside your turn; the next tick tries again');
    assert.equal(roleRuns.length,1);
    ended.resolve();
  }finally{ended.resolve();await f.close();}
});

test('one thread: a stopped turn does not block the chat, and your message settles it',async()=>{
  const entered=deferred();
  const f=fixture(async()=>({status:'completed'}),async input=>{entered.resolve();await new Promise((_resolve,reject)=>input.signal.addEventListener('abort',()=>reject(input.signal.reason)));return {nativeId:input.nativeId,text:'x'};},false,true);
  try{
    f.personal.humanMessage('coach',{requestId:randomUUID(),text:'From the old path'});
    const running=f.personal.pump('coach');await entered.promise;
    assert.equal((await f.chat.snapshot(f.id)).reason,'PERSONAL_RUN_BUSY','a human turn that runs holds it');
    f.personal.stop('coach');await running;
    assert.equal(f.personal.snapshot('coach').status,'uncertain');
    assert.equal((await f.chat.snapshot(f.id)).reason,null);
    await f.chat.activate(f.id,randomUUID());
    await f.chat.send(f.id,await f.message());
    assert.notEqual(f.personal.snapshot('coach').status,'uncertain');
  }finally{await f.close();}
});

test('one thread: a Stop or a spent budget is no incident; a restart settles an old one, and a signal its policy refuses stops waiting',async()=>{
  const entered=deferred();let held=true;
  const driver:PersonalAgentDriver=async input=>{entered.resolve();if(held)await new Promise((_resolve,reject)=>input.signal.addEventListener('abort',()=>reject(input.signal.reason)));return {nativeId:input.nativeId,text:'x'};};
  const root=mkdtempSync(join(tmpdir(),'one-thread-settle-')),store=new BoardStore(join(root,'b.sqlite'));
  const config=[{role:'coach' as const,directory:root,nativeId:randomUUID(),resume:false}];
  const blocked=(event:{type:string})=>event.type==='reader-observations'?'BLOCKED':null;
  const personal=new PersonalAgentRuntime(store.db,config,driver,{enabled:true,autoPump:false,oneThread:true,eventPolicy:blocked as never,settings:undefined as never});
  try{
    personal.humanMessage('coach',{requestId:randomUUID(),text:'Stop me'});
    const running=personal.pump('coach');await entered.promise;personal.stop('coach');await running;
    assert.notEqual(personal.snapshot('coach').status,'uncertain');
    assert.equal(personal.snapshot('coach').lastRun?.resolution,'interrupted');
    assert.equal(personal.snapshot('coach').pendingCount,0,'your Stop leaves nothing waiting');
    held=false;
  }finally{await personal.shutdown();store.close();rmSync(root,{recursive:true,force:true});}
});

// Found by Sol's review on 1/11: the stopped turn started again at once, before the message was reserved, so two processes ran on one thread.
test('one thread: your message stops an automatic turn, and that turn starts again only after your reply ended',async()=>{
 let active=0,peak=0,automatic=0;const reply=deferred(),inChat=deferred();
 const enter=()=>{active++;peak=Math.max(peak,active);};
 const f=fixture(async()=>{enter();inChat.resolve();try{await reply.promise;}finally{active--;}return {status:'completed'};},async input=>{
  automatic++;enter();
  try{if(automatic===1)await new Promise((_,reject)=>{input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true});});}finally{active--;}
  return {nativeId:input.nativeId,text:'Confirmed'};
 },false,true,{});
 try{
  f.personal.enqueue('coach',{type:'plan-overdue',source:'test',key:'late-1',payload:{title:'Late'}});
  await until(()=>automatic===1);
  await f.chat.activate(f.id,randomUUID());
  await f.chat.send(f.id,await f.message());await inChat.promise;
  await new Promise(r=>setTimeout(r,60));
  assert.equal(automatic,1,'it waits for your reply');assert.equal(peak,1,'one process on the thread');
  reply.resolve();
  await until(()=>automatic===2);await until(()=>f.personal.snapshot('coach').runs?.[0]?.status==='completed'||active===0);
  assert.equal(peak,1,'still one process after your reply');
 }finally{reply.resolve();await f.close();}
});
test('one thread: a turn that does not stop refuses your message, and no second process starts',async()=>{
 const release=deferred(),entered=deferred();let chats=0;
 const f=fixture(async()=>{chats++;return {status:'completed'};},async input=>{entered.resolve();await release.promise;return {nativeId:input.nativeId,text:'Confirmed'};},false,true,{yieldWaitMs:10});
 try{
  f.personal.enqueue('coach',{type:'plan-overdue',source:'test',key:'late-2',payload:{title:'Late'}});
  await entered.promise;await f.chat.activate(f.id,randomUUID());
  await assert.rejects(f.chat.send(f.id,await f.message()),/PERSONAL_RUN_BUSY/);
  assert.equal(chats,0);
 }finally{release.resolve();await f.close();}
});
// Found by Sol's review on 1/11: three signals were marked done though the turn had processed none.
test('one thread: a turn at its limit or stopped leaves its signals unprocessed, and they run an hour later; your message does not wait',async()=>{
 for(const code of ['PERSONAL_TURN_BUDGET','PERSONAL_RUN_STOPPED']){
  let at=Date.parse('2026-11-01T20:00:00Z');const types:string[][]=[],root=mkdtempSync(join(tmpdir(),'one-thread-limit-')),store=new BoardStore(join(root,'b.sqlite'));
  const personal=new PersonalAgentRuntime(store.db,[{role:'coach' as const,directory:root,nativeId:randomUUID(),resume:false}],async input=>{
   types.push(input.events.map(event=>event.type));
   if(types.length===1)throw new PersonalAgentError(code);
   return {nativeId:input.nativeId,text:'Done'};
  },{enabled:true,autoPump:false,oneThread:true,now:()=>at});
  try{
   for(const key of ['a','b','c'])personal.enqueue('coach',{type:'evidence',source:'t',key,payload:{}});
   await personal.pump('coach');
   assert.deepEqual(types,[['evidence','evidence','evidence']]);
   const states=()=>(store.db.prepare("SELECT state FROM personal_agent_events WHERE type='evidence'").all() as {state:string}[]).map(row=>row.state);
   assert.deepEqual(states(),['queued','queued','queued'],'nothing is marked done');
   assert.equal(personal.snapshot('coach').status==='uncertain',false,'and no incident');
   await personal.pump('coach');assert.equal(types.length,1,'it does not repeat at once');
   personal.humanMessage('coach',{requestId:randomUUID(),text:'You first'});await personal.pump('coach');
   assert.deepEqual(types[1],['human-message'],'your message does not wait');
   await personal.pump('coach');assert.equal(types.length,2);
   at+=60*60_000+1;await personal.pump('coach');
   assert.deepEqual(types[2],['evidence','evidence','evidence']);assert.deepEqual(states(),['completed','completed','completed']);
  }finally{await personal.shutdown();store.close();rmSync(root,{recursive:true,force:true});}
 }
});
// Found by Sol's review on 1/11: the wait lived in memory, so a restart ran the signals at once.
test('one thread: the hour that signals wait survives a restart',async()=>{
 let at=Date.parse('2026-11-01T20:00:00Z'),calls=0;const root=mkdtempSync(join(tmpdir(),'one-thread-wait-')),path=join(root,'b.sqlite'),config=[{role:'coach' as const,directory:root,nativeId:randomUUID(),resume:false}];
 const driver:PersonalAgentDriver=async input=>{calls++;if(calls===1)throw new PersonalAgentError('PERSONAL_TURN_BUDGET');return {nativeId:input.nativeId,text:'Done'};};
 const open=()=>{const store=new BoardStore(path);return {store,personal:new PersonalAgentRuntime(store.db,config,driver,{enabled:true,autoPump:false,oneThread:true,now:()=>at})};};
 let f=open();
 try{
  f.personal.enqueue('coach',{type:'evidence',source:'t',key:'a',payload:{}});await f.personal.pump('coach');assert.equal(calls,1);
  await f.personal.shutdown();f.store.close();f=open();
  at+=60_000;await f.personal.pump('coach');assert.equal(calls,1,'it still waits after a restart');
  at+=60*60_000;await f.personal.pump('coach');assert.equal(calls,2);
 }finally{await f.personal.shutdown();f.store.close();rmSync(root,{recursive:true,force:true});}
});

