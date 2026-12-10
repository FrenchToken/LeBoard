import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { NativeApps } from '../server/native-apps';
import { NativeSessions } from '../server/native-sessions';
import { decorateWorkers } from '../server/personal';
import { demoSnapshot } from '../server/demo';

test('async artifact reads keep course membership, course metadata and protected text identical', async () => {
  const home=await mkdtemp(join(tmpdir(),'mb-async-artifacts-')),db=new BoardStore(':memory:');
  const artifacts=new ArtifactStore(db.db,{home,dataDir:home,demo:true,port:1,config:{sessionRoots:[]}}),bundle=join(home,'bundle');
  try{
    await mkdir(bundle);
    await writeFile(join(bundle,'index.html'),'<p>Synthetic document</p>');
    await writeFile(join(bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[
      {type:'text',id:'visible',markdown:'Synthetic public record.'},
      {type:'text',id:'gated',markdown:'Synthetic protected record.',requiresFeedbackFor:'q1'},
    ]}));
    const registered=artifacts.register({schema:'master-board.artifact/1',id:'fixture',title:'Synthetic source',kind:'course',summary:'A saved row.',entry:'index.html',document:'document.json',creator:null,links:[],conceptIds:[],
      questions:[{id:'q1',title:'A row',prompt:'What remains?',context:'A saved row.',purpose:'practice',intent:'understanding',taskId:'row-v1',capabilityId:'concept:row',revealPolicy:'review-only',reference:'Synthetic reference'}]},bundle).artifact;
    const course={schema:'master-board.course/1',id:'fixture-course',title:'Rows',goal:'Read a saved row.',summary:'Synthetic course.',concepts:[],sections:[],artifactIds:['fixture'],consolidation:null};
    artifacts.putCourse(course,null);
    assert.deepEqual(await artifacts.listForView(),artifacts.list());
    const metadata=await artifacts.coursesForWork(),full=artifacts.courses().courses;
    assert.deepEqual(metadata,full.map(({source,warnings,artifacts:members,attempts,next,...doc})=>doc));
    const asyncText=await artifacts.workTextSourcesForView([registered]);
    assert.deepEqual(asyncText,new ArtifactStore(db.db,artifacts.runtime).workTextSources([registered]));
    assert.doesNotMatch(JSON.stringify(asyncText),/Synthetic protected record|Synthetic reference/);
    // A changed source is visible on the next read; there is no extra file-cache interval.
    await writeFile(join(artifacts.learningRoot,'courses','fixture-course.json'),JSON.stringify({...course,title:'Changed rows',artifactIds:[]}));
    assert.deepEqual((await artifacts.listForView())[0].courseIds,[]);
    assert.equal((await artifacts.coursesForWork())[0].title,'Changed rows');
    const document=join(home,'artifacts','bundles','fixture',registered.revision,'document.json');
    await rm(document);await symlink(join(bundle,'document.json'),document);
    const fresh=new ArtifactStore(db.db,artifacts.runtime);
    assert.deepEqual((await fresh.workTextSourcesForView([registered]))[0].problems,['Native document could not be indexed.']);
  }finally{db.close();await rm(home,{recursive:true,force:true});}
});

test('concurrent Desktop catalogues share one scan, and a subsequent scan observes edits', async () => {
  const home=await mkdtemp(join(tmpdir(),'mb-desktop-read-')),folder=join(home,'Library/Application Support/Claude/claude-code-sessions',randomUUID(),randomUUID()),id=randomUUID(),nativeId=randomUUID();
  try{
    await mkdir(folder,{recursive:true});const file=join(folder,`local_${id}.json`);
    const row={sessionId:`local_${id}`,cliSessionId:nativeId,cwd:home,title:'Synthetic title'};
    await writeFile(file,JSON.stringify(row));
    const apps=new NativeApps(home),[a,b]=await Promise.all([apps.claude(),apps.claude()]);
    assert.equal(a,b);assert.equal(a[0].nativeId,nativeId);
    await writeFile(file,JSON.stringify({...row,title:'Changed synthetic title'}));
    assert.equal((await apps.claude())[0].title,'Changed synthetic title');
  }finally{await rm(home,{recursive:true,force:true});}
});

