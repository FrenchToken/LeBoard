import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceStore } from '../src/state/workspace';
import { api } from '../src/api';
import { demoSnapshot } from '../server/demo';

test('initial discovery gets a prompt follow-up; completed workspaces return to the normal interval',async()=>{
 const oldWindow=globalThis.window,oldDocument=globalThis.document,oldRead=api.workspace;
 let now=0,next=0,reads=0;const timers=new Map<number,{at:number;run:()=>void}>(),flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
 const win=Object.assign(new EventTarget(),{setTimeout:(run:()=>void,ms:number)=>{const id=++next;timers.set(id,{at:now+ms,run});return id;},clearTimeout:(id:number)=>{timers.delete(id);}});
 const doc=Object.assign(new EventTarget(),{visibilityState:'visible'});
 Object.defineProperty(globalThis,'window',{value:win,configurable:true,writable:true});Object.defineProperty(globalThis,'document',{value:doc,configurable:true,writable:true});
 api.workspace=async()=>({...demoSnapshot(),discoveryPending:++reads===1});const store=new WorkspaceStore();
 const tick=async(ms:number)=>{const end=now+ms;for(;;){const e=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!e)break;now=e[1].at;timers.delete(e[0]);e[1].run();await flush();}now=end;await flush();};
 try{
  store.start();await flush();assert.equal(reads,1);assert.equal(store.getState().snapshot?.discoveryPending,true);
  await tick(1000);assert.equal(reads,2);assert.equal(store.getState().snapshot?.discoveryPending,false);
  await tick(14999);assert.equal(reads,2);await tick(1);assert.equal(reads,3);store.stop();await tick(60000);assert.equal(reads,3);
 }finally{store.stop();api.workspace=oldRead;Object.defineProperty(globalThis,'window',{value:oldWindow,configurable:true,writable:true});Object.defineProperty(globalThis,'document',{value:oldDocument,configurable:true,writable:true});}
});
