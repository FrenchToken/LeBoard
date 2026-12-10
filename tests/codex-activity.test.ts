import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,rm,utimes} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CodexActivity,reduceCodexTurn,type CodexTurnState,type CodexPresenceSample} from '../server/codex-activity';
import {codexProcessIdentities,codexDescriptors,type PresenceRecord} from '../server/presence';
import {demoSnapshot} from '../server/demo';
import {projectWork} from '../server/work-projection';
import type {AgentSession} from '../shared/contracts';
const nativeId='11111111-1111-4111-8111-111111111111',id='codex:'+nativeId;
const gen='2026-10-27T08:00:00Z',at='2026-10-27T10:00:00Z';
const event=(type:string,turn:string,timestamp:string)=>({type:'event_msg',timestamp,payload:{type,turn_id:turn}});
const meta={type:'session_meta',timestamp:gen,payload:{id:nativeId,timestamp:gen}};
const lines=(...rows:unknown[])=>rows.map(r=>JSON.stringify(r)+'\n').join('');
const blank=():CodexTurnState=>({turnId:null,startedAt:null,since:null,state:'unknown',reason:null});
async function fixture(byteBudget?:number){
 const home=await mkdtemp(join(tmpdir(),'codex-activity-'));await mkdir(join(home,'.codex/sessions'),{recursive:true});
 const path=join(home,'.codex/sessions/rollout.jsonl'),session={...demoSnapshot().sessions[0],id,nativeId,provider:'codex'} as AgentSession;
 let available=true,startedAt=gen,calls=0,disconnectAfterRead=false;
 const sample=async():Promise<CodexPresenceSample>=>{
  calls++;const record:PresenceRecord={id:nativeId,provider:'codex',cwd:home,title:'Synthetic',path,branch:null,kind:'interactive',signal:null,presence:{status:'open',source:'native lock',observedAt:at,pid:42,startedAt,surface:'desktop'}};
  return {available:available&&!(disconnectAfterRead&&calls%2===0),observedAt:at,records:[record]};
 };
 const create=()=>new CodexActivity(home,sample,async()=>({path}),byteBudget,()=>at);
 return {home,path,session,tracker:create(),create,sample,setAvailable:(v:boolean)=>{available=v;},setGeneration:(v:string)=>{startedAt=v;},race:()=>{calls=0;disconnectAfterRead=true;},close:()=>rm(home,{recursive:true,force:true})};
}
test('late completion and duplicate starts cannot change another turn; text is not lifecycle evidence',()=>{
 let state=reduceCodexTurn(blank(),event('task_started','A','2026-10-27T08:01:00Z'),gen,at);
 state=reduceCodexTurn(state,event('task_started','B','2026-10-27T08:02:00Z'),gen,at);
 state=reduceCodexTurn(state,event('task_complete','A','2026-10-27T08:03:00Z'),gen,at);assert.equal(state.state,'working');assert.equal(state.turnId,'B');
 state=reduceCodexTurn(state,{type:'response_item',payload:{type:'task_complete',turn_id:'B'},timestamp:at},gen,at);assert.equal(state.state,'working');
 state=reduceCodexTurn(state,event('task_complete','B','2026-10-27T08:04:00Z'),gen,at);assert.equal(state.state,'idle');
 state=reduceCodexTurn(state,event('task_started','B','2026-10-27T08:02:00Z'),gen,at);assert.equal(state.state,'idle');
 assert.equal(reduceCodexTurn(state,event('task_started','future','2026-10-28T08:02:00Z'),gen,at).state,'unknown');
});
test('a live writer and reconciled start/end events expose working/idle, without expiring a long active turn',async()=>{
 const f=await fixture();try{
  await writeFile(f.path,lines(meta,event('task_started','A','2026-10-27T08:01:00Z')));
  let observation=(await f.tracker.read([f.session]))[0];assert.equal(observation.state,'working');assert.equal(observation.since,'2026-10-27T08:01:00.000Z');assert.equal(observation.native?.writerPid,42);
  assert.equal((await f.tracker.read([f.session]))[0].state,'working','A quiet two-hour tool call is still an active turn');
  await appendFile(f.path,lines(event('task_complete','A','2026-10-27T09:59:00Z')));observation=(await f.tracker.read([f.session]))[0];assert.equal(observation.state,'idle');assert.equal(observation.native?.reconciled,true);
  const w=demoSnapshot();w.sessions=[f.session];const assignment={id:'assignment',ticketId:w.tickets[0].id,sessionId:id,role:'implementer',lifecycle:'active',ticket:w.tickets[0],source:{kind:'native-tool'},declaration:null} as any;
  assert.equal(projectWork(w,[assignment],[observation],at).tickets[0].agents[0].status,'idle');
  assert.equal(projectWork(w,[],[observation],at).sessions[0].runtimeObservation?.state,'idle');
 }finally{await f.close();}
});
test('disconnect, restart, PID reuse and a writer change during read require reconciliation',async()=>{
 const f=await fixture();try{
  await writeFile(f.path,lines(meta,event('task_started','A','2026-10-27T08:01:00Z')));assert.equal((await f.tracker.read([f.session]))[0].state,'working');
  f.setAvailable(false);assert.equal((await f.tracker.read([f.session]))[0].state,'unknown');
  f.setAvailable(true);assert.equal((await f.tracker.read([f.session]))[0].state,'working');assert.equal((await f.create().read([f.session]))[0].state,'working');
  f.setGeneration('2026-10-27T09:00:00Z');assert.equal((await f.tracker.read([f.session]))[0].state,'unknown','A replacement writer cannot inherit an old active turn');
  await appendFile(f.path,lines(event('task_started','B','2026-10-27T09:01:00Z')));assert.equal((await f.tracker.read([f.session]))[0].state,'working');
  f.race();assert.equal((await f.tracker.read([f.session]))[0].state,'unknown');
 }finally{await f.close();}
});
test('bounded reads, partial records, truncation and incorrect session headers cannot fabricate activity',async()=>{
 const f=await fixture(120);try{
  await writeFile(f.path,lines(meta,event('task_started','A','2026-10-27T08:01:00Z')));
  assert.equal((await f.tracker.read([f.session]))[0].state,'unknown');
  let state='unknown';for(let i=0;i<10&&state==='unknown';i++)state=(await f.tracker.read([f.session]))[0].state;assert.equal(state,'working');
  const complete=JSON.stringify(event('task_complete','A','2026-10-27T09:00:00Z'));await appendFile(f.path,complete);
  for(let i=0;i<4;i++)assert.equal((await f.tracker.read([f.session]))[0].state,'unknown');
  await appendFile(f.path,'\n');assert.equal((await f.tracker.read([f.session]))[0].state,'idle');
  await writeFile(f.path,lines(meta));assert.equal((await f.tracker.read([f.session]))[0].state,'unknown');
  await writeFile(f.path,lines({...meta,payload:{id:'wrong'}},event('task_started','B','2026-10-27T09:01:00Z')));
  for(let i=0;i<5;i++)assert.equal((await f.tracker.read([f.session]))[0].state,'unknown');
 }finally{await f.close();}
});
test('rendering uses only completed Codex observations with original evidence times while reconciliation is pending',async()=>{
 const f=await fixture();let release=()=>{};const gate=new Promise<void>(r=>release=r);
 try{
  await writeFile(f.path,lines(meta,event('task_started','A','2026-10-27T08:01:00Z')));
  const tracker=new CodexActivity(f.home,async()=>{await gate;return f.sample();},async()=>({path:f.path}),undefined,()=>at);
  const before=tracker.forView([f.session]);assert.deepEqual(before.observations,[]);assert.equal(before.pending,true);
  release();const observations=await tracker.read([f.session]);assert.equal(observations[0].state,'working');
  const cached=tracker.forView([f.session]);assert.equal(cached.pending,false);assert.equal(cached.observations[0].evidence.observedAt,observations[0].evidence.observedAt);assert.equal(cached.observations[0].expiresAt,observations[0].expiresAt);
  assert.deepEqual(tracker.forView([]).observations,[],'A changed view must not include an unrelated cached identity');await tracker.read([]);
 }finally{release();await f.close();}
});

