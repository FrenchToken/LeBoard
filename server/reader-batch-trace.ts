import type { DatabaseSync } from 'node:sqlite';
import type { FilteredReaderBatch, PersonalAgentRun, ReaderObservation } from '../shared/personal-agents';
import type { ReaderBatchSummary, ReaderBatchTrace, TraceStep, TraceWrite } from '../shared/reader-trace';
import { PersonalAgentError } from './personal-agent-runtime';
import { readerBatchVisible } from './workflow-safe';

/**
 * Read-only view of one Reader batch: read → observations → handoff → Tutor run → written pages.
 * Each link comes from a stored id: batch.eventId, event.run_id, artifact_run_writes.run_id.
 * A missing link is "not recorded". Message text is never returned; only the stored references.
 */
interface BatchPayload {batch:FilteredReaderBatch;observations:ReaderObservation[]|null;eventId:string|null;error:string|null;createdAt:string;observedAt:string|null;deliveredAt:string|null}
interface Options {tutorMode?:()=>'managed'|'manual'|null;pageLink?:(artifactId:string)=>string}

const has=(db:DatabaseSync,table:string)=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));

export class ReaderBatchTraces {
  constructor(private db:DatabaseSync,private options:Options={}){}

  list(limit=30):ReaderBatchSummary[]{
    if(!has(this.db,'personal_reader_batches'))return [];
    // Same privacy rule as the Routines run view: a hidden batch is not listed.
    return (this.db.prepare(`SELECT id FROM personal_reader_batches ORDER BY rowid DESC`).all() as {id:string}[]).filter(r=>this.visible(r.id)).slice(0,limit).map(r=>{
      const trace=this.trace(r.id),read=trace.steps[0].read!,obs=trace.steps[1].observations;
      const open=trace.steps.find(s=>s.state!=='done');
      const last=[...trace.steps].reverse().find(s=>s.state==='done')??trace.steps[0];
      return {batchId:r.id,registeredAt:read.registeredAt,messageCount:read.messageCount,observationCount:obs?obs.count:null,
        stage:open?open.kind:last.kind,state:open?open.state:'done'};
    });
  }

  trace(batchId:string):ReaderBatchTrace{
    const row=has(this.db,'personal_reader_batches')?this.db.prepare('SELECT state,payload FROM personal_reader_batches WHERE id=?').get(batchId) as {state:string;payload:string}|undefined:undefined;
    // A hidden batch answers exactly like a missing one, so its id reveals nothing.
    if(!row||!this.visible(batchId))throw new PersonalAgentError('READER_BATCH_NOT_FOUND',404);
    const data=JSON.parse(row.payload) as BatchPayload,tutorMode=this.options.tutorMode?.()??null;
    const steps:TraceStep[]=[this.read(data)];
    steps.push(this.observations(batchId,row.state,data));
    const handoff=this.handoff(row.state,data,steps[1]);steps.push(handoff.step);
    const tutor=this.tutor(handoff,tutorMode);steps.push(tutor.step);
    steps.push(this.written(tutor.run,tutor.step));
    return {batchId,tutorMode,steps};
  }

  /** Reuses the Routines view rule (workflow-safe.ts) on the stored observations, read the same way. */
  private visible(batchId:string){
    const row=this.db.prepare("SELECT json_extract(payload,'$.observations') observations FROM personal_reader_batches WHERE id=?").get(batchId) as {observations:string|null}|undefined;
    return Boolean(row)&&readerBatchVisible(batchId,row!.observations);
  }

  private read(data:BatchPayload):TraceStep{
    const messages=data.batch.messages,times=messages.map(m=>m.at).sort();
    return {kind:'read',state:'done',reason:`The Reader exported ${messages.length} filtered message${messages.length===1?'':'s'} into this batch.`,
      read:{registeredAt:data.createdAt,messageCount:messages.length,sessionCount:new Set(messages.map(m=>m.provider+':'+m.sessionId)).size,
        from:times[0]??null,to:times.at(-1)??null,cursor:null,
        messages:messages.slice(0,3).map(m=>({provider:m.provider,sessionId:m.sessionId,messageId:m.messageId??null,messageIndex:m.messageIndex,at:m.at,author:m.author}))}};
  }

