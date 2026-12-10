import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {BoardService} from '../server/service';
import {BoardStore} from '../server/store';
import {demoSnapshot} from '../server/demo';
import {TicketThread,threadCommentBody,threadMarker,THREAD_REPOST_AFTER_MS,type ThreadWrites} from '../server/ticket-thread';
import {ticketDocument} from '../scripts/ticket-question.mjs';
import {workTool} from '../scripts/work-tools.mjs';
import type {InputRequest} from '../shared/attention';

// #374: the ticket thread. Synthetic data only; GitHub is an in-memory fake that never reaches the network.

/** Issue comments by number, as GitHub keeps them; `lose` drops the reply of the next POST after it is stored. */
class FakeComments implements ThreadWrites {
 comments:{id:number;number:number;body:string}[]=[];posts=0;patches=0;lose=false;fail=false;private seq=100;
 async findStatusComment(_repo:string,number:number,marker:string){return this.comments.find(c=>c.number===number&&c.body.includes(marker))?.id??null;}
 async statusComment(_repo:string,number:number,marker:string,body:string,known:number|null){
  if(this.fail)throw Error('GitHub write failed');
  const id=known??await this.findStatusComment('',number,marker);
  if(id!==null){this.patches++;this.comments.find(c=>c.id===id)!.body=body;return id;}
  this.posts++;const c={id:this.seq++,number,body};this.comments.push(c);
  if(this.lose){this.lose=false;throw Error('Reply lost');}
  return c.id;
 }
}
const card=(over:Partial<InputRequest>={}):InputRequest=>({id:'input:card-1',revision:1,contentHash:'h',document:{schema:'board.question/1',format:'free',purpose:'decision',title:'Sample card title',ask:'Which sample layout?',
 ticket:{mode:'design',subject:'sample',goal:'g',answerUse:'u'}} as never,follows:null,origin:'board-tool',kind:'question',asker:{sessionId:'claude:11111111-1111-4111-8111-111111111111',attribution:'confirmed-transcript'},
 text:'Which sample layout?',context:null,options:[],allowText:true,askedAt:'2026-11-17T10:05:00.000Z',evidence:{source:'s',ref:'r',observedAt:'x'},closed:null,answer:null,waitingClient:null,routes:[],
 ticketId:'github:I_1',assignmentId:null,...over} as InputRequest);

test('thread store: comments are idempotent, a card is copied once with his answer, a private card keeps no text, ends close it in time order',()=>{
 let clock=Date.parse('2026-11-17T10:00:00.000Z');const now=()=>new Date(clock+=60_000).toISOString();
 const thread=new TicketThread(new DatabaseSync(':memory:'),now);
 const spec={action:'comment' as const,requestId:randomUUID(),ticket:'x#1',kind:'spec' as const,text:'A sample spec note before the start.'};
 const first=thread.comment(spec,'claude:a',`github:I_1`,true);
 assert.equal(first.created,true);
 assert.equal(thread.comment(spec,'claude:a','github:I_1',true).created,false,'the same request again adds nothing');
 assert.throws(()=>thread.comment({...spec,text:'Other words'},'claude:a','github:I_1',true),/WORK_REQUEST_CONFLICT/);
 // The card path: asked twice (a retry) adds one entry.
 thread.asked(card());thread.asked(card());
 const answered=card({answer:{rendered:'The sample answer.',savedAt:'2026-11-17T10:30:00.000Z'} as never});
 thread.changed(answered);
 thread.asked(card({id:'input:card-2',askedAt:'2026-11-17T10:06:00.000Z',document:{...card().document!,ticket:{...card().document!.ticket!,private:true}}}));
 thread.comment({action:'comment',requestId:randomUUID(),ticket:'x#1',kind:'progress',text:'Half of the sample is done.'},'claude:a','github:I_1',true);
 const entries=thread.list('github:I_1',[{id:'as-1',ticketId:'github:I_1',sessionId:'claude:a',lifecycle:'ended',endedAt:'2026-11-17T23:00:00.000Z',result:{summary:'Sample delivered.',prs:[]}} as never],id=>id??'Owner');
 assert.deepEqual(entries.map(e=>e.kind),['spec','progress','question','question','end']);
 assert.deepEqual(entries.map(e=>e.at),[...entries.map(e=>e.at)].sort(),'time order');
 const q=entries[2].question!;
 assert.equal(q.answer?.text,'The sample answer.');assert.equal(q.status,'answered');
 const secret=entries[3];
 assert.equal(secret.text,null);assert.equal(secret.question?.title,null);assert.equal(secret.question?.private,true);
 const body=threadCommentBody(secret,{card:id=>`/inbox/${id}`,item:'/work/item/x'});
 assert.ok(!body.includes('Which sample layout')&&!body.includes('Sample card title'),'a private card never carries its text');
 assert.match(body,/Private question/);assert.match(body,/\/inbox\/input:card-2/);
 assert.equal(entries.at(-1)!.text,'Sample delivered.');
 // A card on no ticket is never copied.
 thread.asked(card({id:'input:card-3',ticketId:null}));
 assert.equal(thread.list('github:I_1',[],String).length,4);
});

