import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Runtime } from './config';
import type { PersonalAgentRun } from '../shared/personal-agents';
import { AttentionError, type Caller } from './attention';
import { CallerSchemaPattern, type ToolIdentity } from './native-inputs';

const exec=promisify(execFile),hash=(token:string)=>createHash('sha256').update(token).digest('hex');
const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH';}};
export interface ManagedInputLease {mcpConfig:string;bindChild:(pid:number)=>void;renew?:()=>void;revoke:()=>Promise<void>}
interface Capability {hash:string;run_id:string;native_id:string;owner_id:string;instance:string;owner_pid:number;child_pid:number|null;expires:number;revoked:number}

/** Fresh OS process ancestry, never a caller-supplied parent identity. */
export async function managedHelperDescendsFrom(helperPid:number,childPid:number):Promise<boolean>{
  if(!Number.isSafeInteger(helperPid)||helperPid<1||helperPid===childPid)return false;
  const {stdout}=await exec('ps',['-axo','pid=,ppid='],{timeout:3000,maxBuffer:1024*1024});
  const parents=new Map<number,number>();for(const line of stdout.split('\n')){const p=line.trim().split(/\s+/).map(Number);if(p.length===2)parents.set(p[0],p[1]);}
  const seen=new Set<number>();let pid=helperPid;
  while(pid>1&&!seen.has(pid)){seen.add(pid);const parent=parents.get(pid);if(parent===childPid)return true;if(!parent)return false;pid=parent;}
  return false;
}

