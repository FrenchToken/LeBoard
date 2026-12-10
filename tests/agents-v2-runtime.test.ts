import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { PersonalAgentError, PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { RoleInbox } from '../server/role-inbox';
import type { PersonalAgentDriver, PersonalTurnInput } from '../server/personal-agent-runtime';

const event={type:'evidence' as const,source:'learning',key:'proof-one',payload:{evidenceId:'synthetic-proof'}};
const config=[{role:'coach' as const,directory:'/synthetic/coach'}];
const options={enabled:true,autoPump:false,assertUnowned:async()=>{}};
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}

test('LOT 1: one native owner, human priority, duplicate events and durable restart',async()=>{
  const root=mkdtempSync(join(tmpdir(),'agents-v2-runtime-')),path=join(root,'board.sqlite');let db=new BoardStore(path);
  const entered=deferred(),release=deferred(),calls:PersonalTurnInput[]=[];let concurrent=0,peak=0;
  const driver:PersonalAgentDriver=async input=>{calls.push(input);concurrent++;peak=Math.max(peak,concurrent);input.onSession(input.nativeId);
    if(calls.length===1){entered.resolve();await release.promise;}concurrent--;return {nativeId:input.nativeId,text:'Synthetic confirmed reply'};};
  let runtime=new PersonalAgentRuntime(db.db,config,driver,options);
  try{
    runtime.humanMessage('coach',{requestId:randomUUID(),text:'First human message'});const first=runtime.pump('coach');await entered.promise;
    const original=runtime.enqueue('coach',event);assert.equal(runtime.enqueue('coach',event).id,original.id);
    runtime.enqueue('coach',{type:'important-news',source:'brief',key:'news-1',payload:{itemId:'synthetic-news'}});
    runtime.humanMessage('coach',{requestId:randomUUID(),text:'Next human message'});
    const otherDb=new BoardStore(path),other=new PersonalAgentRuntime(otherDb.db,config,driver,options);
    await other.pump('coach');assert.equal(calls.length,1);await other.shutdown();otherDb.close();
    release.resolve();await first;await runtime.pump('coach');
    assert.deepEqual(calls[1].events.map(e=>e.type),['human-message']);assert.equal(calls[1].resume,true);
    assert.equal(runtime.snapshot('coach').pendingCount,2);
    const nativeId=runtime.snapshot('coach').nativeId;await runtime.shutdown();db.close();
    db=new BoardStore(path);runtime=new PersonalAgentRuntime(db.db,config,driver,options);await runtime.pump('coach');
    assert.deepEqual(calls[2].events.map(e=>e.type),['evidence','important-news']);
    assert.equal(runtime.snapshot('coach').nativeId,nativeId);assert.equal(peak,1);
    assert.equal(runtime.snapshot('coach').events.length,4);assert.ok(runtime.snapshot('coach').events.every(e=>e.state==='completed'));
    await runtime.pump('coach');assert.equal(calls.length,3);
  }finally{release.resolve();await runtime.shutdown();db.close();rmSync(root,{recursive:true,force:true});}
});

test('event content conflicts, manual ownership and heartbeat catch-up are explicit',async()=>{
  const db=new BoardStore(':memory:');let at=Date.parse('2026-10-25T08:00:00Z'),calls=0;
  const runtime=new PersonalAgentRuntime(db.db,config,async input=>{calls++;return {nativeId:input.nativeId,text:'Done'};},{...options,now:()=>at});
  try{
    runtime.enqueue('coach',event);assert.throws(()=>runtime.enqueue('coach',{...event,payload:{different:true}}),/EVENT_CONFLICT/);
    runtime.tick();runtime.tick();assert.equal(runtime.snapshot('coach').events.filter(e=>e.type==='heartbeat').length,1);
    at+=12*60*60*1000;runtime.tick();runtime.tick();assert.equal(runtime.snapshot('coach').events.filter(e=>e.type==='heartbeat').length,2);
    await runtime.setMode('coach',{mode:'manual',requestId:randomUUID()});
    assert.throws(()=>runtime.humanMessage('coach',{requestId:randomUUID(),text:'No second writer'}),/MANUAL_OWNER/);
  }finally{await runtime.shutdown();db.close();}
});

