import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:5176','X-Master-Board-Action':'local'};
function setup(){
 const home=mkdtempSync(join(tmpdir(),'news-api-')),dataDir=join(home,'data');mkdirSync(dataDir);
 const store=new BoardStore(':memory:');const service=new BoardService({config:{sessionRoots:[]},dataDir,home,demo:true,port:47919},store);
 return{store,service,app:createApi(service),close:()=>{store.close();rmSync(home,{recursive:true,force:true});}};
}
test('briefing feedback keeps stable identity and the saved queue across a fresh read',async()=>{
 const {store,app,close}=setup();try{
  const initial=await (await app.request('/api/briefing')).json();assert.equal(initial.demo,true);assert.equal(initial.edition.brief.stories.length,3);
  const event={id:randomUUID(),editionId:initial.edition.id,targetId:initial.edition.brief.stories[0].id,kind:'saved'};
  for(let i=0;i<2;i++)assert.equal((await app.request('/api/briefing/events',{method:'POST',headers,body:JSON.stringify(event)})).status,201);
  const next=await (await app.request('/api/briefing')).json();assert.equal(next.saved.length,1);
  assert.equal((store.db.prepare('SELECT count(*) AS n FROM news_interactions').get() as any).n,1);
  const changed=await app.request('/api/briefing/events',{method:'POST',headers,body:JSON.stringify({...event,kind:'less'})});assert.equal(changed.status,409);
  const denied=await app.request('/api/briefing/events',{method:'POST',headers:{...headers,Origin:'https://example.com'},body:JSON.stringify({...event,id:randomUUID()})});assert.equal(denied.status,403);
 }finally{close()}
});
test('historical editions retain their own date and personal-source gaps while demo launch never starts native agents',async()=>{
 const {app,close}=setup();try{
  const initial=await (await app.request('/api/briefing')).json();const old=initial.archive.find((e:any)=>e.date!==initial.today);
  const earlier=await(await app.request('/api/briefing?date='+old.date)).json();assert.equal(earlier.edition.date,old.date);assert.equal(earlier.today,initial.today);assert.equal(earlier.edition.coverage.find((c:any)=>c.sourceId==='x-following').state,'not-qualified');
  // The test-only guard rejects before checking the already available demo edition.
  const run=await(await app.request('/api/briefing/run',{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),trigger:'manual'})})).json();assert.equal(run.accepted,false);assert.equal(run.reason,process.env.MASTER_BOARD_NO_JOBS?'disabled':'complete');
  const pause=await app.request('/api/briefing/preferences',{method:'PATCH',headers,body:JSON.stringify({enabled:false,includeConversations:false})});assert.equal(pause.status,200);const paused=await(await app.request('/api/briefing')).json();assert.equal(paused.preferences.includeConversations,false);assert.equal(paused.catchUpDue,false);
 }finally{close()}
});

test('demo run receipts distinguish available editions from disabled execution without spawning workers',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-08T16:00:00Z')});
 const previous=process.env.MASTER_BOARD_NO_JOBS;
 const spawn=t.mock.method(childProcess,'spawn',()=>{throw new Error('A demo must never spawn a worker.');});
 syncBuiltinESMExports();
 const {store,service,app,close}=setup();
 const run=async(trigger:'manual'|'catch-up')=>{
  const response=await app.request('/api/briefing/run',{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),trigger})});
  assert.equal(response.status,202);return response.json();
 };
 try{
  assert.equal(service.runtime.demo,true);assert.equal(service.news.preferences().enabled,true);
  const edition=service.news.edition('2026-11-08')!;
  const editions=()=>store.db.prepare('SELECT payload FROM news_editions ORDER BY date').all();
  const attempts=()=>store.db.prepare('SELECT payload FROM news_edition_attempts ORDER BY edition_id,attempt').all();
  const before={editions:editions(),attempts:attempts()};
  for(const guard of [undefined,'1']){
   if(guard===undefined)delete process.env.MASTER_BOARD_NO_JOBS;else process.env.MASTER_BOARD_NO_JOBS=guard;
   for(const trigger of ['manual','catch-up'] as const)assert.deepEqual(await run(trigger),
    {editionId:guard?null:edition.id,accepted:false,reason:guard?'disabled':'complete'});
  }
  assert.deepEqual({editions:editions(),attempts:attempts()},before);
  delete process.env.MASTER_BOARD_NO_JOBS;
  service.news.updatePreferences({enabled:false});
  assert.deepEqual(await run('manual'),{editionId:null,accepted:false,reason:'disabled'});
  service.news.updatePreferences({enabled:true});
  store.db.exec('DELETE FROM news_editions; DELETE FROM news_edition_attempts;');
  // Exercise the demo guard itself, after removing the early return for a saved briefing.
  for(const trigger of ['manual','catch-up'] as const)assert.deepEqual(await run(trigger),{editionId:null,accepted:false,reason:'disabled'});
  assert.equal(editions().length,0);assert.equal(attempts().length,0);assert.equal(spawn.mock.callCount(),0);
 }finally{
  if(previous===undefined)delete process.env.MASTER_BOARD_NO_JOBS;else process.env.MASTER_BOARD_NO_JOBS=previous;
  spawn.mock.restore();syncBuiltinESMExports();close();
 }
});

test('demo archives retain the previous Paris date during the last hour of a 25-hour day',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-25T22:30:00Z')});
 const {app,close}=setup();try{
  const snapshot=await(await app.request('/api/briefing')).json();assert.equal(snapshot.today,'2026-10-25');
  assert.ok(snapshot.archive.some((e:any)=>e.date==='2026-10-24'));assert.equal(new Set(snapshot.archive.map((e:any)=>e.date)).size,2);
 }finally{close();}
});