test('a failed native writer observation degrades to unknown rather than failing the entire work feed, and recovers',async()=>{
 const f=await fixture();let fail=true;
 try{
  await writeFile(f.path,lines(meta,event('task_started','A','2026-10-27T08:01:00Z')));
  const tracker=new CodexActivity(f.home,async()=>{if(fail)throw Error('Synthetic source failure');return f.sample();},async()=>({path:f.path}),undefined,()=>at);
  const unavailable=await tracker.read([f.session]);assert.equal(unavailable[0].state,'unknown');assert.match(unavailable[0].reason??'',/unavailable/);
  fail=false;assert.equal((await tracker.read([f.session]))[0].state,'working');
 }finally{await f.close();}
});

test('process start is UTC and two native writers retain separate lock evidence',()=>{
 const processes=codexProcessIdentities('42 Tue Oct 27 08:00:00 2026 /Applications/ChatGPT.app/codex\n43 Tue Oct 27 09:00:00 2026 /bin/zsh');
 assert.equal(processes.get(42)?.startedAt,'2026-10-27T08:00:00.000Z');assert.equal(processes.has(43),false);
 const fd=`p42\nf12\nn/tmp/regie-home/u/.codex/thread-writer-locks/${nativeId}.lock\np43\nf15\nn/tmp/regie-home/u/.codex/thread-writer-locks/${nativeId}.lock\n`;
 assert.equal(codexDescriptors(fd,'/tmp/regie-home/u',new Set([42,43])).length,2);
});
test('a large parent rollout cannot consume the reconciliation budget of a small live child',async()=>{
 const f=await fixture();try{
  const childId='22222222-2222-4222-8222-222222222222',childPath=join(f.home,'.codex/sessions/child.jsonl');
  await writeFile(f.path,lines(meta,{type:'response_item',payload:{text:'x'.repeat(3000)}},event('task_started','parent',at)));
  await writeFile(childPath,lines({...meta,payload:{id:childId}},event('task_started','child',at)));
  const sample=async():Promise<CodexPresenceSample>=>({available:true,observedAt:at,records:[nativeId,childId].map(id=>({id,provider:'codex',cwd:f.home,title:'Synthetic',path:null,branch:null,kind:'interactive',signal:null,presence:{status:'open',source:'native lock',observedAt:at,pid:42,startedAt:gen,surface:'desktop'}}))});
  const tracker=new CodexActivity(f.home,sample,async id=>({path:id===f.session.id?f.path:childPath}),1200,()=>at);
  const result=await tracker.read([f.session,{...f.session,id:'codex:'+childId,nativeId:childId}]);
  assert.equal(result[0].state,'unknown');assert.equal(result[1].state,'working');
  assert.ok(result.reduce((n,r)=>n+(r.native?.readBytes??0),0)<=1200);
 }finally{await f.close();}
});

test('a turn with no write for half a day is no longer called working, and a quiet two-hour call still is',async()=>{
 const f=await fixture();try{
  await writeFile(f.path,lines(meta,event('task_started','A','2026-10-27T08:01:00Z')));
  const sinceNow=(hours:number)=>new Date(Date.parse(at)-hours*60*60*1000);
  await utimes(f.path,sinceNow(2),sinceNow(2));assert.equal((await f.tracker.read([f.session]))[0].state,'working');
  await utimes(f.path,sinceNow(13),sinceNow(13));const late=(await f.tracker.read([f.session]))[0];
  assert.equal(late.state,'unknown');assert.match(late.reason??'',/12 hours/);
 }finally{await f.close();}
});
