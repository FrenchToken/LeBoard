import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {AttentionStore} from '../server/attention';
import {RequestActions} from '../server/request-actions';
import type {CalendarConnection} from '../shared/calendar';
const caller={sessionId:'codex:11111111-1111-4111-8111-111111111111',parent:'11111111-1111-4111-8111-111111111111',toolUseId:'synthetic',attribution:'confirmed-transcript' as const};
function setup(){const db=new DatabaseSync(':memory:'),attention=new AttentionStore(db);let opens=0,connection:CalendarConnection={state:'disconnected',lastSyncedAt:null,from:null,to:null,error:null};const actions=new RequestActions(attention,()=>connection,false,async()=>{opens++;});return {db,attention,actions,opens:()=>opens,set:(v:CalendarConnection)=>{connection=v;}};}
const doc={schema:'board.question/1',format:'open',purpose:'decision',title:'Calendar access',ask:'Enable calendar access in macOS.',why:'Read the selected calendars.',accepts:{text:true},action:'calendar-access'};
test('opening the exact settings target is idempotent and does not mark the action done',async()=>{
 const f=setup();try{const r=f.attention.ask(caller,{requestId:randomUUID(),document:doc}),input={revision:r.revision,contentHash:r.contentHash,requestId:randomUUID()};assert.equal((await f.actions.open(r.id,input)).outcome,'opened');await f.actions.open(r.id,input);assert.equal(f.opens(),1);assert.equal(f.attention.get(r.id).closed,null);assert.equal(f.attention.get(r.id).answer,null);}finally{f.db.close();}
});
test('only an explicit action with fresh native proof closes automatically',()=>{
 const f=setup();try{const r=f.attention.ask(caller,{requestId:randomUUID(),document:doc}),ordinary=f.attention.ask(caller,{requestId:randomUUID(),question:'Calendar text alone is not an action binding.'});
 f.set({state:'connected',lastSyncedAt:'2000-01-01T00:00:00Z',from:null,to:null,error:null});assert.equal(f.actions.reconcile([r])[0].closed,null);
 f.set({state:'connected',lastSyncedAt:new Date(Date.now()+1).toISOString(),from:null,to:null,error:null});const [done,unbound]=f.actions.reconcile([r,ordinary]);assert.equal(done.closed?.by,'source-resolved');assert.equal(done.action?.state,'verified');assert.equal(done.answer,null);assert.equal(unbound.closed,null);
 }finally{f.db.close();}
});
test('changed question content invalidates a user-associated legacy action',async()=>{
 const f=setup();try{const r=f.attention.ask(caller,{requestId:randomUUID(),question:'Legacy native access request'}),input={revision:r.revision,contentHash:r.contentHash,requestId:randomUUID()};f.actions.bind(r.id,input);
 assert.ok(f.actions.decorate(r).action);const changed={...r,revision:r.revision+1};assert.equal(f.actions.decorate(changed).action,undefined);await assert.rejects(f.actions.open(r.id,{...input,contentHash:'f'.repeat(64)}),/STALE_QUESTION/);assert.equal(f.opens(),0);
 }finally{f.db.close();}
});
