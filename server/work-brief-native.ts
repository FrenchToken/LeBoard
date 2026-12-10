import { spawn } from 'node:child_process';
import {BOARD_JOB_TAGS,boardJobLine} from '../shared/work-areas';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { PIPELINE_DEFAULTS, stageModel } from './routine-stage-settings';
import type { RoutineStageModel } from '../shared/workflow-details';
import { subscriptionStageEnv, CODEX_CHATGPT_LOGIN } from './routine-stage-runner';
import { admitScheduledInput, type ScheduledInput } from './scheduled-reader-policy';
import type { SkillReceipt } from '../shared/skill-stage';
import { claudeAuthBlockedResponse, claudeLimitResponse, claudeStageError, normalizeStageModelSlug } from './routine-stage-runner';
import { newsModelCheck } from './news-native';
import { readerProcessGroup, stopReaderProcess } from './reader-process';

/**
 * Wall-clock limit of one model call. A Haiku 5.5 call on one reader batch (60,000 bytes) or on the prepared
 * summary (under 16,000 characters) takes a few minutes. On 15, 16 and 17 Nov Haiku at effort max thought until
 * its 128,000-token output limit and the old 15-minute limit ran out on the first batch; 10 minutes stops such a
 * call earlier and leaves time for the other batches in the morning slot.
 */
