import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {WorkStore,WorkMutationSchema,WorkValidateSchema} from '../server/work-store';
import {TicketSync,statusBody} from '../server/work-ticket-sync';
import {parseWorkCall} from '../server/work-delivery';
import {projectWork} from '../server/work-projection';
import {demoSnapshot} from '../server/demo';
import {Nouveau} from '../server/nouveau';
import type {TicketMove} from '../shared/contracts';
import type {NouveauSources} from '../server/nouveau';

/*
 * #508 part B: a delivery says who validates it (`owner` with a `look` line, or `agent`); a reviewer or the coordinator
 * records the verdict with `validate`. Synthetic values only, in-memory databases.
 */
const human={kind:'human' as const,sessionId:null,ref:'Local Board action'};
const agent=(sessionId:string)=>({kind:'agent' as const,sessionId,ref:'Synthetic board_work call'});
const PR='https://github.com/example/repo/pull/508';
const PROOF='https://example.test/proof/installed-board';
const uuid=randomUUID;
const session=()=>'codex:'+uuid();

function fixture(lane='En cours'){
 const db=new DatabaseSync(':memory:');let now='2026-11-19T10:00:00.000Z';
 const work=new WorkStore(db,()=>now),snapshot=demoSnapshot();
 const ticket={...snapshot.tickets[0],id:'github:synthetic508',source:'github' as const,issueState:'open' as const,repository:'example/repo',number:508,url:'https://github.com/example/repo/issues/508',
  projects:[{projectId:'PVT_one',itemId:'ITEM_one',status:lane}]};
 snapshot.tickets=[ticket];snapshot.sessions=[];snapshot.inputRequests=[];snapshot.threads=[];snapshot.stale=false;
 snapshot.projects=[{id:'PVT_one',title:'Synthetic project',number:4,url:'https://github.com/orgs/example/projects/4',statuses:['Backlog','Todo','En cours','À valider','Terminé'],available:true}];
 snapshot.repositoryCoverage={complete:true,projectsComplete:true,total:1,warning:null};
 const moves:string[]=[],status:string[]=[];
 const move=async(_id:string,input:any):Promise<TicketMove>=>{moves.push(input.to);ticket.projects[0].status=input.to;return {outcome:'confirmed',ticket,observedStatus:input.to,writtenAt:now,readAt:now,message:'Synthetic receipt'};};
 const writes={statusComment:async(_r:string,_n:number,_m:string,body:string)=>{status.push(body);return 41;},prComment:async()=>42,
  prState:async()=>({state:'open' as const,mergedAt:null,base:'staging'}),findStatusComment:async()=>null};
 const sync=new TicketSync(db,async()=>({snapshot,work:projectWork(snapshot,work.list(),[],now)}),id=>work.deliveries(id),move,writes,()=>now,{owner:'example',number:4});
 const start=(role:'implementer'|'reviewer'|'coordinator',sessionId=session())=>work.mutate({action:'start',requestId:uuid(),assignmentId:uuid(),expectedRevision:0,sessionId,ticket:ticket.id,role},agent(sessionId),ticket).assignment;
 const deliverEnd=(a:{id:string;revision:number;sessionId:string},validation?:unknown)=>work.mutate({action:'end',requestId:uuid(),assignmentId:a.id,expectedRevision:a.revision,
  result:{summary:'Synthetic work is installed.',prs:[PR],delivered:true,...(validation?{validation}:{})}} as never,agent(a.sessionId)).assignment;
 const validate=(sessionId:string,over:Record<string,unknown>={},ctx?:{openCards:string[];lane:string|null})=>work.validate(WorkValidateSchema.parse({action:'validate',requestId:uuid(),ticket:ticket.id,verdict:'pass',summary:'Every check holds on the installed Board.',proof:[PROOF],checks:[{check:'The row shows on the installed Board',result:'seen'}],...over}),sessionId,ticket.id,ctx);
 return {db,work,snapshot,ticket,moves,status,sync,start,deliverEnd,validate,advance:(ms:number)=>{now=new Date(Date.parse(now)+ms).toISOString();}};
}