test('Desktop opening a role is no incident: nothing ran, the events wait, the role follows, and the lane carries on',async()=>{
  const db=new BoardStore(':memory:');const seen:{lane?:boolean}[]=[];let held=true;
  const runtime=new PersonalAgentRuntime(db.db,config,async input=>{seen.push({lane:input.lane});input.onSession(input.nativeId);return {nativeId:input.nativeId,text:'Done'};},
    {...options,assertUnowned:async id=>{if(held&&id===main){const e=new PersonalAgentError('NATIVE_OWNED_ELSEWHERE');e.owner='desktop';throw e;}}});
  const main=runtime.snapshot('coach').nativeId;
  try{
    runtime.enqueue('coach',event);await runtime.pump('coach');
    let now=runtime.snapshot('coach');
    assert.equal(now.mode,'manual','the role follows Desktop');assert.notEqual(now.status,'uncertain','no red incident');assert.equal(seen.length,0,'nothing ran');
    await runtime.pump('coach');
    assert.deepEqual(seen,[{lane:true}],'the waiting event runs in the lane');
    assert.equal(runtime.snapshot('coach').pendingCount,0);
    held=false;await runtime.setMode('coach',{mode:'managed',requestId:randomUUID()});
    assert.equal(runtime.snapshot('coach').mode,'managed','Bring here returns it');
  }finally{await runtime.shutdown();db.close();}
});

test('another holder is waited for, with no incident and no mode change',async()=>{
  const db=new BoardStore(':memory:');let calls=0,held=true,at=Date.parse('2026-11-01T12:00:00Z');
  const runtime=new PersonalAgentRuntime(db.db,config,async input=>{calls++;input.onSession(input.nativeId);return {nativeId:input.nativeId,text:'Done'};},
    {...options,now:()=>at,assertUnowned:async()=>{if(held){const e=new PersonalAgentError('NATIVE_OWNED_ELSEWHERE');e.owner='terminal';throw e;}}});
  try{
    runtime.enqueue('coach',event);await runtime.pump('coach');
    assert.equal(runtime.snapshot('coach').mode,'managed');assert.notEqual(runtime.snapshot('coach').status,'uncertain');assert.equal(calls,0);
    held=false;await runtime.pump('coach');assert.equal(calls,0,'it waits before the next try');
    at+=31_000;await runtime.pump('coach');assert.equal(calls,1,'then the same event runs');
  }finally{await runtime.shutdown();db.close();}
});

test('one thread: Desktop open or not, the turn goes to the same conversation; a running reply waits; his message answers a waiting question',async()=>{
  const db=new BoardStore(':memory:');const seen:{nativeId:string;lane?:boolean}[]=[];let held=true as boolean,freeWhen:(drop:boolean)=>boolean=()=>true;const asked:boolean[]=[];let at=Date.parse('2026-11-01T12:00:00Z');
  const runtime=new PersonalAgentRuntime(db.db,config,async input=>{seen.push({nativeId:input.nativeId,lane:input.lane});input.onSession(input.nativeId);return {nativeId:input.nativeId,text:'Done'};},
    {...options,oneThread:true,now:()=>at,assertUnowned:async()=>{if(held){const e=new PersonalAgentError('NATIVE_OWNED_ELSEWHERE');e.owner='desktop';throw e;}},
      releaseDesktop:async(_,drop)=>{asked.push(drop);if(freeWhen(drop)){held=false;return true;}return false;}});
  const main=runtime.snapshot('coach').nativeId;
  try{
    freeWhen=()=>false;runtime.enqueue('coach',event);await runtime.pump('coach');
    assert.deepEqual(seen,[],'a reply is running in Desktop: nothing runs');
    let now=runtime.snapshot('coach');assert.equal(now.mode,'managed','the place never changes the role');assert.notEqual(now.status,'uncertain');assert.equal(now.pendingCount,1,'the event waits');
    assert.equal(asked.length,0,'an automatic wake never closes a Desktop session');
    at+=31_000;freeWhen=drop=>drop;runtime.humanMessage('coach',{requestId:randomUUID(),text:'Hello'});held=true;await runtime.pump('coach');
    assert.equal(asked.includes(true),true,'his own message answers it');
    assert.equal(seen.length,1);const [turn]=seen as {nativeId:string;lane?:boolean}[];assert.equal(turn.nativeId,main,'the same conversation');assert.equal(turn.lane,undefined,'no lane');
    runtime.humanMessage('coach',{requestId:randomUUID(),text:'Works in any mode'});
  }finally{await runtime.shutdown();db.close();}
});

