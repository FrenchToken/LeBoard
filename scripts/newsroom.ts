/** Thin scheduled job entrypoint. Native Codex/Claude own all model execution. */
import { mkdir, open, readFile, unlink, writeFile, rename } from 'node:fs/promises';
import { admitWorker, finishWorker } from '../server/install-hold';
import { boardTimezone } from '../shared/board-settings';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { loadRuntime } from '../server/config';
import { BoardStore } from '../server/store';
import { NewsStore } from '../server/news-store';
import { prepareNewsEdition, reviewNewsWeek, reviseNewsEdition, newsDate } from '../server/news-pipeline';
import { newsProcessAlive, recoverNewsWorker } from '../server/news-jobs';
import { publicSources, validateReader, canonicalNewsUrl } from '../server/news-validation';
import { cancelNewsCalls } from '../server/news-native';
import { RoutineStageSettings } from '../server/routine-stage-settings';
import { collectSources, collectSpec, mergeRaw } from '../server/news-collect';

process.chdir(dirname(dirname(fileURLToPath(import.meta.url))));
/*
 * `collect --dry-run` (#276): fetch every default public source once and print what each gave. It opens no Board
 * data directory, writes no cache and runs no model.
 */
if(process.argv[2]==='collect'){
 if(!process.argv.includes('--dry-run')){console.error('Usage: newsroom.ts collect --dry-run');process.exit(2);}
 const now=new Date(),since=new Date(now.getTime()-36*3600_000).toISOString(),sources=publicSources().filter(s=>s.access!=='personal'&&!s.suspended);
 const results=await collectSources(sources,{since,now:now.toISOString(),cacheDir:null});
 const rows=results.map(r=>({source:r.sourceId,kind:collectSpec(sources.find(s=>s.id===r.sourceId)!).kind,state:r.state,kept:r.items.length,inWindow:r.inWindow,requests:r.requests,error:r.error??'',ms:r.ms}));
 const width=(k:keyof typeof rows[number])=>Math.max(String(k).length,...rows.map(r=>String(r[k]).length));
 const keys=Object.keys(rows[0]) as (keyof typeof rows[number])[];
 console.log(keys.map(k=>String(k).padEnd(width(k))).join('  '));
 for(const r of rows)console.log(keys.map(k=>String(r[k]).padEnd(width(k))).join('  '));
 const read=results.filter(r=>r.state!=='failed').length;
 console.log(`\n${read}/${results.length} sources read (${results.filter(r=>r.state==='read').length} with new items, ${results.filter(r=>r.state==='empty').length} empty), ${results.filter(r=>r.state==='failed').length} failed; ${mergeRaw(results).length} raw items since ${since}.`);
 process.exit(0);
}
const runtime=loadRuntime(),board=new BoardStore(join(runtime.dataDir,'board.sqlite')),store=new NewsStore(board.db,true,runtime.dataDir);
const [action,argument]=process.argv.slice(2),directory=join(runtime.dataDir,'newsroom');
await mkdir(directory,{recursive:true,mode:0o700});
let ownedLock:string|null=null,lockValue:string|null=null;
const cancel = () => { cancelNewsCalls(); process.exitCode = 130; setTimeout(() => process.exit(130), 4000).unref(); };
process.on('SIGTERM', cancel); process.on('SIGINT', cancel);
/*
 * #418: the day this run serves is fixed once, from its slot (`--slot YYYY-MM-DD`, the Board's catch-up) or from now
 * (Codex's scheduled run), and never read again from the clock: a slot of one day never makes the next day's edition.
 */
