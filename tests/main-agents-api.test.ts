import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

test('directory routes retain local-browser authorization and never schedule work',async()=>{
  const root=mkdtempSync(join(tmpdir(),'main-agents-api-')),store=new BoardStore(':memory:');
  const service=new BoardService({home:root,dataDir:root,demo:true,port:47831,config:{sessionRoots:[]}},store),app=createApi(service);
  const headers={'Content-Type':'application/json','Origin':'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
  const url='http://127.0.0.1:47831/api/main-agents';
  try{
    const read=await app.request(url);assert.equal(read.status,200);
    const before=await read.json();assert.equal(before.entries.length,2);
    for(const bad of [{...headers,Origin:'https://example.com'},{'Content-Type':'application/json','X-Master-Board-Action':'local'}]){
      const r=await app.request(url,{method:'POST',headers:bad,body:JSON.stringify({requestId:randomUUID(),sessionId:'demo:codex'})});
      assert.equal(r.status,403);
    }
    const input={requestId:randomUUID(),sessionId:'demo:codex',label:'Manager'};
    const add=()=>app.request(url,{method:'POST',headers,body:JSON.stringify(input)});
    const added=await add();assert.equal(added.status,200);const current=await added.json();
    assert.equal(current.entries.length,3);assert.deepEqual(await (await add()).json(),current);
    const manager=current.entries.find((e:any)=>e.removable);
    const label={requestId:randomUUID(),expectedVersion:current.version,label:'Boardmanager'};
    const rename=()=>app.request(url+'/'+manager.id+'/label',{method:'POST',headers,body:JSON.stringify(label)});
    const renamed=await rename();assert.equal(renamed.status,200);const after=await renamed.json();
    assert.equal(after.entries.find((e:any)=>e.id===manager.id).label,'Boardmanager');
    assert.deepEqual(await (await rename()).json(),after);
    const forbidden=await app.request(url+'/'+manager.id+'/label',{method:'POST',headers:{...headers,Origin:'https://example.com'},body:JSON.stringify(label)});assert.equal(forbidden.status,403);
    const empty=await app.request(url+'/'+manager.id+'/label',{method:'POST',headers,body:JSON.stringify({...label,label:'  '})});assert.equal(empty.status,400);
    const roleLabel=await app.request(url+'/role:coach/label',{method:'POST',headers,body:JSON.stringify({...label,requestId:randomUUID(),expectedVersion:after.version})});assert.equal(roleLabel.status,400);
    const remove=await app.request(url+'/role:coach/remove',{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),expectedVersion:after.version})});
    assert.equal(remove.status,400);assert.equal((await remove.json()).code,'MAIN_AGENT_ROLE_REQUIRED');
    const conflict=await app.request(url+'/order',{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),expectedVersion:before.version,ids:current.entries.map((e:any)=>e.id)})});
    assert.equal(conflict.status,409);assert.equal((await conflict.json()).code,'MAIN_AGENT_VERSION_CONFLICT');
    const missing=await app.request(url,{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),sessionId:'unknown'})});assert.equal(missing.status,404);
    assert(service.personalAgents.all().every(a=>a.runs.length===0&&a.events.length===0));
    assert.equal(store.db.prepare('SELECT count(*) n FROM native_chat_turns').get()?.n,0);
  }finally{
    await Promise.all([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);
    store.close();rmSync(root,{recursive:true,force:true});
  }
});
