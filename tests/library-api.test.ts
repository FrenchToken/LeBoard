import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {serve} from '@hono/node-server';
import {BoardService} from '../server/service';
import {createApi} from '../server/app';
import {libraryFixture,treeInput,pathInput,libraryActor} from './library-fixture';
import type {ArtifactReview} from '../shared/artifacts';

async function stop(service:BoardService){
 service.workDelivery.stop();service.inputDelivery.stop();service.channel.stop();
 await Promise.all([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown(),service.nativeChat.shutdown()]);
}

test('A6: a consolidated HTML page can be a topic home and resolves to its page route, including retained versions',async()=>{
 const f=libraryFixture();let service:BoardService|undefined;
 try{
  const pages=f.library.pages,id='synthetic-sandboxes-consolidated',source={provider:'claude' as const,sessionId:randomUUID(),path:null};
  const input={id,title:'Consolidated sandbox notes',html:'<html><body>PRIVATE_HTML_TEXT_V1</body></html>',project:'learning' as const,purpose:'consolidate' as const,origin:'work' as const};
  pages.publish(input,source);const first=pages.get(id).latest;
  const tree=treeInput();tree.topics[1].homeArtifactId=id;tree.topics[1].questionIds=['lesson:q'];
  const original=f.artifacts.summary('lesson').revision,accepted=f.tree(tree);
  assert.deepEqual(f.library.export('tree').document,tree);assert.equal(f.library.topic('retry')!.homeKind,'transitional');
  assert.equal(f.artifacts.summary('lesson').revision,original);assert.equal(f.db.db.prepare('SELECT 1 FROM artifacts WHERE id=?').get(id),undefined);
  pages.publish({...input,html:'<html><body>PRIVATE_HTML_TEXT_V2</body></html>'},source);
  service=new BoardService(f.runtime,f.db);const api=createApi(service);
  const response=await api.request('/api/library/resolve?artifactId='+id);assert.equal(response.status,200);const resolved=await response.json();
  assert.deepEqual(resolved,{status:'resolved',target:{kind:'page',pageId:id,ref:{artifactId:id},url:'/artifacts/'+id},alternatives:[]});
  const old=await api.request(`/api/library/resolve?courseId=course-old&artifactId=${id}&revision=${first.sha256}`);assert.equal(old.status,200);
  const pinned=await old.json();assert.equal(pinned.target.url,`/artifacts/${id}?v=1`);assert.equal(pinned.target.revision,first.sha256);
  assert.equal((await api.request(`/api/library/resolve?artifactId=${id}&questionId=q`)).status,400);
  const unknown=await api.request(`/api/library/resolve?artifactId=${id}&revision=${'f'.repeat(64)}`);assert.equal(unknown.status,404);
  assert.equal((await unknown.json()).code,'LIBRARY_PAGE_REVISION_NOT_FOUND');
  assert.equal((await api.request('/api/library/resolve?artifactId=missing-home')).status,404);
  assert.equal(pages.get(id).read,false);assert.equal(f.library.tree().revision,accepted.result.revision);
  assert.doesNotMatch(JSON.stringify([resolved,pinned,f.knowledge.changes()]),/PRIVATE_HTML_TEXT|PRIVATE_REFERENCE|PRIVATE_SOLUTION/);
 }finally{if(service)await stop(service);f.close();}
});