test('an end or deliver without `validation` is an owner delivery with no look line, as before',()=>{
 const f=fixture(),a=f.start('implementer');
 f.deliverEnd(a);
 const d=f.work.deliveries(f.ticket.id).at(-1)!;
 assert.deepEqual(d.validation,{by:'owner'});assert.equal(d.verdict,undefined);
 // An old record, stored before the field existed, reads as owner too.
 f.db.prepare('UPDATE work_ticket_deliveries SET payload=json_remove(payload,\'$.validation\')').run();
 assert.deepEqual(f.work.deliveries().at(-1)!.validation,{by:'owner'});
 f.db.close();
});

test('validation.by owner needs a look line of 200 characters at most; agent needs none; deliver takes it too',()=>{
 for(const raw of [
  {action:'end',requestId:uuid(),assignmentId:uuid(),expectedRevision:1,result:{summary:'x',delivered:true,validation:{by:'owner'}}},
  {action:'deliver',requestId:uuid(),assignmentId:uuid(),expectedRevision:1,summary:'x',validation:{by:'owner'}},
  {action:'deliver',requestId:uuid(),assignmentId:uuid(),expectedRevision:1,summary:'x',validation:{by:'owner',look:'  '}},
 ])assert.throws(()=>WorkMutationSchema.parse(raw),/WORK_VALIDATION_LOOK_MISSING/);
 assert.throws(()=>WorkMutationSchema.parse({action:'deliver',requestId:uuid(),assignmentId:uuid(),expectedRevision:1,summary:'x',validation:{by:'owner',look:'a'.repeat(201)}}));
 assert.doesNotThrow(()=>WorkMutationSchema.parse({action:'deliver',requestId:uuid(),assignmentId:uuid(),expectedRevision:1,summary:'x',validation:{by:'owner',look:'a'.repeat(200)}}));
 assert.doesNotThrow(()=>WorkMutationSchema.parse({action:'end',requestId:uuid(),assignmentId:uuid(),expectedRevision:1,result:{summary:'x',delivered:true,validation:{by:'agent'}}}));
 const f=fixture(),a=f.start('implementer');
 assert.throws(()=>f.deliverEnd(a,{by:'owner'}),/WORK_VALIDATION_LOOK_MISSING/);
 f.deliverEnd(a,{by:'owner',look:'Open /artifacts/sample and read the new title.'});
 assert.deepEqual(f.work.deliveries().at(-1)!.validation,{by:'owner',look:'Open /artifacts/sample and read the new title.'});
 f.db.close();
});

test('the validate call is parsed by board_work: a proof link is required, one target is named',()=>{
 const base={action:'validate',requestId:uuid(),ticket:'example/repo#508',verdict:'pass',summary:'ok',checks:[{check:'c',result:'r'}]};
 assert.throws(()=>parseWorkCall({...base,proof:[]}));
 assert.throws(()=>parseWorkCall(base));
 assert.throws(()=>parseWorkCall({...base,proof:[PROOF],checks:undefined}),/WORK_VALIDATE_CHECKS_MISSING/);
 assert.throws(()=>parseWorkCall({...base,proof:[PROOF],checks:[]}),/WORK_VALIDATE_CHECKS_MISSING/);
 assert.throws(()=>parseWorkCall({...base,proof:[PROOF],assignmentId:uuid()}),/WORK_VALIDATE_TARGET/);
 assert.throws(()=>parseWorkCall({...base,proof:[PROOF],verdict:'maybe'}));
 assert.throws(()=>parseWorkCall({...base,proof:['not a link']}));
 assert.equal((parseWorkCall({...base,proof:[PROOF],checks:[{check:'Row shows',result:'yes'}]}) as {action:string}).action,'validate');
});

