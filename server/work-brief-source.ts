import { firstInstantOfDay } from '../shared/zoned-time';
import { boardTimezone } from '../shared/board-settings';
import { readdir, stat, realpath, open } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { codexMetadata, childMetadata, NATIVE_UUID } from './native-catalog';
import { projectTranscriptRow } from './transcript';
import type { WorkSession, WorkBriefEdition, WorkGithub } from '../shared/work-brief';
const exec = promisify(execFile);
const paris = () => new Intl.DateTimeFormat('en-CA', {timeZone:boardTimezone(),year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
export function workDate(now = new Date()):string { const p=Object.fromEntries(paris().formatToParts(now).map(v=>[v.type,v.value]));return `${p.year}-${p.month}-${p.day}`; }
export function validWorkDate(date:string):boolean {return /^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date;}
/** Separate day starts preserve short and long days across clock changes. */
export function workWindow(date:string) {
  if(!validWorkDate(date))throw new Error('WORK_INVALID_DATE');
  const previous=new Date(Date.parse(date)-86400_000).toISOString().slice(0,10);
  const start=(d:string)=>{const at=firstInstantOfDay(d,boardTimezone());if(!at)throw new Error('WORK_INVALID_DATE');return at;};
  return {sourceDate:previous,from:start(previous),to:start(date)};
}
export function workAfterCollection(now:Date):boolean {return Number(paris().formatToParts(now).find(p=>p.type==='hour')!.value)>=8;}
export interface WorkMessage { id:string; at:string; role:'user'|'assistant'|'agent-input'; text:string; cwd?:string|null }
export interface WorkSource { session:WorkSession; messages:WorkMessage[]; githubIds:string[] }
export interface WorkPacket { sources:WorkSource[]; github:WorkGithub[]; coverage:WorkBriefEdition['coverage'] }
export function cleanWorkText(text:string):string {
  return text.replace(/```[\s\S]*?```/g,'[code excerpt omitted]')
    .replace(/(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{12,})/g,'[redacted]')
    .replace(/\b(Bearer\s+)[^\s"'<>]+/gi,'$1[redacted]')
    .replace(/\b(password|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*["']?[^\s"'<>]+/gi,'$1=[redacted]')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,'[redacted key]')
    .replace(/<in-app-browser-context[\s\S]*?<\/in-app-browser-context>/g,'').trim();
}
export function githubMentions(text:string, repository:string|null=null):{repository:string;number:number;kind:'issue'|'pull'}[] {
  const found=new Map<string,{repository:string;number:number;kind:'issue'|'pull'}>();
  const add=(repo:string,n:string,kind:'issue'|'pull')=>{const number=Number(n);if(/^[\w.-]+\/[\w.-]+$/.test(repo)&&number>0&&Number.isSafeInteger(number))found.set(`${repo.toLowerCase()}#${number}`,{repository:repo,number,kind});};
  for(const m of text.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)\b/g))add(m[1],m[3],m[2]==='pull'?'pull':'issue');
  for(const m of text.matchAll(/\b([\w.-]+\/[\w.-]+)#(\d+)\b/g))add(m[1],m[2],'issue');
  // A folder is not enough evidence for a bare number: cross-project chats are common.
  if(repository)for(const m of text.matchAll(/\b([\w.-]+)#(\d+)\b/g))if(m[1].toLowerCase()===repository.split('/')[1].toLowerCase())add(repository,m[2],'issue');
  return [...found.values()];
}
async function gitRepository(cwd:string|null):Promise<string|null>{
  if(!cwd)return null;
  try{const {stdout}=await exec('git',['-C',cwd,'config','--get','remote.origin.url'],{timeout:1500,maxBuffer:4096,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}});return stdout.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/)?.[1]??null;}catch{return null;}
}
async function* completeLines(path:string){
  const handle=await open(path,'r');
  try{
    const before=await handle.stat();if(!before.size)return;
    const last=Buffer.alloc(1);await handle.read(last,0,1,before.size-1);
    const reader=createInterface({input:handle.createReadStream({start:0,end:before.size-1,autoClose:false}),crlfDelay:Infinity});
    let pending:string|null=null;
    for await(const line of reader){if(pending!==null)yield pending;pending=line;}
    if(last[0]===10&&pending!==null)yield pending;
    const after=await stat(path);
    if(after.dev!==before.dev||after.ino!==before.ino||after.size<before.size)throw new Error('WORK_SOURCE_CHANGED');
  }finally{await handle.close();}
}
export async function collectWork(home:string,date:string,excludedSessionIds:ReadonlySet<string>=new Set()):Promise<WorkPacket>{
  const {from,to}=workWindow(date), start=Date.parse(from),end=Date.parse(to);
  const coverage:WorkPacket['coverage']={filesScanned:0,messages:0,skippedRecords:0,excludedInternal:0,warnings:[]};
  const files:{path:string;provider:'claude'|'codex'}[]=[],seenPaths=new Set<string>();
  async function walk(path:string,provider:'claude'|'codex',required=false){
    let entries;try{entries=await readdir(path,{withFileTypes:true});}catch(error){if(required||(error as NodeJS.ErrnoException).code!=='ENOENT')coverage.warnings.push(`${provider.toUpperCase()}_SOURCE_UNAVAILABLE`);return;}
    for(const entry of entries){const p=join(path,entry.name);if(entry.isDirectory())await walk(p,provider);else if(entry.isFile()&&entry.name.endsWith('.jsonl')){
      try{if((await stat(p)).mtimeMs<start)continue;const actual=await realpath(p);if(!seenPaths.has(actual)){seenPaths.add(actual);files.push({path:actual,provider});}}catch{coverage.warnings.push(`${provider.toUpperCase()}_FILE_UNAVAILABLE`);}
    }}
  }
  await Promise.all([walk(join(home,'.codex/sessions'),'codex',true),walk(join(home,'.codex/archived_sessions'),'codex'),walk(join(home,'.claude/projects'),'claude',true)]);
  const metadata=await codexMetadata(home), sources=new Map<string,WorkSource>(),github=new Map<string,WorkGithub>(),repoCache=new Map<string,Promise<string|null>>();
  for(const file of files.sort((a,b)=>a.path.localeCompare(b.path))){
    coverage.filesScanned++;let nativeId:string|null=null,cwd:string|null=null,child:string|null=null,title:string|null=null,parentId:string|null=null,internal=false,skipped=0;
    const messages:WorkMessage[]=[];
    try{
      const lines=completeLines(file.path);
      let lineNo=0;
      for await(const line of lines){lineNo++;if(line.length>8*1024*1024){skipped++;continue;}let row:any;try{row=JSON.parse(line);}catch{skipped++;continue;}
        if(file.provider==='codex'&&row.type==='session_meta'){
          if(NATIVE_UUID.test(row.payload?.id??''))nativeId=row.payload.id;
          cwd=typeof row.payload?.cwd==='string'?row.payload.cwd:null;
          internal=metadata.get(nativeId??'')?.internal===true;
          parentId=metadata.get(nativeId??'')?.spawnedBy?.parentSessionId??null;
          if(cwd?.includes('/work-brief/runs/'))internal=true;
        }
        if(file.provider==='codex'&&row.type==='turn_context'&&typeof row.payload?.cwd==='string')cwd=row.payload.cwd;
        if(file.provider==='claude'){
          if(NATIVE_UUID.test(row.sessionId??''))nativeId=row.sessionId;
          if(typeof row.cwd==='string')cwd=row.cwd;
          if(file.path.includes('/subagents/')&&typeof row.agentId==='string')child=row.agentId;
          if(row.type==='custom-title'&&typeof row.customTitle==='string')title=row.customTitle;
          if(!title&&row.type==='ai-title'&&typeof row.aiTitle==='string')title=row.aiTitle;
        }
        if(row.isCompactSummary||row.isVisibleInTranscriptOnly)continue;
        const stamp=Date.parse(row.timestamp);if(!Number.isFinite(stamp)||stamp<start||stamp>=end)continue;
        const projected=projectTranscriptRow(file.provider,row,String(lineNo),false,child&&nativeId?{parent:nativeId,agent:child}:undefined);
        for(const msg of projected){
          if(!['user','assistant'].includes(msg.role))continue;
          if(/^\s*\[(MASTER_BOARD_WORK_BRIEF|MASTER_BOARD_NEWSROOM)\]/.test(msg.text)){internal=true;continue;}
          if(/^\s*<(task-notification|system-reminder|environment_context|INSTRUCTIONS)\b/.test(msg.text)||/^This session is being continued from a previous conversation/.test(msg.text))continue;
          const text=cleanWorkText(msg.text);if(!text)continue;
          const id=createHash('sha256').update(JSON.stringify([row.uuid??row.payload?.id??null,stamp,msg.role,text])).digest('hex').slice(0,24);
          messages.push({id,at:new Date(stamp).toISOString(),role:msg.role==='assistant'?'assistant':parentId||child?'agent-input':'user',text,cwd});
        }
      }
    }catch{messages.length=0;skipped++;coverage.warnings.push(`${file.provider.toUpperCase()}_FILE_READ_FAILED`);}
    coverage.skippedRecords+=skipped;
    if(internal){coverage.excludedInternal++;continue;}
    if(!messages.length)continue;
    if(!nativeId){coverage.warnings.push('SESSION_ID_UNAVAILABLE');continue;}
    const id=child?`claude:${nativeId}:agent:${child}`:`${file.provider}:${nativeId}`;
    if(excludedSessionIds.has(id)){coverage.excludedInternal++;continue;}
    if(child){parentId=`claude:${nativeId}`;title=(await childMetadata(file.path)).title??title;}
    if(file.provider==='codex')title=metadata.get(nativeId)?.name??metadata.get(nativeId)?.title??title;
    title=cleanWorkText(title??messages.find(m=>m.role==='user')?.text.slice(0,120)??`${file.provider} ${child??nativeId}`).slice(0,180);
    const existing=sources.get(id);const byId=new Map((existing?.messages??[]).map(m=>[m.id,m]));for(const m of messages)byId.set(m.id,m);
    const ordered=[...byId.values()].sort((a,b)=>a.at.localeCompare(b.at));
    const source:WorkSource={session:{id,nativeId:child??nativeId,provider:file.provider,title,cwd,parentId,lastInteractionAt:ordered.at(-1)!.at,messages:ordered.length,readState:skipped?'partial':existing?.session.readState??'read',summary:null},messages:ordered,githubIds:existing?.githubIds??[]};
    for(const m of messages){
      const key=m.cwd??'';if(!repoCache.has(key))repoCache.set(key,gitRepository(m.cwd??null));const repo=await repoCache.get(key)!;
      for(const ref of githubMentions(m.text,repo)){
      const gid=`${ref.repository.toLowerCase()}#${ref.number}`;
      if(!github.has(gid))github.set(gid,{...ref,id:gid,url:`https://github.com/${ref.repository}/${ref.kind==='pull'?'pull':'issues'}/${ref.number}`,title:null,state:null,draft:null,checkedAt:new Date().toISOString(),verification:'unavailable',sessionIds:[]});
      const g=github.get(gid)!;if(!g.sessionIds.includes(id))g.sessionIds.push(id);
      if(!source.githubIds.includes(gid))source.githubIds.push(gid);
      }
    }
    sources.set(id,source);
  }
  coverage.messages=[...sources.values()].reduce((n,s)=>n+s.messages.length,0);
  if(coverage.skippedRecords)coverage.warnings.push('RECORDS_UNREADABLE');
  coverage.warnings=[...new Set(coverage.warnings)];
  return {sources:[...sources.values()].sort((a,b)=>b.session.lastInteractionAt.localeCompare(a.session.lastInteractionAt)),github:[...github.values()],coverage};
}
/** Conservative payload and output bounds shared by Luna and Haiku readers. */
/**
 * One reader batch. 17 Nov: 100,000 bytes and 20 conversations per call made Haiku 5.5 write 20 bilingual notes in
 * one answer and the first batch ran out of time. Smaller batches give more calls, each short and cached on its own.
 */
export const WORK_READER_BYTES=60_000;
export const WORK_READER_SESSIONS=12;
/** Split serialized bytes, including escaped text and metadata, without dropping a character. */
export function workChunks(packet:WorkPacket,budget=WORK_READER_BYTES):WorkSource[][]{
  if(!Number.isFinite(budget)||budget<2)throw new Error('WORK_CHUNK_BUDGET');
  const chunks:WorkSource[][]=[];let current:WorkSource[]=[];
  const flush=()=>{if(current.length){chunks.push(current);current=[];}};
  for(const source of packet.sources)for(const message of source.messages){
    let offset=0;
    while(offset<message.text.length){
      if(current.length>=WORK_READER_SESSIONS&&!current.some(s=>s.session.id===source.session.id))flush();
      let length=Math.min(message.text.length-offset,Math.max(1,Math.floor(budget/8)));
      for(;;){
        const candidate=current.map(s=>({...s,messages:[...s.messages]}));
        let target=candidate.find(s=>s.session.id===source.session.id);
        if(!target){target={...source,messages:[]};candidate.push(target);}
        target.messages.push({...message,text:message.text.slice(offset,offset+length)});
        if(Buffer.byteLength(JSON.stringify(candidate),'utf8')<=budget){current=candidate;offset+=length;break;}
        if(current.length){flush();continue;}
        if(length===1)throw new Error('WORK_CHUNK_METADATA_TOO_LARGE');
        length=Math.max(1,Math.floor(length/2));
      }
    }
  }
  flush();return chunks;
}