test('a late planned action and a scheduled slot skip the filter; a late action rings once',async()=>{
  const db=new BoardStore(':memory:');let calls=0;const read:string[]=[];
  const runtime=new PersonalAgentRuntime(db.db,config,async input=>{calls++;input.onSession(input.nativeId);return {nativeId:input.nativeId,text:'Done'};},
    {...options,wakeFilter:async(_,events)=>{read.push(...events.map(e=>e.type));return events.map(e=>({id:e.id,wake:false,reason:'test'}));}});
  try{
    const late={type:'plan-overdue' as const,source:'board-plan',key:'a:10:11',payload:{actionId:'a'}};
    runtime.enqueue('coach',late);await runtime.pump('coach');assert.equal(calls,1,'a late action wakes it');
    runtime.enqueue('coach',late);await runtime.pump('coach');assert.equal(calls,1,'the same lateness never wakes it twice');
    runtime.enqueue('coach',{type:'heartbeat',source:'heartbeat',key:'daily:2026-11-02:08:00',payload:{slot:'daily:2026-11-02:08:00'}});await runtime.pump('coach');assert.equal(calls,2,'a scheduled time wakes it');
    assert.deepEqual(read,[]);
    runtime.enqueue('coach',{type:'heartbeat',source:'heartbeat',key:'interval:360:9',payload:{slot:'interval:360:9'}});await runtime.pump('coach');assert.equal(calls,2,'an interval heartbeat still goes through the filter');assert.deepEqual(read,['heartbeat']);
  }finally{db.close?.();}
});

test('the wake filter: noise never wakes the role, his words always do, a failed filter loses nothing, and a long silence runs',async()=>{
  const db=new BoardStore(':memory:');let calls=0,at=Date.parse('2026-11-01T12:00:00Z'),broken=false;const read:string[]=[];
  const runtime=new PersonalAgentRuntime(db.db,config,async input=>{calls++;input.onSession(input.nativeId);return {nativeId:input.nativeId,text:'Done'};},
    {...options,now:()=>at,wakeFilter:async(_,events)=>{if(broken)throw Error('down');read.push(...events.map(e=>e.type));return events.map(e=>({id:e.id,wake:(e.payload as {keep?:boolean}).keep===true,reason:'test'}));}});
  try{
    runtime.humanMessage('coach',{requestId:randomUUID(),text:'Done first'});await runtime.pump('coach');assert.equal(calls,1);assert.deepEqual(read,[],'a human message skips the filter');
    const noise=runtime.enqueue('coach',{type:'work-signal',source:'t',key:'n1',payload:{keep:false}});await runtime.pump('coach');
    assert.equal(calls,1,'noise does not wake it');assert.equal(db.db.prepare('SELECT state FROM personal_agent_events WHERE id=?').get(noise.id)!.state,'filtered');
    assert.equal(runtime.snapshot('coach').pendingCount,0);assert.equal(runtime.filterStats('coach').skipped,1);
    runtime.enqueue('coach',{type:'work-signal',source:'t',key:'n2',payload:{keep:true}});await runtime.pump('coach');assert.equal(calls,2,'a relevant signal wakes it');
    broken=true;runtime.enqueue('coach',{type:'work-signal',source:'t',key:'n3',payload:{}});await runtime.pump('coach');assert.equal(calls,3,'a failed filter wakes it');
    broken=false;const before=read.length;at+=13*60*60*1000;runtime.enqueue('coach',{type:'heartbeat',source:'t',key:'h1',payload:{keep:false}});await runtime.pump('coach');
    assert.equal(calls,4,'after 12 quiet hours the check-in runs');assert.equal(read.length,before,'without asking the filter');
  }finally{await runtime.shutdown();db.close();}
});

