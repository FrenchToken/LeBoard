import { spawn, type ChildProcess } from 'node:child_process';
import {BOARD_JOB_TAGS,boardJobLine} from '../shared/work-areas';
import { mkdir, writeFile, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalNewsUrl } from './news-validation';
import { PIPELINE_DEFAULTS, stageModel } from './routine-stage-settings';
import type { RoutineStageModel } from '../shared/workflow-details';
import { claudeLimitResponse, claudeStageError, subscriptionStageEnv, CODEX_CHATGPT_LOGIN } from './routine-stage-runner';
import { admitScheduledInput, type ScheduledInput } from './scheduled-reader-policy';
import type { SkillReceipt } from '../shared/skill-stage';
import { readerProcessGroup, stopReaderProcess } from './reader-process';

/**
 * The chosen model must do the work. A small auxiliary call by another model (the CLI's own session title, from
 * 2.1.317) no longer fails a finished edition; a swap does: no chosen model at all, or another model writing a fifth
 * of the output or more (Morning brief incident, 04/11).
 */
export function newsModelCheck(models:Record<string,{outputTokens?:number}>,selected:string){
  const outputs=Object.fromEntries(Object.keys(models).map(model=>[model,Number(models[model]?.outputTokens??0)]));
  const chosen=Object.keys(models).filter(model=>model.startsWith(selected)),others=Object.keys(models).filter(model=>!model.startsWith(selected));
  const total=Object.values(outputs).reduce((sum,n)=>sum+n,0),foreign=others.reduce((sum,model)=>sum+outputs[model],0);
  return {ok:chosen.length>0&&!(total>0&&foreign/total>=0.2),others,outputs};
}

