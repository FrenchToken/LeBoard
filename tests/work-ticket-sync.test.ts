import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {WorkStore} from '../server/work-store';
import {TicketSync,blocksDelivery,holdsDelivery,statusBody,STATUS_MARKER,STATUS_MIN_INTERVAL_MS} from '../server/work-ticket-sync';
import {projectWork} from '../server/work-projection';
import {demoSnapshot} from '../server/demo';
import type {TicketMove} from '../shared/contracts';

const actor={kind:'human' as const,sessionId:null,ref:'Local Board action'};
const PR='https://github.com/example/repo/pull/997';
function fixture(){
 const db=new DatabaseSync(':memory:');let now='2026-10-29T10:00:00.000Z';
 const work=new WorkStore(db,()=>now),snapshot=demoSnapshot();
 const ticket={...snapshot.tickets[0],id:'github:synthetic',source:'github' as const,issueState:'open' as const,repository:'example/repo',number:751,url:'https://github.com/example/repo/issues/751',
  projects:[{projectId:'PVT_one',itemId:'ITEM_one',status:'En cours'}]};
 snapshot.tickets=[ticket];snapshot.sessions=[];snapshot.inputRequests=[];snapshot.threads=[];snapshot.stale=false;
 snapshot.projects=[{id:'PVT_one',title:'Synthetic project',number:4,url:'https://github.com/orgs/example/projects/4',statuses:['Backlog','Todo','En cours','À valider','Terminé'],available:true}];
 snapshot.repositoryCoverage={complete:true,projectsComplete:true,total:1,warning:null};
 const moves:{to:string}[]=[],status:{body:string;knownId:number|null}[]=[],prs:{url:string;body:string}[]=[];let lose=false;
 const move=async(_id:string,input:any):Promise<TicketMove>=>{moves.push(input);if(lose)throw Error('Lost receipt');ticket.projects[0].status=input.to;
  return {outcome:'confirmed',ticket,observedStatus:input.to,writtenAt:now,readAt:now,message:'Synthetic receipt'};};
 const writes={statusComment:async(_r:string,_n:number,_m:string,body:string,knownId:number|null)=>{status.push({body,knownId});return 41;},
  prComment:async(url:string,_m:string,body:string)=>{prs.push({url,body});return 42;},
  prState:async(url:string)=>{prReads.push(url);return prStates.get(url)??{state:'open' as const,mergedAt:null,base:'staging'};},
  findStatusComment:async()=>found};
 let found:number|null=null;const prReads:string[]=[];
 const prStates=new Map<string,{state:'open'|'closed'|'merged';mergedAt:string|null;base:string}>();
 const sync=new TicketSync(db,async()=>({snapshot,work:projectWork(snapshot,work.list(),[],now)}),id=>work.deliveries(id),move,writes,()=>now,{owner:'example',number:4});
 const start=(role:'implementer'|'reviewer'|'coordinator'='implementer')=>work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,sessionId:'codex:'+randomUUID(),ticket:ticket.id,role},actor,ticket).assignment;
 const end=(a:{id:string;revision:number},result?:any,endReason?:'completed'|'cancelled',openCards:string[]=[])=>work.mutate({action:'end',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,...(endReason?{endReason}:{}),...(result?{result}:{})},actor,undefined,openCards).assignment;
 const deliver=(a:{id:string;revision:number},requestId=randomUUID(),openCards:string[]=[])=>work.mutate({action:'deliver',requestId,assignmentId:a.id,expectedRevision:a.revision,summary:'All parts done.',prs:[PR]},actor,undefined,openCards);
 return {db,work,snapshot,ticket,moves,status,prs,prStates,prReads,setFound:(v:number|null)=>{found=v;},writes,move,sync,start,end,deliver,loseReceipt:()=>{lose=true;},advance:(ms:number)=>{now=new Date(Date.parse(now)+ms).toISOString();},now:()=>now};
}

