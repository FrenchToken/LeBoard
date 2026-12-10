import type {DatabaseSync} from 'node:sqlite';
import type {WorkOutsideTicket,WorkSnapshot} from '../shared/work';
import {jobTag} from '../shared/work-areas';

/*
 * An agent that works without a ticket assignment (owner, 15 Nov 2026). The Board watches the live observations it
 * already has. After 10 minutes of observed work with no active assignment, it holds ONE reminder for that session. The
 * reminder rides the existing agent channels: the PostToolUse answer hook (Claude Code) and the notice after a Board tool
 * call (every helper). At most one reminder per session in 2 hours. No new process: the work reconciler drives it.
 */
export const OUTSIDE_TICKET_GRACE_MS=10*60_000;
export const OUTSIDE_TICKET_REPEAT_MS=2*60*60_000;
/** A pause longer than this ends the streak: the next observed work starts a new 10 minutes. */
export const OUTSIDE_TICKET_GAP_MS=10*60_000;
export const OUTSIDE_TICKET_NUDGE='La Régie: you are working outside a ticket. Any request that leads to code, a PR, a build or more than a few minutes of work is a ticket. File the GitHub issue (spec format) or pick an existing one, then call board_work start before you delegate or code. See docs/agent-work.md.';

export interface OutsideTicketRow {sessionId:string;since:string|null;lastSeen:string|null;pendingAt:string|null;nudgedAt:string|null}

const ms=(at:string|null)=>at?Date.parse(at):NaN;

/** One observation step for one session. Pure: the store persists the result. */
export function outsideTicketStep(prev:OutsideTicketRow|undefined,sessionId:string,o:{working:boolean;assigned:boolean},now:string):OutsideTicketRow{
 const at=Date.parse(now),nudgedAt=prev?.nudgedAt??null;
 if(o.assigned)return {sessionId,since:null,lastSeen:null,pendingAt:null,nudgedAt};
 const live=prev?.lastSeen!=null&&at-ms(prev.lastSeen)<=OUTSIDE_TICKET_GAP_MS;
 if(!o.working)return live?{...prev!}:{sessionId,since:null,lastSeen:null,pendingAt:null,nudgedAt};
 const since=live&&prev!.since?prev!.since:now;
 const allowed=!nudgedAt||at-ms(nudgedAt)>=OUTSIDE_TICKET_REPEAT_MS;
 const pendingAt=(live?prev!.pendingAt:null)??(at-ms(since)>=OUTSIDE_TICKET_GRACE_MS&&allowed?now:null);
 return {sessionId,since,lastSeen:now,pendingAt,nudgedAt};
}

/** A session the reminder can address: a main thread, not a Board job, not exempt (Coach, Tutor). */
export function outsideTicketCandidates(view:WorkSnapshot,now:string,exempt:(sessionId:string)=>boolean=()=>false){
 const at=Date.parse(now);
 return view.sessions.filter(s=>!s.parent&&!jobTag(s.name)&&!exempt(s.sessionId)).map(s=>({sessionId:s.sessionId,
  working:s.runtimeObservation?.state==='working'&&Date.parse(s.runtimeObservation.expiresAt)>at,
  assigned:s.tickets.some(t=>t.lifecycle==='active')}));
}

export class OutsideTicketStore {
 constructor(readonly db:DatabaseSync,private now=()=>new Date().toISOString()){
  db.exec('CREATE TABLE IF NOT EXISTS work_outside_ticket(session_id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
 }
 private row(sessionId:string){const r=this.db.prepare('SELECT payload FROM work_outside_ticket WHERE session_id=?').get(sessionId) as {payload:string}|undefined;return r?JSON.parse(r.payload) as OutsideTicketRow:undefined;}
 private save(row:OutsideTicketRow){this.db.prepare('INSERT INTO work_outside_ticket VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET payload=excluded.payload').run(row.sessionId,JSON.stringify(row));}
 /** Record one round of observations. Sessions not listed are treated as not observed working. */
 observe(observations:{sessionId:string;working:boolean;assigned:boolean}[]){
  const now=this.now(),seen=new Set<string>();
  for(const o of observations){seen.add(o.sessionId);this.save(outsideTicketStep(this.row(o.sessionId),o.sessionId,o,now));}
  for(const r of this.db.prepare('SELECT payload FROM work_outside_ticket').all() as {payload:string}[]){
   const row=JSON.parse(r.payload) as OutsideTicketRow;
   if(!seen.has(row.sessionId)&&row.since)this.save(outsideTicketStep(row,row.sessionId,{working:false,assigned:false},now));
  }
 }
 /**
  * The reminder for this session, once. Delivery marks it sent; the next one waits 2 hours. A session that took a ticket
  * since the reminder was held gets nothing.
  */
 take(sessionId:string,assigned:boolean):string|null{
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const row=this.row(sessionId);
   if(!row?.pendingAt){this.db.exec('COMMIT');return null;}
   if(assigned){this.save({...row,since:null,lastSeen:null,pendingAt:null});this.db.exec('COMMIT');return null;}
   this.save({...row,pendingAt:null,nudgedAt:this.now()});this.db.exec('COMMIT');return OUTSIDE_TICKET_NUDGE;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 /** Sessions observed working outside a ticket for 10 minutes or more, for the Work strip. */
 list():WorkOutsideTicket[]{
  const at=Date.parse(this.now());
  return (this.db.prepare('SELECT payload FROM work_outside_ticket ORDER BY rowid').all() as {payload:string}[]).map(r=>JSON.parse(r.payload) as OutsideTicketRow)
   .filter(r=>r.since&&r.lastSeen&&at-ms(r.lastSeen)<=OUTSIDE_TICKET_GAP_MS&&at-ms(r.since)>=OUTSIDE_TICKET_GRACE_MS)
   .map(r=>({sessionId:r.sessionId,since:r.since!,nudgedAt:r.nudgedAt}));
 }
}