  private observations(batchId:string,state:string,data:BatchPayload):TraceStep{
    const call=has(this.db,'reader_invocations')?this.db.prepare('SELECT status,payload FROM reader_invocations WHERE batch_id=? ORDER BY rowid DESC LIMIT 1').get(batchId) as {status:string;payload:string}|undefined:undefined;
    const p=call?JSON.parse(call.payload):null;
    const model=call?{model:p.model??null,effort:p.effort??null,inputTokens:p.usage?.inputTokens??null,outputTokens:p.usage?.outputTokens??null,status:call.status}:null;
    if(state==='excluded')return {kind:'observations',state:'skipped',reason:'A source session of this batch is excluded by the Reader policy, so the model did not read it.'};
    if(!data.observations){
      if(data.error)return {kind:'observations',state:'failed',reason:`The Reader model step failed: ${data.error}.`,observations:{count:0,byKind:{},items:[],observedAt:null,model}};
      return {kind:'observations',state:'pending',reason:'The Reader model has not read this batch yet.',observations:{count:0,byKind:{},items:[],observedAt:null,model}};
    }
    const byKind:Record<string,number>={};for(const o of data.observations)byKind[o.nature]=(byKind[o.nature]??0)+1;
    return {kind:'observations',state:'done',reason:data.observations.length?`The Reader saved ${data.observations.length} observation${data.observations.length===1?'':'s'}.`:'The Reader read the batch and found nothing to note.',
      observations:{count:data.observations.length,byKind,observedAt:data.observedAt,model,
        items:data.observations.map(o=>({id:o.id,nature:o.nature,text:o.text,sourceCount:o.sources.length}))}};
  }

  private handoff(state:string,data:BatchPayload,previous:TraceStep):{step:TraceStep;event:{id:string;state:string;runId:string|null}|null}{
    const base={eventId:data.eventId,eventState:null,delivery:null,deliveredAt:data.deliveredAt};
    if(previous.state!=='done')return {step:{kind:'handoff',state:previous.state==='skipped'?'skipped':'pending',reason:'Waits for the observations step.',handoff:base},event:null};
    if(state!=='delivered')return {step:{kind:'handoff',state:data.error?'failed':'pending',reason:data.error?`Observations are saved, but the handoff failed: ${data.error}.`:'Observations are saved, but not yet handed to the Tutor.',handoff:base},event:null};
    if(!data.eventId)return {step:{kind:'handoff',state:'skipped',reason:'There were no observations, so nothing was handed to the Tutor.',handoff:base},event:null};
    const event=has(this.db,'personal_agent_events')?this.db.prepare('SELECT id,state,run_id FROM personal_agent_events WHERE id=?').get(data.eventId) as {id:string;state:string;run_id:string|null}|undefined:undefined;
    if(!event)return {step:{kind:'handoff',state:'not-recorded',reason:`The Tutor event ${data.eventId} is not in the Board ledger.`,handoff:base},event:null};
    const e={id:event.id,state:event.state,runId:event.run_id};
    const handoff={...base,eventState:event.state};
    switch(event.state){
      case 'queued':return {step:{kind:'handoff',state:'pending',reason:'Handed over to the Tutor; processing is pending.',handoff:{...handoff,delivery:'pending'}},event:e};
      case 'running':return {step:{kind:'handoff',state:'done',reason:'Handed over; a Tutor run is processing it now.',handoff:{...handoff,delivery:'delivered'}},event:e};
      case 'completed':return {step:{kind:'handoff',state:'done',reason:'Handed over and processed by a Tutor run.',handoff:{...handoff,delivery:'processed'}},event:e};
      case 'uncertain':return {step:{kind:'handoff',state:'failed',reason:'Handed over, but the Tutor run that took it ended uncertain. It needs inspection.',handoff:{...handoff,delivery:'delivered'}},event:e};
      default:return {step:{kind:'handoff',state:'failed',reason:`Handed over, but the Tutor event ended as "${event.state}" without processing.`,handoff:{...handoff,delivery:null}},event:e};
    }
  }

