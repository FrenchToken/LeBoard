import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {PersonalProjection,parseSkills,evidenceFrom,nextScheduled,decorateWorkers} from '../server/personal';
import type {Runtime} from '../server/config';
import {demoSnapshot} from '../server/demo';

test('radar values preserve estimates and unassessed gaps; attempts cannot promote levels',()=>{
 const registry='Les niveaux restent des estimations, pas des mesures.\n| `core:python` | Python | 2 | proof |\n| `core:debug` | Debugging | non évalué | proof |\n| `core:evals` | Evals | 3 évalué | proof |';
 const skills=parseSkills(registry,'source');assert.equal(skills[0].assessment,'estimated');assert.equal(skills[1].level,null);assert.equal(skills[2].assessment,'assessed');
 const records=evidenceFrom('```evidence\n'+JSON.stringify({v:1,id:'a',at:'2026-10-21T23:30:00Z',item:'skill:core:python',kind:'practice',result:'pass',assistance:'none'})+'\n```','evidence');
 assert.deepEqual(records[0].skillIds,['core:python']);assert.equal(skills[0].level,2);
 assert.equal(evidenceFrom('```evidence\n{"v":1,"id":"fake","at":"bad","item":"skill:python"}\n```','s').length,0);
});
test('recurrence respects Paris daylight saving, pause-independent definitions and unsupported rules',()=>{
 assert.equal(nextScheduled('FREQ=DAILY;BYHOUR=8;BYMINUTE=30',new Date('2026-10-24T07:00:00Z'),'Europe/Paris'),'2026-10-25T07:30:00.000Z');
 assert.equal(nextScheduled('FREQ=WEEKLY;BYDAY=SU;BYHOUR=20;BYMINUTE=30',new Date('2026-10-22T08:00:00Z'),'Europe/Paris'),'2026-10-25T19:30:00.000Z');
 assert.equal(nextScheduled('FREQ=MINUTELY;INTERVAL=5',new Date(),'Europe/Paris'),null);
 assert.equal(nextScheduled('FREQ=DAILY;BYHOUR=8;BYMINUTE=30;UNTIL=20200101T000000Z',new Date(),'Europe/Paris'),null);
});
test('read-only learning projection links canonical evidence, pending work and staged map without writing sources',async()=>{
 const home=await mkdtemp(join(tmpdir(),'mb-learning-')),root=join(home,'Regie/learning'),memory=join(home,'memory'),db=new DatabaseSync(':memory:');
 try{
  await mkdir(join(root,'sessions'),{recursive:true});await mkdir(join(root,'trial'));await mkdir(join(memory,'inbox'),{recursive:true});
  await writeFile(join(root,'PLAN.md'),'Current plan');await writeFile(join(root,'parcours.toml'),'objectif="Practice Python"\nobjectif_detail="Use the existing plan"');
  const registry='Niveaux: estimations, pas des mesures.\n| `core:python` | Python | 2 | proof |';await writeFile(join(root,'competences.md'),registry);
  await writeFile(join(root,'trial/slots.json'),JSON.stringify({slots:{'2026-10-22':{title:'Write a test',to_prepare:true}}}));
  const e={v:1,id:'attempt',at:'2026-10-21T23:30:00Z',item:'skill:core:python',kind:'work',result:'partial',assistance:'hint'};
  const slice={v:1,id:'pending',at:e.at,skill:'core:python',status:'awaiting_attempt',next:'Your assertion',sources:[{provider:'claude',session_id:'10000000-0000-4000-8000-000000000001'}]};
  await writeFile(join(root,'sessions/work.md'),'```evidence\n'+JSON.stringify(e)+'\n```\n```learning-slice\n'+JSON.stringify(slice)+'\n```');
  const runtime:Runtime={home,dataDir:home,config:{sessionRoots:[]},demo:false,port:47831},projection=new PersonalProjection(runtime,db),before=await readFile(join(root,'competences.md'),'utf8'),view=await projection.learning();
  assert.equal(view.skills[0].level,2);assert.equal(view.evidence.length,1);assert.equal(view.checkpoints[0].sessionIds.length,1);assert.equal(view.daily[0].date,'2026-10-22');assert.equal(view.actions[0].status,'to-prepare');
  assert.equal(await readFile(join(root,'competences.md'),'utf8'),before);assert.equal(view.memoryMap.available,false);
  const source=await projection.source(view.skills[0].sourceId);assert.equal(source.text,registry);await assert.rejects(projection.source('../../secret'),/SOURCE_NOT_FOUND/);
  await rm(join(root,'competences.md'));await writeFile(join(home,'outside.md'),'OUTSIDE');await symlink(join(home,'outside.md'),join(root,'competences.md'));
  await assert.rejects(projection.source(view.skills[0].sourceId),/SOURCE_UNAVAILABLE/);
 }finally{db.close();await rm(home,{recursive:true,force:true});}
});
test('worker identities require saved native job receipts, never a reader folder name',async()=>{
 const db=new DatabaseSync(':memory:');try{db.exec('CREATE TABLE work_brief_editions(date TEXT,payload TEXT)');const sessions=demoSnapshot().sessions;
  sessions[0].directory='/project/reader-29';assert.equal((await decorateWorkers(db,sessions))[0].worker,undefined);
  db.prepare('INSERT INTO work_brief_editions VALUES(?,?)').run('2026-10-22',JSON.stringify({nativeSessionIds:[sessions[0].nativeId],startedAt:'2026-10-22T06:00:00Z'}));sessions[0].provider='codex';
  const result=await decorateWorkers(db,sessions);assert.equal(result[0].worker?.workflow,'work-recall');assert.equal(result[1].worker,undefined);
 }finally{db.close();}
});