test('validate refuses anyone but a reviewer or coordinator of the ticket, never the builder, never an owner delivery',()=>{
 const f=fixture(),builder=f.start('implementer'),coord=f.start('coordinator');
 // No delivery yet.
 assert.throws(()=>f.validate(coord.sessionId),/WORK_VALIDATE_NO_DELIVERY/);
 f.deliverEnd(builder,{by:'agent'});
 const reviewer=f.start('reviewer');
 // An unrelated session, and the builder (an implementer assignment only): not allowed.
 assert.throws(()=>f.validate(session()),/WORK_VALIDATE_NOT_ALLOWED/);
 assert.throws(()=>f.validate(builder.sessionId),/WORK_VALIDATE_NOT_ALLOWED/);
 // Someone else's assignment id.
 assert.throws(()=>f.validate(reviewer.sessionId,{ticket:undefined,assignmentId:builder.id}),/WORK_VALIDATE_NOT_ALLOWED/);
 assert.equal(f.validate(reviewer.sessionId,{ticket:undefined,assignmentId:reviewer.id}).verdict.assignmentId,reviewer.id,'a reviewer may name its own assignment');
 f.db.close();
 // The coordinator that delivered through `deliver` never validates its own delivery.
 const g=fixture(),c2=g.start('coordinator');
 g.work.mutate({action:'deliver',requestId:uuid(),assignmentId:c2.id,expectedRevision:c2.revision,summary:'Coordinated work.',prs:[PR],validation:{by:'agent'}},agent(c2.sessionId));
 assert.throws(()=>g.validate(c2.sessionId),/WORK_VALIDATE_OWN_WORK/);
 assert.equal(g.validate(g.start('reviewer').sessionId).verdict.verdict,'pass');
 g.db.close();
 // A session with an implementer and a coordinator assignment on the ticket: its own build.
 const h=fixture(),impl=h.start('implementer');
 h.deliverEnd(impl,{by:'agent'});
 h.start('coordinator',impl.sessionId);
 assert.throws(()=>h.validate(impl.sessionId),/WORK_VALIDATE_OWN_WORK/);
 h.db.close();
 // An owner delivery, and one with no `validation`: only Owner validates it.
 for(const validation of [{by:'owner',look:'Open the new screen.'},undefined]){
  const k=fixture(),kb=k.start('implementer');
  k.deliverEnd(kb,validation);
  assert.throws(()=>k.validate(k.start('reviewer').sessionId),/WORK_VALIDATE_OWNER_ONLY/);
  k.db.close();
 }
});

test('a pass records the delivery as validated by an agent, once; a retry returns it; another verdict is refused',()=>{
 const f=fixture(),builder=f.start('implementer'),coord=f.start('coordinator');
 f.deliverEnd(builder,{by:'agent'});
 const requestId=uuid();
 const first=f.validate(coord.sessionId,{requestId,checks:[{check:'The row sits under Agent activity',result:'yes'}]});
 assert.equal(first.created,true);
 assert.equal(first.verdict.verdict,'pass');assert.deepEqual(first.verdict.proof,[PROOF]);assert.equal(first.verdict.sessionId,coord.sessionId);
 const stored=f.work.deliveries(f.ticket.id).at(-1)!;
 assert.equal(stored.verdict?.verdict,'pass');assert.equal(stored.verdict?.checks?.[0].result,'yes');
 // Same request, same words: the first record. Other words under the same request: a conflict.
 const again=f.work.validate(WorkValidateSchema.parse({action:'validate',requestId,ticket:f.ticket.id,verdict:'pass',summary:'Every check holds on the installed Board.',proof:[PROOF],checks:[{check:'The row sits under Agent activity',result:'yes'}]}),coord.sessionId,f.ticket.id,undefined);
 assert.equal(again.created,false);
 assert.throws(()=>f.validate(coord.sessionId,{requestId,summary:'Changed words.'}),/WORK_REQUEST_CONFLICT/);
 assert.throws(()=>f.validate(coord.sessionId),/WORK_VALIDATE_ALREADY/);
 f.db.close();
});

test('a fail is recorded on the delivery; a new delivery by the builder can be validated again',()=>{
 const f=fixture(),builder=f.start('implementer'),coord=f.start('coordinator');
 f.deliverEnd(builder,{by:'agent'});
 assert.equal(f.validate(coord.sessionId,{verdict:'fail',summary:'The row still counts in the bell.'}).verdict.verdict,'fail');
 assert.equal(f.work.deliveries(f.ticket.id).at(-1)!.verdict?.verdict,'fail');
 // The builder fixes it and delivers again: a new delivery with no verdict.
 f.work.mutate({action:'deliver',requestId:uuid(),assignmentId:builder.id,expectedRevision:builder.revision+1,summary:'Fixed.',prs:[PR],validation:{by:'agent'}},agent(builder.sessionId));
 assert.equal(f.work.deliveries(f.ticket.id).at(-1)!.verdict,undefined);
 assert.equal(f.validate(coord.sessionId).verdict.verdict,'pass');
 f.db.close();
});

