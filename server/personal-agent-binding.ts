import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { PERSONAL_ROLES } from '../shared/personal-agents';
import { PersonalAgentError } from './personal-agent-runtime';

const inputSchema=z.object({anyMode:z.boolean().optional(),requestId:z.string().uuid(),role:z.enum(PERSONAL_ROLES),expectedNativeId:z.string().uuid(),nativeId:z.string().uuid(),desktopId:z.string().regex(/^local_[a-f0-9-]{36}$/i).optional(),source:z.enum(['user-selection','provider-identity','provider-continuation']).default('user-selection')}).strict();
/** Operator repair after explicit human selection. The caller first releases the old Board owner.
 * This only selects an existing conversation; it never copies a transcript, launches or resumes a process. */
export function bindExistingRoleConversation(db:DatabaseSync,raw:unknown){
  const input=inputSchema.parse(raw),key='bind-conversation:'+input.requestId,hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
  db.exec('BEGIN IMMEDIATE');let transactionOpen=true;
  try{
    const old=db.prepare('SELECT input_hash,payload FROM personal_agent_operations WHERE id=?').get(key) as {input_hash:string;payload:string}|undefined;
    if(old){if(old.input_hash!==hash)throw new PersonalAgentError('PERSONAL_OPERATION_CONFLICT');const result=JSON.parse(old.payload);db.exec('COMMIT');transactionOpen=false;return result;}
    const row=db.prepare('SELECT native_id,payload FROM personal_agents WHERE role=?').get(input.role) as {native_id:string;payload:string}|undefined;
    if(!row)throw new PersonalAgentError('PERSONAL_ROLE_NOT_FOUND',404);
    const prior=JSON.parse(row.payload);
    if(row.native_id!==input.expectedNativeId)throw new PersonalAgentError('PERSONAL_NATIVE_ID_CHANGED');
    if(prior.mode!=='manual'&&!(input.source==='provider-continuation'&&input.anyMode))throw new PersonalAgentError('PERSONAL_MANUAL_OWNER');
    if(db.prepare("SELECT 1 FROM personal_agent_runs WHERE role=? AND status IN ('running','retrying','uncertain')").get(input.role))throw new PersonalAgentError('PERSONAL_RUN_BUSY');
    const assigned=db.prepare('SELECT role FROM personal_agents WHERE native_id=? AND role<>?').get(input.nativeId,input.role);
    const historyOwner=db.prepare('SELECT role FROM personal_agent_sessions WHERE native_id=? AND role<>?').get(input.nativeId,input.role);
    if(assigned||historyOwner)throw new PersonalAgentError('PERSONAL_NATIVE_ID_ASSIGNED');
    const at=new Date().toISOString();
    if(input.nativeId!==row.native_id)db.prepare('UPDATE personal_agent_sessions SET retired_at=COALESCE(retired_at,?),reason=COALESCE(reason,?) WHERE role=? AND native_id<>?')
      .run(at,input.source==='user-selection'?'replaced-by-user':'desktop-continuation',input.role,input.nativeId);
    db.prepare(`INSERT INTO personal_agent_sessions(native_id,role,created_at,retired_at,previous_native_id,reason) VALUES(?,?,?,NULL,NULL,NULL)
      ON CONFLICT(native_id) DO UPDATE SET retired_at=NULL,reason=NULL`).run(input.nativeId,input.role,at);
    const historyScope=input.source==='user-selection'?'current':prior.historyScope??'all';
    const agent={...prior,nativeId:input.nativeId,desktopId:input.desktopId??prior.desktopId,resume:true,mode:'manual',historyScope,historyChangedAt:at,rotationPending:null};
    db.prepare('UPDATE personal_agents SET native_id=?,payload=? WHERE role=?').run(input.nativeId,JSON.stringify(agent),input.role);
    const result={role:input.role,previousNativeId:row.native_id,nativeId:input.nativeId,desktopId:agent.desktopId??null,mode:'manual',historyScope,source:input.source,at};
    db.prepare('INSERT INTO personal_agent_operations VALUES(?,?,?)').run(key,hash,JSON.stringify(result));
    db.exec('COMMIT');transactionOpen=false;return result;
  }catch(error){if(transactionOpen)db.exec('ROLLBACK');throw error;}
}