test('status comments use the ticket repository coverage while another repository is offline', async()=>{
 for(const stale of [false,true]){
  const f=fixture();try{
   f.snapshot.stale=true;
   f.snapshot.repositories=[
    {repository:'other/offline',url:'https://github.com/other/offline',stale:true,complete:false,projectsComplete:false,total:1,warning:'Unavailable',fetchedAt:f.now(),syncedAt:null},
    {repository:f.ticket.repository,url:'https://github.com/'+f.ticket.repository,stale,complete:!stale,projectsComplete:!stale,total:1,warning:null,fetchedAt:f.now(),syncedAt:f.now()},
   ];
   f.start();await f.sync.sync();
   assert.equal(f.status.length,stale?0:1);
  }finally{f.db.close();}
 }
});

test('one agent finishing never delivers the ticket while another still works on it',async()=>{
 const f=fixture(),a=f.start(),b=f.start('reviewer');
 assert.throws(()=>f.end(a,{summary:'My part.',prs:[PR],delivered:true}),/WORK_DELIVERY_BLOCKED/);
 assert.equal(f.work.get(a.id).lifecycle,'active');assert.equal(f.work.deliveries().length,0);
 f.end(a,{summary:'My part.',prs:[PR]});
 f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:b.id,expectedRevision:b.revision,state:'blocked',reason:'Needs staging approval'},actor);
 await f.sync.sync();
 assert.equal(f.moves.length,0);assert.equal(f.ticket.projects[0].status,'En cours');
 assert.match(f.status.at(-1)!.body,/blocked: Needs staging approval/);assert.match(f.status.at(-1)!.body,/My part\./);
 assert.ok(f.status.at(-1)!.body.startsWith(STATUS_MARKER));
});

test('a cancelled second agent leaves no false delivery; the last agent confirms it explicitly',async()=>{
 const f=fixture(),a=f.start(),b=f.start();
 const endedA=f.end(a,{summary:'Part A.'});
 f.end(b,undefined,'cancelled');
 await f.sync.sync();assert.equal(f.moves.length,0);
 f.deliver(endedA);
 await f.sync.sync();
 assert.deepEqual(f.moves.map(m=>m.to),['À valider']);assert.equal(f.ticket.projects[0].status,'À valider');
 assert.equal(f.prs.length,1);assert.equal(f.prs[0].url,PR);
 f.advance(STATUS_MIN_INTERVAL_MS);await f.sync.sync();
 assert.equal(f.moves.length,1,'A later pass never moves again');assert.equal(f.prs.length,1,'A PR receives one delivery comment');
 assert.match(f.status.at(-1)!.body,/\*\*Delivered\*\* at/);
});

test('a replayed deliver request changes nothing',()=>{
 const f=fixture(),a=f.end(f.start(),{summary:'Done.'}),id=randomUUID();
 const first=f.deliver(a,id),again=f.deliver(a,id);
 assert.deepEqual(again,first);assert.equal(f.work.deliveries().length,1);
});

test('an open blocking card refuses the delivery; an Understand card does not',()=>{
 const f=fixture(),a=f.end(f.start(),{summary:'Done.'});
 assert.throws(()=>f.deliver(a,randomUUID(),['input:decision']),/WORK_DELIVERY_BLOCKED: card input:decision is still open/);
 assert.equal(blocksDelivery({purpose:'decision'}),true);
 assert.equal(blocksDelivery({purpose:'practice',ticket:{mode:'build'}}),true);
 assert.equal(blocksDelivery({purpose:'practice',ticket:{mode:'design'}}),true);
 assert.equal(blocksDelivery({purpose:'practice',ticket:{mode:'understand'}}),false);
 assert.equal(blocksDelivery({purpose:'practice'}),false);
 assert.equal(blocksDelivery(null),true,'An unreadable card fails closed');
 f.deliver(a,randomUUID(),[]);assert.equal(f.work.deliveries().length,1);
});