/** Run-scoped question transport only. Neither the raw secret nor its file enters a public run receipt. */
export class ManagedInput {
  private instance=randomUUID();
  constructor(private runtime:Runtime,private db:DatabaseSync,private options:{now?:()=>number;alive?:(pid:number)=>boolean;descendant?:(helper:number,child:number)=>Promise<boolean>;
    /** For a live role run: true only while that run's own turn executes. Absent means live runs are refused. */
    turnStarted?:(runId:string)=>boolean}={}){
    db.exec(`CREATE TABLE IF NOT EXISTS managed_input_capabilities(hash TEXT PRIMARY KEY,run_id TEXT UNIQUE NOT NULL,native_id TEXT NOT NULL,owner_id TEXT NOT NULL,
      instance TEXT NOT NULL,owner_pid INTEGER NOT NULL,child_pid INTEGER,expires INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0)`);
  }
  /** The native session of the running Board turn that holds this credential. Throws when it is not a live turn's own. */
  ownerOf(token:string):string{
    const cap=this.issued(this.db.prepare('SELECT * FROM managed_input_capabilities WHERE hash=?').get(hash(token)) as unknown as Capability|undefined);
    this.running(cap);
    return cap.native_id;
  }
  knows(token:string){return /^[a-f0-9]{64}$/.test(token)&&Boolean(this.db.prepare('SELECT 1 FROM managed_input_capabilities WHERE hash=?').get(hash(token)));}
  async prepare(run:PersonalAgentRun,maxTimeMs:number|null):Promise<ManagedInputLease>{
    const row=this.db.prepare("SELECT payload FROM personal_agent_runs WHERE id=? AND status='running'").get(run.id) as {payload:string}|undefined;
    if(!row||JSON.parse(row.payload).ownerId!==run.ownerId||run.ownerPid!==process.pid)throw new AttentionError('MANAGED_RUN_NOT_OWNED',403);
    const leaseMs=maxTimeMs??120_000;
    const token=randomBytes(32).toString('hex'),directory=join(this.runtime.dataDir,'managed-input',run.id+'-'+(run.attempts?.length??1)),config=join(directory,'input-tool.json'),mcpConfig=join(directory,'mcp.json');
    await mkdir(directory,{recursive:true,mode:0o700});
    try{
      await writeFile(config,JSON.stringify({url:`http://127.0.0.1:${this.runtime.port}`,token,managed:{runId:run.id,nativeId:run.nativeId}}),{mode:0o600,flag:'wx'});
      await writeFile(mcpConfig,JSON.stringify({mcpServers:{master_board:{type:'stdio',command:process.execPath,args:[fileURLToPath(new URL('../scripts/human-input.mjs',import.meta.url)),'--config',config]}}}),{mode:0o600,flag:'wx'});
      // A closed attempt revokes its proof before publishing retrying. Never replace an active capability.
      const changed=this.db.prepare(`INSERT INTO managed_input_capabilities VALUES(?,?,?,?,?,?,NULL,?,0)
        ON CONFLICT(run_id) DO UPDATE SET hash=excluded.hash,native_id=excluded.native_id,owner_id=excluded.owner_id,
          instance=excluded.instance,owner_pid=excluded.owner_pid,child_pid=NULL,expires=excluded.expires,revoked=0
        WHERE managed_input_capabilities.revoked=1`).run(hash(token),run.id,run.nativeId,run.ownerId,this.instance,process.pid,(this.options.now??Date.now)()+leaseMs);
      if(!changed.changes)throw new AttentionError('MANAGED_RUN_ALREADY_LEASED',403);
    }catch(error){await rm(directory,{recursive:true,force:true});throw error;}
    return {mcpConfig,renew:maxTimeMs===null?()=>{
      const changed=this.db.prepare(`UPDATE managed_input_capabilities SET expires=? WHERE hash=? AND revoked=0
        AND EXISTS(SELECT 1 FROM personal_agent_runs WHERE id=? AND status='running' AND json_extract(payload,'$.ownerId')=?)`)
        .run((this.options.now??Date.now)()+leaseMs,hash(token),run.id,run.ownerId);
      if(!changed.changes)throw new AttentionError('MANAGED_RUN_NOT_ACTIVE',403);
    }:undefined,bindChild:pid=>{
      if(!Number.isSafeInteger(pid)||pid<1)throw new AttentionError('MANAGED_CHILD_INVALID',403);
      const changed=this.db.prepare('UPDATE managed_input_capabilities SET child_pid=? WHERE hash=? AND child_pid IS NULL AND revoked=0').run(pid,hash(token));
      if(!changed.changes)throw new AttentionError('MANAGED_CHILD_CHANGED',403);
    },revoke:async()=>{this.db.prepare('UPDATE managed_input_capabilities SET revoked=1 WHERE hash=?').run(hash(token));await rm(directory,{recursive:true,force:true}).catch(()=>{});}};
  }
  private issued(cap:Capability|undefined):Capability{
    if(!cap||cap.revoked||cap.instance!==this.instance||cap.owner_pid!==process.pid||cap.expires<=(this.options.now??Date.now)())throw new AttentionError('MANAGED_RUN_EXPIRED',403);
    return cap;
  }
  private running(cap:Capability){
    const row=this.db.prepare("SELECT payload FROM personal_agent_runs WHERE id=? AND status='running'").get(cap.run_id) as {payload:string}|undefined;
    const run:PersonalAgentRun|undefined=row?JSON.parse(row.payload):undefined;
    if(!run||run.nativeId!==cap.native_id||run.ownerId!==cap.owner_id||run.ownerPid!==cap.owner_pid||!cap.child_pid||run.childPid!==cap.child_pid||!(this.options.alive??alive)(cap.child_pid))throw new AttentionError('MANAGED_RUN_NOT_ACTIVE',403);
    // A live process serves peer turns too: its helper may act for the Board only during this run's own turn.
    if(run.transport==='live'&&!(this.options.turnStarted?.(cap.run_id)??false))throw new AttentionError('MANAGED_RUN_NOT_ACTIVE',403);
  }
  private current(token:string,identity:ToolIdentity):Capability{
    const cap=this.issued(this.db.prepare('SELECT * FROM managed_input_capabilities WHERE hash=?').get(hash(token)) as unknown as Capability|undefined);
    if(identity.provider!=='claude'||identity.parentSessionId!==cap.native_id||!CallerSchemaPattern.test(identity.toolUseId))throw new AttentionError('MANAGED_CALLER_MISMATCH',403);
    this.running(cap);
    return cap;
  }
  async authorize(token:string,identity:ToolIdentity,helperPid:number):Promise<Caller>{
    const cap=this.current(token,identity);
    if(!await (this.options.descendant??managedHelperDescendsFrom)(helperPid,cap.child_pid!))throw new AttentionError('MANAGED_HELPER_NOT_OWNED',403);
    // Process inspection is asynchronous. Recheck the lease and run before admitting the operation.
    this.current(token,identity);
    return {sessionId:`claude:${cap.native_id}`,parent:cap.native_id,toolUseId:identity.toolUseId,attribution:'connection',runId:cap.run_id};
  }
  /** Revalidate a previously authenticated helper immediately before a mutation after asynchronous source reads. */
  recheck(token:string,identity:ToolIdentity){this.current(token,identity);}
  /** A Board turn holds a thread from the issue of its credential to its revocation. Before that nothing runs there: a chat stays free while the Board checks who owns the thread. */
  holdsThread(identity:ToolIdentity){
    return identity.provider==='claude'&&Boolean(this.db.prepare(`SELECT 1 FROM managed_input_capabilities c JOIN personal_agent_runs r ON r.id=c.run_id
      WHERE c.native_id=? AND c.revoked=0 AND c.instance=? AND r.status='running' LIMIT 1`).get(identity.parentSessionId,this.instance));
  }
  private assertThreadFree(identity:ToolIdentity){if(this.holdsThread(identity))throw new AttentionError('MANAGED_RUN_CAPABILITY_REQUIRED',403);}
  /**
   * The one turn check. Run it after the last asynchronous read, immediately before a protected read or change on a role's thread.
   * A run's caller must still be inside that run. Any other caller must not be on a thread a Board turn holds now: only that run
   * speaks for it. This reads the run, never the role's mode: with one thread (1/11) the mode is always managed, and a chat he holds
   * in Desktop has no run. The card store runs it for every caller, so a route cannot forget it.
   */
  admit(caller:Caller){
    if(caller.runId)this.running(this.issued(this.db.prepare('SELECT * FROM managed_input_capabilities WHERE run_id=?').get(caller.runId) as unknown as Capability|undefined));
    else{
      // claude:<thread>, or claude:<thread>:agent:<child> for a sub-agent of that thread.
      const thread=/^claude:([^:]+)/.exec(caller.sessionId)?.[1];
      if(thread)this.assertThreadFree({provider:'claude',parentSessionId:thread,toolUseId:caller.toolUseId});
    }
  }
  /**
   * Who an input call speaks as, checked at entry. A run's credential proves its run. Any other credential is the shared one and gives
   * a null caller: the call then proves its identity like any native session, with its transcript or a delivery token.
   * `check` repeats the turn check for this call. Paths outside the card store run it after their last asynchronous read.
   */
  async gate(credential:string,identity:ToolIdentity,helperPid:string|undefined):Promise<{caller:Caller|null;check:()=>void}>{
    if(this.knows(credential)){
      const caller=await this.authorize(credential,identity,z.coerce.number().int().positive().parse(helperPid));
      return {caller,check:()=>this.recheck(credential,identity)};
    }
    const check=()=>this.assertThreadFree(identity);
    check();
    return {caller:null,check};
  }
}
