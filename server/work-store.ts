import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import type {Ticket} from '../shared/contracts';
import type {WorkActor,WorkAssignment,WorkDeviation,WorkToolsVersion,WorkDelivery,WorkEvidence,WorkMutation,WorkReceipt,WorkValidation,WorkVerdict,WorkWaitDeclaration} from '../shared/work';

export class WorkError extends Error {constructor(readonly code:string,readonly status:400|403|404|409=409,readonly detail?:string){super(detail?`${code}: ${detail}`:code);}}
const PR_URL=/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;
const proofLink=z.string().max(2000).refine(value=>{
 if(/^\/artifacts\/[\w.-]+(?:#[\w.-]+)?$/.test(value))return true;
 try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password;}catch{return false;}
});
/** #508 B: who validates a delivery. `owner` needs `look`: one line on what Owner must look at. */
const validation=z.object({by:z.enum(['owner','agent']),look:z.string().trim().min(1).max(200).optional()}).strict();
export const WORK_LOOK_MISSING_MESSAGE='WORK_VALIDATION_LOOK_MISSING: validation.by owner needs look, one line (200 characters at most) on what Owner must look at, with a Board link when one exists.';
export const WORK_CHECKS_MISSING_MESSAGE='WORK_VALIDATE_CHECKS_MISSING: give checks with at least one {check, result}: what you checked on the installed Board and what you saw. A link to the pull request alone is not a proof of the installed result.';
const id=z.string().uuid(),revision=z.number().int().nonnegative(),text=z.string().trim().min(1).max(250);
export const WorkSessionId=z.string().regex(/^(?:claude|codex|gemini):[a-f0-9-]{36}(?::agent:[a-z0-9_-]{1,80})?$/i);
const base={requestId:id,assignmentId:id,expectedRevision:revision,sessionId:WorkSessionId.optional()};
const estimate={eta:z.string().datetime({offset:true}).nullable().optional(),note:z.string().trim().min(1).max(300).optional()};
export const WorkMutationSchema=z.discriminatedUnion('action',[
 z.object({...base,...estimate,action:z.literal('start'),creatorRunMode:z.enum(['direct','subagent']).optional(),ticket:text,role:z.enum(['implementer','reviewer','coordinator','unknown']).optional(),reviews:id.optional(),replaces:z.object({assignmentId:id,expectedRevision:revision}).strict().optional()}).strict(),
 z.object({...base,...estimate,action:z.literal('declare'),state:z.enum(['working','waiting-agent','blocked','idle']),reason:z.string().trim().min(1).max(300).optional(),waitingOn:z.object({sessionId:WorkSessionId,assignmentId:id.optional(),requestId:text.optional()}).strict().optional()}).strict(),
 z.object({...base,action:z.literal('end'),endReason:z.enum(['completed','unassigned','cancelled']).optional(),
  result:z.object({summary:z.string().trim().min(1).max(600),prs:z.array(z.string().regex(PR_URL)).max(10).optional(),delivered:z.boolean().optional(),proof:z.array(proofLink).max(10).optional(),validation:validation.optional()}).strict().optional()}).strict(),
 z.object({...base,action:z.literal('deviate'),fact:z.string().trim().min(1).max(300),choice:z.string().trim().min(1).max(300),undo:z.string().trim().min(1).max(300),important:z.boolean().optional()}).strict(),
 z.object({...base,action:z.literal('deliver'),summary:z.string().trim().min(1).max(600),prs:z.array(z.string().regex(PR_URL)).max(10).optional(),validation:validation.optional()}).strict(),
]).superRefine((v,ctx)=>{
 const asked=v.action==='deliver'?v.validation:v.action==='end'?v.result?.validation:undefined;
 if(asked?.by==='owner'&&!asked.look)ctx.addIssue({code:'custom',message:WORK_LOOK_MISSING_MESSAGE});
 if(v.action==='start'&&v.reviews&&v.role!=='reviewer')ctx.addIssue({code:'custom',message:'WORK_REVIEW_ROLE'});
 if(v.action==='declare'&&((v.state==='blocked'&&!v.reason)||(v.state==='waiting-agent'&&!v.waitingOn)||(v.state!=='waiting-agent'&&v.waitingOn)))ctx.addIssue({code:'custom',message:'WORK_DECLARATION_FIELDS'});
});

/** #508 B: a reviewer or the coordinator records the result of the acceptance checks for a delivery marked `agent`. Names the ticket or the caller's own assignment. */
export const WorkValidateSchema=z.object({
 action:z.literal('validate'),requestId:id,ticket:text.optional(),assignmentId:id.optional(),
 verdict:z.enum(['pass','fail']),summary:z.string().trim().min(1).max(600),proof:z.array(proofLink).min(1).max(10),
 checks:z.array(z.object({check:z.string().trim().min(1).max(300),result:z.string().trim().min(1).max(300)}).strict()).max(30).optional(),
}).strict().superRefine((v,ctx)=>{
 if(!v.checks?.length)ctx.addIssue({code:'custom',message:WORK_CHECKS_MISSING_MESSAGE});
 if(Boolean(v.ticket)===Boolean(v.assignmentId))ctx.addIssue({code:'custom',message:'WORK_VALIDATE_TARGET: name the ticket or your own assignmentId, not both.'});
});
export type WorkValidate=z.infer<typeof WorkValidateSchema>;

export function ticketReferences(ticket:Pick<Ticket,'id'|'url'|'aliases'|'repository'|'number'>):string[]{
 return [...new Set([ticket.id,...ticket.aliases??[],...ticket.url?[ticket.url]:[],...(ticket.repository&&ticket.number!==null?[`${ticket.repository}#${ticket.number}`,`${ticket.repository.split('/').at(-1)}#${ticket.number}`]:[])])];
}
export function resolveWorkTicket(reference:string,tickets:Ticket[]):Ticket {
 const exact=tickets.filter(t=>t.id===reference||t.aliases?.includes(reference)||t.url===reference);
 const matches=exact.length?exact:tickets.filter(t=>ticketReferences(t).some(r=>r===reference||/^[^:#]+#\d+$/.test(r)&&r.toLowerCase()===reference.toLowerCase()));
 const unique=[...new Map(matches.map(t=>[t.id,t])).values()];
 if(unique.length!==1)throw new WorkError(unique.length?'WORK_TICKET_AMBIGUOUS':'WORK_TICKET_NOT_FOUND',unique.length?409:404);
 return unique[0];
}

export class WorkStore {
 private tickets:Ticket[]=[];
 /** Claims that a later turn ended. The assignment keeps its declaration unchanged. */
 claimEnds(){return new Map((this.db.prepare('SELECT key,evidence FROM work_claim_ends').all() as {key:string;evidence:string}[]).map(row=>[row.key,JSON.parse(row.evidence) as WorkEvidence]));}
 noteClaimEnd(key:string,evidence:WorkEvidence){this.db.prepare('INSERT OR IGNORE INTO work_claim_ends VALUES(?,?)').run(key,JSON.stringify(evidence));}
 constructor(readonly db:DatabaseSync,private now=()=>new Date().toISOString()){
  db.exec(`CREATE TABLE IF NOT EXISTS work_assignments(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,ticket_id TEXT NOT NULL,lifecycle TEXT NOT NULL,payload TEXT NOT NULL);
   DROP INDEX IF EXISTS work_one_active_assignment;
   CREATE UNIQUE INDEX IF NOT EXISTS work_one_active_ticket ON work_assignments(session_id,ticket_id) WHERE lifecycle='active';
   CREATE INDEX IF NOT EXISTS work_ticket ON work_assignments(ticket_id);
   CREATE TABLE IF NOT EXISTS work_claim_ends(key TEXT PRIMARY KEY,evidence TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS work_receipts(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,payload TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS work_events(id INTEGER PRIMARY KEY,assignment_id TEXT NOT NULL,payload TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS work_wait_declarations(id TEXT PRIMARY KEY,assignment_id TEXT NOT NULL,session_id TEXT NOT NULL,ticket_id TEXT NOT NULL,state TEXT NOT NULL,waits_on TEXT,reason TEXT,started_at TEXT NOT NULL,ended_at TEXT,declared_by TEXT,evidence TEXT NOT NULL);
   CREATE UNIQUE INDEX IF NOT EXISTS work_one_open_wait ON work_wait_declarations(assignment_id) WHERE ended_at IS NULL;
   CREATE TABLE IF NOT EXISTS work_deviations(id TEXT PRIMARY KEY,ticket_id TEXT NOT NULL,assignment_id TEXT NOT NULL,session_id TEXT NOT NULL,at TEXT NOT NULL,payload TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS work_deviations_ticket ON work_deviations(ticket_id,at);
   CREATE TABLE IF NOT EXISTS work_tools_versions(session_id TEXT PRIMARY KEY,version TEXT,observed_at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS work_ticket_deliveries(id TEXT PRIMARY KEY,ticket_id TEXT NOT NULL,payload TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS work_delivery_lanes(delivery_id TEXT PRIMARY KEY,lane TEXT);
   CREATE TABLE IF NOT EXISTS work_delivery_verdicts(id TEXT PRIMARY KEY,delivery_id TEXT NOT NULL UNIQUE,ticket_id TEXT NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS work_events_assignment ON work_events(assignment_id);
   CREATE INDEX IF NOT EXISTS work_ticket_deliveries_ticket ON work_ticket_deliveries(ticket_id);`);
  this.recordDeclarers();
 }
 /** Declarations stored before `declaredBy` existed: the event that first carried the declaration records its actor. */
 private recordDeclarers(){
  for(const row of this.db.prepare("SELECT id,payload FROM work_assignments WHERE json_extract(payload,'$.declaration') IS NOT NULL AND json_extract(payload,'$.declaration.declaredBy') IS NULL").all() as {id:string;payload:string}[]){
   const a=JSON.parse(row.payload) as WorkAssignment;
   const event=this.db.prepare("SELECT payload FROM work_events WHERE assignment_id=? AND json_extract(payload,'$.assignment.declaration.since')=? ORDER BY id LIMIT 1").get(a.id,a.declaration!.since) as {payload:string}|undefined;
   if(!event)continue;
   const {actor}=JSON.parse(event.payload) as {actor:WorkActor};
   this.db.prepare('UPDATE work_assignments SET payload=? WHERE id=?').run(JSON.stringify({...a,declaration:{...a.declaration,declaredBy:{kind:actor.kind,sessionId:actor.sessionId}}}),a.id);
  }
 }
 /** Explicit ticket deliveries, oldest first. Only `end` with delivered=true or `deliver` creates one. */
 deliveries(ticketId?:string):WorkDelivery[]{
  const verdicts=new Map((this.db.prepare(`SELECT delivery_id,payload FROM work_delivery_verdicts${ticketId?' WHERE ticket_id=?':''}`).all(...(ticketId?[ticketId]:[])) as {delivery_id:string;payload:string}[]).map(r=>[r.delivery_id,JSON.parse(r.payload) as WorkVerdict]));
  const lanes=new Map((this.db.prepare('SELECT delivery_id,lane FROM work_delivery_lanes').all() as {delivery_id:string;lane:string|null}[]).map(r=>[r.delivery_id,r.lane]));
  // A record from before #508 B has no `validation`: it was always for Owner.
  return (this.db.prepare(`SELECT payload FROM work_ticket_deliveries${ticketId?' WHERE ticket_id=?':''} ORDER BY rowid`).all(...(ticketId?[ticketId]:[])) as {payload:string}[]).map(r=>{
   const d=JSON.parse(r.payload) as WorkDelivery,verdict=verdicts.get(d.requestId);
   return {...d,validation:d.validation??{by:'owner'},...(verdict?{verdict}:{}),...(lanes.has(d.requestId)?{lane:lanes.get(d.requestId)}:{})};
  });
 }
 /** All deliveries grouped by ticketId in 3 queries instead of 3×N queries. */
 deliveriesByTicket():Map<string,WorkDelivery[]>{
  const map=new Map<string,WorkDelivery[]>();
  for(const d of this.deliveries()){
   const list=map.get(d.ticketId);if(list)list.push(d);else map.set(d.ticketId,[d]);
  }
  return map;
 }
 /** The ticket's Board lane when the delivery was made, to tell later that the ticket moved. */
 noteDeliveryLane(deliveryId:string,lane:string|null){this.db.prepare('INSERT OR IGNORE INTO work_delivery_lanes VALUES(?,?)').run(deliveryId,lane);}
 /**
  * #508 B: records an agent's verdict on the ticket's latest delivery. Only a session with a reviewer or coordinator assignment on
  * the ticket may, never the one that built it, and only for a delivery marked `agent`. One verdict per delivery; a retry returns it.
  */
 validate(input:WorkValidate,sessionId:string,ticketId:string,at:{openCards:string[];lane:string|null}={openCards:[],lane:null}):{delivery:WorkDelivery;verdict:WorkVerdict;created:boolean}{
  const fingerprint=createHash('sha256').update(JSON.stringify([sessionId,ticketId,input])).digest('hex');
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const prior=this.db.prepare('SELECT fingerprint,payload,delivery_id FROM work_delivery_verdicts WHERE id=?').get(input.requestId) as {fingerprint:string;payload:string;delivery_id:string}|undefined;
   if(prior){
    if(prior.fingerprint!==fingerprint)throw new WorkError('WORK_REQUEST_CONFLICT');
    this.db.exec('COMMIT');return {delivery:this.deliveries(ticketId).find(d=>d.requestId===prior.delivery_id)!,verdict:JSON.parse(prior.payload),created:false};
   }
   const mine=this.list().filter(a=>a.ticketId===ticketId&&a.sessionId===sessionId);
   const holder=mine.find(a=>a.role==='reviewer'||a.role==='coordinator');
   if(!holder)throw new WorkError('WORK_VALIDATE_NOT_ALLOWED',403,'Only a reviewer or the coordinator of this ticket may validate. Start a reviewer assignment on it first.');
   if(input.assignmentId&&!mine.some(a=>a.id===input.assignmentId))throw new WorkError('WORK_VALIDATE_NOT_ALLOWED',403,'The assignment is not yours on this ticket.');
   const last=this.deliveries(ticketId).at(-1);
   if(!last)throw new WorkError('WORK_VALIDATE_NO_DELIVERY',404,'This ticket has no delivery to validate.');
   // Never your own build: the session that delivered it, or one that implemented on this ticket.
   if(last.sessionId===sessionId||mine.some(a=>a.role==='implementer'))throw new WorkError('WORK_VALIDATE_OWN_WORK',403,'An agent never validates its own build. Ask a reviewer or the coordinator.');
   if(last.validation?.by!=='agent')throw new WorkError('WORK_VALIDATE_OWNER_ONLY',409,'This delivery is marked owner: only Owner validates it.');
   if(last.verdict)throw new WorkError('WORK_VALIDATE_ALREADY',409,`This delivery already has a ${last.verdict.verdict} verdict.`);
   // A pass closes the ticket, so it holds to the rules of a delivery and to the ticket still waiting on this very delivery.
   if(input.verdict==='pass'){
    const others=this.list().filter(o=>o.ticketId===ticketId&&o.lifecycle==='active'&&o.role!=='coordinator'&&o.sessionId!==sessionId);
    const blockers=[...others.map(o=>`assignment ${o.id} (${o.role}) is still active`),...at.openCards.map(c=>`card ${c} is still open`)];
    if(blockers.length)throw new WorkError('WORK_DELIVERY_BLOCKED',409,blockers.join('; '));
    const resumed=this.list().some(o=>o.ticketId===ticketId&&o.createdAt>last.at&&(o.role==='implementer'||o.role==='unknown'));
    if(resumed||(last.lane!==undefined&&at.lane!==null&&last.lane!==null&&last.lane!==at.lane))
     throw new WorkError('WORK_VALIDATE_STALE',409,"This delivery is no longer the ticket's current state: work resumed or it was sent back.");
   }
   const verdict:WorkVerdict={requestId:input.requestId,verdict:input.verdict,summary:input.summary,proof:[...new Set(input.proof)],...(input.checks?{checks:input.checks}:{}),sessionId,assignmentId:holder.id,at:this.now()};
   this.db.prepare('INSERT INTO work_delivery_verdicts VALUES(?,?,?,?,?)').run(input.requestId,last.requestId,ticketId,fingerprint,JSON.stringify(verdict));
   this.db.exec('COMMIT');return {delivery:{...last,verdict},verdict,created:true};
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 /** A delivery hands the whole ticket to Owner, so nothing else may still be working on it or waiting for him. */
 private deliveryBlockers(a:WorkAssignment,openCards:string[]):string[]{
  const others=(this.db.prepare("SELECT payload FROM work_assignments WHERE ticket_id=? AND lifecycle='active' AND id<>?").all(a.ticketId,a.id) as {payload:string}[]).map(r=>JSON.parse(r.payload) as WorkAssignment).filter(o=>o.role!=='coordinator');
  return [...others.map(o=>`assignment ${o.id} (${o.role}) is still active`),...openCards.map(id=>`card ${id} is still open`)];
 }
 creatorAssignment(ticketId: string): WorkAssignment | null {
  const row = this.db.prepare("SELECT payload FROM work_assignments WHERE ticket_id=? AND json_extract(payload,'$.creatorRunMode') IS NOT NULL ORDER BY rowid DESC LIMIT 1").get(ticketId);
  return row ? JSON.parse(String(row.payload)) : null;
 }
 list():WorkAssignment[]{return (this.db.prepare('SELECT payload FROM work_assignments ORDER BY rowid DESC').all() as {payload:string}[]).map(r=>JSON.parse(r.payload));}
 /** Every recorded revision of the assignments still active or ended after `since`, oldest first (Today's agent lane). */
 eventsSince(since:string):{at:string;assignment:WorkAssignment}[]{
  return (this.db.prepare("SELECT e.payload FROM work_events e JOIN work_assignments a ON a.id=e.assignment_id WHERE a.lifecycle='active' OR json_extract(a.payload,'$.endedAt')>=? ORDER BY e.id").all(since) as {payload:string}[])
   .map(r=>{const event=JSON.parse(r.payload) as {at:string;assignment:WorkAssignment};return {at:event.at,assignment:event.assignment};});
 }
 /** New declarations only. Historical text and current assignments are never backfilled. */
 waitHistory():WorkWaitDeclaration[]{return (this.db.prepare('SELECT * FROM work_wait_declarations ORDER BY rowid').all() as unknown as {id:string;assignment_id:string;session_id:string;ticket_id:string;state:WorkWaitDeclaration['state'];waits_on:string|null;reason:string|null;started_at:string;ended_at:string|null;declared_by:string|null;evidence:string}[]).map(r=>({id:r.id,assignmentId:r.assignment_id,sessionId:r.session_id,ticketId:r.ticket_id,state:r.state,waitsOn:r.waits_on?JSON.parse(r.waits_on):null,reason:r.reason,startedAt:r.started_at,endedAt:r.ended_at,declaredBy:r.declared_by?JSON.parse(r.declared_by):undefined,evidence:JSON.parse(r.evidence)}));}
 private closeWait(assignmentId:string,at:string){this.db.prepare('UPDATE work_wait_declarations SET ended_at=? WHERE assignment_id=? AND ended_at IS NULL').run(at,assignmentId);}
 get(id:string):WorkAssignment{const r=this.db.prepare('SELECT payload FROM work_assignments WHERE id=?').get(id) as {payload:string}|undefined;if(!r)throw new WorkError('WORK_ASSIGNMENT_NOT_FOUND',404);return JSON.parse(r.payload);}
 /** Every active assignment of a session, most recent first. Only a coordinator holds more than one. */
 actives(sessionId:string):WorkAssignment[]{return (this.db.prepare("SELECT payload FROM work_assignments WHERE session_id=? AND lifecycle='active' ORDER BY rowid DESC").all(sessionId) as {payload:string}[]).map(r=>JSON.parse(r.payload));}
 /** The session's most recent active assignment. */
 active(sessionId:string):WorkAssignment|null{return this.actives(sessionId)[0]??null;}
 observeTickets(tickets:Ticket[]){this.tickets=tickets;}
 questionLink(sessionId:string,reference?:string):{assignmentId:string|null;ticketId:string|null}{
  const actives=this.actives(sessionId);
  if(reference&&this.tickets.length){try{const ticket=resolveWorkTicket(reference,this.tickets);return {ticketId:ticket.id,assignmentId:actives.find(a=>a.ticketId===ticket.id)?.id??null};}catch{return {ticketId:null,assignmentId:null};}}
  const active=reference?actives.find(a=>[a.ticketId,a.ticket.url,...a.ticket.aliases??[],`${a.ticket.repository}#${a.ticket.number}`].includes(reference)):undefined;
  return active?{assignmentId:active.id,ticketId:active.ticketId}:{assignmentId:null,ticketId:null};
 }
 private write(a:WorkAssignment,actor:WorkActor){
  this.db.prepare('INSERT INTO work_assignments VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET lifecycle=excluded.lifecycle,payload=excluded.payload').run(a.id,a.sessionId,a.ticketId,a.lifecycle,JSON.stringify(a));
  this.db.prepare('INSERT INTO work_events(assignment_id,payload) VALUES(?,?)').run(a.id,JSON.stringify({revision:a.revision,at:a.updatedAt,actor,assignment:a}));
 }
 deviations(ticketId?:string):WorkDeviation[]{return (this.db.prepare(`SELECT payload FROM work_deviations${ticketId?' WHERE ticket_id=?':''} ORDER BY at DESC,rowid DESC`).all(...(ticketId?[ticketId]:[])) as {payload:string}[]).map(r=>JSON.parse(r.payload));}
 /** All deviations grouped by ticketId in one query instead of N queries. */
 deviationsByTicket():Map<string,WorkDeviation[]>{
  const map=new Map<string,WorkDeviation[]>();
  for(const row of this.db.prepare('SELECT ticket_id,payload FROM work_deviations ORDER BY at DESC,rowid DESC').all() as {ticket_id:string;payload:string}[]){
   const d=JSON.parse(row.payload) as WorkDeviation;
   const list=map.get(row.ticket_id);if(list)list.push(d);else map.set(row.ticket_id,[d]);
  }
  return map;
 }
 noteTools(sessionId:string,version:string|null){this.db.prepare('INSERT INTO work_tools_versions VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET version=excluded.version,observed_at=excluded.observed_at').run(sessionId,version,this.now());}
 tools(sessionId:string,installed:string):WorkToolsVersion|undefined{
  const r=this.db.prepare('SELECT version,observed_at FROM work_tools_versions WHERE session_id=?').get(sessionId) as {version:string|null;observed_at:string}|undefined;
  if(!r)return;
  const parts=(v:string)=>v.split('.').map(Number),old=r.version===null||parts(r.version).some((v,i)=>v<parts(installed)[i]&&parts(r.version!).slice(0,i).every((n,j)=>n===parts(installed)[j]));
  return {version:r.version,installed,outdated:old,observedAt:r.observed_at};
 }
 /** All known tool versions in one query instead of per-agent queries. */
 allTools(installed:string):Map<string,WorkToolsVersion>{
  const installedParts=installed.split('.').map(Number);
  const map=new Map<string,WorkToolsVersion>();
  for(const r of this.db.prepare('SELECT session_id,version,observed_at FROM work_tools_versions').all() as {session_id:string;version:string|null;observed_at:string}[]){
   const parts=r.version===null?null:r.version.split('.').map(Number);
   const old=parts===null||parts.some((v,i)=>v<installedParts[i]&&parts.slice(0,i).every((n,j)=>n===installedParts[j]));
   map.set(r.session_id,{version:r.version,installed,outdated:old,observedAt:r.observed_at});
  }
  return map;
 }
 mutate(raw:unknown,actor:WorkActor,ticket?:Ticket,openCards:string[]=[],card?:(deviation:WorkDeviation)=>string):WorkReceipt{
  const input=WorkMutationSchema.parse(raw) as WorkMutation;
  if(actor.kind==='human'&&(input.action==='deviate'||'eta' in input||'note' in input))throw new WorkError('WORK_OWNER',403);
  const fingerprint=createHash('sha256').update(JSON.stringify([actor.kind,actor.sessionId,actor.childSessionId??null,input])).digest('hex');
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const prior=this.db.prepare('SELECT fingerprint,payload FROM work_receipts WHERE id=?').get(input.requestId) as {fingerprint:string;payload:string}|undefined;
   if(prior){if(prior.fingerprint!==fingerprint)throw new WorkError('WORK_REQUEST_CONFLICT');this.db.exec('COMMIT');return JSON.parse(prior.payload);}
   const at=this.now();let a:WorkAssignment,endedAssignment:WorkAssignment|null=null,deviation:WorkDeviation|undefined;
   const authorized=(sessionId:string)=>{if(actor.kind!=='human'&&sessionId!==actor.sessionId&&!(actor.kind==='coordinator'&&sessionId===actor.childSessionId))throw new WorkError('WORK_OWNER',403);};
   if(input.action==='start'){
    const sessionId=input.sessionId??actor.sessionId;if(!sessionId)throw new WorkError('WORK_SESSION_REQUIRED',400);WorkSessionId.parse(sessionId);authorized(sessionId);
    if(input.expectedRevision!==0||this.db.prepare('SELECT 1 FROM work_assignments WHERE id=?').get(input.assignmentId))throw new WorkError('WORK_STALE_REVISION');
    if(!ticket)throw new WorkError('WORK_TICKET_NOT_FOUND',404);
    if (input.creatorRunMode) {
      if (actor.sessionId !== sessionId || actor.kind === 'human') throw new WorkError('WORK_OWNER',403);
      const previousCreator = this.creatorAssignment(ticket.id);
      if (previousCreator && previousCreator.sessionId !== sessionId) throw new WorkError('WORK_OWNER',403);
    }
    const held=this.actives(sessionId),previous=input.replaces?held.find(h=>h.id===input.replaces!.assignmentId):undefined;
    if(input.replaces&&held.length&&(!previous||input.replaces.expectedRevision!==previous.revision))throw new WorkError('WORK_ACTIVE_ASSIGNMENT_CONFLICT');
    const kept=held.filter(h=>h!==previous);
    // One ticket per session, except a coordinator: it may hold one coordinator assignment per ticket it runs.
    if(kept.length&&!(input.role==='coordinator'&&kept.every(h=>h.role==='coordinator'&&h.ticketId!==ticket.id)))throw new WorkError('WORK_ACTIVE_ASSIGNMENT_CONFLICT');
    if(previous){
     endedAssignment={...previous,revision:previous.revision+1,lifecycle:'ended',updatedAt:at,endedAt:at,endReason:'switched',nextAssignmentId:input.assignmentId,updatedBy:{kind:actor.kind,sessionId:actor.sessionId}};this.closeWait(previous.id,at);this.write(endedAssignment,actor);
    }else if(input.replaces)throw new WorkError('WORK_STALE_REVISION');
    const {id,title,number,repository,url,aliases}=ticket;
    a={id:input.assignmentId,ticketId:id,sessionId,...(input.creatorRunMode ? {creatorRunMode:input.creatorRunMode} : {}),role:input.role??'unknown',revision:1,lifecycle:'active',ticket:{id,title,number,repository,url,...(aliases?{aliases}:{})},
     source:{kind:actor.kind==='human'?'human':actor.kind==='coordinator'?'delegation':'native-tool',actorSessionId:actor.sessionId,ref:actor.ref,...(actor.delegationEvidence?{delegationEvidence:actor.delegationEvidence}:{})},
     createdAt:at,updatedAt:at,endedAt:null,endReason:null,nextAssignmentId:null,declaration:null};
    if(input.reviews){
     const target=this.get(input.reviews);
     if(target.role!=='implementer'||target.ticketId!==id||target.sessionId===sessionId)throw new WorkError('WORK_REVIEW_TARGET',400);
     a.reviews={assignmentId:target.id,evidence:{source:'Explicit review target',ref:actor.ref,observedAt:at}};
    }
   }else{
    a=this.get(input.assignmentId);authorized(a.sessionId);
    if(input.sessionId&&input.sessionId!==a.sessionId)throw new WorkError('WORK_OWNER',403);
    if((a.lifecycle!=='active'&&input.action!=='deliver')||a.revision!==input.expectedRevision)throw new WorkError('WORK_STALE_REVISION');
    a={...a,revision:a.revision+1,updatedAt:at};
    if(input.action==='end'&&input.result?.delivered&&(input.endReason??'completed')!=='completed')throw new WorkError('WORK_DELIVERY_NOT_COMPLETED',400);
    const delivery=input.action==='deliver'?{summary:input.summary,prs:input.prs}:input.action==='end'&&input.result?.delivered?input.result:null;
    if(delivery){
     const blockers=this.deliveryBlockers(a,openCards);if(blockers.length)throw new WorkError('WORK_DELIVERY_BLOCKED',409,blockers.join('; '));
     const asked=input.action==='deliver'?input.validation:input.action==='end'?input.result?.validation:undefined;
     const validation:WorkValidation=asked?.by==='agent'?{by:'agent'}:{by:'owner',...(asked?.look?{look:asked.look}:{})};
     // #508 B: work he already had to validate never moves to an agent: after an owner delivery, or after an agent pass he sent back, the next one is his.
     if(validation.by==='agent'&&this.deliveries(a.ticketId).some(d=>(d.validation?.by??'owner')==='owner'||d.verdict?.verdict==='pass'))
      throw new WorkError('WORK_VALIDATION_OWNER_STAYS',409,'This ticket was delivered for his validation; a later delivery cannot move it to an agent.');
     const record:WorkDelivery={requestId:input.requestId,ticketId:a.ticketId,assignmentId:a.id,sessionId:a.sessionId,actor,at,summary:delivery.summary,prs:[...new Set(delivery.prs??[])],validation};
     this.db.prepare('INSERT INTO work_ticket_deliveries VALUES(?,?,?)').run(record.requestId,record.ticketId,JSON.stringify(record));
    }
    if(input.action==='deviate'){
     deviation={id:input.requestId,ticketId:a.ticketId,assignmentId:a.id,sessionId:actor.sessionId!,at,fact:input.fact,choice:input.choice,undo:input.undo,important:input.important??false,cardId:null};
     if(deviation.important){if(!card)throw new WorkError('WORK_DEVIATION_CARD_REQUIRED',400);deviation.cardId=card(deviation);}
     this.db.prepare('INSERT INTO work_deviations VALUES(?,?,?,?,?,?)').run(deviation.id,a.ticketId,a.id,a.sessionId,at,JSON.stringify(deviation));
    }
    else if(input.action==='deliver'){/* Recorded above; the assignment keeps its lifecycle. */}
    else if(input.action==='end'){
     this.closeWait(a.id,at);
     const endReason=input.endReason??'completed';
     a={...a,lifecycle:'ended',endedAt:at,endReason,result:input.result?{summary:input.result.summary,prs:[...new Set(input.result.prs??[])],delivered:input.result.delivered??false,
      ...(input.result.proof?{proof:[...new Set(input.result.proof)]}:{})}:null};
    }
    else{
     if(input.waitingOn?.sessionId===a.sessionId)throw new WorkError('WORK_SELF_WAIT',400);
     if(input.waitingOn?.assignmentId&&this.get(input.waitingOn.assignmentId).sessionId!==input.waitingOn.sessionId)throw new WorkError('WORK_WAIT_TARGET',400);
     a.declaration={state:input.state,reason:input.reason??null,waitingOn:input.waitingOn??null,since:at,evidence:{source:'Explicit work declaration',ref:actor.ref,observedAt:at},declaredBy:{kind:actor.kind,sessionId:actor.sessionId}};
     this.closeWait(a.id,at);
     if(input.state==='blocked'||input.state==='waiting-agent')this.db.prepare('INSERT INTO work_wait_declarations VALUES(?,?,?,?,?,?,?,?,NULL,?,?)').run(input.requestId,a.id,a.sessionId,a.ticketId,input.state,input.waitingOn?JSON.stringify(input.waitingOn):null,input.reason??null,at,JSON.stringify(a.declaration.declaredBy),JSON.stringify(a.declaration.evidence));
    }
   }
   if(input.action==='start'||input.action==='declare'){
    if(input.eta!==undefined)a.eta=input.eta;
    if(input.note)a.note={id:input.requestId,text:input.note,at};
   }
   if(input.action!=='deliver')a.updatedBy={kind:actor.kind,sessionId:actor.sessionId};
   this.write(a,actor);const result={requestId:input.requestId,assignment:a,endedAssignment,...(deviation?{deviation}:{})};
   this.db.prepare('INSERT INTO work_receipts VALUES(?,?,?)').run(input.requestId,fingerprint,JSON.stringify(result));this.db.exec('COMMIT');return result;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
}
