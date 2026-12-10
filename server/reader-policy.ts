import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { lstatSync, readFileSync } from 'node:fs';
import type { PersonalEventInput } from '../shared/personal-agents';
import { PersonalAgentError } from './personal-agent-runtime';

export const ReaderWorkPolicySchema=z.object({schema:z.literal('master-board.reader-work-policy/1'),revision:z.literal('work-sessions/2'),generatedAt:z.string().datetime({offset:true}),
  sessions:z.array(z.object({provider:z.enum(['claude','codex']),sessionId:z.string().uuid(),state:z.enum(['allowed','excluded','unverified']),reason:z.enum(['agora','managed_role','automation','private']).nullable()}).strict()).max(100_000)}).strict();

export async function readReaderWorkPolicy(directory:string,expectedHash?:string){
  try{
    const path=join(directory,'work-policy.json'),info=await lstat(path);
    if(!info.isFile()||info.isSymbolicLink()||info.size>24_000_000)throw Error('invalid policy file');
    const bytes=await readFile(path);
    if(expectedHash&&createHash('sha256').update(bytes).digest('hex')!==expectedHash)throw Error('policy changed');
    return ReaderWorkPolicySchema.parse(JSON.parse(bytes.toString('utf8')));
  }catch{throw new PersonalAgentError('READER_WORK_POLICY_UNVERIFIED');}
}

/** Check queued observations again at Tutor admission, including deliveries
 * made before the policy migration. No source text or native files are read. */
export function readerEventPolicy(directory:string):(event:PersonalEventInput)=>string|null {
  let identity='', states=new Map<string,string>();
  return event=>{
    if(event.type!=='reader-observations')return null;
    try{
      const path=join(directory,'work-policy.json'),info=lstatSync(path,{bigint:true});
      if(!info.isFile()||info.isSymbolicLink()||info.size>24_000_000n)return 'READER_WORK_POLICY_UNVERIFIED';
      const current=[info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');
      if(current!==identity){
        const policy=ReaderWorkPolicySchema.parse(JSON.parse(readFileSync(path,'utf8')));
        states=new Map(policy.sessions.map(s=>[`${s.provider}:${s.sessionId}`,s.state]));identity=current;
      }
      const observations=z.array(z.object({sources:z.array(z.object({provider:z.enum(['claude','codex']),sessionId:z.string().uuid()})).min(1)})).min(1).parse(event.payload.observations);
      const sources=observations.flatMap(o=>o.sources).map(s=>states.get(`${s.provider}:${s.sessionId}`));
      if(sources.includes('excluded'))return 'READER_SESSION_EXCLUDED';
      return sources.every(state=>state==='allowed')?null:'READER_SESSION_UNVERIFIED';
    }catch{return 'READER_WORK_POLICY_UNVERIFIED';}
  };
}