test('sync: an agent delivery never moves to « À valider »; a pass moves it to « Terminé » as his validation does; a fail returns a ticket sitting in À valider',async()=>{
 // Pass.
 const f=fixture(),builder=f.start('implementer'),coord=f.start('coordinator');
 f.deliverEnd(builder,{by:'agent'});
 f.advance(61_000);await f.sync.sync();
 assert.deepEqual(f.moves,[],'no move before the verdict: it never waits in To validate for him');
 assert.match(f.status.at(-1)!,/Validation: by an agent/);assert.doesNotMatch(f.status.at(-1)!,/Owner validates/);
 f.validate(coord.sessionId,{summary:'All three checks hold.'});
 f.advance(61_000);await f.sync.sync();
 assert.deepEqual(f.moves,['Terminé']);
 assert.match(f.status.at(-1)!,/Validated by an agent/);assert.match(f.status.at(-1)!,/All three checks hold\./);assert.match(f.status.at(-1)!,/Owner can still reject it/);
 f.advance(61_000);await f.sync.sync();assert.deepEqual(f.moves,['Terminé'],'the move is claimed once');
 f.db.close();
 // Fail, from a ticket that someone left in À valider.
 const g=fixture('À valider'),gb=g.start('implementer'),gc=g.start('coordinator');
 g.deliverEnd(gb,{by:'agent'});g.advance(61_000);await g.sync.sync();assert.deepEqual(g.moves,[]);
 g.validate(gc.sessionId,{verdict:'fail',summary:'A check failed.'});
 g.advance(61_000);await g.sync.sync();assert.deepEqual(g.moves,['En cours']);assert.match(g.status.at(-1)!,/Returned by an agent/);
 g.db.close();
 // Fail from In progress: nothing to move.
 const h=fixture(),hb=h.start('implementer'),hc=h.start('coordinator');
 h.deliverEnd(hb,{by:'agent'});h.validate(hc.sessionId,{verdict:'fail',summary:'A check failed.'});
 await h.sync.sync();assert.deepEqual(h.moves,[]);
 h.db.close();
});

test('sync preserves the owner path: a delivery with or without look still moves to « À valider » and says Owner validates',async()=>{
 for(const validation of [undefined,{by:'owner',look:'Read the new text.'}]){
  const f=fixture(),a=f.start('implementer');
  f.deliverEnd(a,validation);await f.sync.sync();
  assert.deepEqual(f.moves,['À valider']);assert.match(f.status.at(-1)!,/Owner validates/);
  f.db.close();
 }
});

test('the status comment of an agent delivery without a verdict yet is honest about who validates',()=>{
 const body=statusBody({ticket:{id:'t',title:'Sample',number:1,repository:'example/repo',url:null,status:'En cours'},agents:[],endedAgents:[],requests:[],related:[],artifacts:[],courses:[]} as never,
  [{requestId:'r',ticketId:'t',assignmentId:'a',sessionId:'codex:x',actor:human,at:'2026-11-19T10:00:00.000Z',summary:'Done.',prs:[],validation:{by:'agent'}}],[],'2026-11-19T10:01:00.000Z');
 assert.match(body,/by an agent/);assert.doesNotMatch(body,/Project status move pending/);
});

const NOW=Date.parse('2026-11-19T15:00:00.000Z');
const at=(m:number)=>new Date(NOW-m*60_000).toISOString();
const delivery=(over:Record<string,unknown>)=>({requestId:'d'+uuid(),ticketId:'github:example/sample#7',assignmentId:'a1',sessionId:'claude:writer',actor:{kind:'agent'},at:at(5),summary:'Ready.',prs:[],...over}) as never;
const sources=(deliveries:unknown[],lane:string|null='review'):NouveauSources=>({asked:[],cards:[],entries:[],deliveries:deliveries as never,doneReads:{},assignments:[],projects:[],ticketLane:()=>lane});