const slotAt=process.argv.indexOf('--slot'),day=slotAt>0?process.argv[slotAt+1]:newsDate();
async function claim(kind:string){
 const path=join(directory,`${kind}.lock`);const value=JSON.stringify({pid:process.pid,date:day,startedAt:new Date().toISOString(),nonce:randomUUID()});
 try{const file=await open(path,'wx',0o600);await file.writeFile(value);await file.close();ownedLock=path;lockValue=value;return true;}
 catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')return false;throw error;}
}
try{
 if(action==='status'){
  const s=store.snapshot(store.sources.current().items,new Date().toISOString());console.log(JSON.stringify({today:s.today,status:s.edition?.status??'not-started',preferences:s.preferences,schedule:s.schedule,running:s.running,catchUpDue:s.catchUpDue}));
 }else if(action==='schedule'){
  const data=JSON.parse(await readFile(argument,'utf8'));store.setSchedule(data);console.log('Schedule references stored.');
 }else if(action==='personal'){
  if(!store.preferences().enabled){console.log('News pipeline is paused.');}
  else {
  const packet=JSON.parse(await readFile(argument,'utf8'));
  const meta=z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),observedAt:z.string().datetime(),nativeSessionId:z.string().uuid().nullable(),receipts:z.array(z.string()).max(100),report:z.unknown(),
    // The reader that made the packet. Without it, the receipt names the configured readers stage, never a guessed model.
    selection:z.object({provider:z.enum(['claude','codex']),model:z.string().min(1).max(60),effort:z.string().min(1).max(20)}).strict().optional()}).strict().parse(packet);
  const selection=meta.selection??new RoutineStageSettings(board.db).get('morning-brief').stages.readers;
  if(meta.date!==newsDate()||Date.now()-Date.parse(meta.observedAt)>6*3600_000||Date.parse(meta.observedAt)>Date.now()+60_000)throw new Error('NEWS_STALE_PERSONAL');
  const sources=store.sources.current().items.filter(s=>s.access==='personal'),receipts=new Set(meta.receipts.map(canonicalNewsUrl));
  const normalized=validateReader(meta.report,sources,receipts,meta.observedAt);
  for(const item of normalized.items)if(!['x.com','twitter.com','www.youtube.com','youtube.com','youtu.be'].includes(new URL(item.url).hostname))throw new Error('NEWS_PERSONAL_URL');
  const target=join(directory,'personal');await mkdir(target,{recursive:true,mode:0o700});
  const run={id:randomUUID(),role:'reader',group:'personal',provider:selection.provider,model:selection.model,effort:selection.effort,nativeSessionId:meta.nativeSessionId,startedAt:meta.observedAt,finishedAt:new Date().toISOString(),outcome:normalized.coverage.every(c=>['read','empty'].includes(c.state))?'complete':'partial',error:null,items:normalized.items.length,inputTokens:null,outputTokens:null};
  const temp=join(target,`${meta.date}.${randomUUID()}.tmp`);await writeFile(temp,JSON.stringify({...meta,run}),{mode:0o600});await rename(temp,join(target,`${meta.date}.json`));console.log(JSON.stringify({stored:normalized.items.length,coverage:normalized.coverage.map(c=>({sourceId:c.sourceId,state:c.state}))}));
  }
 }else if(action==='daily'||action==='weekly'||action==='revise'){
  // #418: the first act: admitted in one transaction with the install hold (server/install-hold.ts), once per slot.
  // Held, taken or expired: nothing else runs. A held slot stays untaken; the Board runs it later (server/worker-slots.ts).
  const admission=admitWorker(board.db,{routine:action==='weekly'?'newsroom-weekly':'morning-brief',day,explicit:action==='revise'||argument==='manual'||argument==='catch-up',timezone:boardTimezone()});
  if(admission!=='admitted')console.log(JSON.stringify({date:day,status:admission==='held'?'held-by-install':admission==='taken'?'slot-already-taken':'slot-expired'}));
  else if(!store.preferences().enabled){console.log('News pipeline is paused.');}
  else{
   recoverNewsWorker(runtime,store);
   // Weekly ownership follows the same proof rule: only remove a lock whose process is gone.
   if(action==='weekly'){try{const path=join(directory,'weekly.lock'),raw=await readFile(path,'utf8');if(!newsProcessAlive(JSON.parse(raw).pid)&&await readFile(path,'utf8')===raw)await unlink(path);}catch{}}
   if(!await claim(action==='revise'?'daily':action))console.log('An existing news job owns this run; no duplicate started.');
   else if(action==='daily'||action==='revise'){
    const trigger=argument==='catch-up'?'catch-up':argument==='manual'?'manual':'schedule';
    const edition=action==='revise'?await reviseNewsEdition(runtime,store,argument??day):await prepareNewsEdition(runtime,store,day,trigger);console.log(JSON.stringify({date:edition?.date,status:edition?.status,stories:edition?.brief?.stories.length??0,sourceCoverage:edition?.coverage.map(s=>({sourceId:s.sourceId,state:s.state}))}));
    if(edition?.status==='failed')process.exitCode=1;
   }else{const review=await reviewNewsWeek(runtime,store,undefined,day,argument==='manual'?'manual':argument==='catch-up'?'catch-up':'schedule');console.log(JSON.stringify({review:review?.id,changes:review?.changes.length??0}));}
  }
 }else throw new Error('Usage: newsroom.ts status|daily [schedule|catch-up|manual]|revise [date]|weekly|personal <packet.json>|schedule <references.json>');
}catch(error){
 const code=error instanceof Error&&/^NEWS_[A-Z_]+$/.test(error.message)?error.message:'NEWS_JOB_FAILED';
 if(action==='daily'&&ownedLock){const edition=store.edition(day);if(edition?.status==='running'){edition.status='failed';edition.error=code;edition.finishedAt=new Date().toISOString();store.saveEdition(edition);}}
 console.error(code);process.exitCode=1;
}
finally{if(ownedLock){try{if(await readFile(ownedLock,'utf8')===lockValue)await unlink(ownedLock);}catch{}}finishWorker(board.db);board.close();}
