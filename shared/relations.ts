import type {Provider} from './contracts';
import type {WorkRole,WorkStatus} from './work';
import type {GraphStatus,GraphRun,WorkflowPlace} from './workflow-graph';

export type RelationEvidence = 'recorded'|'inferred';
/** Graph node keys: s:<session>, t:<ticket>, q:<question>, human:owner, or blocker:<id>. */
export interface RelationEdge {
 id:string;kind:'spawned'|'coordinates'|'reviews'|'works-on'|'asks'|'waits-on';from:string;to:string;
 runId:string|null;targetRunId:string|null;startedAt:string|null;endedAt:string|null;evidence:RelationEvidence;source:string;
}
export interface RelationModelRecord {
 sessionId:string;at:string;model:string;source:'transcript'|'launch-receipt';
}
export interface RelationWait {
 id:string;runId:string|null;questionId:string|null;startedAt:string;endedAt:string|null;open:boolean;
 on:'agent'|'you'|'ci'|'review'|'other';target:string;targetRunId:string|null;reason:string|null;source:'declaration'|'question';
}
export interface RelationRun {
 id:string;agentId:string;ticketId:string|null;role:WorkRole;startedAt:string;endedAt:string|null;state:WorkStatus|'done';
 model:string|null;modelSource:RelationModelRecord['source']|null;modelObservedAt:string|null;
 groupId:string|null;groupEvidence:RelationEvidence|null;groupReason:'coordinator'|'spawn'|'ticket'|'review'|null;
 nextRunId:string|null;reviews:string|null;reviewEvidence:RelationEvidence|null;waits:RelationWait[];
 result:{summary:string;delivered:boolean;prs:string[]}|null;
}
export interface RelationAgent {
 id:string;name:string;provider:Provider;parentId:string|null;role:string|null;state:WorkStatus;
 lastActiveAt:string|null;runs:RelationRun[];
}
export interface RelationTicket {
 id:string;number:number|null;repository:string|null;title:string;status:string;url:string|null;runIds:string[];questionIds:string[];
}
export interface RelationQuestion {
 id:string;title:string;asker:string;runId:string|null;ticketId:string|null;askedAt:string;answeredAt:string|null;closedAt:string|null;
 state:'open'|'answered'|'closed';stakes:'blocker'|'participation';waiting:boolean;resumedAfterAnswer:boolean;wait:RelationWait|null;
}
export interface RelationChain {
 id:string;blocker:{id:string;kind:RelationWait['on']|'question'|'cycle';label:string};
 weight:number;runIds:string[];ticketIds:string[];
 paths:{ticketId:string|null;runIds:string[]}[];since:string;
 state:'blocked'|'working'|'cycle';label:string;
 action:{kind:'answer'|'open-agent'|'open-ticket';id:string;label:string}|null;
}
export interface RelationRoutine {
 id:string;title:string;purpose:string;status:GraphStatus;trigger:string|null;lastRunAt:string|null;reason:string|null;
 runs:GraphRun[];where:WorkflowPlace[];routineId:string|null;agentIds:string[];
 steps:{id:string;title:string;actor:string;model:string|null;status:GraphStatus;reason:string|null;lastRunAt:string|null}[];
}
export interface RelationsSnapshot {
 now:string;agents:RelationAgent[];tickets:RelationTicket[];questions:RelationQuestion[];edges:RelationEdge[];chains:RelationChain[];routines:RelationRoutine[];
}
