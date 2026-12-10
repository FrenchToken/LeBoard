import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

test('personal agent routes preserve local origin checks and disabled admission',async()=>{
  const root=mkdtempSync(join(tmpdir(),'agents-v2-api-')),store=new BoardStore(':memory:');
  const service=new BoardService({home:root,dataDir:root,demo:true,port:47831,config:{sessionRoots:[]}},store),api=createApi(service);
  try{
    const response=await api.request('http://127.0.0.1:47831/api/personal-agents');assert.equal(response.status,200);
    const snapshot=await response.json();assert.equal(snapshot.agents.length,2);assert.ok(snapshot.agents.every((a:any)=>a.status==='disabled'));
    const input={requestId:randomUUID(),text:'Synthetic human request'},url='http://127.0.0.1:47831/api/personal-agents/coach/messages';
    const headers={'Content-Type':'application/json','Origin':'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
    assert.equal((await api.request(url,{method:'POST',headers:{...headers,Origin:'null'},body:JSON.stringify(input)})).status,403);
    const send=()=>api.request(url,{method:'POST',headers,body:JSON.stringify(input)});
    const first=await send();assert.equal(first.status,202);const receipt=await first.json();assert.equal(receipt.state,'queued');
    assert.equal((await (await send()).json()).id,receipt.id);assert.equal(service.personalAgents.snapshot('coach').runs.length,0);
  }finally{await Promise.all([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);store.close();rmSync(root,{recursive:true,force:true});}
});

test('local programs may change a role without Origin, but role messages stay browser-only',async()=>{
  const root=mkdtempSync(join(tmpdir(),'agents-v2-guard-')),store=new BoardStore(':memory:');
  const service=new BoardService({home:root,dataDir:root,demo:true,port:47831,config:{sessionRoots:[]}},store),api=createApi(service);
  try{
    const mode='http://127.0.0.1:47831/api/personal-agents/coach/mode',messages='http://127.0.0.1:47831/api/personal-agents/coach/messages';
    const post=(url:string,headers:Record<string,string>,body:unknown)=>api.request(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
    const local=await post(mode,{'X-Master-Board-Action':'local'},{mode:'manual',requestId:randomUUID()});
    assert.equal(local.status,200);assert.equal((await local.json()).mode,'manual');
    for(const headers of [{'X-Master-Board-Action':'local',Origin:'https://example.com'},{'X-Master-Board-Action':'local',Origin:'null'},{}] as Record<string,string>[]){
      const refused=await post(mode,headers,{mode:'managed',requestId:randomUUID()});assert.equal(refused.status,403);assert.equal((await refused.json()).code,'INVALID_ORIGIN');
    }
    const message=await post(messages,{'X-Master-Board-Action':'local'},{requestId:randomUUID(),text:'Synthetic'});
    assert.equal(message.status,403,'a role message without Origin is refused');
    const trailing=await post(messages+'/',{'X-Master-Board-Action':'local'},{requestId:randomUUID(),text:'Synthetic'});
    assert.notEqual(trailing.status,202);
    assert.equal(service.personalAgents.snapshot('coach').mode,'manual');
  }finally{await Promise.all([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);store.close();rmSync(root,{recursive:true,force:true});}
});
