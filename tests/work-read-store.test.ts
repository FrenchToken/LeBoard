import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkStore } from '../src/lib/work';
import type { WorkSnapshot } from '../shared/work';
import { boardFixture } from './ticket-board-fixture';

const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
function fixture(){
 let now=0,visible=true,next=0,wake=()=>{},hide=()=>{};
 const timers=new Map<number,{at:number;run:()=>void}>();
 const reads:{signal:AbortSignal;resolve:(v:WorkSnapshot)=>void;reject:(e:unknown)=>void}[]=[];
 const store=new WorkStore({now:()=>now,visible:()=>visible,setTimer:(run,ms)=>{const id=++next;timers.set(id,{run,at:now+ms});return id;},clearTimer:id=>{timers.delete(id as number);},
  listen:(w,h)=>{wake=w;hide=h;return()=>{};},fetch:signal=>new Promise<WorkSnapshot>((resolve,reject)=>{reads.push({signal,resolve,reject});}),timeoutMs:30000,releaseMs:1000});
 const tick=async(ms:number)=>{const end=now+ms;for(;;){const entry=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!entry)break;now=entry[1].at;timers.delete(entry[0]);entry[1].run();await flush();}now=end;await flush();};
 return {store,reads,tick,now:()=>now,hide:()=>{visible=false;hide();},wake:()=>{visible=true;wake();},pending:()=>timers.size};
}
const snapshot=()=>boardFixture().work;

test('preloading and multiple views share one request; a quick return does not abort or report a failure',async()=>{
 const f=fixture(),preload=f.store.preload(),off=f.store.subscribe(()=>{});assert.equal(f.reads.length,1);
 off();await f.tick(500);const off2=f.store.subscribe(()=>{});assert.equal(f.reads[0].signal.aborted,false);assert.equal(f.reads.length,1);
 const value=snapshot();f.reads[0].resolve(value);await preload;await flush();assert.equal(f.store.getState().snapshot,value);assert.equal(f.store.getState().failure,null);
 off2();await f.tick(60000);assert.equal(f.reads.length,1);assert.equal(f.pending(),0);
});

test('a cancelled read cannot fail, replace or clear the next request after a remount',async()=>{
 const f=fixture(),off=f.store.subscribe(()=>{});off();await f.tick(1000);assert.equal(f.reads[0].signal.aborted,true);
 const off2=f.store.subscribe(()=>{});assert.equal(f.reads.length,2);
 f.reads[0].reject(new DOMException('Cancelled','AbortError'));await flush();assert.equal(f.store.getState().failure,null);assert.equal(f.store.getState().loading,true);
 const value=snapshot();f.reads[1].resolve(value);await flush();assert.equal(f.store.getState().snapshot,value);assert.equal(f.store.getState().loading,false);off2();
});

test('real failures preserve the exact last success, retry with backoff, and recover without a reload',async()=>{
 const f=fixture(),off=f.store.subscribe(()=>{}),good=snapshot();f.reads[0].resolve(good);await flush();const originalAt=good.observedAt;
 const failed=f.store.refresh();f.reads[1].reject(new Error('Network unavailable'));await failed;assert.equal(f.store.getState().snapshot,good);assert.equal(good.observedAt,originalAt);assert.equal(f.store.getState().retryAt,1000);
 await f.tick(1000);assert.equal(f.reads.length,3);f.reads[2].reject(new Error('Still unavailable'));await flush();assert.equal(f.store.getState().retryAt,3000);
 await f.tick(2000);const recovered={...good,observedAt:'2026-10-27T17:30:00Z'};f.reads[3].resolve(recovered);await flush();assert.equal(f.store.getState().failure,null);assert.equal(f.store.getState().snapshot,recovered);assert.equal(f.store.getState().retryAt,null);off();
});

test('hidden views pause polls; waking and initial discovery retry promptly without overlapping reads',async()=>{
 const f=fixture(),off=f.store.subscribe(()=>{});f.reads[0].resolve(snapshot());await flush();f.hide();await f.tick(60000);assert.equal(f.reads.length,1);
 f.wake();f.wake();assert.equal(f.reads.length,2);f.reads[1].resolve({...snapshot(),discoveryPending:true});await flush();await f.tick(1000);assert.equal(f.reads.length,3);
 f.reads[2].resolve(snapshot());await flush();await f.tick(14999);assert.equal(f.reads.length,3);await f.tick(1);assert.equal(f.reads.length,4);off();
});

test('an explicit refresh during a read queues one newer read for all callers',async()=>{
 const f=fixture(),off=f.store.subscribe(()=>{}),first=f.store.refresh(),same=f.store.refresh();assert.equal(first,same);assert.equal(f.reads.length,1);
 f.reads[0].resolve(snapshot());await flush();assert.equal(f.reads.length,2);f.reads[1].resolve(snapshot());await first;assert.equal(f.store.getState().failure,null);off();
});

test('a post-mutation refresh remains due after a cancelled read and remount',async()=>{
 const f=fixture(),off=f.store.subscribe(()=>{});f.reads[0].resolve(snapshot());await flush();
 void f.store.refresh();const required=f.store.refresh();let finished=false;void required.then(()=>{finished=true;});off();await f.tick(1000);
 if(f.reads[1].signal.aborted)f.reads[1].reject(new DOMException('Cancelled','AbortError'));else f.reads[1].resolve(snapshot());
 await flush();assert.equal(finished,false,'A requested newer read must not settle before it has read the post-mutation state');const off2=f.store.subscribe(()=>{});
 assert.equal(f.reads.length,3,'Returning after a cancelled post-mutation refresh must not reuse the pre-mutation data for 15 seconds');
 f.reads[2].resolve(snapshot());await required;await flush();off2();
});

test('a genuine timeout is distinct from cancellation and preserves the last snapshot',async()=>{
 const f=fixture(),off=f.store.subscribe(()=>{}),good=snapshot();f.reads[0].resolve(good);await flush();
 const pending=f.store.refresh();await f.tick(30000);assert.equal(f.reads[1].signal.aborted,true);f.reads[1].reject(new DOMException('Aborted','AbortError'));await pending;
 assert.equal(f.store.getState().failure?.code,'TIMEOUT');assert.equal(f.store.getState().snapshot,good);off();
});

test('one explicit post-mutation read can finish off-page without starting background polling',async()=>{
 const f=fixture(),off=f.store.subscribe(()=>{});f.reads[0].resolve(snapshot());await flush();const required=f.store.refresh();off();await f.tick(1500);
 assert.equal(f.reads[1].signal.aborted,false);const updated={...snapshot(),observedAt:'2026-10-27T17:35:00Z'};f.reads[1].resolve(updated);await required;await flush();
 assert.equal(f.store.getState().snapshot,updated);await f.tick(60000);assert.equal(f.reads.length,2);assert.equal(f.pending(),0);
});