test('GitHub mirror: one comment per entry, a lost reply never doubles it, his answer edits the same comment, local entries stay on the Board',async()=>{
 let clock=Date.parse('2026-11-17T10:00:00.000Z');const now=()=>new Date(clock).toISOString();
 const thread=new TicketThread(new DatabaseSync(':memory:'),now),gh=new FakeComments();
 const view=(id:string)=>thread.list('github:I_1',[],String).find(e=>e.id===id);
 const body=(e:Parameters<typeof threadCommentBody>[0])=>threadCommentBody(e,{card:id=>`/inbox/${id}`,item:'/work/item/github:I_1'});
 const mirror=()=>thread.mirror('github:I_1','example/sample',1,gh,body,view);
 thread.comment({action:'comment',requestId:randomUUID(),ticket:'x',kind:'progress',text:'Sample progress.'},'claude:a','github:I_1',true);
 thread.comment({action:'comment',requestId:randomUUID(),ticket:'x',kind:'progress',text:'Local only.'},'claude:a','local:L',false);
 thread.asked(card());
 gh.lose=true;
 await mirror();
 assert.equal(gh.posts,2);assert.equal(gh.comments.length,2);
 // The lost reply: the next pass looks the marker up and finds it; nothing is posted again.
 clock+=1000;await mirror();await mirror();
 assert.equal(gh.posts,2,'a retry never posts twice');assert.equal(gh.comments.length,2);
 assert.ok(gh.comments.every(c=>/<!-- master-board:thread /.test(c.body)));
 assert.deepEqual(thread.mirrorTickets(),[],'nothing left to write');
 // His answer edits the question's own comment.
 thread.changed(card({answer:{rendered:'Use the sample grid.',savedAt:'2026-11-17T10:40:00.000Z'} as never}));
 assert.deepEqual(thread.mirrorTickets(),['github:I_1']);
 await mirror();
 assert.equal(gh.posts,2);assert.equal(gh.patches,1);
 assert.match(gh.comments.find(c=>c.body.includes(threadMarker('question:input:card-1')))!.body,/Answer from Owner[\s\S]*Use the sample grid\./);
 // A failed post with no comment on GitHub is posted again only after the wait.
 thread.comment({action:'comment',requestId:randomUUID(),ticket:'x',kind:'spec',text:'Sample spec.'},'claude:a','github:I_1',true);
 gh.fail=true;await mirror();gh.fail=false;
 await mirror();assert.equal(gh.comments.length,2,'waits before a second post');
 clock+=THREAD_REPOST_AFTER_MS+1;await mirror();
 assert.equal(gh.comments.length,3);
 assert.equal(thread.list('local:L',[],String)[0].mirror.state,'board');
});