test('page homes cannot fabricate document questions, and a document ID keeps precedence over a same-ID page',()=>{
 const f=libraryFixture();try{
  const pages=f.library.pages,source={provider:'import' as const,sessionId:null,path:null},page={title:'Synthetic home',html:'<p>Fixture</p>',project:'learning' as const,purpose:'consolidate' as const,origin:'work' as const};
  pages.publish({...page,id:'page-home'},source);pages.publish({...page,id:'lesson'},source);
  const accepted=f.tree(),bad=treeInput();bad.topics[1].homeArtifactId='page-home';bad.topics[1].questionIds=['page-home:q'];
  assert.throws(()=>f.tree(bad),/LIBRARY_REFERENCE_NOT_FOUND/);assert.equal(f.library.tree().revision,accepted.result.revision);
  bad.topics[1].questionIds=[];bad.topics[1].homeArtifactId='missing-home';assert.throws(()=>f.tree(bad),/LIBRARY_REFERENCE_NOT_FOUND/);
  const mapped=treeInput();mapped.topics[1].questionIds=['lesson:q'];f.tree(mapped);f.path();
  const resolved=f.library.resolve({courseId:'course-old',artifactId:'lesson',questionId:'q'});assert.equal(resolved.target!.kind,'path-step');
  assert.throws(()=>f.library.resolve({artifactId:'lesson',revision:pages.get('lesson').latest.sha256}),/ARTIFACT_NOT_FOUND/);
  assert.throws(()=>f.library.validatePath({...pathInput(),steps:[{...pathInput().steps[0],refs:[{artifactId:'page-home',questionId:'q'}]}]}),/LIBRARY_REFERENCE_NOT_FOUND/);
 }finally{f.close();}
});

test('A2: two paths and an old course link share the same draft, attempt and open hint without re-registering the question',async()=>{
 const f=libraryFixture();let service:BoardService|undefined;
 try{
  const original=f.artifacts.summary('lesson'),draft=f.artifacts.saveDraft('lesson',{questionId:'q',revision:original.revision,expectedVersion:0,text:'First attempt.',requestId:randomUUID()});
  const attempt=f.artifacts.submit('lesson',{questionId:'q',revision:original.revision,draftVersion:draft.version,text:draft.text,assistance:'none',requestId:randomUUID()});
  const review:ArtifactReview={id:randomUUID(),attemptId:attempt.id,provider:'claude',nativeId:null,conversationId:randomUUID(),turnId:randomUUID(),status:'completed',feedback:'Check the retained state.',result:'partial',basis:'Synthetic test rubric.',createdAt:attempt.createdAt,finishedAt:attempt.createdAt,error:null};
  f.artifacts.saveReview('lesson',review);
  const current=f.artifacts.detail('lesson');assert.equal(current.aids![0].stage,'hint1');
  f.artifacts.saveDraft('lesson',{questionId:'q',revision:original.revision,expectedVersion:current.drafts[0]?.version??0,text:'An unfinished follow-up.',requestId:randomUUID()});
  const before=f.artifacts.detail('lesson'),revisions=f.db.db.prepare('SELECT count(*) n FROM artifact_revisions').get()!.n;
  f.tree();f.path();f.path(pathInput('second-path'));
  assert.equal(f.db.db.prepare('SELECT count(*) n FROM artifact_revisions').get()!.n,revisions);
  service=new BoardService(f.runtime,f.db);const api=createApi(service);
  const read=async(path:string)=>{const response=await api.request(path);assert.equal(response.status,200);return response.json();};
  const one=await read('/api/library/paths/course-old'),two=await read('/api/library/paths/second-path');
  assert.deepEqual(one.path.steps[0].refs,two.path.steps[0].refs);
  const old=await read(`/api/library/resolve?courseId=course-old&artifactId=lesson&questionId=q&revision=${original.revision}`);
  assert.equal(old.target.kind,'path-step');assert.equal(old.target.ref.questionId,'q');assert.equal(old.target.revision,original.revision);
  const detailFrom=(ref:{artifactId:string})=>read('/api/artifacts/'+encodeURIComponent(ref.artifactId));
  const a=await detailFrom(one.path.steps[0].refs[0]),b=await detailFrom(two.path.steps[0].refs[0]),legacy=await detailFrom(old.target.ref);
  for(const detail of [a,b,legacy]){
   assert.deepEqual(detail.drafts,before.drafts);assert.deepEqual(detail.attempts,before.attempts);assert.deepEqual(detail.aids,before.aids);
   assert.match(JSON.stringify(detail),/FIRST_HINT/);assert.doesNotMatch(JSON.stringify(detail),/SECOND_HINT|PRIVATE_SOLUTION|PRIVATE_REFERENCE/);
  }
  const update=await api.request('http://127.0.0.1:47831/api/artifacts/lesson/drafts',{method:'POST',headers:{'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'},
   body:JSON.stringify({questionId:'q',revision:original.revision,expectedVersion:a.drafts[0].version,text:'Edited from the first path.',requestId:randomUUID()})});
  assert.equal(update.status,200);const refreshed=await detailFrom(two.path.steps[0].refs[0]);assert.equal(refreshed.drafts[0].text,'Edited from the first path.');
  assert.equal(refreshed.attempts[0].id,attempt.id);assert.equal(refreshed.aids[0].stage,'hint1');
  const tree=await read('/api/library/tree');assert.deepEqual(tree.tree.axes,treeInput().axes);
  assert.equal((await read('/api/library/topics/old-state')).topic.id,'durable-state');
 }finally{if(service)await stop(service);f.close();}
});

