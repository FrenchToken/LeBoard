/** One Reader batch followed through recorded ids only. Never linked by time. */
export type TraceStepState='done'|'pending'|'failed'|'not-recorded'|'skipped';
export type TraceStepKind='read'|'observations'|'handoff'|'tutor'|'written';

export interface TraceMessageRef {provider:'claude'|'codex';sessionId:string;messageId:string|null;messageIndex:number;at:string;author:'owner'|'assistant'|'injected'}
export interface TraceObservation {id:string;nature:string;text:string;sourceCount:number}
export interface TraceWrite {artifactId:string;revision:string;title:string|null;recordedAt:string;changed:boolean;link:string}

export interface TraceStep {
  kind:TraceStepKind;state:TraceStepState;
  /** One plain-English line: why the step is in this state. */
  reason:string;
  read?:{registeredAt:string;messageCount:number;sessionCount:number;from:string|null;to:string|null;messages:TraceMessageRef[];
    /** The exporter keeps no per-batch cursor; the time range of the messages stands in for it. */
    cursor:null};
  observations?:{count:number;byKind:Record<string,number>;items:TraceObservation[];observedAt:string|null;
    model:{model:string|null;effort:string|null;inputTokens:number|null;outputTokens:number|null;status:string}|null};
  handoff?:{eventId:string|null;eventState:string|null;delivery:'pending'|'delivered'|'processed'|null;deliveredAt:string|null};
  tutor?:{runId:string;status:string;startedAt:string;finishedAt:string|null;costUsd:number|null;model:string|null;error:string|null};
  written?:{writes:TraceWrite[]};
}

export interface ReaderBatchSummary {
  batchId:string;registeredAt:string;messageCount:number;observationCount:number|null;
  /** The furthest step that is done, and the state of the first step that is not. */
  stage:TraceStepKind;state:TraceStepState;
}
export interface ReaderBatchTrace {batchId:string;tutorMode:'managed'|'manual'|null;steps:TraceStep[]}
