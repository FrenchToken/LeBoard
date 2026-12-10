import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { admitWorker, finishWorker } from '../server/install-hold';
import { boardTimezone } from '../shared/board-settings';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { loadRuntime } from '../server/config';
import { BoardStore } from '../server/store';
import { WorkBriefStore } from '../server/work-brief-store';
import { prepareWorkBrief } from '../server/work-brief-pipeline';
import { recoverWorkBrief } from '../server/work-brief-jobs';
import { collectWork, workChunks, workDate, validWorkDate } from '../server/work-brief-source';
import { ownedCompanionIds } from '../server/companion-store';
import { workBriefFailureCode } from '../server/work-brief-errors';

const action=process.argv[2],arg=process.argv[3]?.startsWith('--')?undefined:process.argv[3];
// #418: the day of a scheduled run comes from its slot (`--slot`, the Board's catch-up) or from now, once. A date given
// by hand, or `--catch-up` (the page's own catch-up), is a run asked for, which never takes the day's scheduled slot.
const slotAt=process.argv.indexOf('--slot'),slot=slotAt>0?process.argv[slotAt+1]:undefined;
// Read after the Board's config (loadRuntime): the day is in the Board's zone, the zone every scheduler and check uses.
let date='';const explicit=Boolean(arg)||process.argv.includes('--catch-up');
const retryFailed=process.argv.includes('--retry-failed');
let db:BoardStore|undefined,lockPath:string|undefined,owned:string|null=null;
try{
  process.chdir(dirname(dirname(fileURLToPath(import.meta.url))));
  const runtime=loadRuntime();db=new BoardStore(join(runtime.dataDir,'board.sqlite'));
  date=action==='daily'?arg??slot??workDate():arg??workDate();
  const store=new WorkBriefStore(db.db),directory=join(runtime.dataDir,'work-brief');lockPath=join(directory,'worker.lock');
  if(action==='status'){recoverWorkBrief(runtime,store);const s=store.snapshot();console.log(JSON.stringify({today:s.today,status:s.edition?.status??'not-started',sessions:s.edition?.sessions.length??0,stage:s.edition?.stage,enabled:s.enabled,automationId:s.scheduleAutomationId,running:s.running,catchUpDue:s.catchUpDue}));}
  else if(action==='digest'){
    const e=store.get(arg??workDate());
    console.log(JSON.stringify(e?{date:e.date,sourceDate:e.sourceDate,status:e.status,summary:e.summary,priorities:e.priorityTopicIds.map(id=>e.topics.find(t=>t.id===id)),sessions:e.sessions.length,githubUnavailable:e.github.filter(g=>g.verification==='unavailable').length,warnings:e.coverage.warnings,error:e.error}:{status:'not-started'}));
  }
  else if(action==='schedule'){if(!arg||!/^[a-z0-9-]{1,200}$/.test(arg))throw new Error('WORK_INVALID_SCHEDULE');store.settingsUpdate({automationId:arg});console.log('Schedule reference saved.');}
  else if(action==='collect'){
    const target=arg??workDate();if(!validWorkDate(target))throw new Error('WORK_INVALID_DATE');
    const packet=await collectWork(runtime.home,target,ownedCompanionIds(db.db));await mkdir(directory,{recursive:true,mode:0o700});
    await writeFile(join(directory,`${target}.source.json`),JSON.stringify(packet),{mode:0o600});
    console.log(JSON.stringify({date:target,sessions:packet.sources.length,messages:packet.coverage.messages,githubCandidates:packet.github.length,chunks:workChunks(packet).length,coverage:packet.coverage}));
  }
  else if(action==='daily'){
    if(!validWorkDate(date))throw new Error('WORK_INVALID_DATE');
    // #418: the first act: admitted in one transaction with the install hold (server/install-hold.ts), once per slot.
    // Held, taken or expired: nothing else runs. A held slot stays untaken; the Board runs it later (server/worker-slots.ts).
    const admission=admitWorker(db.db,{routine:'work-recall',day:date,explicit,timezone:boardTimezone()});
    if(admission!=='admitted')console.log(JSON.stringify({date,status:admission==='held'?'held-by-install':admission==='taken'?'slot-already-taken':'slot-expired'}));
    else if(!store.settings().enabled)console.log('Work brief preparation is paused.');
    else{
      recoverWorkBrief(runtime,store);await mkdir(directory,{recursive:true,mode:0o700});
      const prior=store.get(date);
      if(prior&&['complete','partial'].includes(prior.status))console.log(JSON.stringify({date,status:prior.status,reason:'already-prepared'}));
      else if(!retryFailed&&(store.failures(date)>=3||prior?.finishedAt&&Date.now()-Date.parse(prior.finishedAt)<15*60_000)){console.log(JSON.stringify({date,reason:store.failures(date)>=3?'retry-limit':'cooldown'}));}
      else{
        const value=JSON.stringify({date,pid:process.pid,nonce:randomUUID(),at:new Date().toISOString()});
        try{const handle=await open(lockPath,'wx',0o600);await handle.writeFile(value);await handle.close();owned=value;}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
        if(!owned)console.log(JSON.stringify({date,reason:'worker-already-running'}));
        else{
          // A capped historical failure must not prevent a new morning's edition.
          const dates=arg?[date]:[date,...store.pendingDates(date).filter(next=>next!==date)];
          for(const next of dates){
            if(!store.settings().enabled)break;
            const old=store.get(next);
            if(!retryFailed&&(store.failures(next)>=3||old?.finishedAt&&Date.now()-Date.parse(old.finishedAt)<15*60_000)){console.log(JSON.stringify({date:next,reason:store.failures(next)>=3?'retry-limit':'cooldown'}));break;}
            const lock=JSON.parse(owned);lock.date=next;owned=JSON.stringify(lock);await writeFile(lockPath,owned,{mode:0o600});
            const e=await prepareWorkBrief(runtime,store,next);console.log(JSON.stringify({date:next,status:e.status,sessions:e.sessions.length,topics:e.topics.length,github:e.github.length,error:e.error}));
            if(e.status==='failed'){process.exitCode=1;break;}
          }
        }
      }
    }
  }else throw new Error('WORK_USAGE: status | collect [date] | daily [date] | schedule automation-id');
}catch(error){console.error(workBriefFailureCode(error));process.exitCode=1;}
finally{if(owned&&lockPath){try{if(await readFile(lockPath,'utf8')===owned)await unlink(lockPath);}catch{}}if(db){finishWorker(db.db);db.close();}}