test('a coordinator still active does not block the delivery; a cancelled end cannot deliver',()=>{
 const f=fixture();f.start('coordinator');
 const a=f.start();
 assert.throws(()=>f.end(a,{summary:'x',delivered:true},'cancelled'),/WORK_DELIVERY_NOT_COMPLETED/);
 f.end(a,{summary:'Done.',prs:[PR],delivered:true});
 assert.equal(f.work.deliveries().length,1);
});

test('an uncertain move is never resent',async()=>{
 const f=fixture(),a=f.end(f.start(),{summary:'Done.'});f.deliver(a);f.loseReceipt();
 await f.sync.sync();f.advance(STATUS_MIN_INTERVAL_MS);await f.sync.sync();
 assert.equal(f.moves.length,1);assert.match(f.status.at(-1)!.body,/uncertain, not resent/);
});

test('the status comment is rewritten only when its content changes, at most once a minute',async()=>{
 const f=fixture(),a=f.start();
 await f.sync.sync();assert.equal(f.status.length,1);assert.equal(f.status[0].knownId,null);
 f.advance(STATUS_MIN_INTERVAL_MS);await f.sync.sync();assert.equal(f.status.length,1,'Same content, no write');
 f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,state:'blocked',reason:'Waiting for a key'},actor);
 await f.sync.sync();assert.equal(f.status.length,2);assert.equal(f.status[1].knownId,41,'Edits the same comment');
 const b=f.work.get(a.id);f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:b.id,expectedRevision:b.revision,state:'working'},actor);
 await f.sync.sync();assert.equal(f.status.length,2,'Throttled inside the minute');
 f.advance(STATUS_MIN_INTERVAL_MS);await f.sync.sync();assert.equal(f.status.length,3);
});

test('the card history separates real answers from closures that are not answers',async()=>{
 const {inputHistory}=await import('../server/input-history');
 const base={revision:1,contentHash:'h',document:null,follows:null,kind:'question',asker:{sessionId:'claude:x',attribution:'native'},text:'Q',context:null,options:[],allowText:false,
  askedAt:'2026-10-29T10:00:00.000Z',evidence:{source:'s',ref:'r',observedAt:'2026-10-29T10:00:00.000Z'},answer:null,waitingClient:null,routes:[]} as any;
 const h=inputHistory([
  {...base,id:'native',origin:'native',closed:{at:'2026-10-29T10:05:00.000Z',by:'source-resolved'},conversationAnswer:{text:'7 jours',callId:'q',at:'2026-10-29T10:05:00.000Z'}},
  {...base,id:'reported',origin:'reported',closed:{at:'2026-10-29T10:05:00.000Z',by:'source-resolved'}},
  {...base,id:'board',origin:'board-tool',closed:null,disposition:{deletedAt:'2026-10-29T11:00:00.000Z',refusedAt:null,reason:null}},
 ]);
 assert.equal(h.counts['answered-in-conversation'],1);assert.equal(h.counts['closed-by-chat-message'],1);assert.equal(h.counts.deleted,1);
 const native=h.rows.find(r=>r.id==='native')!;assert.equal(native.answerText,'7 jours');assert.equal(native.minutesToOutcome,5);
 assert.equal(h.rows.find(r=>r.id==='reported')!.answerText,null);
});

