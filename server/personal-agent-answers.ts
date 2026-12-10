import type { DatabaseSync } from 'node:sqlite';
import type { InputRequest, RoleAnswerDelivery } from '../shared/attention';
import type { PersonalRole } from '../shared/personal-agents';
import type { PersonalAgentRuntime } from './personal-agent-runtime';

const SOURCE='board-questions';
const PRACTICE_SOURCE='board-practice-answers';
/** The answer stays with its native tool. The role queue receives only a correlated wakeup. */
export class PersonalAgentAnswers {
  constructor(private db:DatabaseSync,private agents:PersonalAgentRuntime){}
  private role(request:InputRequest):PersonalRole|null{
    if(request.origin!=='board-tool'||request.kind==='permission'||!request.answer||request.answer.route!=='tool-response')return null;
    const match=/^claude:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(request.asker.sessionId);
    return match?this.agents.historicalRoleOf(match[1]):null;
  }
  private practice(request:InputRequest){
    // A card with no learning (#111) is never consolidated by the Tutor.
    if(request.kind!=='question'||request.document?.purpose!=='practice'||request.document.learning==='none')return null;
    const revision=request.answer?.revision??request.chatAnswer?.revision;if(!revision)return null;
    const ticket=request.document.ticket;
    return {type:'work-answer' as const,source:PRACTICE_SOURCE,key:`${request.id}:${revision}`,
      payload:{questionId:request.id,revision,...(ticket?.ticket?{ticket:ticket.ticket}:{}),...(ticket?.mode?{mode:ticket.mode}:{})}};
  }
  private authorKey(request:InputRequest,role:PersonalRole){
    const prior=this.db.prepare("SELECT payload FROM personal_agent_events WHERE role=? AND type='decision-answer' AND source=? AND dedupe_key=?").get(role,SOURCE,request.id) as {payload:string}|undefined;
    // Keep existing author receipts. A later answered revision must not collide with the original wakeup.
    return prior&&JSON.parse(prior.payload).payload.revision!==request.answer!.revision?`${request.id}:${request.answer!.revision}`:request.id;
  }
  private enqueueAuthorInTransaction(request:InputRequest){
    const role=this.role(request);if(!role||request.answer?.collected)return;
    return this.agents.enqueueInTransaction(role,{type:'decision-answer',source:SOURCE,key:this.authorKey(request,role),payload:{questionId:request.id,revision:request.answer!.revision}});
  }
  enqueueInTransaction(request:InputRequest){
    const author=this.enqueueAuthorInTransaction(request),practice=this.practice(request);
    if(practice)this.agents.enqueueInTransaction('tutor',practice);
    return author;
  }
  notify(request:InputRequest){
    const roles=new Set<PersonalRole>(),role=this.role(request);if(role)roles.add(role);if(this.practice(request))roles.add('tutor');
    for(const recipient of roles)this.agents.notify(recipient);
  }
  collectedInTransaction(request:InputRequest){
    const role=this.role(request);if(!role||!request.answer?.collected)return;
    // A role already awaiting this tool can collect the answer in its current turn. Do not wake it again.
    this.db.prepare("UPDATE personal_agent_events SET state='completed' WHERE role=? AND type='decision-answer' AND source=? AND dedupe_key=? AND state='queued'").run(role,SOURCE,this.authorKey(request,role));
  }
  decorate(request:InputRequest):InputRequest{
    const role=this.role(request);if(!role)return request;
    const event=this.db.prepare("SELECT id,state,run_id,created_at FROM personal_agent_events WHERE role=? AND type='decision-answer' AND source=? AND dedupe_key=?").get(role,SOURCE,this.authorKey(request,role)) as {id:string;state:RoleAnswerDelivery['state'];run_id:string|null;created_at:string}|undefined;
    if(!event)return request;
    return {...request,answer:{...request.answer!,roleDelivery:{role,eventId:event.id,state:event.state,runId:event.run_id,queuedAt:event.created_at}}};
  }
  recover(requests:InputRequest[]){
    const wake=new Set<PersonalRole>();this.db.exec('BEGIN IMMEDIATE');
    try{
      for(const request of requests){
        if(!request.answer||request.answer.collected||request.closed||request.disposition?.deletedAt)continue;
        // Preserve author recovery; installing this feature does not backfill historical practice answers.
        const event=this.enqueueAuthorInTransaction(request);if(event?.state==='queued')wake.add(event.role);
      }
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    for(const role of wake)this.agents.notify(role);
  }
}