test('Nouveau: an owner delivery stays for him with its look line; an agent delivery is activity from the start',()=>{
 const store=new Nouveau(new DatabaseSync(':memory:'),()=>new Date(NOW));
 const look='Open /artifacts/sample-reader and read the new title line.';
 const view=store.snapshot(sources([
  delivery({requestId:'owner-look',validation:{by:'owner',look}}),
  delivery({requestId:'owner-old',at:at(6)}),
  delivery({requestId:'agent-wait',at:at(7),validation:{by:'agent'}}),
 ],'review'));
 const by=(id:string)=>view.items.find(item=>item.id===`delivery:${id}`)!;
 assert.deepEqual([by('owner-look').relevance,by('owner-look').forYou,by('owner-look').action],['you',true,'validate']);
 assert.equal(by('owner-look').validation?.look,look);
 assert.deepEqual([by('owner-old').relevance,by('owner-old').validation],['you',{by:'owner',state:'pending'}],'no validation field: owner, no look');
 assert.deepEqual([by('agent-wait').relevance,by('agent-wait').forYou,by('agent-wait').action,by('agent-wait').validation],['activity',false,null,{by:'agent',state:'pending'}]);
 assert.deepEqual([view.unseen,view.unseenAll],[2,3],'the bell counts the two rows for him, not the agent one');
});

