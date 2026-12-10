import { boardTimezone } from '../shared/board-settings';
import type { DatabaseSync } from 'node:sqlite';
import type { PersonalRole, PersonalAgentRun, PersonalUsage } from '../shared/personal-agents';
import type { RoleBudgetSnapshot } from '../shared/workflow-settings';
import { nextScheduledAt } from './workflow-schedule';

const day=(at:number)=>new Intl.DateTimeFormat('en-CA',{timeZone:boardTimezone(),year:'numeric',month:'2-digit',day:'2-digit'}).format(at);
/** Reserve the native cap before launch. Unknown usage keeps its reservation, including after a crash. */
export class PersonalAgentBudget {
  constructor(private db:DatabaseSync){db.exec(`CREATE TABLE IF NOT EXISTS personal_agent_costs(
    id TEXT PRIMARY KEY,role TEXT NOT NULL,day TEXT NOT NULL,cap REAL NOT NULL,cost REAL,finished INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS personal_agent_cost_receipts(id TEXT PRIMARY KEY,native_id TEXT NOT NULL,payload TEXT NOT NULL);`);}
  /** Preserve old reports verbatim, then normalize repeated session totals once.
   * The first unbased report and missing reports retain their reserved cap.
   */
  migrateLegacy(){
    if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_agent_runs'").get())return;
    const entries=(this.db.prepare('SELECT payload FROM personal_agent_runs ORDER BY rowid').all() as {payload:string}[])
      .flatMap(row=>{const run=JSON.parse(row.payload) as PersonalAgentRun;return (run.attempts??[]).map(attempt=>({run,attempt}));})
      .sort((a,b)=>a.attempt.startedAt.localeCompare(b.attempt.startedAt));
    const previous=new Map<string,number>();
    this.db.exec('BEGIN IMMEDIATE');
    try{for(const {run,attempt} of entries){
      const saved=this.db.prepare('SELECT payload FROM personal_agent_cost_receipts WHERE id=?').get(attempt.id) as {payload:string}|undefined;
      if(saved){const data=JSON.parse(saved.payload);if(typeof data.sessionTotalUsd==='number')previous.set(run.nativeId,data.sessionTotalUsd);continue;}
      const row=this.db.prepare('SELECT cost,finished FROM personal_agent_costs WHERE id=?').get(attempt.id) as {cost:number|null;finished:number}|undefined;
      if(!row||!row.finished)continue;
      const total=row.cost,baseline=previous.get(run.nativeId)??null;
      const cost=total!==null&&baseline!==null&&total>=baseline?total-baseline:null;
      const usage:PersonalUsage={sessionTotalUsd:total,baselineUsd:baseline,costScope:cost===null?'unknown':'legacy-interval',contextTokens:null,inputTokens:null,outputTokens:null};
      this.db.prepare('INSERT INTO personal_agent_cost_receipts VALUES(?,?,?)').run(attempt.id,run.nativeId,JSON.stringify({...usage,originalReportedUsd:total,normalizedUsd:cost,reason:'Claude resumed results include previous session spend'}));
      this.db.prepare('UPDATE personal_agent_costs SET cost=? WHERE id=?').run(cost,attempt.id);
      // Do not discard the original run. Its receipt carries both quantities.
      const current=this.db.prepare('SELECT payload FROM personal_agent_runs WHERE id=?').get(run.id) as {payload:string};
      const updated=JSON.parse(current.payload) as PersonalAgentRun,target=updated.attempts?.find(a=>a.id===attempt.id);
      if(target){target.costUsd=cost;target.usage=usage;this.db.prepare('UPDATE personal_agent_runs SET payload=? WHERE id=?').run(JSON.stringify(updated),run.id);}
      if(total!==null)previous.set(run.nativeId,total);
    }this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  snapshot(role:PersonalRole,limit:number|null,at:number):RoleBudgetSnapshot{
    const date=day(at),r=this.db.prepare(`SELECT COALESCE(SUM(cost),0) reported,
      COALESCE(SUM(CASE WHEN cost IS NULL THEN cap ELSE 0 END),0) reserved,
      COALESCE(SUM(CASE WHEN cost IS NULL AND finished=1 THEN 1 ELSE 0 END),0) unknowns
      FROM personal_agent_costs WHERE role=? AND day=?`).get(role,date) as {reported:number;reserved:number;unknowns:number};
    return {day:date,maxBudgetPerDay:limit,reportedUsd:r.reported,reservedUsd:r.reserved,unknownCostRuns:r.unknowns,
      remainingUsd:limit===null?null:Math.max(0,limit-r.reported-r.reserved),
      nextResetAt:nextScheduledAt({kind:'daily',times:['00:00'],timezone:boardTimezone(),onWake:true},at)!};
  }
  /** Caller holds BEGIN IMMEDIATE, shared with turn admission. */
  reserve(id:string,role:PersonalRole,requested:number|null,limit:number|null,at:number):number|null{
    if(requested===null){
      if(limit!==null)throw Error('PERSONAL_NATIVE_POLICY_WITH_DAILY_CAP');
      this.db.prepare('INSERT INTO personal_agent_costs(id,role,day,cap) VALUES(?,?,?,0)').run(id,role,day(at));return 0;
    }
    const remaining=this.snapshot(role,limit,at).remainingUsd,cap=remaining===null?requested:Math.min(requested,remaining);
    if(cap<0.01)return null;
    this.db.prepare('INSERT INTO personal_agent_costs(id,role,day,cap) VALUES(?,?,?,?)').run(id,role,day(at),cap);return cap;
  }
  /** Spending the Board did not admit (a peer-started live turn). An unknown cost keeps the fallback cap reserved. */
  record(id:string,role:PersonalRole,cost:number|null,fallbackCap:number,at:number,nativeId?:string,usage?:PersonalUsage){
    this.db.prepare('INSERT INTO personal_agent_costs(id,role,day,cap) VALUES(?,?,?,?)').run(id,role,day(at),fallbackCap);
    this.finish(id,cost,nativeId,usage);
  }
  finish(id:string,cost:number|null,nativeId?:string,usage?:PersonalUsage){
    const safe=typeof cost==='number'&&Number.isFinite(cost)&&cost>=0?cost:null;
    this.db.prepare('UPDATE personal_agent_costs SET cost=?,finished=1 WHERE id=?').run(safe,id);
    if(nativeId)this.db.prepare('INSERT INTO personal_agent_cost_receipts VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
      .run(id,nativeId,JSON.stringify({...usage,normalizedUsd:safe,reason:'Per-invocation accounting'}));
  }
}