test('one event, one consumer: the lane never runs what the Desktop conversation took, whichever comes first',async()=>{
  const db=new BoardStore(':memory:');const ran:string[]=[];
  const runtime=new PersonalAgentRuntime(db.db,config,async input=>{ran.push(...input.events.map(e=>e.id));input.onSession(input.nativeId);return {nativeId:input.nativeId,text:'Done'};},options);
  const inbox=new RoleInbox(db.db);
  try{
    await runtime.setMode('coach',{mode:'manual',requestId:randomUUID()});
    const first=runtime.enqueue('coach',event);
    const taken=inbox.handle('coach',{action:'waiting'}) as {events:{id:string}[]};
    assert.deepEqual(taken.events.map(e=>e.id),[first.id]);
    await runtime.pump('coach');
    assert.deepEqual(ran,[],'Desktop read it first: the lane is blocked before any work');
    assert.equal((inbox.handle('coach',{action:'done',ids:[first.id]}) as {done:number}).done,1);
    const second=runtime.enqueue('coach',{...event,key:'second'});
    await runtime.pump('coach');
    assert.deepEqual(ran,[second.id],'an event nobody took still runs in the lane');
    assert.deepEqual((inbox.handle('coach',{action:'waiting'}) as {events:unknown[]}).events,[],'the lane ran it first: Desktop is not offered it');
    assert.deepEqual((inbox.handle('coach',{action:'done',ids:[second.id]}) as {done:number;lost:string[]}).lost,[second.id]);
  }finally{await runtime.shutdown();db.close();}
});

test('a manual role keeps running its background events in a Board-owned lane, never in the Desktop conversation',async()=>{
  const db=new BoardStore(':memory:');const seen:{nativeId:string;resume:boolean;lane?:boolean}[]=[];
  const runtime=new PersonalAgentRuntime(db.db,config,async input=>{seen.push({nativeId:input.nativeId,resume:input.resume,lane:input.lane});input.onSession(input.nativeId);return {nativeId:input.nativeId,text:'Done'};},options);
  try{
    const main=runtime.snapshot('coach').nativeId;
    await runtime.setMode('coach',{mode:'manual',requestId:randomUUID()});
    runtime.enqueue('coach',event);await runtime.pump('coach');
    runtime.enqueue('coach',{...event,key:'second'});await runtime.pump('coach');
    assert.equal(seen.length,2);
    assert.ok(seen.every(call=>call.lane===true&&call.nativeId!==main));
    assert.equal(seen[0].nativeId,seen[1].nativeId,'one lane conversation per role');
    assert.deepEqual(seen.map(call=>call.resume),[false,true]);
    const after=runtime.snapshot('coach');
    assert.equal(after.nativeId,main,'the Desktop conversation stays the role identity');
    assert.equal(after.mode,'manual');
    assert.equal(after.lastRun?.lane,true);
    assert.equal(after.inbox?.latestReply?.runId,after.lastRun?.id,'the lane reply is the role\'s latest word on Today');
    assert.ok(after.events.every(e=>e.state==='completed'));
    // Back to managed: the role's own conversation runs again.
    await runtime.setMode('coach',{mode:'managed',requestId:randomUUID()});
    runtime.enqueue('coach',{...event,key:'third'});await runtime.pump('coach');
    assert.equal(seen.at(-1)?.nativeId,main);assert.equal(seen.at(-1)?.lane,undefined);
  }finally{await runtime.shutdown();db.close();}
});

test('interrupted native work is uncertain, never replayed automatically after restart',async()=>{
  const db=new BoardStore(':memory:');const entered=deferred();let calls=0;
  const runtime=new PersonalAgentRuntime(db.db,config,async input=>{
    calls++;input.onProcess(987654);input.onSession(input.nativeId);entered.resolve();
    await new Promise<void>((_,reject)=>input.signal.addEventListener('abort',()=>reject(new Error('interrupted')),{once:true}));
    return {nativeId:input.nativeId,text:'Unreachable'};
  },options);
  try{
    runtime.enqueue('coach',event);const running=runtime.pump('coach');await entered.promise;
    await assert.rejects(runtime.setMode('coach',{mode:'manual',requestId:randomUUID()}),/RUN_BUSY/);
    await runtime.shutdown();await running;
    const resumed=new PersonalAgentRuntime(db.db,config,async input=>{calls++;return {nativeId:input.nativeId,text:'Should not run'};},options);
    await resumed.pump('coach');assert.equal(calls,1);assert.equal(resumed.snapshot('coach').status,'uncertain');
    assert.equal(resumed.snapshot('coach').events[0].state,'uncertain');await resumed.shutdown();
  }finally{await runtime.shutdown();db.close();}
});

test('disabled runtime accepts durable events without starting a model',async()=>{
  const db=new BoardStore(':memory:');let calls=0;const runtime=new PersonalAgentRuntime(db.db,config,async input=>{calls++;return {nativeId:input.nativeId,text:'No'};});
  try{runtime.enqueue('coach',event);runtime.start();await runtime.pump('coach');assert.equal(calls,0);assert.equal(runtime.snapshot('coach').status,'disabled');}
  finally{await runtime.shutdown();db.close();}
});