test('Nouveau: a verdict turns the agent row into « Validated by an agent » or « Returned by an agent », still activity',()=>{
 const store=new Nouveau(new DatabaseSync(':memory:'),()=>new Date(NOW));
 const verdict=(v:'pass'|'fail',m:number)=>({requestId:'v',verdict:v,summary:'s',proof:[PROOF],sessionId:'claude:judge',assignmentId:null,at:at(m)});
 const view=store.snapshot(sources([
  delivery({requestId:'agent-pass',at:at(30),validation:{by:'agent'},verdict:verdict('pass',3)}),
  delivery({requestId:'agent-fail',ticketId:'github:example/sample#8',at:at(31),validation:{by:'agent'},verdict:verdict('fail',2)}),
 ],'done'));
 const by=(id:string)=>view.items.find(item=>item.id===`delivery:${id}`)!;
 assert.deepEqual([by('agent-pass').validation?.state,by('agent-pass').relevance,by('agent-pass').forYou],['validated','activity',false]);
 assert.deepEqual([by('agent-fail').validation?.state,by('agent-fail').relevance,by('agent-fail').forYou],['returned','activity',false]);
 assert.equal(by('agent-pass').at,at(3),'the row carries the verdict time');
 assert.match(by('agent-pass').url,/^\/work\/item\//,'it opens the ticket, where he can reject it');
 assert.deepEqual([view.unseen,view.unseenAll],[0,2]);
});

test('Nouveau: a look line that names a private word is masked like the rest of the row',async()=>{
 const {emptyPrivateWords,setPrivateWordsReader}=await import('../shared/private-text');
 const {boardSettings,setBoardSettings}=await import('../shared/board-settings');
 const saved=boardSettings();
 try{
  setPrivateWordsReader(()=>({...emptyPrivateWords(),words:['syntheticsecretword']}));
  const store=new Nouveau(new DatabaseSync(':memory:'),()=>new Date(NOW));
  const view=store.snapshot(sources([delivery({requestId:'p',validation:{by:'owner',look:'Read the syntheticsecretword page.'}})]));
  assert.equal(view.items.find(item=>item.id==='delivery:p')!.private,true);
 }finally{setPrivateWordsReader(()=>emptyPrivateWords());setBoardSettings(saved);}
});

/* The Board's own path: board_work validate through the service, with a local ticket and native callers. */
test('service: validate through board_work; a fail reaches the builder\'s mailbox and the thread, a pass is on the Work snapshot, nothing else reaches him',async()=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {BoardService}=await import('../server/service'),{BoardStore}=await import('../server/store');
 const builder='77777777-7777-4777-8777-777777777771',judge='77777777-7777-4777-8777-777777777772',coordinator='77777777-7777-4777-8777-777777777773';
 const home=await mkdtemp(join(tmpdir(),'work-validation-')),store=new BoardStore(':memory:');
 const service=new BoardService({home,dataDir:home,port:0,demo:false,config:{sessionRoots:[]}} as never,store);
 const snapshot=demoSnapshot(),ticket={...snapshot.tickets[0],id:'local:V',source:'local' as const,repository:null,number:null};
 snapshot.tickets=[ticket];snapshot.sessions=[builder,judge,coordinator].map(id=>({...snapshot.sessions[0],id:'codex:'+id,nativeId:id,provider:'codex' as const,title:`Sample agent ${id.slice(-1)}`}));snapshot.inputRequests=[];snapshot.threads=[];snapshot.stale=false;
 service.snapshot=async()=>snapshot;
 const caller=(id:string)=>({sessionId:'codex:'+id,parent:id,toolUseId:'tool-'+id,attribution:'confirmed-transcript' as const});
 const call=(id:string,input:Record<string,unknown>)=>service.applyNativeWorkCall(caller(id),input) as Promise<any>;
 try{
  service.work.observeTickets(snapshot.tickets);
  const started=(id:string,role:string)=>call(id,{action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:ticket.id,role}).then(r=>r.assignment);
  const b=await started(builder,'implementer');
  await started(coordinator,'coordinator');
  const mail0=await service.applyInputOperation('mailbox',{},caller(coordinator),()=>{}) as {ticketMessages?:{text:string}[]};
  assert.equal(mail0.ticketMessages,undefined,'nothing before the delivery is told');
  await call(builder,{action:'end',requestId:randomUUID(),assignmentId:b.id,expectedRevision:b.revision,result:{summary:'Synthetic internal fix is installed.',delivered:true,validation:{by:'agent'}}});
  // The coordinator is told, once; the builder is not.
  const told=await service.applyInputOperation('mailbox',{},caller(coordinator),()=>{}) as {ticketMessages?:{text:string}[]};
  assert.deepEqual(told.ticketMessages?.map(m=>m.text),['An agent delivery waits for validation: run the acceptance checks on the installed Board, then board_work validate.']);
  assert.equal(((await service.applyInputOperation('mailbox',{},caller(builder),()=>{})) as {ticketMessages?:unknown[]}).ticketMessages,undefined);
  await assert.rejects(call(builder,{action:'validate',requestId:randomUUID(),ticket:ticket.id,verdict:'pass',summary:'Mine.',proof:[PROOF],checks:[{check:'c',result:'r'}]}),/WORK_VALIDATE_NOT_ALLOWED/);
  // A fail: back to the builder, nothing for him.
  const failed=await call(coordinator,{action:'validate',requestId:randomUUID(),ticket:ticket.id,verdict:'fail',summary:'The bell still counts the row.',proof:[PROOF],checks:[{check:'Bell count',result:'8, expected 7'}]});
  assert.equal(failed.verdict,'fail');
  const mail=await service.applyInputOperation('mailbox',{},caller(builder),()=>{}) as {ticketMessages?:{text:string}[]};
  assert.match(mail.ticketMessages![0].text,/Returned by an agent\. The bell still counts the row\.[\s\S]*Bell count: 8, expected 7[\s\S]*Proof: https:\/\/example\.test/);
  assert.ok((await service.ticketThread(ticket.id)).entries.some(e=>e.kind==='message'&&/Returned by an agent/.test(e.text??'')));
  const nouveau=await service.nouveauSnapshot();
  const row=nouveau.items.find(item=>item.kind==='delivery')!;
  assert.deepEqual([row.relevance,row.forYou,row.validation?.state],['activity',false,'returned']);assert.equal(nouveau.unseen,0);
  // The builder delivers again; a pass is on the Work snapshot and in Nouveau.
  const again=await service.work.mutate({action:'deliver',requestId:randomUUID(),assignmentId:b.id,expectedRevision:b.revision+1,summary:'Fixed.',validation:{by:'agent'}},{kind:'agent',sessionId:'codex:'+builder,ref:'x'});
  assert.ok(again);
  const passed=await call(coordinator,{action:'validate',requestId:randomUUID(),ticket:ticket.id,verdict:'pass',summary:'Every check holds.',proof:[PROOF],checks:[{check:'Row',result:'seen'}]});
  assert.equal(passed.verdict,'pass');
  const work=await service.workSnapshot();
  const v=work.tickets.find(t=>t.ticket.id===ticket.id)!.validation!;
  assert.deepEqual([v.by,v.state,v.summary],['agent','validated','Every check holds.']);
  assert.equal((await service.nouveauSnapshot()).items.filter(item=>item.kind==='delivery'&&item.validation?.state==='validated').length,1);
 }finally{service.workDelivery.stop();service.inputDelivery.stop();service.channel.stop();store.close();await rm(home,{recursive:true,force:true});}
});