test('an exact transcript read does not wait for a later discovery scan and its version follows file edits', {timeout:3000},async () => {
  const home=await mkdtemp(join(tmpdir(),'mb-history-view-')),folder=join(home,'.claude/projects/synthetic'),id=randomUUID();
  const native=new NativeSessions({home,dataDir:home,demo:false,port:1,config:{sessionRoots:[home]}},{read:async()=>({records:[],sources:[]}),codex:async()=>[]} as any);
  let release!:()=>void;
  try{
    await mkdir(folder,{recursive:true});const file=join(folder,`${id}.jsonl`);
    const row={uuid:randomUUID(),sessionId:id,cwd:home,type:'user',timestamp:'2026-11-03T08:00:00Z',message:{role:'user',content:'Synthetic transcript'}};
    await writeFile(file,JSON.stringify(row)+'\n');await native.list();
    const version=await native.versionForView(`claude:${id}`);
    const gate=new Promise<void>(resolve=>{release=resolve;});let sourceReads=0;
    native.list=async()=>{sourceReads++;await gate;return [];};
    const detail=await native.detail(`claude:${id}`,undefined,true);
    assert.equal(detail?.messages[0].text,'Synthetic transcript');assert.equal(sourceReads,0);
    await writeFile(file,JSON.stringify({...row,message:{role:'user',content:'Changed synthetic transcript'}})+'\n');
    assert.notEqual(await native.versionForView(`claude:${id}`),version);
  }finally{release?.();await rm(home,{recursive:true,force:true});}
});

test('worker labels never decode edition prose and refresh their metadata after a receipt changes', async t => {
  const db=new BoardStore(':memory:'),session=demoSnapshot().sessions[0];
  db.db.exec('CREATE TABLE work_brief_editions(date TEXT PRIMARY KEY,payload TEXT)');
  const write=(at:string)=>db.db.prepare('INSERT OR REPLACE INTO work_brief_editions VALUES(?,?)').run('2026-11-03',JSON.stringify({
    nativeSessionIds:[session.nativeId],startedAt:at,summary:'SYNTHETIC_LARGE_PROSE '.repeat(10000),
  }));
  write('2026-11-03T08:00:00Z');
  const parse=JSON.parse;let proseReads=0;
  t.mock.method(JSON,'parse',((value:string,...args:unknown[])=>{if(value.includes('SYNTHETIC_LARGE_PROSE'))proseReads++;return (parse as any)(value,...args);}) as typeof JSON.parse);
  try{
    const first=await decorateWorkers(db.db,[session]);
    assert.equal(first[0].worker?.workflow,'work-recall');assert.equal(proseReads,0);
    write('2026-11-03T09:00:00Z');
    assert.equal((await decorateWorkers(db.db,[session]))[0].worker?.observedAt,'2026-11-03T09:00:00Z');
    assert.equal(proseReads,0);
  }finally{t.mock.restoreAll();db.close();}
});

test('a receipt with a non-array ID field cannot hide another saved worker', async () => {
  const db=new BoardStore(':memory:'),session=demoSnapshot().sessions[0];
  try{
    db.db.exec('CREATE TABLE work_brief_editions(date TEXT PRIMARY KEY,payload TEXT)');
    db.db.prepare('INSERT INTO work_brief_editions VALUES(?,?)').run('2026-11-03',JSON.stringify({nativeSessionIds:[session.nativeId],startedAt:'2026-11-03T08:00:00Z'}));
    db.db.prepare('INSERT INTO work_brief_editions VALUES(?,?)').run('2026-11-04',JSON.stringify({nativeSessionIds:'Synthetic invalid shape'}));
    assert.equal((await decorateWorkers(db.db,[session]))[0].worker?.workflow,'work-recall');
  }finally{db.close();}
});