export const WORK_MODEL_TIMEOUT_MS=10*60_000;
/** One structured response from the user's subscription runtime, with no action tools. */
export async function workModel<T>(directory:string,prompt:string,schema:z.ZodType<T>,onSession:(id:string)=>void,validate?:(value:T)=>void,selected:RoutineStageModel=PIPELINE_DEFAULTS['work-recall'].readers,input:ScheduledInput='bulk-reader',timeoutMs=WORK_MODEL_TIMEOUT_MS,skill?:{receipt:SkillReceipt;chars?:number}):Promise<T>{
  admitScheduledInput(selected,input,prompt,skill?.chars??0);
  const rawSelection=stageModel(selected,selected.provider);
  const selection:RoutineStageModel={...rawSelection,model:normalizeStageModelSlug(rawSelection.model) as RoutineStageModel['model']};
  await mkdir(directory,{recursive:true,mode:0o700});
  const json=z.toJSONSchema(schema);delete json.$schema;
  const inputHash=createHash('sha256').update(JSON.stringify([selection.provider,selection.model,selection.effort,prompt,json])).digest('hex');
  const receiptPath=join(directory,'completed.json');let nativeSessionId:string|null=null;
  try{const cached=JSON.parse(await readFile(receiptPath,'utf8'));if(cached.inputHash===inputHash&&cached.nativeSessionId){const value=schema.parse(cached.value);validate?.(value);onSession(cached.nativeSessionId);return value;}}catch{/* An incomplete, invalid or changed fragment is read again. */}
  const schemaPath=join(directory,'schema.json'),output=join(directory,'answer.json');
  await writeFile(schemaPath,JSON.stringify(json),{mode:0o600});
  const args=selection.provider==='claude'
    ? ['-p','--model',selection.model,'--effort',selection.effort,'--session-id',randomUUID(),'--restricted','--safe-mode','--strict-mcp-config','--tools','','--permission-mode','dontAsk','--json-schema',JSON.stringify(json),'--output-format','json']
    : ['exec',...CODEX_CHATGPT_LOGIN,'--ignore-user-config','--skip-git-repo-check','--model',selection.model,'--sandbox','read-only','-c',`model_reasoning_effort=${JSON.stringify(selection.effort)}`,'-c','web_search="disabled"','-c','project_doc_max_bytes=0',
    ...['shell_tool','apps','plugins','memories','hooks','multi_agent','computer_use','browser_use','in_app_browser','view_image'].flatMap(flag=>['--disable',flag]),
    '--output-schema',schemaPath,'--output-last-message',output,'--json','-'];
  let diagnostics='',stdout='';
  try{
    await new Promise<void>((resolve,reject)=>{
      const child=spawn(selection.provider,args,{cwd:directory,env:subscriptionStageEnv(),detached:readerProcessGroup,stdio:['pipe','pipe','pipe']});
      let buffer='',bytes=0,done=false;
      const decoder=new StringDecoder('utf8');
      const kill=()=>stopReaderProcess(child);
      const finish=(error?:Error)=>{if(done)return;done=true;clearTimeout(timer);process.off('SIGTERM',cancel);process.off('SIGINT',cancel);error?reject(error):resolve();};
      const cancel=()=>{kill();finish(new Error('WORK_CANCELLED'));};
      const timer=setTimeout(()=>{kill();finish(new Error('WORK_MODEL_TIMEOUT'));},timeoutMs);
      process.once('SIGTERM',cancel);process.once('SIGINT',cancel);
      child.on('error',()=>finish(new Error('WORK_MODEL_UNAVAILABLE')));
      child.stderr.on('data',(chunk:Buffer)=>{diagnostics=(diagnostics+chunk.toString()).slice(-16000);});
      child.stdout.on('data',(chunk:Buffer)=>{
        bytes+=chunk.length;if(bytes>16*1024*1024){kill();finish(new Error('WORK_MODEL_OUTPUT_LIMIT'));return;}
        const text=decoder.write(chunk);
        if(selection.provider==='claude'){stdout+=text;return;}
        buffer+=text;const lines=buffer.split('\n');buffer=lines.pop()??'';
        for(const line of lines){let event:any;try{event=JSON.parse(line);}catch{continue;}
          if(event.type==='thread.started'&&typeof event.thread_id==='string'){nativeSessionId=event.thread_id;onSession(event.thread_id);}
          if(event.type==='error'||event.type==='turn.failed')diagnostics=(diagnostics+'\n'+JSON.stringify(event)).slice(-16000);
        }
      });
      child.stdout.on('end',()=>{const tail=decoder.end();if(selection.provider==='claude')stdout+=tail;else buffer+=tail;});
      child.on('close',code=>finish(code===0?undefined:selection.provider==='claude'?claudeStageError('WORK_MODEL_FAILED',[stdout,diagnostics]):new Error('WORK_MODEL_FAILED')));
      child.stdin.on('error',()=>{});child.stdin.end(boardJobLine(BOARD_JOB_TAGS.workBrief)+prompt);
    });
    let raw:unknown;
    if(selection.provider==='claude'){
      const envelope=JSON.parse(stdout);
      if(claudeAuthBlockedResponse(envelope))throw claudeStageError('CLAUDE_SUBSCRIPTION_BLOCKED',envelope);
      if(claudeLimitResponse(envelope))throw new Error('CLAUDE_PLAN_LIMIT_REACHED');
      if(envelope.is_error)throw claudeStageError('WORK_MODEL_FAILED',envelope);
      if(!newsModelCheck(envelope.modelUsage??{},selection.model).ok)throw new Error('WORK_MODEL_MISMATCH');
      if(typeof envelope.session_id==='string'){nativeSessionId=envelope.session_id;onSession(nativeSessionId!);}
      raw=envelope.structured_output??JSON.parse(envelope.result);
    }else raw=JSON.parse(await readFile(output,'utf8'));
    const value=schema.parse(raw);
    validate?.(value);
    const temp=join(directory,randomUUID()+'.tmp');await writeFile(temp,JSON.stringify({inputHash,selection,nativeSessionId,value,...(skill?{skill:skill.receipt}:{})}),{mode:0o600});await rename(temp,receiptPath);
    return value;
  }catch(error){
    if(error instanceof z.ZodError)throw new Error('WORK_MODEL_SCHEMA');
    if(error instanceof SyntaxError)throw new Error('WORK_MODEL_JSON');
    if((error as NodeJS.ErrnoException).code==='ENOENT')throw new Error('WORK_MODEL_OUTPUT_MISSING');
    throw error;
  }finally{if(diagnostics)await writeFile(join(directory,'diagnostics.log'),diagnostics,{mode:0o600});}
}