test('board_work schema: validation on end and deliver, and the validate action',async()=>{
 const {workTool}=await import('../scripts/work-tools.mjs');
 const variants=workTool.inputSchema.oneOf as any[];
 const validate=variants.find(v=>v.properties.action?.const==='validate');
 assert.deepEqual(validate.required,['action','requestId','verdict','summary','proof','checks']);assert.equal(validate.properties.checks.minItems,1);assert.equal(validate.properties.proof.minItems,1);
 const end=variants.find(v=>v.properties.action?.const==='end'),deliver=variants.find(v=>v.properties.action?.const==='deliver');
 assert.deepEqual(end.properties.result.properties.validation.properties.by.enum,['owner','agent']);
 assert.equal(end.properties.result.properties.validation.properties.look.maxLength,200);
 assert.ok(deliver.properties.validation);
 assert.match(workTool.description,/validation\.by: owner when the result needs his taste or his own check: a screen or a text he reads, something he asked for in his words, anything outward or hard to undo\. agent for the rest: an internal fix, a test, a refactor, a tool for agents\. When unsure: owner\. With owner, give look: one line on what he must look at\./);
 assert.match(workTool.description,/validate: a reviewer or the coordinator records the result of the acceptance checks on the installed Board for a delivery marked agent\. Never your own build\. pass needs at least one proof link\. fail sends the delivery back to its builder\./);
});

test('observer mode masks a private look line and verdict text on the Work snapshot',async()=>{
 const {observerWorkTicket}=await import('../server/observer-titles');
 const {emptyPrivateWords,setPrivateWordsReader}=await import('../shared/private-text');
 try{
  setPrivateWordsReader(()=>({...emptyPrivateWords(),words:['syntheticsecretword']}));
  const row={related:[],validation:{by:'owner' as const,look:'Read the syntheticsecretword page.',state:'pending' as const,at:'x',verdictAt:null,validator:null,summary:null}};
  assert.equal(observerWorkTicket(row).validation.look,null);
  const plain={related:[],validation:{...row.validation,look:'Read the sample page.'}};
  assert.equal(observerWorkTicket(plain).validation.look,'Read the sample page.');
 }finally{setPrivateWordsReader(()=>emptyPrivateWords());}
});

test('no downgrade: after a delivery for him (explicit or by default), or an agent pass he sent back, a later delivery cannot be agent',()=>{
 // Explicit owner, then a deliver as agent from the ended assignment.
 const f=fixture(),a=f.start('implementer');
 const ended=f.deliverEnd(a,{by:'owner',look:'Read the new text.'});
 assert.throws(()=>f.work.mutate({action:'deliver',requestId:uuid(),assignmentId:a.id,expectedRevision:ended.revision,summary:'Again.',prs:[PR],validation:{by:'agent'}},agent(a.sessionId)),/WORK_VALIDATION_OWNER_STAYS/);
 assert.equal(f.work.deliveries().length,1,'nothing recorded');
 // He sent it back; the builder redelivers as agent: refused. As owner: accepted.
 const b=f.start('implementer');
 assert.throws(()=>f.deliverEnd(b,{by:'agent'}),/WORK_VALIDATION_OWNER_STAYS/);
 assert.equal(f.work.get(b.id).lifecycle,'active','the refused end changed nothing');
 f.deliverEnd(b,{by:'owner',look:'Read it again.'});assert.equal(f.work.deliveries().length,2);
 f.db.close();
 // The default is owner too.
 const g=fixture(),c=g.start('implementer');g.deliverEnd(c);
 assert.throws(()=>g.deliverEnd(g.start('implementer'),{by:'agent'}),/WORK_VALIDATION_OWNER_STAYS/);
 g.db.close();
 // An agent pass he sent back: the next delivery is his. A fail then a new agent delivery stays allowed.
 const h=fixture(),hb=h.start('implementer'),hc=h.start('coordinator');
 const done=h.deliverEnd(hb,{by:'agent'});h.validate(hc.sessionId,{verdict:'fail',summary:'Not yet.'});
 h.work.mutate({action:'deliver',requestId:uuid(),assignmentId:hb.id,expectedRevision:done.revision,summary:'Fixed.',prs:[PR],validation:{by:'agent'}},agent(hb.sessionId));
 h.validate(hc.sessionId);
 assert.throws(()=>h.work.mutate({action:'deliver',requestId:uuid(),assignmentId:hb.id,expectedRevision:done.revision+1,summary:'After send back.',prs:[PR],validation:{by:'agent'}},agent(hb.sessionId)),/WORK_VALIDATION_OWNER_STAYS/);
 h.db.close();
});

