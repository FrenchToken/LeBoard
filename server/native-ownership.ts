import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { AgentSession, WorkspaceSnapshot } from '../shared/contracts';
import type { NativeProvider, NativeSessionIntegration } from '../shared/native-chat';
import { parseProcesses, descendant, type HostProcess } from './terminal-host';
const exec = promisify(execFile);
let processCache:{at:number;value:Promise<{available:boolean;processes:NativeProcess[]}>}|null=null;
export function readNativeProcesses(fresh=false){
  if(fresh||!processCache||Date.now()-processCache.at>500)processCache={at:Date.now(),value:exec('python3',[fileURLToPath(new URL('../scripts/native-processes.py',import.meta.url))],{timeout:6000,maxBuffer:512*1024}).then(r=>JSON.parse(r.stdout)).catch(()=>({available:false,processes:[]}))};
  return processCache.value;
}
/** A process just ended: a list read before that would name it as the holder again. */
export function forgetNativeProcesses(){processCache=null;}
export interface Ownership { owner: NativeSessionIntegration['owner']; reason: string | null; pids: number[] }
export interface NativeProcess { pid: number; sessionId: string | null; surface: 'desktop' | 'terminal' | 'unknown'; uncertain: boolean; cwd?: string }
type ObservedSession=Pick<AgentSession,'provider'|'nativeId'|'presence'>&{directory?:string|null};
/** npm's Codex launcher owns the native binary it starts. A sibling app does not. */
export function ownedProcessTree(processes:HostProcess[],roots:Set<number>):Set<number>{
  const present=new Set(processes.map(p=>p.pid));
  const liveRoots=[...roots].filter(pid=>present.has(pid));
  return new Set(processes.filter(p=>liveRoots.some(root=>descendant(processes,p.pid,root))).map(p=>p.pid));
}
export function decideOwnership(provider: NativeProvider, id: string, sessions: ObservedSession[], available: boolean, processes: {available:boolean;processes:NativeProcess[]}, owned: Set<number>): Ownership {
  if(!available)return {owner:'unknown',reason:'NATIVE_PRESENCE_UNAVAILABLE',pids:[]};
  const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH';}};
  const native=sessions.filter(s=>s.provider===provider&&s.nativeId===id&&s.presence&&(s.presence.status==='open'||!s.presence.pid||alive(s.presence.pid)));
  const external=native.filter(s=>!s.presence?.pid||!owned.has(s.presence.pid));
  if(external.length){const s=external[0];return {owner:s.presence?.status==='open'?s.presence.surface:'unknown',reason:'NATIVE_OWNED_ELSEWHERE',pids:external.flatMap(s=>s.presence?.pid?[s.presence.pid]:[])};}
  if(provider==='claude'){
    if(!processes.available)return {owner:'unknown',reason:'NATIVE_PRESENCE_UNAVAILABLE',pids:[]};
    const exact=processes.processes.filter(p=>p.sessionId===id&&!owned.has(p.pid));
    if(exact.length)return {owner:exact[0].surface,reason:'NATIVE_OWNED_ELSEWHERE',pids:exact.map(p=>p.pid)};
    const known=new Set(sessions.filter(s=>s.provider==='claude'&&s.presence?.status==='open').flatMap(s=>s.presence?.pid?[s.presence.pid]:[]));
    // A process we cannot name can hold only a thread of its own folder: an unnamed resume looks there. On 1-2/11 one such
    // process in another project stopped every chat and every wake on the machine for 12 hours.
    const folder=sessions.find(s=>s.provider==='claude'&&s.nativeId===id)?.directory??null;
    if(processes.processes.some(p=>p.uncertain&&!p.sessionId&&!known.has(p.pid)&&!owned.has(p.pid)&&(!p.cwd||!folder||p.cwd===folder)))return {owner:'unknown',reason:'NATIVE_OWNER_UNVERIFIED',pids:[]};
  }
  return {owner:owned.size?'board':'none',reason:null,pids:[...owned]};
}
/** The same folder can have two names (a symlink). A name that does not resolve becomes no name, and the old caution stays. */
export async function physicalFolders<T extends {provider:string;nativeId?:string|null;directory?:string|null}>(sessions:T[],id:string,processes:{available:boolean;processes:NativeProcess[]}){
  const real=(path:string|null|undefined)=>path?realpath(path).catch(()=>undefined):Promise.resolve(undefined);
  return {
    sessions:await Promise.all(sessions.map(async s=>s.nativeId===id?{...s,directory:await real(s.directory)??null}:s)),
    processes:{...processes,processes:await Promise.all(processes.processes.map(async p=>{
      if(!p.cwd)return p;const {cwd,...rest}=p,physical=await real(cwd);return physical?{...rest,cwd:physical}:rest;
    }))},
  };
}
export class NativeOwnership {
  constructor(private fresh:()=>Promise<{sessions:ObservedSession[];sources:NonNullable<WorkspaceSnapshot['presenceSources']>}>){ }
  async inspect(provider:NativeProvider,id:string,owned=new Set<number>()):Promise<Ownership>{
    const fresh=await this.fresh();
    // Admission must not reuse a process list from before a just-completed handoff.
    const processes=provider==='claude'?await readNativeProcesses(true):{available:true,processes:[]};
    let verified=owned;
    if(owned.size){
      try{
        const inventory=await exec('ps',['-axo','pid=,ppid=,tty=,comm='],{timeout:4000,maxBuffer:2*1024*1024});
        verified=ownedProcessTree(parseProcesses(inventory.stdout),owned);
      }catch{return {owner:'unknown',reason:'NATIVE_PRESENCE_UNAVAILABLE',pids:[]};}
    }
    const physical=await physicalFolders(fresh.sessions as (ObservedSession&{provider:string})[],id,processes);
    return decideOwnership(provider,id,physical.sessions as ObservedSession[],fresh.sources.some(s=>s.provider===provider&&s.available),physical.processes,verified);
  }
}
