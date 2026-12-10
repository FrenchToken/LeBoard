import { boardTimezone } from '../shared/board-settings';
import type { DatabaseSync } from 'node:sqlite';
import type { Runtime } from './config';
import type { PersonalRoleConfig } from './personal-agent-runtime';
import { SMALL_READER_EFFORT } from './scheduled-reader-policy';
import { isScheduledRole } from '../shared/personal-agents';
import type { WorkflowId, WorkflowSettings } from '../shared/workflow-settings';

export function workflowDefaults(db:DatabaseSync,runtime:Runtime,roles:PersonalRoleConfig[]):Partial<Record<WorkflowId,WorkflowSettings>>&Record<'reader'|'coach'|'tutor',WorkflowSettings>{
  const seeds={} as Partial<Record<WorkflowId,WorkflowSettings>>&Record<'reader'|'coach'|'tutor',WorkflowSettings>;
  const legacy=Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_agents'").get());
  for(const role of roles){
    const row=legacy?db.prepare('SELECT payload FROM personal_agents WHERE role=?').get(role.role) as {payload:string}|undefined:undefined;
    const previous=row?JSON.parse(row.payload):{},chosen=previous.settingsCustomized?previous:role;
    seeds[role.role]={enabled:runtime.config.personal?.agentsEnabled===true&&!runtime.demo,provider:'claude',model:chosen.model??'claude-opus-5-5',effort:chosen.effort??null,
      schedule:isScheduledRole(role.role)?{kind:'interval',minutes:360,onWake:true}:{kind:'manual'},limits:{kind:'claude',
        human:{maxBudgetUsd:4,maxTurns:60,maxTimeMs:900_000},automatic:{maxBudgetUsd:role.role==='coach'?1:4,maxTurns:20,maxTimeMs:180_000},
        maxBudgetPerDay:null,policy:'native'}};
  }
  seeds.reader={enabled:runtime.config.personal?.reader?.enabled===true&&!runtime.demo,provider:'claude',model:'claude-haiku-5-5',effort:SMALL_READER_EFFORT,schedule:{kind:'daily',times:['03:00'],timezone:boardTimezone(),onWake:true},
    limits:{kind:'calls',maxCallsPerDay:runtime.config.personal?.reader?.maxCallsPerDay??8,maxTokensPerDay:runtime.config.personal?.reader?.maxTokensPerDay??100_000,maxTimeMs:120_000}};
  return seeds;
}