test('a pass holds to the rules of a delivery and to the ticket still waiting on it; a fail does not',()=>{
 const make=()=>{const f=fixture(),b=f.start('implementer'),c=f.start('coordinator');f.deliverEnd(b,{by:'agent'});return {f,b,c};};
 // Another agent active (not a coordinator), other than the validator.
 {const {f,c}=make();const other=f.start('implementer');
  assert.throws(()=>f.validate(c.sessionId),/WORK_DELIVERY_BLOCKED.*still active/);
  assert.throws(()=>f.validate(c.sessionId,{},{openCards:[],lane:null}),/WORK_DELIVERY_BLOCKED/);
  assert.equal(f.validate(c.sessionId,{verdict:'fail',summary:'Work resumed.'}).verdict.verdict,'fail','a fail is not checked');
  void other;f.db.close();}
 // An open decision card.
 {const {f,c}=make();assert.throws(()=>f.validate(c.sessionId,{},{openCards:['input:1'],lane:null}),/WORK_DELIVERY_BLOCKED.*card input:1/);f.db.close();}
 // Work resumed after the delivery (a new implementer started later), even when it ended.
 {const {f,c}=make();f.advance(1000);const r=f.start('implementer');f.work.mutate({action:'end',requestId:uuid(),assignmentId:r.id,expectedRevision:r.revision,endReason:'cancelled'},agent(r.sessionId));
  assert.throws(()=>f.validate(c.sessionId),/WORK_VALIDATE_STALE.*work resumed or it was sent back/);f.db.close();}
 // A reviewer starting after the delivery is the normal case.
 {const {f,c}=make();f.advance(1000);const rv=f.start('reviewer');assert.equal(f.validate(rv.sessionId).verdict.verdict,'pass');void c;f.db.close();}
 // Moved back: the lane at delivery differs from the lane now.
 {const {f,c}=make();f.work.noteDeliveryLane(f.work.deliveries().at(-1)!.requestId,'active');
  assert.throws(()=>f.validate(c.sessionId,{},{openCards:[],lane:'todo'}),/WORK_VALIDATE_STALE/);
  assert.equal(f.validate(c.sessionId,{},{openCards:[],lane:'active'}).verdict.verdict,'pass');f.db.close();}
});

test('Nouveau: an agent delivery with no verdict for 24 h reaches him once as « Nobody validated »',()=>{
 const wait=(min:number)=>delivery({requestId:'w',at:at(min),validation:{by:'agent'}});
 const store=new Nouveau(new DatabaseSync(':memory:'),()=>new Date(NOW));
 const q=store.snapshot(sources([wait(23*60)])),quiet=[...q.items,...q.seen][0];
 assert.deepEqual([quiet.relevance,quiet.validation?.state],['activity','pending']);
 const view=store.snapshot(sources([wait(25*60)])),row=view.items[0];
 assert.deepEqual([row.relevance,row.validation?.state,row.validation?.look],['you','unvalidated','An agent delivery waited 24 h with no validation']);
 assert.equal(view.unseen,1,'it reaches the badge');
 store.mark({ids:[row.id]});
 assert.equal(store.snapshot(sources([wait(25*60)])).unseen,0,'once: marked seen it leaves the count');
 // A verdict ends the wait.
 const jv=store.snapshot(sources([{...(wait(25*60) as object),verdict:{verdict:'pass',summary:'s',proof:[PROOF],checks:[],sessionId:'claude:j',assignmentId:null,at:at(60)}} as never])),judged=[...jv.items,...jv.seen][0];
 assert.deepEqual([judged.relevance,judged.validation?.state],['activity','validated']);
});