  private tutor(handoff:{step:TraceStep;event:{id:string;state:string;runId:string|null}|null},mode:'managed'|'manual'|null):{step:TraceStep;run:PersonalAgentRun|null}{
    // A manual Tutor still runs Board events in its background lane, so manual mode is not a pause.
    const paused='';
    const {event}=handoff;
    if(!event){
      const state=handoff.step.state==='skipped'?'skipped':handoff.step.state==='not-recorded'?'not-recorded':'pending';
      return {step:{kind:'tutor',state,reason:state==='skipped'?'No Tutor work for this batch.':state==='not-recorded'?'No recorded event, so no recorded run.':'Waits for the handoff.'+paused},run:null};
    }
    if(!event.runId){
      if(event.state==='queued')return {step:{kind:'tutor',state:'pending',reason:'No Tutor run has taken this event yet.'+paused},run:null};
      return {step:{kind:'tutor',state:'not-recorded',reason:`The event is "${event.state}" but no run id was recorded with it.`},run:null};
    }
    const row=this.db.prepare('SELECT payload FROM personal_agent_runs WHERE id=?').get(event.runId) as {payload:string}|undefined;
    if(!row)return {step:{kind:'tutor',state:'not-recorded',reason:`Run ${event.runId} is not in the Board ledger.`},run:null};
    const run=JSON.parse(row.payload) as PersonalAgentRun;
    const costs=(run.attempts??[]).map(a=>a.costUsd).filter((c):c is number=>typeof c==='number');
    const detail={runId:run.id,status:run.status,startedAt:run.startedAt,finishedAt:run.finishedAt,costUsd:costs.length?costs.reduce((a,b)=>a+b,0):null,
      model:run.execution?.reportedModel??run.execution?.model??null,error:run.error};
    const human=run.status==='resolved'&&run.error==='HUMAN_CONFIRM';
    if(run.status==='completed'||human)return {step:{kind:'tutor',state:'done',reason:human?'Owner confirmed the result of this run.':'The Tutor run finished.',tutor:detail},run};
    if(run.status==='running'||run.status==='retrying')return {step:{kind:'tutor',state:'pending',reason:run.status==='running'?'The Tutor run is in progress.':'The Tutor run failed once and waits for a retry.',tutor:detail},run};
    return {step:{kind:'tutor',state:'failed',reason:run.status==='uncertain'?'The run ended uncertain; check its result before trusting it.':`The run ended without a result${run.error?` (${run.error})`:''}.`,tutor:detail},run};
  }

  private written(run:PersonalAgentRun|null,tutor:TraceStep):TraceStep{
    if(!run){
      const state=tutor.state==='skipped'||tutor.state==='not-recorded'?tutor.state:tutor.state==='failed'?'failed':'pending';
      return {kind:'written',state,reason:state==='pending'?'Waits for the Tutor run. Nothing is consolidated yet.':state==='failed'?'The Tutor run did not finish, so no write is counted.':state==='skipped'?'Nothing to write for this batch.':'No recorded run, so no recorded write.'};
    }
    // Recorded revisions are shown whatever the run outcome; only a finished run makes the step done.
    const writes=this.writes(run.id),count=`${writes.length} revision${writes.length===1?'':'s'} recorded`;
    if(tutor.state!=='done'){
      const state=tutor.state==='pending'?'pending':'failed';
      const outcome=state==='pending'?(run.status==='retrying'?'the run waits for a retry':'processing is still running')
        :/INTERRUPTED/.test(run.error??'')?'processing interrupted':run.status==='uncertain'?'processing ended uncertain':`processing did not finish${run.error?` (${run.error})`:''}`;
      return {kind:'written',state,reason:writes.length?`${count}; ${outcome}. Check these pages before trusting them.`:state==='pending'?'No revision recorded yet; the Tutor run is not finished. Nothing is consolidated yet.':`No revision recorded; ${outcome}.`,written:{writes}};
    }
    if(writes.length)return {kind:'written',state:'done',reason:`The run registered ${count.replace(' recorded','')}.`,written:{writes}};
    if(run.writeLink==='run-id')return {kind:'written',state:'skipped',reason:'The run finished and registered no page revision.',written:{writes:[]}};
    return {kind:'written',state:'not-recorded',reason:'This run is older than write tracking; its page revisions were not recorded.',written:{writes:[]}};
  }

  private writes(runId:string):TraceWrite[]{
    if(!has(this.db,'artifact_run_writes'))return [];
    const link=this.options.pageLink??(id=>`/bibliotheque/${encodeURIComponent(id)}`);
    return (this.db.prepare('SELECT artifact_id,revision,recorded_at,changed FROM artifact_run_writes WHERE run_id=? ORDER BY rowid').all(runId) as any[]).map(r=>{
      const rev=this.db.prepare('SELECT payload FROM artifact_revisions WHERE artifact_id=? AND revision=?').get(r.artifact_id,r.revision) as {payload:string}|undefined;
      let title:string|null=null;try{title=rev?JSON.parse(rev.payload).manifest?.title??null:null;}catch{/* Unreadable revision: keep the id. */}
      return {artifactId:r.artifact_id,revision:r.revision,title,recordedAt:r.recorded_at,changed:Boolean(r.changed),link:link(r.artifact_id)};
    });
  }
}