test('course jobs are identified by exact owned receipts during execution, completion and failure',async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'mb-course-workers-')),dir=join(dataDir,'artifacts','evening'),db=new DatabaseSync(':memory:');
 const nativeId='10000000-0000-4000-8000-000000000001',startedAt='2026-10-23T17:00:00Z';
 const main={...demoSnapshot().sessions[0],provider:'claude' as const,nativeId,directory:'/example/evening'};
 const otherProvider={...main,id:'other-provider',provider:'codex' as const},otherNative={...main,id:'other-native',nativeId:'10000000-0000-4000-8000-000000000002'};
 try{
  await mkdir(dir,{recursive:true});
  assert.equal((await decorateWorkers(db,[main],dataDir))[0].worker,undefined,'An evening folder is not provenance');
  for(const status of ['running','complete','partial','failed']){
   await writeFile(join(dir,'2026-10-23.json'),JSON.stringify({kind:'course-consolidation',date:'2026-10-23',status,startedAt,nativeId}));
   const result=await decorateWorkers(db,[main,otherProvider,otherNative],dataDir);
   assert.deepEqual(result[0].worker,{workflow:'course-consolidation',role:'Course consolidation',observedAt:startedAt});
   assert.equal(result[1].worker,undefined);assert.equal(result[2].worker,undefined);
  }
  for(const invalid of [{nativeId:'invalid'},{kind:'unrelated'},{date:'2026-10-22'},{status:'not-started'},{startedAt:null}]){
   await writeFile(join(dir,'2026-10-23.json'),JSON.stringify({kind:'course-consolidation',date:'2026-10-23',status:'running',startedAt,nativeId,...invalid}));
   assert.equal((await decorateWorkers(db,[main],dataDir))[0].worker,undefined);
  }
  await writeFile(join(dir,'2026-10-23.json'),JSON.stringify({kind:'course-consolidation',date:'2026-10-23',status:'complete',startedAt,nativeId}));
  await writeFile(join(dir,'2026-10-24.json'),'{broken');
  assert.equal((await decorateWorkers(db,[main],dataDir))[0].worker?.workflow,'course-consolidation','A broken newer receipt does not mask an older valid one');
 }finally{db.close();await rm(dataDir,{recursive:true,force:true});}
});

test('course worker discovery excludes symlinks and oversized receipts',async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'mb-course-receipts-')),dir=join(dataDir,'artifacts','evening'),db=new DatabaseSync(':memory:');
 const nativeId='10000000-0000-4000-8000-000000000001',session={...demoSnapshot().sessions[0],provider:'claude' as const,nativeId};
 const receipt=JSON.stringify({kind:'course-consolidation',date:'2026-10-23',status:'running',startedAt:'2026-10-23T17:00:00Z',nativeId});
 try{
  await mkdir(dir,{recursive:true});await writeFile(join(dataDir,'external.json'),receipt);
  await symlink(join(dataDir,'external.json'),join(dir,'2026-10-23.json'));
  assert.equal((await decorateWorkers(db,[session],dataDir))[0].worker,undefined);
  await rm(join(dir,'2026-10-23.json'));await writeFile(join(dir,'2026-10-23.json'),receipt+' '.repeat(262144));
  assert.equal((await decorateWorkers(db,[session],dataDir))[0].worker,undefined);
  await rm(dir,{recursive:true});await mkdir(join(dataDir,'outside'));await writeFile(join(dataDir,'outside','2026-10-23.json'),receipt);
  await symlink(join(dataDir,'outside'),dir);
  assert.equal((await decorateWorkers(db,[session],dataDir))[0].worker,undefined);
 }finally{db.close();await rm(dataDir,{recursive:true,force:true});}
});