test('the resolver preserves question identities and reports ambiguous transitional homes',()=>{
 const f=libraryFixture();try{
  const tree=treeInput();tree.topics.push({...tree.topics[1],id:'second-topic',aliases:['another-alias']});f.tree(tree);
  const unresolved=f.library.resolve({courseId:'unknown-course',artifactId:'lesson',questionId:'q'});
  assert.equal(unresolved.status,'ambiguous');assert.equal(unresolved.alternatives.length,2);assert.ok(unresolved.alternatives.every(t=>t.ref.questionId==='q'));
  f.path();const target=f.library.resolve({courseId:'course-old',artifactId:'lesson'});assert.equal(target.status,'resolved');assert.equal(target.target!.kind,'path-step');
  assert.throws(()=>f.library.resolve({courseId:'course-old',artifactId:'lesson',questionId:'missing'}),/LIBRARY_REFERENCE_NOT_FOUND/);
 }finally{f.close();}
});

test('A4d: real MCP import/export uses confirmed actors and another agent can read the C8 revisions',async()=>{
 const f=libraryFixture(),runtime={...f.runtime,demo:false},service=new BoardService(runtime,f.db),api=createApi(service);
 const parent=randomUUID(),token=randomBytes(32).toString('hex'),project=join(f.root,'.claude/projects/synthetic');mkdirSync(project,{recursive:true});
 const transcript=join(project,`${parent}.jsonl`);writeFileSync(transcript,'');service.native.reference=async()=>null;
 const server=serve({fetch:api.fetch,hostname:'127.0.0.1',port:0});await once(server,'listening');const address=server.address();assert.ok(address&&typeof address!=='string');
 const base=`http://127.0.0.1:${address.port}`;writeFileSync(service.inputCredential.file,JSON.stringify({url:base,token}));
 const helper=spawn(process.execPath,[resolve('scripts/human-input.mjs'),'--config',service.inputCredential.file],{env:{...process.env,CLAUDE_CODE_SESSION_ID:parent},stdio:['pipe','pipe','pipe']});
 const lines=createInterface({input:helper.stdout}),pending=new Map<number,(v:any)=>void>();let sequence=0;
 lines.on('line',line=>{const value=JSON.parse(line);pending.get(value.id)?.(value.result);pending.delete(value.id);});
 const rpc=(method:string,params:unknown)=>new Promise<any>((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('Library MCP timed out'));},8000);pending.set(id,value=>{clearTimeout(timer);resolve(value);});helper.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});
 // A native tool row carries the call's own arguments. A proof given before its call waits for it.
 const inputs=new Map<string,unknown>(),armed=new Map<string,string>();
 const write=(id:string,name:string,input:unknown)=>appendFileSync(transcript,JSON.stringify({type:'assistant',sessionId:parent,timestamp:new Date().toISOString(),message:{content:[{type:'tool_use',id,name:'mcp__master_board__'+name,input}]}})+'\n');
 const proof=(id:string,name='board_library')=>{if(inputs.has(id))write(id,name,inputs.get(id));else armed.set(id,name);};
 const call=async(input:unknown,id:string)=>{inputs.set(id,input);const name=armed.get(id);if(name){armed.delete(id);write(id,name,input);}const result=await rpc('tools/call',{name:'board_library',arguments:input,_meta:{'claudecode/toolUseId':id}});if(result.isError)throw Error(result.content[0].text);return JSON.parse(result.content[0].text);};
 try{
  assert.ok((await rpc('tools/list',{})).tools.find((t:any)=>t.name==='board_library'));
  const input={action:'apply',command:'import-tree',requestId:randomUUID(),expectedRevision:null,reason:'Import the synthetic Tutor tree.',sha256:f.file('tutor/library/tree.json',treeInput())};
  const waiting=await call(input,'import-unflushed');assert.equal(waiting.status,'verifying');assert.equal(service.library.tree().tree,null);
  proof('import-unflushed');const applied=await call({action:'receipt',requestId:input.requestId,token:waiting.token},'receipt');assert.equal(applied.status,'applied');
  assert.equal(applied.result.actor.nativeSessionId,parent);assert.ok(applied.result.events.every((event:any)=>event.event.actor.provider==='claude'));
  proof('no-op');const noop=await call({...input,requestId:randomUUID(),expectedRevision:applied.result.revision},'no-op');assert.equal(noop.result.changed,false);
  proof('replay');assert.deepEqual((await call({...input},'replay')).result,applied.result);
  const exported=await call({action:'export',target:'tree'},'export');assert.deepEqual(exported.document,treeInput());
  const path=pathInput(),pathCommand={action:'apply',command:'import-path',id:path.id,requestId:randomUUID(),expectedRevision:null,reason:'Import the synthetic path.',sha256:f.file(`tutor/library/paths/${path.id}.json`,path)};
  proof('path');const imported=await call(pathCommand,'path');assert.equal(imported.result.changed,true);
  proof('done');const done=await call({action:'apply',command:'done',requestId:randomUUID(),pathId:path.id,stepId:'verify-q',pathRevision:imported.result.revision,expectedRevision:null,done:true,reason:'Complete the synthetic step.'},'done');assert.equal(done.result.events[0].event.op,'done');
  assert.equal((await call({action:'read',target:'path',id:path.id},'read')).done[0].done,true);
  const peer=randomUUID(),peerToken=service.channel.enrollNative('reader','Reader','codex','library-test');service.channel.bindNative('reader',peer);
  const response=await api.request('http://127.0.0.1:47831/agent-api/knowledge/changes',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+peerToken,'x-master-board-native-id':peer},body:JSON.stringify({entity:{kind:'theme-tree',id:'library'},actor:{nativeSessionId:parent}})});
  assert.equal(response.status,200);const history=await response.json();assert.equal(history.events.length,1);assert.equal(history.events[0].revisionBefore,null);assert.equal(history.events[0].revisionAfter,applied.result.revision);
  assert.doesNotMatch(JSON.stringify(history),/PRIVATE_REFERENCE|PRIVATE_SOLUTION|FIRST_HINT/);
  assert.throws(()=>service.writeKnowledge(libraryActor,{requestId:randomUUID(),entity:{kind:'path',id:path.id},op:'update',expectedRevision:imported.result.revision,reason:'Bypass attempt.',value:{}}),/KNOWLEDGE_LIBRARY_COMMAND_REQUIRED/);
  const badMap=treeInput();badMap.topics[1].questionIds=['q'];proof('bare-map');
  await assert.rejects(call({...input,requestId:randomUUID(),expectedRevision:applied.result.revision,sha256:f.file('tutor/library/tree.json',badMap)},'bare-map'),/Topic "retry": questionIds must use/);
  assert.equal(service.library.tree().revision,applied.result.revision);
 }finally{
  helper.stdin.end();helper.kill();lines.close();if('closeAllConnections' in server)server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await stop(service);f.close();
 }
});