const parent='44444444-4444-4444-8444-444444444444',peer='55555555-5555-4555-8555-555555555555',stranger='66666666-6666-4666-8666-666666666666';
test('board_work comment: a progress line and a message to an agent of the ticket, delivered to its mailbox once; a card on the ticket copies itself',async()=>{
 const home=await mkdtemp(join(tmpdir(),'ticket-thread-')),store=new BoardStore(':memory:');
 const service=new BoardService({home,dataDir:home,port:0,demo:false,config:{sessionRoots:[]}} as never,store);
 const snapshot=demoSnapshot(),ticket={...snapshot.tickets[0],id:'local:T',source:'local' as const,repository:null,number:null};
 snapshot.tickets=[ticket];snapshot.sessions=[parent,peer,stranger].map(id=>({...snapshot.sessions[0],id:'codex:'+id,nativeId:id,provider:'codex' as const,title:`Sample agent ${id.slice(0,4)}`}));snapshot.inputRequests=[];snapshot.threads=[];
 service.snapshot=async()=>snapshot;
 const caller=(id:string)=>({sessionId:'codex:'+id,parent:id,toolUseId:'tool-'+id,attribution:'confirmed-transcript' as const});
 try{
  for(const id of [parent,peer])await service.mutateNativeWork(caller(id),{action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:ticket.id});
  const progress={action:'comment',requestId:randomUUID(),ticket:ticket.id,kind:'progress',text:'Sample progress line.'};
  const receipt=await service.applyNativeWorkCall(caller(parent),progress) as {entry:{kind:string};github:string};
  assert.equal(receipt.entry.kind,'progress');assert.equal(receipt.github,'Board only');
  await service.applyNativeWorkCall(caller(parent),progress);
  // A message: only to another agent with an assignment on the ticket.
  await assert.rejects(service.applyNativeWorkCall(caller(parent),{action:'comment',requestId:randomUUID(),ticket:ticket.id,kind:'message',text:'Hello',to:'codex:'+stranger}),/WORK_THREAD_RECIPIENT/);
  await assert.rejects(service.applyNativeWorkCall(caller(parent),{action:'comment',requestId:randomUUID(),ticket:ticket.id,kind:'message',text:'Hello'}),/WORK_THREAD_RECIPIENT/);
  await service.applyNativeWorkCall(caller(parent),{action:'comment',requestId:randomUUID(),ticket:ticket.id,kind:'message',text:'Please check the sample test.',to:'codex:'+peer});
  const mail=await service.applyInputOperation('mailbox',{},caller(peer),()=>{}) as {ticketMessages?:{text:string;link:string;ticketId:string}[]};
  assert.equal(mail.ticketMessages?.length,1);
  assert.equal(mail.ticketMessages![0].text,'Please check the sample test.');
  assert.equal(mail.ticketMessages![0].link,`http://127.0.0.1:0/work/item/${encodeURIComponent(ticket.id)}`);
  const again=await service.applyInputOperation('mailbox',{},caller(peer),()=>{}) as {ticketMessages?:unknown[]};
  assert.equal(again.ticketMessages,undefined,'read once');
  // The card path: a ticket card names the ticket; the Board copies it, and his answer, with no agent call.
  service.work.observeTickets(snapshot.tickets);
  const asked=service.attention.ask(caller(parent),{requestId:randomUUID(),document:ticketDocument({stakes:'blocker',mode:'design',subject:'sample',title:'Sample choice',goal:'A sample goal.',answerUse:'Apply it.',ask:'Grid or list?',ticket:ticket.id})});
  assert.equal(asked.ticketId,ticket.id);
  service.attention.answer(asked.id,{requestId:randomUUID(),revision:asked.revision,contentHash:asked.contentHash,route:'tool-response',text:'Grid.'} as never);
  const view=await service.ticketThread(ticket.id);
  assert.deepEqual(view.entries.map(e=>e.kind),['progress','message','question']);
  const q=view.entries[2];
  assert.equal(q.question?.answer?.text,'Grid.');assert.equal(q.text,'Grid or list?');assert.equal(q.author.name,`Sample agent ${parent.slice(0,4)}`);
  assert.equal(view.entries[1].to?.sessionId,'codex:'+peer);assert.ok(view.entries[1].to?.readAt);
 }finally{service.workDelivery.stop();service.inputDelivery.stop();service.channel.stop();store.close();await rm(home,{recursive:true,force:true});}
});

test('board_work schema: the comment action and a private ticket card field',()=>{
 const comment=(workTool.inputSchema.oneOf as {properties:{action?:{const?:string}};required:string[]}[]).find(v=>v.properties.action?.const==='comment')!;
 assert.deepEqual(comment.required,['action','requestId','ticket','kind','text']);
 const doc=ticketDocument({stakes:'blocker',mode:'design',subject:'sample',title:'Sample',goal:'g',answerUse:'u',ask:'Yes?',ticket:'x#1',private:true});
 assert.equal(doc.ticket?.private,true);
 assert.throws(()=>ticketDocument({stakes:'blocker',mode:'design',subject:'sample',title:'Sample',goal:'g',answerUse:'u',ask:'Yes?',private:'yes'}),/private/);
});

test('board_work comment goes through the same caller proof as every board_work call',async()=>{
 const {WorkDelivery}=await import('../server/work-delivery');
 const applied:unknown[]=[];
 const delivery=new WorkDelivery(new DatabaseSync(':memory:'),'/nonexistent',async(_caller,input)=>{applied.push(input);return {entry:{id:'x'}};},
  async(_home,_identity,expect)=>{assert.deepEqual(expect?.tools,['board_work']);return {sessionId:'claude:'+parent,parent,toolUseId:'t',attribution:'confirmed-transcript'};},Date.now,false);
 const input={action:'comment',requestId:randomUUID(),ticket:'x#1',kind:'progress',text:'Sample progress.'};
 const result=await delivery.submit({provider:'claude',parentSessionId:parent,toolUseId:'t'},input,()=>{});
 assert.equal(result.status,'applied');assert.deepEqual(applied,[input]);
 // The same request again applies nothing more.
 await delivery.submit({provider:'claude',parentSessionId:parent,toolUseId:'t'},input,()=>{});
 assert.equal(applied.length,1);
 delivery.stop();
});
