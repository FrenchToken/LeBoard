import type { DatabaseSync } from 'node:sqlite';
import type { LearningSnapshot } from '../shared/personal';
import type { PersonalEventInput } from '../shared/personal-agents';
import { digest, PersonalAgentRuntime } from './personal-agent-runtime';

/** Observe the existing bounded learning projection. No raw transcript or new learner store. */
export class PersonalAgentInputs {
  private timer:ReturnType<typeof setInterval>|null=null;
  private active:Promise<void>|null=null;
  constructor(private db:DatabaseSync,private agents:PersonalAgentRuntime,private read:()=>Promise<LearningSnapshot>){
    db.exec('CREATE TABLE IF NOT EXISTS personal_agent_input_seen(id TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS personal_agent_input_meta(id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
  }
  status(){const row=this.db.prepare("SELECT payload FROM personal_agent_input_meta WHERE id='status'").get() as {payload:string}|undefined;return row?JSON.parse(row.payload):{state:'not-started'};}
  start(){if(!this.agents.enabled||this.timer)return;void this.poll();this.timer=setInterval(()=>{void this.poll();},60_000).unref();}
  poll(){if(this.active)return this.active;const work=this.collect().catch(()=>{this.db.prepare("INSERT INTO personal_agent_input_meta VALUES('status',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload").run(JSON.stringify({state:'unavailable',at:new Date().toISOString()}));});this.active=work;void work.finally(()=>{this.active=null;}).catch(()=>{});return work;}
  private async collect(){
    const view=await this.read(),events:PersonalEventInput[]=[];
    for(const e of view.evidence){const payload={evidenceId:e.id,at:e.at,skillIds:e.skillIds,result:e.result,assistance:e.assistance,sourceId:e.sourceId,proof:e.proof};events.push({type:'evidence',source:'learning-journal',key:digest(payload),payload});}
    for(const slot of view.trial?.slots??[])if(slot.result){const payload={date:slot.date,slot:slot.n,at:slot.result.at,exit:slot.result.exit,limitation:'A check result does not establish learner authorship.'};events.push({type:'trial-result',source:'trial-results',key:digest(payload),payload});}
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const baseline=Boolean(this.db.prepare("SELECT 1 FROM personal_agent_input_meta WHERE id='baseline'").get());
      for(const event of events){const key=event.source+':'+event.key;
        if(this.db.prepare('SELECT 1 FROM personal_agent_input_seen WHERE id=?').get(key))continue;
        if(baseline)this.agents.enqueueInTransaction('coach',event);
        this.db.prepare('INSERT INTO personal_agent_input_seen VALUES(?)').run(key);
      }
      this.db.prepare("INSERT OR IGNORE INTO personal_agent_input_meta VALUES('baseline','true')").run();
      this.db.prepare("INSERT INTO personal_agent_input_meta VALUES('status',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload").run(JSON.stringify({state:view.sources.some(s=>!s.available)?'partial':'available',at:new Date().toISOString(),observed:events.length}));
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    this.agents.notify('coach');
  }
  async shutdown(){if(this.timer)clearInterval(this.timer);if(this.active)await this.active;}
}
