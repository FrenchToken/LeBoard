import { spawn } from 'node:child_process';
import { readFileSync, existsSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Runtime } from './config';
import type { WorkBriefReceipt } from '../shared/work-brief';
import { WorkBriefStore } from './work-brief-store';
import { workDate } from './work-brief-source';
import { newsProcessAlive } from './news-jobs';
import { WorkflowLeaseManager } from './workflow-supervisor';

const WORK_BRIEF_STALE_LOCK_MS = 3 * 60 * 60_000;

export class WorkBriefJobError extends Error { readonly code='WORK_REQUEST_CONFLICT'; }
export interface WorkBriefLaunch {requestId:string;trigger:'manual'|'catch-up'}
export function workBriefWorkerArgs(root:string,date:string,trigger:WorkBriefLaunch['trigger']):string[]{
  return ['--import','tsx',join(root,'scripts/work-brief.ts'),'daily',...(trigger==='manual'?[date,'--retry-failed']:['--catch-up'])];
}

export function recoverWorkBrief(runtime:Runtime,store:WorkBriefStore){
  // Reap any stale SQLite lease for work-recall first.
  try{new WorkflowLeaseManager(store.db).reapStale({workflowId:'work-recall'});}catch{/* ignore if read-only */}
  const path=join(runtime.dataDir,'work-brief/worker.lock');
  try{
    const raw=readFileSync(path,'utf8'),lock=JSON.parse(raw);
    const lockAgeMs=typeof lock.at==='string'?Date.now()-Date.parse(lock.at):0;
    const alive=Number.isSafeInteger(lock.pid)&&lock.pid>=1&&newsProcessAlive(lock.pid);
    if(alive&&(!Number.isFinite(lockAgeMs)||lockAgeMs<WORK_BRIEF_STALE_LOCK_MS))return;
    const e=store.get(lock.date);
    if(e?.status==='running'){e.status='interrupted';e.stage='finished';e.error='WORK_WORKER_EXITED';e.finishedAt=new Date().toISOString();store.save(e);}
    if(readFileSync(path,'utf8')===raw)unlinkSync(path);
  }catch{/* Unknown ownership is not permission to start a competing worker. */}
}
export class WorkBriefJobs {
  private launching:string|null=null;
  constructor(private runtime:Runtime,private store:WorkBriefStore,private start:typeof spawn=spawn){
    store.db.exec('CREATE TABLE IF NOT EXISTS work_brief_launch_requests(id TEXT PRIMARY KEY,trigger TEXT NOT NULL,receipt TEXT NOT NULL)');
  }
  launch(input:WorkBriefLaunch):WorkBriefReceipt{
    const priorRequest=this.store.db.prepare('SELECT trigger,receipt FROM work_brief_launch_requests WHERE id=?').get(input.requestId) as {trigger:string;receipt:string}|undefined;
    if(priorRequest){if(priorRequest.trigger!==input.trigger)throw new WorkBriefJobError('This request ID belongs to a different preparation request.');return JSON.parse(priorRequest.receipt);}
    const date=workDate(),receipt=(reason:WorkBriefReceipt['reason']):WorkBriefReceipt=>({date,accepted:reason==='started',reason});
    const remember=(reason:WorkBriefReceipt['reason'])=>{const result=receipt(reason);this.store.db.prepare('INSERT INTO work_brief_launch_requests VALUES(?,?,?)').run(input.requestId,input.trigger,JSON.stringify(result));return result;};
    // A test server never starts real model runs.
    if(!this.store.settings().enabled||this.runtime.demo||process.env.MASTER_BOARD_NO_JOBS)return remember('disabled');
    recoverWorkBrief(this.runtime,this.store);const prior=this.store.get(date);
    if(this.launching||prior?.status==='running')return remember('running');
    if(prior&&['complete','partial'].includes(prior.status))return remember('complete');
    // An unreadable or still-owned lock is never permission to launch another worker.
    if(existsSync(join(this.runtime.dataDir,'work-brief/worker.lock')))return remember('locked');
    if(input.trigger!=='manual'){
      if(this.store.failures(date)>=3)return remember('retry-limit');
      if(prior?.finishedAt&&Date.now()-Date.parse(prior.finishedAt)<15*60_000)return remember('cooldown');
    }
    const root=dirname(dirname(fileURLToPath(import.meta.url)));this.launching=input.requestId;
    const result=remember('started');
    const release=()=>{if(this.launching===input.requestId)this.launching=null;};
    const failed=()=>{release();this.store.db.prepare('UPDATE work_brief_launch_requests SET receipt=? WHERE id=?').run(JSON.stringify(receipt('failed')),input.requestId);};
    try{
      const child=this.start(process.execPath,workBriefWorkerArgs(root,date,input.trigger),{cwd:root,env:{...process.env,MASTER_BOARD_DATA_DIR:this.runtime.dataDir},stdio:'ignore',detached:true});
      child.on('error',failed);child.on('exit',release);child.unref();
    }catch{failed();return receipt('failed');}
    return result;
  }
}