test('a reported decision closed only by "Je ne comprends pas" stays on its ticket and still blocks the delivery',async()=>{
 const {requestTicketReferences}=await import('../server/ticket-references');
 const f=fixture(),a=f.end(f.start(),{summary:'Done.'});
 const base={revision:1,contentHash:'h',document:null,follows:null,kind:'question',asker:{sessionId:'claude:x',attribution:'native'},options:[],allowText:false,context:null,
  askedAt:'2026-10-29T10:00:00.000Z',evidence:{source:'s',ref:'r',observedAt:'2026-10-29T10:00:00.000Z'},answer:null,waitingClient:null,routes:[]} as any;
 const text='STOP-DECISION for example/repo#751: keep the old path?';
 const inferred={...base,id:'reported:1',origin:'reported',text,closed:{at:'2026-10-29T10:05:00.000Z',by:'source-resolved'}};
 assert.deepEqual(requestTicketReferences(inferred,[f.ticket]).links.map(l=>l.ticketId),[f.ticket.id],'Not an answer, so it keeps its ticket');
 const dismissed={...base,id:'input:2',origin:'board-tool',text,closed:{at:'2026-10-29T10:05:00.000Z',by:'user'}};
 assert.equal(requestTicketReferences(dismissed,[f.ticket]).links.length,0,'A card you closed leaves its ticket');
 const linked={...inferred,chatAnswer:{text:'Keep it',nativeMessageId:'h1',at:'2026-10-29T10:05:00.000Z',linkedAt:'2026-10-29T10:06:00.000Z',revision:1}};
 assert.equal(requestTicketReferences(linked,[f.ticket]).links.length,1);
 assert.equal(blocksDelivery(inferred.document),true);
 assert.throws(()=>f.deliver(a,randomUUID(),[inferred.id]),/WORK_DELIVERY_BLOCKED: card reported:1 is still open/);
});

test('Astra round 17: answered, deleted and refused cards never hold; a held card shows with its link; PR merges and one project only',async()=>{
 const card={origin:'board-tool',closed:null,document:{purpose:'decision'}} as any;
 assert.equal(holdsDelivery(card),true);
 assert.equal(holdsDelivery({...card,answer:{text:'Use Blob'}}),false,'1: an Inbox answer lifts the block');
 assert.equal(holdsDelivery({...card,disposition:{deletedAt:'2026-10-29T10:00:00.000Z',refusedAt:null,reason:null}}),true,'Deleting only hides a card: it still holds');
 assert.equal(holdsDelivery({...card,disposition:{deletedAt:null,refusedAt:'2026-10-29T10:00:00.000Z',reason:null}}),false,'Refusing is a decision');
 assert.equal(holdsDelivery({...card,closed:{at:'x',by:'user-refused'}}),false);
 assert.equal(holdsDelivery({...card,origin:'native',closed:{at:'x',by:'source-resolved'},conversationAnswer:{text:'7 days',callId:'q',at:'x'}}),false);
 const f=fixture(),a=f.end(f.start(),{summary:'Done.',prs:[PR]});
 f.prStates.set(PR,{state:'merged',mergedAt:'2026-10-29T11:53:00.000Z',base:'staging'});
 f.ticket.projects.push({projectId:'PVT_five',itemId:'ITEM_five',status:'En cours'});
 f.snapshot.projects!.push({id:'PVT_five',title:'Other',number:5,url:'u',statuses:['En cours','À valider'],available:true});
 f.deliver(a);await f.sync.sync();
 assert.deepEqual(f.moves.map((m:any)=>m.projectId),['PVT_one'],'8: only the configured project moves');
 assert.match(f.status.at(-1)!.body,/merged into staging 2026-10-29 11:53 UTC/,'11: a hand merge is observed');
 const row={ticket:f.ticket,agents:[],endedAgents:[],related:[],artifacts:[],courses:[],
  requests:[{id:'reported:9',ticketId:f.ticket.id,assignmentId:null,sessionId:'claude:x',authorName:'H2 worker',title:'Keep the old path?',text:'',status:'closed',holdsDelivery:true,askedAt:'2026-10-29T10:00:00.000Z',answeredAt:null,navigation:null}]} as any;
 const body=statusBody(row,[],[],'2026-10-29T12:00:00.000Z',new Map(),'http://127.0.0.1:47831/inbox');
 assert.match(body,/\[Keep the old path\?\]\(http:\/\/127\.0\.0\.1:47831\/inbox\/reported%3A9\)/,'10: the card is linked');
 assert.match(body,/closed by a chat message, not an answer/,'9: a held card stays visible');
});

