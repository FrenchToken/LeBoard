import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { PersonalUsage } from '../shared/personal-agents';

export const validCost=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const tokens=(value:unknown)=>Number.isSafeInteger(value)&&Number(value)>=0?Number(value):null;
export function contextTokens(usage:any):number|null{
  if(!usage||tokens(usage.input_tokens)===null)return null;
  return usage.input_tokens+(tokens(usage.cache_read_input_tokens)??0)+(tokens(usage.cache_creation_input_tokens)??0);
}

/** Read only native accounting metadata from this exact managed session. */
export async function nativeSessionUsage(directory:string,nativeId:string):Promise<{cost:number|null;contextTokens:number|null}>{
  if(!/^[a-f0-9-]{36}$/i.test(nativeId))return {cost:null,contextTokens:null};
  const config=process.env.CLAUDE_CONFIG_DIR??join(homedir(),'.claude');
  const file=join(config,'projects',directory.replace(/[^a-zA-Z0-9]/g,'-'),nativeId+'.jsonl');
  let cost:number|null=null,context:number|null=null;
  try{
    const info=await lstat(file);if(!info.isFile()||info.isSymbolicLink()||info.size>128*1024*1024)return {cost:null,contextTokens:null};
    const stream=createReadStream(file,{encoding:'utf8'}),lines=createInterface({input:stream,crlfDelay:Infinity});
    try{for await(const line of lines){
      if(line.length>2*1024*1024)continue;
      let row:any;try{row=JSON.parse(line);}catch{continue;}
      if(row.type==='cost-state'&&row.sessionId===nativeId&&validCost(row.totalCostUSD))cost=row.totalCostUSD;
      if(row.type==='assistant'){const value=contextTokens(row.message?.usage);if(value!==null)context=value;}
      // A compaction ends the old size. Nothing else says so until the next reply.
      if(row.type==='system'&&row.subtype==='compact_boundary')context=tokens(row.compactMetadata?.postTokens)??0;
    }}finally{lines.close();stream.destroy();}
  }catch{return {cost:null,contextTokens:null};}
  return {cost,contextTokens:context};
}

export function personalUsage(total:unknown,baseline:number|null,context:number|null,input:unknown,output:unknown,resume:boolean):{cost:number|null;usage:PersonalUsage}{
  const known=validCost(total)&&baseline!==null&&total>=baseline;
  return {cost:known?total-baseline:null,usage:{sessionTotalUsd:validCost(total)?total:null,baselineUsd:baseline,
    costScope:known?(resume?'session-delta':'fresh-session'):'unknown',contextTokens:context,inputTokens:tokens(input),outputTokens:tokens(output)}};
}