export interface NativeNewsResult { value: unknown; nativeSessionId:string|null; receipts:Set<string>; inputTokens:number|null; outputTokens:number|null; observedAt:string; reused:boolean }
export function nativeNewsSchema(schema:z.ZodType):string { const value=z.toJSONSchema(schema); delete value.$schema; return JSON.stringify(value); }
export const newsInputHash = (provider:string,prompt:string,schema:string,selection?:RoutineStageModel) => createHash('sha256').update(JSON.stringify([provider,prompt,schema,selection??PIPELINE_DEFAULTS['morning-brief'][provider==='codex'?'readers':'synthesis']])).digest('hex');
/** Claude's plain input counter excludes both cache classes. Iterations replace top-level usage. */
export function claudeNewsInput(usage:any):number|null {
  const rows=Array.isArray(usage?.iterations)&&usage.iterations.length?usage.iterations:[usage];
  let total=0;
  for(const row of rows)for(const key of ['input_tokens','cache_read_input_tokens','cache_creation_input_tokens']){
    const value=row?.[key];if(typeof value!=='number'||!Number.isFinite(value)||value<0)return null;total+=value;
  }
  return total;
}
const active = new Set<ChildProcess>();
let cancelled = false;
const stopChild = stopReaderProcess;
export function cancelNewsCalls() { cancelled = true; for (const child of active) stopChild(child); }
/** Claude's web tools for a news reader. WebSearch only discovers; a page counts as read when WebFetch returned it. */
export const CLAUDE_WEB_TOOLS=['WebSearch','WebFetch'] as const;
export function claudeNewsArgs(selection:RoutineStageModel,sessionId:string,schema:string,web:boolean):string[]{
  return ['-p','--model',selection.model,'--effort',selection.effort,'--session-id',sessionId,'--restricted','--safe-mode','--strict-mcp-config',
    '--tools',web?CLAUDE_WEB_TOOLS.join(','):'',...(web?['--allowedTools',CLAUDE_WEB_TOOLS.join(',')]:[]),'--permission-mode','dontAsk','--json-schema',schema,
    '--output-format',web?'stream-json':'json',...(web?['--verbose']:[])];
}
/** The pages a Claude reader opened: each WebFetch result with its final URL and a success status. */
export function claudeFetchedUrls(event:any):string[]{
  if(event?.type!=='user')return [];
  const results=Array.isArray(event.tool_use_result)?event.tool_use_result:[event.tool_use_result];
  return results.flatMap((r:any)=>r&&typeof r==='object'&&typeof r.url==='string'&&typeof r.code==='number'&&r.code>=200&&r.code<400?[r.url]:[]);
}
/** In stream mode the envelope is the last `result` line; any tool other than the web tools stops the reader. */
export function claudeStreamEnvelope(stdout:string):any{
  const lines=stdout.split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
  const envelope=lines.filter(line=>line?.type==='result').at(-1);if(!envelope)throw new Error('NEWS_MODEL_FAILED');return envelope;
}
export async function nativeNewsCall(options:{provider:'codex'|'claude';directory:string;prompt:string;schema:z.ZodType;onSession:(id:string)=>void;timeoutMs?:number;reuseFromDirectory?:string;selection?:RoutineStageModel;onRead?:(url:string)=>void;input?:ScheduledInput;
  /** A reader that must open public pages. Codex always had live search; Claude gets WebSearch and WebFetch only when this is set. */
  web?:boolean;
  /** #611: skill injected from disk for prose synthesis, logged in receipt.json. */
  skill?:SkillReceipt; skillChars?:number}):Promise<NativeNewsResult> {
  if (cancelled) throw new Error('NEWS_JOB_CANCELLED');
  const selection=stageModel(options.selection??PIPELINE_DEFAULTS['morning-brief'][options.web||options.provider==='codex'?'readers':'synthesis'],options.provider);
  admitScheduledInput(selection,options.input??'bulk-reader',options.prompt,options.skillChars??0);
  await mkdir(options.directory,{recursive:true,mode:0o700});
  const schema=nativeNewsSchema(options.schema), inputHash=newsInputHash(options.provider,options.prompt,schema,selection);
  if(options.reuseFromDirectory){
    try{
      const saved=JSON.parse(await readFile(join(options.reuseFromDirectory,'receipt.json'),'utf8'));
      if(saved.inputHash===inputHash&&saved.provider===options.provider&&saved.nativeSessionId&&Date.now()-Date.parse(saved.observedAt)<24*3600_000){
        const value=options.schema.parse(saved.value);options.onSession(saved.nativeSessionId);for(const url of saved.urls)options.onRead?.(canonicalNewsUrl(url));
        return {value,nativeSessionId:saved.nativeSessionId,receipts:new Set(saved.urls.map(canonicalNewsUrl)),inputTokens:null,outputTokens:null,observedAt:saved.observedAt,reused:true};
      }
    }catch{/* An incomplete or mismatched cache is never treated as a successful read. */}
  }
  await writeFile(join(options.directory,'schema.json'),schema,{mode:0o600});
  const output=join(options.directory,'answer.json');
  const receipts=new Set<string>();let nativeSessionId:string|null=null,inputTokens:number|null=null,outputTokens:number|null=null;
  const claudeId=options.provider==='claude'?randomUUID():null;
  const args=options.provider==='codex' ? ['exec',...CODEX_CHATGPT_LOGIN,'--ignore-user-config','--skip-git-repo-check','--model',selection.model,'--sandbox','read-only','-c',`model_reasoning_effort=${JSON.stringify(selection.effort)}`,'-c','web_search="live"',...['shell_tool','apps','plugins','memories','hooks','multi_agent','computer_use','browser_use','in_app_browser','view_image'].flatMap(flag=>['--disable',flag]),'--output-schema',join(options.directory,'schema.json'),'--output-last-message',output,'--json','-']
    : claudeNewsArgs(selection,claudeId!,schema,options.web===true);
  const result=await new Promise<string>((resolve,reject)=>{
    const child=spawn(options.provider==='codex'?'codex':'claude',args,{cwd:options.directory,env:subscriptionStageEnv(),detached:readerProcessGroup,stdio:['pipe','pipe','pipe']});
    active.add(child); child.once('close', () => active.delete(child));
    let stdout='',stderr='',lineBuffer='',bytes=0,done=false;
    const timer=setTimeout(()=>{stopChild(child);finish(new Error('NEWS_MODEL_TIMEOUT'));},options.timeoutMs??600_000);
    const finish=(error?:Error)=>{if(done)return;done=true;clearTimeout(timer);error?reject(error):resolve(stdout);};
    child.on('error',()=>finish(new Error('NEWS_MODEL_UNAVAILABLE')));
    child.stderr.on('data',(chunk:Buffer)=>{stderr=(stderr+chunk.toString()).slice(-16000);}); // Classify locally; never publish native diagnostics.
    child.stdout.on('data',(chunk:Buffer)=>{
      bytes+=chunk.length;if(bytes>8*1024*1024){stopChild(child);finish(new Error('NEWS_OUTPUT_LIMIT'));return;}
      if(options.provider==='claude'){
        stdout+=chunk.toString();if(!options.web)return;
        lineBuffer+=chunk.toString();const lines=lineBuffer.split('\n');lineBuffer=lines.pop()??'';
        for(const line of lines){let event:any;try{event=JSON.parse(line);}catch{continue;}
          if(event.type==='assistant'&&(event.message?.content??[]).some((b:any)=>b?.type==='tool_use'&&![...CLAUDE_WEB_TOOLS,'StructuredOutput'].includes(b.name))){stopChild(child);finish(new Error('NEWS_TOOL_ATTEMPT'));return;}
          for(const raw of claudeFetchedUrls(event)){try{const url=canonicalNewsUrl(raw);receipts.add(url);options.onRead?.(url);}catch{/* Invalid external URL is never a source. */}}
        }
        return;
      }
      lineBuffer+=chunk.toString();const lines=lineBuffer.split('\n');lineBuffer=lines.pop()??'';
      for(const line of lines){let event:any;try{event=JSON.parse(line);}catch{continue;}
        if(event.type==='thread.started'&&typeof event.thread_id==='string'){nativeSessionId=event.thread_id;options.onSession(nativeSessionId!);}
        if(event.type==='turn.completed'){inputTokens=event.usage?.input_tokens??null;outputTokens=event.usage?.output_tokens??null;}
        const item=event.item;
        if(event.type==='item.completed'&&item?.type==='web_search'){
          const searched=item.action?.type==='search';
          // Search batches can include opened pages; keep view refs and drop search-hit refs.
          for(const row of item.results??[])if(row.url&&(!searched||(typeof row.ref_id==='string'&&/^turn\d+view\d+$/.test(row.ref_id)))){try{const url=canonicalNewsUrl(row.url);receipts.add(url);options.onRead?.(url);}catch{/* Invalid external URL is never a source. */}}
        }
      }
    });
    child.on('close',code=>finish(code===0?undefined:options.provider==='claude'?claudeStageError('NEWS_MODEL_FAILED',[stdout,stderr]):new Error('NEWS_MODEL_FAILED')));
    child.stdin.on('error',()=>{});child.stdin.end(boardJobLine(BOARD_JOB_TAGS.newsroom)+options.prompt);
  });
  let value:unknown;
  if(options.provider==='codex')value=JSON.parse(await readFile(output,'utf8'));
  else{
    const envelope=options.web?claudeStreamEnvelope(result):JSON.parse(result);
    if(claudeLimitResponse(envelope))throw new Error('CLAUDE_PLAN_LIMIT_REACHED');
    if(envelope.is_error)throw new Error('NEWS_MODEL_FAILED');
    if(typeof envelope.session_id==='string'){nativeSessionId=envelope.session_id;options.onSession(nativeSessionId!);}
    const models=(envelope.modelUsage??{}) as Record<string,{outputTokens?:number}>,check=newsModelCheck(models,selection.model);
    if(check.others.length)await writeFile(join(options.directory,'models.json'),JSON.stringify({selected:selection.model,models:check.outputs}),{mode:0o600}).catch(()=>undefined);
    if(!check.ok)throw new Error('NEWS_MODEL_MISMATCH');
    value=envelope.structured_output ?? JSON.parse(envelope.result);
    const usage=envelope.usage??{};inputTokens=claudeNewsInput(usage);outputTokens=usage.output_tokens??null;
  }
  const observedAt=new Date().toISOString(),temporary=join(options.directory,'receipt.tmp');
  await writeFile(temporary, JSON.stringify({inputHash,provider:options.provider,selection,value,nativeSessionId,urls:[...receipts],inputTokens,outputTokens,observedAt,...(options.skill?{skill:options.skill}:{})}), {mode:0o600});
  await rename(temporary,join(options.directory,'receipt.json'));
  return {value,nativeSessionId,receipts,inputTokens,outputTokens,observedAt,reused:false};
}