test('Astra round 17: two board processes on one database create one status comment',async()=>{
 const f=fixture();f.start();
 let creations=0;
 const slow={...f.writes,statusComment:async(_r:string,_n:number,_m:string,_b:string,knownId:number|null)=>{if(knownId===null)creations++;await new Promise(r=>setTimeout(r,20));return 77;}};
 const {projectWork:pw}=await import('../server/work-projection');
 const make=()=>new TicketSync(f.db,async()=>({snapshot:f.snapshot,work:pw(f.snapshot,f.work.list(),[],f.now())}),id=>f.work.deliveries(id),f.move as any,slow,()=>f.now(),{owner:'example',number:4});
 await Promise.all([make().sync(),make().sync()]);
 assert.equal(creations,1,'7: the creation is reserved before it is written');
});

test('Astra round 18: an unconfirmed creation is never posted again, only another owner\'s project 4 stays, a reopened PR is reread',async()=>{
 const f=fixture();f.start();
 let posts=0;
 const lost={...f.writes,statusComment:async(_r:string,_n:number,_m:string,_b:string,knownId:number|null)=>{if(knownId===null){posts++;throw Error('Lost receipt');}return 41;}};
 const {projectWork:pw}=await import('../server/work-projection');
 const make=(w:any)=>new TicketSync(f.db,async()=>({snapshot:f.snapshot,work:pw(f.snapshot,f.work.list(),[],f.now())}),id=>f.work.deliveries(id),f.move as any,w,()=>f.now(),{owner:'example',number:4});
 await make(lost).sync();f.advance(STATUS_MIN_INTERVAL_MS+1000);await make(lost).sync();
 assert.equal(posts,1,'2: the creation is sent once');
 f.setFound(55);f.advance(STATUS_MIN_INTERVAL_MS+1000);await make(f.writes).sync();
 assert.equal(f.status.at(-1)?.knownId,55,'2: the comment found by its marker is edited, not created');

 const g=fixture(),a=g.end(g.start(),{summary:'Done.',prs:[PR]});
 g.ticket.projects.push({projectId:'PVT_other4',itemId:'ITEM_o',status:'En cours'});
 g.snapshot.projects!.push({id:'PVT_other4',title:'Other owner',number:4,url:'https://github.com/orgs/someone-else/projects/4',statuses:['En cours','À valider'],available:true});
 g.prStates.set(PR,{state:'closed',mergedAt:null,base:'staging'});
 g.deliver(a);await g.sync.sync();
 assert.deepEqual(g.moves.map((m:any)=>m.projectId),['PVT_one'],'3: only the configured owner\'s project moves');
 assert.match(g.status.at(-1)!.body,/closed without merge/);
 g.prStates.set(PR,{state:'merged',mergedAt:'2026-10-29T12:30:00.000Z',base:'staging'});
 g.advance(12*60_000);await g.sync.sync();
 assert.equal(g.prReads.length,2,'4: a closed PR is read again');assert.match(g.status.at(-1)!.body,/merged into staging/);
});

test('Astra round 19: a failed edit of a known comment never posts a new one',async()=>{
 const {GithubSource}=await import('../server/github');
 const calls:string[]=[];
 const run=async(_c:string,args:string[])=>{
  const method=args.includes('-X')?args[args.indexOf('-X')+1]:'GET';calls.push(method);
  if(method==='PATCH')throw Error('Lost receipt');
  if(method==='POST')return {id:99};
  return [];
 };
 const gh=new GithubSource({config:{}} as any,run as any);
 await assert.rejects(gh.statusComment('example/repo',751,STATUS_MARKER,'body',41),/Lost receipt/);
 assert.deepEqual(calls,['PATCH'],'No search and no POST after a failed edit');
 const f=fixture();f.start();let posts=0;
 const writes={...f.writes,statusComment:(r:string,n:number,m:string,b:string,k:number|null)=>{if(k===null)posts++;return k===null?Promise.resolve(41):Promise.reject(Error('Lost receipt'));}};
 const {projectWork:pw}=await import('../server/work-projection');
 const sync=new TicketSync(f.db,async()=>({snapshot:f.snapshot,work:pw(f.snapshot,f.work.list(),[],f.now())}),id=>f.work.deliveries(id),f.move as any,writes,()=>f.now(),{owner:'example',number:4});
 await sync.sync();
 const a=f.work.list()[0];f.work.mutate({action:'declare',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,state:'blocked',reason:'x'},{kind:'human',sessionId:null,ref:'t'});
 f.advance(STATUS_MIN_INTERVAL_MS+1000);await sync.sync();f.advance(STATUS_MIN_INTERVAL_MS+1000);await sync.sync();
 assert.equal(posts,1,'One creation; failed edits keep the known comment');
});

