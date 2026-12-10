import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { DatabaseSync } from 'node:sqlite';
import { AskSchema, AttentionStore, type Caller } from './attention';
import { InputDelivery } from './input-delivery';
import type { PersonalRole } from '../shared/personal-agents';
import { repairToolArgs } from './tool-input';
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export interface IncidentRecovery {incidentId:string;questionId:string|null;status:'verified'|'linked'|'unverified';reason:string|null}
/** Operator-only reconciliation. Neither a title nor a declared session is proof of a card. */
export async function reconcileRoleInputIncidents(db:DatabaseSync,home:string,role:PersonalRole,apply=false):Promise<IncidentRecovery[]>{
  const owner=db.prepare('SELECT native_id FROM personal_agents WHERE role=?').get(role) as {native_id:string}|undefined;
  if(!owner)throw Error('PERSONAL_ROLE_NOT_FOUND');
  const sessionId=`claude:${owner.native_id}`,attention=new AttentionStore(db),delivery=new InputDelivery(home,attention,{autoStart:false});
  const incidents=delivery.incidents().filter(i=>i.declaredSession===sessionId);
  const cards=db.prepare('SELECT id,creation_hash,payload FROM input_requests WHERE owner=?').all(sessionId) as {id:string;creation_hash:string;payload:string}[];
  const targets=new Map(incidents.map(incident=>{
    const card=cards.find(c=>hash(['claude',owner.native_id,c.id])===incident.id);
    const calls=(db.prepare('SELECT call_id FROM input_incident_calls WHERE incident_id=? ORDER BY call_id').all(incident.id) as {call_id:string}[]).map(r=>r.call_id);
    return [incident.id,{incident,card,calls,creation:false,matched:new Set<string>()}];
  }));
  const root=join(home,'.claude','projects');
  for(const directory of await readdir(root,{withFileTypes:true}).catch(()=>[])){
    if(!directory.isDirectory())continue;const path=join(root,directory.name,owner.native_id+'.jsonl');
    if(!await stat(path).then(s=>s.isFile(),()=>false))continue;
    const stream=createReadStream(path,{encoding:'utf8'}),lines=createInterface({input:stream,crlfDelay:Infinity});
    try{for await(const line of lines){
      let row:any;try{row=JSON.parse(line);}catch{continue;}
      if(row.sessionId!==owner.native_id||row.isSidechain||row.agentId)continue;
      for(const block of Array.isArray(row.message?.content)?row.message.content:[]){
        if(block.type!=='tool_use'||!/^mcp__master_board__board_(ask_human|await_answer|revise_question|cancel_question)$/.test(block.name??''))continue;
        for(const target of targets.values()){
          if(!target.card)continue;
          const card=JSON.parse(target.card.payload),input=repairToolArgs(String(block.name).slice('mcp__master_board__'.length),block.input??{});
          if(block.name==='mcp__master_board__board_ask_human'&&block.id===card.evidence?.ref){
            const {waitSeconds,...raw}=input,parsed=AskSchema.safeParse(raw);
            if(parsed.success&&`input:${parsed.data.requestId}`===card.id&&hash(parsed.data)===target.card.creation_hash)target.creation=true;
          }
          if(target.calls.includes(block.id)&&(input.questionId===card.id||block.name==='mcp__master_board__board_ask_human'&&`input:${input.requestId}`===card.id))target.matched.add(block.id);
        }
      }
    }}finally{lines.close();stream.destroy();}
  }
  const result:IncidentRecovery[]=[];
  for(const target of targets.values()){
    const verified=!!target.card&&target.creation&&target.calls.length>0&&target.calls.every(call=>target.matched.has(call));
    if(!verified){result.push({incidentId:target.incident.id,questionId:target.card?.id??null,status:'unverified',reason:!target.card?'CARD_NOT_FOUND':!target.creation?'CREATION_NOT_PROVEN':'CALLS_NOT_PROVEN'});continue;}
    if(apply){
      db.exec('BEGIN IMMEDIATE');
      try{
        const current=db.prepare('SELECT payload FROM input_delivery_incidents WHERE id=?').get(target.incident.id) as {payload:string};
        const calls=(db.prepare('SELECT call_id FROM input_incident_calls WHERE incident_id=? ORDER BY call_id').all(target.incident.id) as {call_id:string}[]).map(r=>r.call_id);
        if(hash(JSON.parse(current.payload))!==hash(target.incident)||hash(calls)!==hash(target.calls))throw Error('INCIDENT_CHANGED');
        const card=JSON.parse(target.card!.payload),caller:Caller={sessionId,parent:owner.native_id,toolUseId:card.evidence.ref,attribution:'confirmed-transcript'};
        delivery.linkIncident(target.card!.id,caller);db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
    }
    result.push({incidentId:target.incident.id,questionId:target.card!.id,status:apply?'linked':'verified',reason:null});
  }
  delivery.stop();return result;
}
