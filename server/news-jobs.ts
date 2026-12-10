import { spawn } from 'node:child_process';
import { readFileSync, existsSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Runtime } from './config';
import type { NewsRunReceipt } from '../shared/news';
import { NewsStore } from './news-store';
import { newsDate } from './news-pipeline';
import { WorkflowLeaseManager } from './workflow-supervisor';

const NEWS_STALE_LOCK_MS = 3 * 60 * 60_000;

export function newsProcessAlive(pid:number):boolean {if(!Number.isSafeInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH';}}
export function recoverNewsWorker(runtime:Runtime,store:NewsStore):void {
  try{new WorkflowLeaseManager(store.db).reapStale({workflowId:'morning-brief'});}catch{/* ignore if read-only */}
  const path=join(runtime.dataDir,'newsroom','daily.lock');
  if(!existsSync(path))return;
  try{
    const raw=readFileSync(path,'utf8'),lock=JSON.parse(raw);
    const lockAgeMs=typeof lock.startedAt==='string'?Date.now()-Date.parse(lock.startedAt):0;
    const alive=newsProcessAlive(lock.pid);
    if(alive&&(!Number.isFinite(lockAgeMs)||lockAgeMs<NEWS_STALE_LOCK_MS))return;
    const edition=store.edition(lock.date);
    if(edition?.status==='running'){
      edition.status='interrupted';edition.error='NEWS_WORKER_EXITED';edition.finishedAt=new Date().toISOString();
      for(const run of edition.runs)if(run.outcome==='running'){run.outcome='interrupted';run.error='NEWS_WORKER_EXITED';run.finishedAt=edition.finishedAt;}
      store.saveEdition(edition);
    }
    if(readFileSync(path,'utf8')===raw)unlinkSync(path);
  }catch{/* Unreadable ownership is unknown, never permission to take over. */}
}
export class NewsJobs {
  private launching=false;
  constructor(private runtime:Runtime,private store:NewsStore){}
  launch(trigger:'manual'|'catch-up'):NewsRunReceipt {
    // A test server never starts real model runs.
    if(process.env.MASTER_BOARD_NO_JOBS)return {editionId:null,accepted:false,reason:'disabled'};
    if(!this.store.preferences().enabled)return {editionId:null,accepted:false,reason:'disabled'};
    recoverNewsWorker(this.runtime,this.store);
    const today=newsDate(),current=this.store.edition(today);
    if(this.launching||current?.status==='running')return {editionId:current?.id??null,accepted:false,reason:'running'};
    if(current?.brief && ['complete','partial'].includes(current.status))return {editionId:current.id,accepted:false,reason:'complete'};
    if(current&&(current.attempt>=3||current.finishedAt&&Date.now()-Date.parse(current.finishedAt)<15*60_000))return {editionId:current.id,accepted:false,reason:'cooldown'};
    if(this.runtime.demo)return {editionId:current?.id??null,accepted:false,reason:current?.brief?'complete':'disabled'};
    const root=dirname(dirname(fileURLToPath(import.meta.url)));
    this.launching=true;
    const child=spawn(process.execPath,['--import','tsx',join(root,'scripts','newsroom.ts'),'daily',trigger],{cwd:root,env:{...process.env,MASTER_BOARD_DATA_DIR:this.runtime.dataDir,MASTER_BOARD_DEMO:'0'},stdio:'ignore',detached:true});
    // #418: the failed attempt is written in ONE transaction (begin's startFailure), never `running` first.
    child.on('error',()=>{this.launching=false;this.store.begin(today,trigger,new Date().toISOString(),undefined,'NEWS_WORKER_START_FAILED');});
    child.on('exit',()=>{this.launching=false;});child.unref();
    return {editionId:current?.id??`news:${today}`,accepted:true,reason:'started'};
  }
}
