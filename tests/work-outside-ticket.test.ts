import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {OutsideTicketStore,outsideTicketCandidates,OUTSIDE_TICKET_NUDGE} from '../server/work-outside-ticket';
import {WorkStore} from '../server/work-store';
import {ticketStrip,type StripAgent} from '../src/lib/workStrip';
import type {Ticket} from '../shared/contracts';
import type {WorkActor,WorkSnapshot} from '../shared/work';

const S='claude:11111111-1111-4111-8111-111111111111';
const min=(n:number)=>n*60_000;
function clock(){let t=Date.parse('2026-11-15T09:00:00.000Z');return {now:()=>new Date(t).toISOString(),advance:(ms:number)=>{t+=ms;}};}
const working=(assigned=false)=>[{sessionId:S,working:true,assigned}];

test('one reminder after 10 minutes of observed work outside a ticket, then none for 2 hours',()=>{
 const db=new DatabaseSync(':memory:'),c=clock(),store=new OutsideTicketStore(db,c.now);
 try{
  store.observe(working());assert.equal(store.take(S,false),null);assert.deepEqual(store.list(),[]);
  c.advance(min(8));store.observe(working());assert.equal(store.take(S,false),null,'8 minutes is not enough');
  c.advance(min(2));store.observe(working());
  assert.equal(store.list().length,1,'the strip shows it after 10 minutes');
  assert.equal(store.take(S,false),OUTSIDE_TICKET_NUDGE);
  assert.equal(store.take(S,false),null,'delivered once');
  for(let i=0;i<50;i++){c.advance(min(2));store.observe(working());assert.equal(store.take(S,false),null,`no repeat at ${(i+1)*2} min`);}
  // 100 minutes after the reminder. 2 hours after it, a new one is held.
  for(let i=0;i<9;i++){c.advance(min(2));store.observe(working());assert.equal(store.take(S,false),null);}
  c.advance(min(2));store.observe(working());assert.equal(store.take(S,false),OUTSIDE_TICKET_NUDGE);
  assert.equal(store.list()[0].nudgedAt,c.now());
 }finally{db.close();}
});

test('an assignment, a pause or a later start cancels the held reminder',()=>{
 const db=new DatabaseSync(':memory:'),c=clock(),store=new OutsideTicketStore(db,c.now);
 try{
  store.observe(working());c.advance(min(10));store.observe(working());
  assert.equal(store.take(S,true),null,'the session started a ticket before delivery');
  assert.equal(store.take(S,false),null);
  // A pause of more than 10 minutes restarts the count.
  store.observe(working());c.advance(min(9));store.observe(working());
  c.advance(min(11));store.observe([]);c.advance(min(1));store.observe(working());
  assert.equal(store.take(S,false),null);assert.deepEqual(store.list(),[]);
  // Observed with a ticket: never reminded.
  for(let i=0;i<10;i++){c.advance(min(2));store.observe(working(true));}
  assert.equal(store.take(S,false),null);
 }finally{db.close();}
});

test('candidates skip sub-agents, Board jobs, exempt roles and expired observations',()=>{
 const at='2026-11-15T09:00:00.000Z',later='2026-11-15T09:05:00.000Z';
 const root={sessionId:S,name:'x',provider:'claude' as const};
 const session=(sessionId:string,name:string,expiresAt:string,extra:object={})=>({sessionId,name,provider:'claude' as const,parent:null,root,navigation:{} as never,tickets:[],artifacts:[],
  runtimeObservation:{sessionId,state:'working' as const,since:at,evidence:{source:'test',ref:'x',observedAt:at},expiresAt,reason:null},...extra});
 const view={sessions:[session(S,'Build',later),session('claude:2','Child',later,{parent:root}),session('claude:3','[MASTER_BOARD_NEWSROOM] edition',later),
  session('claude:4','Tutor',later),session('claude:5','Old',at)]} as unknown as WorkSnapshot;
 assert.deepEqual(outsideTicketCandidates(view,at,id=>id==='claude:4'),[{sessionId:S,working:true,assigned:false},{sessionId:'claude:5',working:false,assigned:false}]);
});

test('the Work strip gives an outside-ticket agent its own card and leaves it out of the count',()=>{
 const agent=(sessionId:string,outside:boolean):StripAgent=>({sessionId,name:sessionId,provider:'claude',state:'working',since:null,tickets:[],here:false,reason:null,paths:[],lastSeen:null,job:false,outside});
 const strip=ticketStrip([agent('a',true),agent('b',false)]);
 assert.deepEqual(strip.agents.map(a=>a.sessionId),['a']);assert.equal(strip.outsideWorking,1);
});

const actor:WorkActor={kind:'agent',sessionId:S,ref:'native-call'};
const ticket=(n:number):Ticket=>({id:`github:issue-org/repo-${n}`,externalId:null,number:n,title:`Task ${n}`,body:'',status:'Open',source:'github',url:`https://github.com/org/repo/issues/${n}`,repository:'org/repo',labels:[],assignees:[],updatedAt:null,threadIds:[]});
const start=(n:number,role:'coordinator'|'implementer')=>({action:'start' as const,requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:`org/repo#${n}`,role});

test('a coordinator holds one assignment per ticket; an implementer holds one',()=>{
 const db=new DatabaseSync(':memory:'),store=new WorkStore(db);
 try{
  const a=store.mutate(start(1,'coordinator'),actor,ticket(1)).assignment;
  const b=store.mutate(start(2,'coordinator'),actor,ticket(2)).assignment;
  assert.deepEqual(store.actives(S).map(x=>x.id).sort(),[a.id,b.id].sort());
  assert.throws(()=>store.mutate(start(1,'coordinator'),actor,ticket(1)),/WORK_ACTIVE_ASSIGNMENT_CONFLICT/,'same ticket twice');
  assert.throws(()=>store.mutate(start(3,'implementer'),actor,ticket(3)),/WORK_ACTIVE_ASSIGNMENT_CONFLICT/,'implementer beside coordinators');
  // A question names the matching ticket among several.
  store.observeTickets([ticket(1),ticket(2)]);
  assert.equal(store.questionLink(S,'org/repo#2').assignmentId,b.id);
  // Switch one coordinator ticket; the other stays.
  const c=start(3,'coordinator'),switched=store.mutate({...c,replaces:{assignmentId:a.id,expectedRevision:1}},actor,ticket(3));
  assert.equal(switched.endedAssignment?.id,a.id);assert.equal(store.actives(S).length,2);
  store.mutate({action:'end',requestId:randomUUID(),assignmentId:b.id,expectedRevision:1},actor);
  store.mutate({action:'end',requestId:randomUUID(),assignmentId:c.assignmentId,expectedRevision:1},actor);
  // Implementer first: no second assignment, even as coordinator.
  store.mutate(start(4,'implementer'),actor,ticket(4));
  assert.throws(()=>store.mutate(start(5,'coordinator'),actor,ticket(5)),/WORK_ACTIVE_ASSIGNMENT_CONFLICT/);
 }finally{db.close();}
});

test('a database with the old one-assignment index migrates',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(`CREATE TABLE work_assignments(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,ticket_id TEXT NOT NULL,lifecycle TEXT NOT NULL,payload TEXT NOT NULL);
   CREATE UNIQUE INDEX work_one_active_assignment ON work_assignments(session_id) WHERE lifecycle='active';`);
  const store=new WorkStore(db);
  store.mutate(start(1,'coordinator'),actor,ticket(1));store.mutate(start(2,'coordinator'),actor,ticket(2));
  assert.equal(store.actives(S).length,2);
 }finally{db.close();}
});
