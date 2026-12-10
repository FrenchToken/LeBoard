import type { DatabaseSync } from 'node:sqlite';
import type { WorkflowSchedule, WorkflowId } from '../shared/workflow-settings';
function local(at:number,timezone:string){const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(at).map(v=>[v.type,v.value]));return {day:`${p.year}-${p.month}-${p.day}`,time:`${p.hour}:${p.minute}`};}
const nextCache=new Map<string,string>();
export function nextScheduledAt(schedule:WorkflowSchedule,at:number):string|null{
  if(schedule.kind==='manual')return null;
  if(schedule.kind==='interval')return new Date((Math.floor(at/(schedule.minutes*60000))+1)*schedule.minutes*60000).toISOString();
  const cacheKey=JSON.stringify([schedule,Math.floor(at/60000)]),old=nextCache.get(cacheKey);if(old)return old;
  // Walking UTC minutes handles skipped/repeated Paris hours. A local slot identity prevents duplicate runs.
  const currentSlot=currentScheduleSlot(schedule,at)!;for(let minute=Math.floor(at/60000)+1;minute<=Math.floor(at/60000)+2880;minute++){
    if(currentScheduleSlot(schedule,minute*60000)!>currentSlot){
      const next=new Date(minute*60000).toISOString();if(nextCache.size>128)nextCache.clear();nextCache.set(cacheKey,next);return next;
    }
  }
  return null;
}
export function currentScheduleSlot(schedule:WorkflowSchedule,at:number):string|null{
  if(schedule.kind==='manual')return null;if(schedule.kind==='interval')return `interval:${schedule.minutes}:${Math.floor(at/(schedule.minutes*60000))}`;
  const now=local(at,schedule.timezone),times=[...schedule.times].sort(),due=times.filter(t=>t<=now.time).at(-1);
  if(due)return `daily:${now.day}:${due}`;
  const yesterday=new Date(now.day+'T12:00:00Z');yesterday.setUTCDate(yesterday.getUTCDate()-1);return `daily:${yesterday.toISOString().slice(0,10)}:${times.at(-1)}`;
}
/*
 * #418: ONE rule for every scheduled routine (Reader, Coach; the brief, recall and course workers in worker-slots.ts).
 * A slot is « taken » only in the transaction that admits its job and writes its start row (take, or the Coach's due).
 * At each tick, the current slot, if untaken and inside its window, is run. So a slot refused by an install hold, or not
 * reached because the Board was stopped, runs once at the next tick or at Board start. Window: a daily slot belongs to its
 * own calendar day in the schedule's zone; an interval routine runs only its current slot (a newer slot replaces a
 * missed one, never both). Two exceptions keep their old meaning: the first slot ever is only recorded (unless the
 * routine catches up on wake), and a slot that began while this process slept follows the routine's onWake. A slot
 * this process already saw before the gap (and tried: an install refused it) is not a missed slot: it still runs.
 * `slept`: the time of the tick before the gap (or true when unknown); false or undefined when there was no gap.
 */
export function slotInWindow(schedule:WorkflowSchedule,slot:string,at:number):boolean{
  if(schedule.kind==='manual'||currentScheduleSlot(schedule,at)!==slot)return false;
  return schedule.kind!=='daily'||slot.startsWith(`daily:${local(at,schedule.timezone).day}:`);
}
/** What the scheduler does at one tick, without writing. `skip`: a slot it records without running; `run`: the slot to start. */
export function scheduleDecision(prior:{last_slot:string}|undefined,schedule:WorkflowSchedule,at:number,slept:boolean|number=false):{skip:string|null;run:string|null}{
  const none={skip:null,run:null},slot=currentScheduleSlot(schedule,at);
  if(!slot||schedule.kind==='manual'||prior?.last_slot===slot)return none;
  // A clock change back repeats a local hour: a daily slot earlier than the one taken is not a new slot.
  if(slot.startsWith('daily:')&&prior?.last_slot.startsWith('daily:')&&slot<prior.last_slot)return none;
  const inWindow=slotInWindow(schedule,slot,at);
  if(!prior)return schedule.onWake&&inWindow?{skip:null,run:slot}:{skip:slot,run:null};
  if(!inWindow)return none;
  const missed=slept!==false&&(slept===true||currentScheduleSlot(schedule,slept)!==slot);
  return missed&&!schedule.onWake?{skip:slot,run:null}:{skip:null,run:slot};
}
export class WorkflowScheduleClock {
  constructor(private db:DatabaseSync){db.exec('CREATE TABLE IF NOT EXISTS workflow_schedule_state(id TEXT PRIMARY KEY,last_slot TEXT,last_tick INTEGER NOT NULL)');}
  private prior(id:WorkflowId){return this.db.prepare('SELECT last_slot FROM workflow_schedule_state WHERE id=?').get(id) as {last_slot:string}|undefined;}
  /** The slot to start now, or null. Writes only a skipped slot; the start takes its slot itself (take), in its own transaction. */
  decide(id:WorkflowId,schedule:WorkflowSchedule,at:number,slept:boolean|number=false):string|null{
    const decision=scheduleDecision(this.prior(id),schedule,at,slept);
    if(decision.skip)this.record(id,decision.skip,at);
    return decision.run;
  }
  /** Takes a slot inside the caller's write transaction. False when it was already taken: exactly one admission per slot. */
  take(id:WorkflowId,slot:string,at:number):boolean{
    return Number(this.db.prepare('INSERT INTO workflow_schedule_state VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET last_slot=excluded.last_slot,last_tick=excluded.last_tick WHERE workflow_schedule_state.last_slot IS NOT excluded.last_slot').run(id,slot,at).changes)>0;
  }
  /** decide and take at once, for a routine whose start row is written in the same transaction (the Coach's heartbeat). */
  due(id:WorkflowId,schedule:WorkflowSchedule,at:number,slept:boolean|number=false):string|null{
    const run=this.decide(id,schedule,at,slept);
    return run&&this.take(id,run,at)?run:null;
  }
  private record(id:WorkflowId,slot:string,at:number){this.db.prepare('INSERT INTO workflow_schedule_state VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET last_slot=excluded.last_slot,last_tick=excluded.last_tick').run(id,slot,at);}
}