test('each deviation sync appends once; an uncertain reply reads its marker before retrying',async()=>{
 const f=fixture(),a=f.start();let issueBody='## Problem\nOriginal text.\n',patches=0,reads=0,lose=true;
 const {appendDeviationBody}=await import('../server/work-deviations');
 const writes={...f.writes,appendDeviation:async(_r:string,_n:number,d:import('../shared/work').WorkDeviation)=>{
  reads++;const next=appendDeviationBody(issueBody,d);
  if(next!==issueBody){issueBody=next;patches++;if(lose){lose=false;throw Error('Lost reply after PATCH');}}
 }};
 const deviation=f.work.mutate({action:'deviate',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,fact:'The response changed.',choice:'Keep the receipt.',undo:'Restore the previous field.'},{kind:'agent',sessionId:a.sessionId,ref:'synthetic-deviation'}).deviation!;
 const sync=new TicketSync(f.db,async()=>{
  const work=projectWork(f.snapshot,f.work.list(),[],f.now());work.tickets[0].deviations=f.work.deviations();return {snapshot:f.snapshot,work};
 },id=>f.work.deliveries(id),f.move,writes,f.now);
 try{
  await sync.sync();assert.equal(patches,1);assert.match(issueBody,/## Deviations/);assert.match(issueBody,/Original text/);
  await sync.sync();assert.equal(patches,1);assert.equal(reads,2,'The lost reply is resolved from the current issue body.');
  await sync.sync();assert.equal(reads,2,'The persisted receipt prevents another read.');
  assert.equal(issueBody.split(`master-board:deviation ${deviation.id}`).length,2);
 }finally{f.db.close();}
});

test('a refused unsafe deviation write stays stored and pending without a successful sync receipt',async()=>{
 const f=fixture(),a=f.start(),{GithubSource}=await import('../server/github');
 const original='## Problem\nSynthetic export.\n';let body=original,patches=0;
 const source=new GithubSource({config:{}} as any,async(_command,args)=>{
  if(args.includes('-X')){patches++;body=args[args.indexOf('-f')+1].slice('body='.length);}
  return {body};
 });
 const input={action:'deviate',requestId:randomUUID(),assignmentId:a.id,expectedRevision:a.revision,fact:'The response changed.',choice:'Keep the receipt.',undo:'Restore the field.'};
 f.work.mutate(input,{kind:'agent',sessionId:a.sessionId,ref:'synthetic-deviation'});
 const sync=new TicketSync(f.db,async()=>{
  const work=projectWork(f.snapshot,f.work.list(),[],f.now());work.tickets[0].deviations=f.work.deviations();return {snapshot:f.snapshot,work};
 },id=>f.work.deliveries(id),f.move,{...f.writes,appendDeviation:source.appendDeviation.bind(source)},f.now);
 try{
  await sync.sync();await sync.sync();
  assert.equal(f.work.deviations().length,1);assert.equal(f.work.deviations()[0].id,input.requestId);
  assert.equal((f.db.prepare('SELECT count(*) AS n FROM ticket_deviation_sync').get() as {n:number}).n,0);
  assert.equal(body,original);assert.equal(patches,0);
 }finally{f.db.close();}
});
