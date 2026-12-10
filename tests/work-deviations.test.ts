import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkStore,WorkMutationSchema} from '../server/work-store';
import {appendDeviationBody} from '../server/work-deviations';
import {workUnknowns} from '../shared/work-unknowns';
import {demoSnapshot} from '../server/demo';
import {BoardStore} from '../server/store';
import {BoardService} from '../server/service';
const actor={kind:'agent' as const,sessionId:'claude:'+randomUUID(),ref:'synthetic-call'};
function fixture(){
 const db=new DatabaseSync(':memory:'),work=new WorkStore(db),ticket=demoSnapshot().tickets[0];
 const a=work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:ticket.id},actor,ticket).assignment;
 const input={action:'deviate',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,fact:'The provider rejects a field.',choice:'Omit the field.',undo:'Restore it after the fix.'};
 return {db,work,a,input};
}
test('a deviation is durable, owned, revision checked and idempotent, without changing the assignment state',()=>{
 const f=fixture();try{
  assert.throws(()=>f.work.mutate(f.input,{...actor,sessionId:'claude:'+randomUUID()}),/WORK_OWNER/);
  assert.throws(()=>f.work.mutate(f.input,{kind:'human',sessionId:null,ref:'human'}),/WORK_OWNER/);
  const first=f.work.mutate(f.input,actor),again=f.work.mutate(f.input,actor);
  assert.deepEqual(again,first);assert.equal(first.assignment.declaration,null);assert.equal(first.assignment.lifecycle,'active');
  assert.deepEqual(new WorkStore(f.db).deviations(),[first.deviation]);
  assert.throws(()=>f.work.mutate({...f.input,fact:'Different'},actor),/WORK_REQUEST_CONFLICT/);
  assert.throws(()=>f.work.mutate({...f.input,requestId:randomUUID()},actor),/WORK_STALE_REVISION/);
  for(const field of ['fact','choice','undo'])assert.equal(WorkMutationSchema.safeParse({...f.input,[field]:'x'.repeat(301)}).success,false);
 }finally{f.db.close();}
});
test('an important deviation and its Blocker card commit together, and duplicate calls do not post again',async()=>{
 const home=await mkdtemp(join(tmpdir(),'work-deviation-')),store=new BoardStore(':memory:'),service=new BoardService({home,dataDir:home,port:0,demo:true,config:{sessionRoots:[]}},store),snapshot=demoSnapshot();
 snapshot.sessions=[{...snapshot.sessions[0],id:actor.sessionId,nativeId:actor.sessionId.slice(7),provider:'claude'}];snapshot.inputRequests=[];snapshot.threads=[];
 service.snapshot=async()=>({...snapshot,inputRequests:service.attention.list()});
 try{
  const caller={sessionId:actor.sessionId,parent:actor.sessionId.slice(7),toolUseId:actor.ref,attribution:'confirmed-transcript' as const};
  const a=(await service.mutateNativeWork(caller,{action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:snapshot.tickets[0].id})).assignment;
  const cardsBefore=service.attention.list().length;
  const input={action:'deviate',requestId:randomUUID(),assignmentId:a.id,expectedRevision:1,fact:'The provider refuses retries.',choice:'Preserve the first result.',undo:'Remove the fallback.',important:true};
  const first=await service.mutateNativeWork(caller,input);assert.deepEqual(await service.mutateNativeWork(caller,input),first);
  assert.equal(service.attention.list().length,cardsBefore+1);const card=service.attention.get(first.deviation!.cardId!);
  const view=await service.workSnapshot();assert.equal(view.tickets.find(row=>row.ticket.id===a.ticketId)?.deviations?.[0].cardState,'open');
  assert.equal(card.ticketId,a.ticketId);assert.equal(card.assignmentId,a.id);assert.equal(card.document?.purpose,'decision');assert.equal(card.document?.ticket?.stakes,'blocker');
  const current=service.work.get(a.id),failed={...input,requestId:randomUUID(),expectedRevision:current.revision};
  assert.throws(()=>service.work.mutate(failed,actor,undefined,[],()=>{throw Error('Card storage failed');}),/Card storage failed/);
  assert.equal(service.work.get(a.id).revision,current.revision);assert.equal(service.work.deviations().length,1);
 }finally{service.workDelivery.stop();service.inputDelivery.stop();service.channel.stop();store.close();await rm(home,{recursive:true,force:true});}
});
test('deviation append preserves the other sections, ignores fenced headings and detects an uncertain prior write',()=>{
 const f=fixture();try{
  const d=f.work.mutate(f.input,actor).deviation!;
  const body='## Problem\nKeep this text.\n\n```md\n## Deviations\n```\n\n## Deviations\n- Earlier\n\n## Acceptance checks\nKeep these checks.\n';
  const next=appendDeviationBody(body,d);assert.equal(appendDeviationBody(next,d),next);
  assert.equal(next.split('master-board:deviation').length,2);assert.ok(next.indexOf('choice:')<next.indexOf('## Acceptance checks'));
  assert.ok(next.endsWith('## Acceptance checks\nKeep these checks.\n'));
  assert.match(appendDeviationBody('## Problem\nText.',d),/## Deviations/);
  const hostile={...d,fact:'## Unknowns\n- [link](https://example.test) <!-- injected -->'};
  assert.doesNotMatch(appendDeviationBody('',hostile),/<!-- injected/);
 }finally{f.db.close();}
});
test('Unknowns keeps open entries first, preserves references and hides missing or fenced sections',()=>{
 const body='## Unknowns\n- answered: card-1 — permission\n- open: response limits\n- learned: run-2 — retry identity\n- open: cancellation\n\n## Design\n- Not an unknown\n';
 assert.deepEqual(workUnknowns(body).map(r=>r.status),['open','open','answered','learned']);
 assert.match(workUnknowns(body)[2].text,/card-1/);assert.deepEqual(workUnknowns('## Problem\n- open: text'),[]);
 assert.deepEqual(workUnknowns('```md\n## Unknowns\n- open: code\n```'),[]);
});
test('an observed older or unversioned Board server is outdated; absent evidence stays unknown',()=>{
 const f=fixture();try{
  assert.equal(f.work.tools(actor.sessionId,'0.5.0'),undefined);
  for(const version of [null,'0.4.0','0.4.10']){f.work.noteTools(actor.sessionId,version);assert.equal(f.work.tools(actor.sessionId,'0.5.0')?.outdated,true);}
  for(const version of ['0.5.0','0.5.1','1.0.0']){f.work.noteTools(actor.sessionId,version);assert.equal(f.work.tools(actor.sessionId,'0.5.0')?.outdated,false);}
 }finally{f.db.close();}
});

test('the real input route records an old server only for its proven native caller',async()=>{
 const {writeFile,mkdir}=await import('node:fs/promises'),{randomBytes}=await import('node:crypto'),{createApi}=await import('../server/app');
 const home=await mkdtemp(join(tmpdir(),'work-tools-version-')),store=new BoardStore(':memory:'),service=new BoardService({home,dataDir:home,port:0,demo:false,config:{sessionRoots:[]}},store);
 const nativeId=randomUUID(),folder=join(home,'.claude/projects/synthetic'),toolUseId='synthetic-old-server';
 try{
  await mkdir(folder,{recursive:true});
  await writeFile(join(folder,`${nativeId}.jsonl`),JSON.stringify({type:'assistant',sessionId:nativeId,timestamp:new Date().toISOString(),message:{content:[{type:'tool_use',id:toolUseId,name:'mcp__master_board__board_mailbox',input:{}}]}})+'\n');
  const token=randomBytes(32).toString('hex');await writeFile(service.inputCredential.file,JSON.stringify({token,url:'http://127.0.0.1:47831'}));
  const app=createApi(service),post=(version:string|undefined,tool=toolUseId)=>app.request('http://127.0.0.1:47831/input-api/mailbox-count',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...(version?{'x-master-board-tools-version':version}:{})},body:JSON.stringify({identity:{provider:'claude',parentSessionId:nativeId,toolUseId:tool},input:{}})});
  assert.equal((await post('0.4.0')).status,200);assert.equal(service.work.tools('claude:'+nativeId,'0.5.0')?.outdated,true);
  assert.equal((await post('0.5.0')).status,200);assert.equal(service.work.tools('claude:'+nativeId,'0.5.0')?.outdated,false);
  await post('0.4.0','forged-tool');assert.equal(service.work.tools('claude:'+nativeId,'0.5.0')?.outdated,false);
  await post(undefined);assert.equal(service.work.tools('claude:'+nativeId,'0.5.0')?.outdated,true);
 }finally{service.workDelivery.stop();service.inputDelivery.stop();service.channel.stop();store.close();await rm(home,{recursive:true,force:true});}
});
