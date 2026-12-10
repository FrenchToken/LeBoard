import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { AttentionStore, QuestionSchema, type Caller } from '../server/attention';
import { confirmCaller, projectNativeInputs } from '../server/native-inputs';
import { claudeMetadata, codexMetadata } from '../server/native-catalog';
import { projectTranscriptRow, readTranscriptPage } from '../server/transcript';
import { demoSnapshot } from '../server/demo';
import { isInferredClosure, type QuestionDocument } from '../shared/attention';
import { DatabaseSync } from 'node:sqlite';
import { createApi } from '../server/app';
import { BoardService } from '../server/service';
import { NativeSessions } from '../server/native-sessions';
import type { LocalPresence } from '../server/presence';

const parent='1ad6dc0b-2ab0-45d8-91b5-649bda9c3936',child='a1234';
const caller:Caller={sessionId:`claude:${parent}:agent:${child}`,parent,toolUseId:'toolu_question',attribution:'confirmed-transcript'};
const doc:QuestionDocument={
  schema:'board.question/1',format:'choose',purpose:'decision',title:'Retain failed uploads?',
  ask:'Keep failed upload records for seven days?',why:'Support needs to diagnose yesterday’s failed upload.',
  context:[{type:'steps',steps:[{id:'s1',actor:'Uploader',text:'Upload u-12 fails.',mark:'fork'}]}],
  options:[{id:'keep',label:'Seven days',consequence:'Support can inspect the failure.',recommended:{reason:'It covers delayed reports.'}},
    {id:'remove',label:'Remove immediately',consequence:'No failure history remains.'}],accepts:{text:true,code:true,step:true},
};
const answer=(r:any,extra={})=>({requestId:randomUUID(),revision:r.revision,contentHash:r.contentHash,route:'tool-response' as const,choice:'keep',...extra});
test('answerIn is stored for plain and document questions, survives revisions, and still permits card answers',()=>{
 const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);try{
  for(const content of [{question:'Which fixture should we use?'},{document:doc}]){
   const input={requestId:randomUUID(),...content,answerIn:'chat'},saved=store.ask(caller,input);
   assert.equal(store.ask(caller,input).id,saved.id);assert.equal(saved.answerIn,'chat');
   assert.equal(JSON.parse(db.db.prepare('SELECT payload FROM input_requests WHERE id=?').get(saved.id)!.payload as string).answerIn,'chat');
   const resumed=new AttentionStore(db.db),revised=resumed.revise(saved.id,caller,saved.revision,{...doc,title:'A clearer fixture question'});
   assert.equal(revised.answerIn,'chat');assert.equal(revised.id,saved.id);assert.deepEqual(revised.asker,saved.asker);
   assert.equal(JSON.parse(db.db.prepare('SELECT payload FROM input_revisions WHERE question_id=? AND revision=?').get(saved.id,2)!.payload as string).answerIn,'chat');
   assert.equal(resumed.answer(saved.id,answer(revised)).answer!.choice,'keep');
  }
  const old={requestId:randomUUID(),question:'An ordinary card question.'};
  assert.equal(store.ask(caller,old).answerIn,undefined);
  assert.throws(()=>store.ask(caller,{...old,answerIn:'chat'}),/QUESTION_CONFLICT/);
  assert.throws(()=>store.ask(caller,{requestId:randomUUID(),question:'Bad preference',answerIn:'card'}),/chat/);
 }finally{db.close();}
});
test('question answers persist, deduplicate retries, bind revision, and distinguish collection',()=>{
  const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
  try{
    const input={requestId:randomUUID(),document:doc},q=store.ask(caller,input);
    assert.equal(store.ask(caller,input).id,q.id);
    const draft=answer(q);
    store.revise(q.id,caller,1,{...doc,ask:'Keep failed records for one day?'});
    assert.throws(()=>store.answer(q.id,draft),/STALE_QUESTION/);
    const current=store.get(q.id),send=answer(current,{text:'Include the error category.'});
    const saved=store.answer(q.id,send);
    assert.equal(saved.answer?.collected,null);
    assert.equal(saved.closed,null);
    assert.match(saved.answer!.rendered,/Seven days/);
    assert.deepEqual(store.answer(q.id,send),saved);
    assert.throws(()=>store.answer(q.id,answer(current)),/ALREADY_ANSWERED/);
    assert.throws(()=>store.answer(q.id,{...send,text:'Changed'}),/ANSWER_CONFLICT/);
    const resumed=new AttentionStore(db.db);
    assert.equal(resumed.list().length,1);
    assert.throws(()=>resumed.collect(q.id,{...caller,sessionId:'another'},send.requestId),/QUESTION_OWNER/);
    assert.equal(resumed.collect(q.id,caller,send.requestId).answer?.collected?.evidence,'tool-client');
    assert.throws(()=>resumed.revise(q.id,caller,2,doc),/REQUEST_CLOSED/);
  }finally{db.close();}
});
test('question formats reject executable HTML and invalid answers, but preserve a plain fallback',()=>{
  assert.equal(QuestionSchema.safeParse({...doc,context:[{type:'html',html:'<script>fetch("/")</script>'}]}).success,false);
  assert.equal(QuestionSchema.safeParse({...doc,purpose:'practice'}).success,false);
  assert.equal(QuestionSchema.safeParse({...doc,format:'predict'}).success,false);
  const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
  try{
    const q=store.ask(caller,{requestId:randomUUID(),document:doc});
    assert.throws(()=>store.answer(q.id,answer(q,{choice:'not-an-option'})),/INVALID_ANSWER/);
    assert.throws(()=>store.answer(q.id,answer(q,{choice:undefined,text:' '})),/EMPTY_ANSWER/);
    store.close(q.id,q.revision,q.contentHash);
    assert.throws(()=>store.answer(q.id,answer(q)),/REQUEST_CLOSED/);
    const plain=store.ask(caller,{requestId:randomUUID(),question:'Which example should I use?'});
    assert.equal(store.answer(plain.id,answer(plain,{choice:undefined,text:'Use upload u-12.'})).answer?.rendered,'Use upload u-12.');
    const archived=store.archive({...demoSnapshot().sessions[0],id:caller.sessionId},true);
    assert.ok(archived.archived);assert.equal(store.get(plain.id).answer?.text,'Use upload u-12.');
    assert.equal(store.archive({...demoSnapshot().sessions[0],id:caller.sessionId},false).archived,null);
  }finally{db.close();}
});
test('native question closure needs an exact response; unrelated turns and process absence do not close it',()=>{
  const ref={session:{...demoSnapshot().sessions[0],id:`claude:${parent}`,provider:'claude' as const},path:'/synthetic'};
  const start={type:'assistant',uuid:'msg1',timestamp:'2026-10-20T10:00:00Z',message:{content:[{type:'tool_use',id:'q1',name:'AskUserQuestion',input:{questions:[{question:'Choose the migration window.',options:[{label:'Tonight'},{label:'Tomorrow'}]}]}}]}};
  const [question]=projectNativeInputs(ref,[start]);
  assert.equal(question.routes[0].kind,'native-only');
  assert.equal(projectNativeInputs(ref,[{type:'assistant',message:{content:'Later text'}}],[question]).length,0);
  const [closed]=projectNativeInputs(ref,[{type:'user',timestamp:'2026-10-20T10:01:00Z',message:{content:[{type:'tool_result',tool_use_id:'q1',content:'Tonight'}]}}],[structuredClone(question)]);
  assert.equal(closed.closed?.by,'source-resolved');
  assert.deepEqual(closed.conversationAnswer,{text:'Tonight',callId:'q1',at:'2026-10-20T10:01:00Z'},'The correlated tool result keeps the exact answer');
  const [refused]=projectNativeInputs(ref,[{type:'user',timestamp:'2026-10-20T10:01:00Z',message:{content:[{type:'tool_result',tool_use_id:'q1',is_error:true,content:'User declined'}]}}],[structuredClone(question)]);
  assert.equal(refused.conversationAnswer,undefined,'A cancelled prompt has no answer');
  const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
  try {store.import(question);assert.throws(()=>store.answer(question.id,answer(question)),/ANSWER_ROUTE_UNAVAILABLE/);}
  finally{db.close();}
});
test('a child history includes only that child and still excludes private reasoning',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'board-child-'));
  try{
    const path=join(dir,'child.jsonl'),rows=[
      {type:'assistant',sessionId:parent,agentId:child,isSidechain:true,uuid:'child-msg',message:{content:[{type:'thinking',thinking:'PRIVATE'}, {type:'text',text:'Child public answer'}]}},
      {type:'assistant',sessionId:parent,agentId:'other-child',isSidechain:true,uuid:'other',message:{content:'Other private conversation'}},
      {type:'assistant',sessionId:parent,uuid:'parent',message:{content:'Parent public answer'}},
    ];
    await writeFile(path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
    assert.equal(projectTranscriptRow('claude',rows[0],'x').length,0);
    const assignment=projectTranscriptRow('claude',{type:'user',sessionId:parent,agentId:child,isSidechain:true,message:{content:'Review the upload module.'}},'input',true,{parent,agent:child});
    assert.equal(assignment[0].role,'system');assert.equal(assignment[0].activity?.title,'Subagent input');
    const detail=await readTranscriptPage(path,'claude',caller.sessionId,undefined,{parent,agent:child});
    assert.deepEqual(detail.messages.map(m=>m.text),['Child public answer']);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('native MCP attribution resolves parent and child from exact tool metadata, refusing self-selected names',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'board-caller-'));
  try{
    const project=join(dir,'.claude/projects/project'),children=join(project,parent,'subagents');
    await mkdir(children,{recursive:true});
    await writeFile(join(project,`${parent}.jsonl`),JSON.stringify({sessionId:parent,type:'assistant',message:{content:[{type:'tool_use',id:'toolu_parent',name:'mcp__master_board__board_ask_human'}]}})+'\n');
    await writeFile(join(children,`agent-${child}.jsonl`),JSON.stringify({sessionId:parent,agentId:child,isSidechain:true,type:'assistant',message:{content:[{type:'tool_use',id:'toolu_child',name:'mcp__master_board__board_ask_human'}]}})+'\n');
    assert.equal((await confirmCaller(dir,{provider:'claude',parentSessionId:parent,toolUseId:'toolu_child'})).sessionId,caller.sessionId);
    assert.equal((await confirmCaller(dir,{provider:'claude',parentSessionId:parent,toolUseId:'toolu_parent'})).sessionId,`claude:${parent}`);
    await assert.rejects(confirmCaller(dir,{provider:'claude',parentSessionId:parent,toolUseId:'toolu_invented'}),/UNCONFIRMED_CALLER/);
    const native=join(dir,'.codex');await mkdir(join(native,'sessions'),{recursive:true});
    const path=join(native,'sessions',`rollout-${parent}.jsonl`);
    await writeFile(path,JSON.stringify({type:'session_meta',payload:{id:parent}})+'\n'+JSON.stringify({type:'response_item',payload:{type:'custom_tool_call',id:'ctc_native',name:'exec',input:'synthetic'}})+'\n');
    const db=new DatabaseSync(join(native,'state_1.sqlite'));
    db.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT,title TEXT,source TEXT,updated_at INTEGER,recency_at_ms INTEGER);CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT,status TEXT)');
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?)').run(parent,path,'Native display name','Raw initial prompt','cli',1,1792490400000);
    db.close();
    assert.equal((await confirmCaller(dir,{provider:'codex',parentSessionId:parent,toolUseId:'ctc_native'})).sessionId,`codex:${parent}`);
    assert.equal((await codexMetadata(dir)).get(parent)?.name,'Native display name');
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('native title and recency use source metadata rather than housekeeping',()=>{
  const meta=claudeMetadata([
    {type:'ai-title',aiTitle:'Release plan'}, {type:'custom-title',customTitle:'My release'},
    {type:'assistant',timestamp:'2026-10-20T09:00:00Z'},
    {type:'file-history-snapshot',timestamp:'2026-10-20T11:00:00Z'},
  ]);
  assert.equal(meta.name,'My release');assert.equal(meta.title,'Release plan');assert.equal(meta.at,'2026-10-20T09:00:00.000Z');
});
test('a Codex question answered in plain chat closes as inferred; its own later answer replaces that closure',()=>{
  const ref={session:{...demoSnapshot().sessions[0],id:`codex:${parent}`,provider:'codex' as const},path:'/synthetic'};
  const call={type:'response_item',timestamp:'2026-10-28T20:53:00Z',payload:{type:'function_call',name:'request_user_input_async',call_id:'call_ci',arguments:JSON.stringify({questions:[{question:'STOP-DECISION: May readiness take over the queued full run?'},{question:'Keep the old label?'}]})}};
  const user=(timestamp:string,text:string)=>({type:'response_item',timestamp,payload:{type:'message',role:'user',content:[{type:'input_text',text}]}});
  const reply=(timestamp:string,index:number)=>user(timestamp,`<send_user_message_question_reply>\n${JSON.stringify([{questionItemId:JSON.stringify(['request_user_input_async','call_ci',index]),answer:'yes'}])}\n</send_user_message_question_reply>`);
  const [q]=projectNativeInputs(ref,[call]);
  assert.equal(q.closed,null);
  // Injected context and a partial answer in the question's own form are not a plain chat reply.
  const [partial]=projectNativeInputs(ref,[user('2026-10-28T20:54:00Z','<environment_context>\n<cwd>/synthetic</cwd>\n</environment_context>'),reply('2026-10-28T20:55:00Z',0)],[structuredClone(q)]);
  assert.equal(partial.closed,null);assert.deepEqual(partial.nativeInput?.answered,[0]);
  const [inferred]=projectNativeInputs(ref,[user('2026-10-28T20:57:00Z','Yes, readiness takes over.')],[structuredClone(partial)]);
  assert.deepEqual(inferred.closed,{at:'2026-10-28T20:57:00Z',by:'source-resolved',inferred:true});
  assert.equal(isInferredClosure(inferred),true);assert.equal(inferred.conversationAnswer,undefined);
  // The question's own complete answer, read later, replaces the inferred closure, in the projection and in the store.
  const [exact]=projectNativeInputs(ref,[reply('2026-10-28T21:05:00Z',1)],[structuredClone(inferred)]);
  assert.deepEqual(exact.closed,{at:'2026-10-28T21:05:00Z',by:'source-resolved'});assert.equal(isInferredClosure(exact),false);
  const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
  try{store.import(q);store.import(inferred);assert.equal(store.get(q.id).closed?.inferred,true);store.import(exact);assert.equal(store.get(q.id).closed?.inferred,undefined);store.import(inferred);assert.equal(store.get(q.id).closed?.inferred,undefined);}
  finally{db.close();}
  // A message written before the question never closes it, and a Claude question still waits for its tool result.
  assert.equal(projectNativeInputs(ref,[user('2026-10-28T20:50:00Z','Earlier'),call])[0].closed,null);
  const claude={session:{...demoSnapshot().sessions[0],id:`claude:${parent}`,provider:'claude' as const},path:'/synthetic'};
  const ask={type:'assistant',uuid:'m',timestamp:'2026-10-28T21:00:00Z',message:{content:[{type:'tool_use',id:'q9',name:'AskUserQuestion',input:{questions:[{question:'Pick one?',options:[{label:'A'},{label:'B'}]}]}}]}};
  assert.equal(projectNativeInputs(claude,[ask,{type:'user',timestamp:'2026-10-28T21:01:00Z',message:{content:'Unrelated'}}])[0].closed,null);
});
test('async native questions close only after all correlated human replies',()=>{
  const ref={session:{...demoSnapshot().sessions[0],id:`codex:${parent}`,provider:'codex' as const},path:'/synthetic'};
  const call={type:'response_item',payload:{type:'function_call',name:'request_user_input_async',call_id:'call_native',arguments:JSON.stringify({questions:[{title:'First?'},{title:'Second?'}]})}};
  const [q]=projectNativeInputs(ref,[call]);
  const reply=(index:number)=>({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:`<send_user_message_question_reply>\n${JSON.stringify([{questionItemId:JSON.stringify(['request_user_input_async','call_native',index]),answer:'yes'}])}\n</send_user_message_question_reply>`}]}});
  const [partial]=projectNativeInputs(ref,[reply(0)],[q]);assert.equal(partial.closed,null);
  const [done]=projectNativeInputs(ref,[reply(1)],[partial]);assert.equal(done.closed?.by,'source-resolved');
});
test('a reported STOP-DECISION closes when you next write in that conversation, never on injected context',()=>{
  const codex={session:{...demoSnapshot().sessions[0],id:`codex:${parent}`,provider:'codex' as const},path:'/synthetic'};
  const said=(role:'user'|'assistant',timestamp:string,text:string)=>({type:'response_item',timestamp,payload:{type:'message',role,...(role==='assistant'?{channel:'final'}:{}),content:[{type:role==='user'?'input_text':'output_text',text}]}});
  const before=said('user','2026-10-28T20:50:00Z','Prepare the CI change.');
  const stop=said('assistant','2026-10-28T20:53:00Z','STOP-DECISION: May readiness take over the queued full run?');
  const [card]=projectNativeInputs(codex,[before,stop]);
  assert.equal(card.origin,'reported');assert.equal(card.closed,null,'A message written before the decision does not answer it');
  const injected=[said('user','2026-10-28T20:54:00Z','<environment_context>\n<cwd>/synthetic</cwd>\n</environment_context>'),said('user','2026-10-28T20:55:00Z','[MASTER_BOARD reader] synthetic envelope')];
  assert.equal(projectNativeInputs(codex,[stop,...injected],[card]).find(r=>r.id===card.id)?.closed,null);
  // The decision itself is out of the bounded tail now: the saved card still closes on the reply.
  const [closed]=projectNativeInputs(codex,[...injected,said('user','2026-10-28T20:57:00Z','Yes, readiness takes over.')],[structuredClone(card)]);
  assert.deepEqual(closed.closed,{at:'2026-10-28T20:57:00Z',by:'source-resolved',inferred:true});
  const claude={session:{...demoSnapshot().sessions[0],id:`claude:${parent}`,provider:'claude' as const},path:'/synthetic'};
  const claudeStop={type:'assistant',uuid:'stop1',timestamp:'2026-10-28T21:00:00Z',message:{content:[{type:'text',text:'STOP-DECISION: Keep the old route?'}]}};
  const toolResult={type:'user',timestamp:'2026-10-28T21:01:00Z',message:{content:[{type:'tool_result',tool_use_id:'t1',content:'ok'}]}};
  assert.equal(projectNativeInputs(claude,[claudeStop,toolResult])[0].closed,null,'A tool result is not your reply');
  const replied=projectNativeInputs(claude,[claudeStop,toolResult,{type:'user',timestamp:'2026-10-28T21:02:00Z',message:{content:'Keep it.'}}])[0];
  assert.equal(replied.closed?.by,'source-resolved');
});
test('nested Claude lineage uses the native launch call, while unproven launchers stay explicitly unknown',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'board-lineage-'));
  try{
    const project=join(dir,'.claude/projects/project'),children=join(project,parent,'subagents');
    await mkdir(children,{recursive:true});
    const cwd=join(dir,'work'),base={sessionId:parent,cwd,type:'assistant',timestamp:new Date().toISOString()};
    await writeFile(join(project,`${parent}.jsonl`),JSON.stringify({...base,message:{content:'Parent'}})+'\n');
    for(const [agentId,depth,toolUseId] of [['a111',1,'launch1'],['a222',2,'launch2'],['a333',3,'missing-launch']] as const){
      await writeFile(join(children,`agent-${agentId}.jsonl`),JSON.stringify({...base,agentId,isSidechain:true,message:{content:agentId==='a111'?[{type:'tool_use',id:'launch2',name:'Agent',input:{}}]:[{type:'text',text:'Child'}]}})+'\n');
      await writeFile(join(children,`agent-${agentId}.meta.json`),JSON.stringify({description:agentId,spawnDepth:depth,toolUseId}));
    }
    const presence={read:async()=>({records:[],sources:[]})} as unknown as LocalPresence;
    const native=new NativeSessions({home:dir,dataDir:dir,port:1,demo:false,config:{sessionRoots:[cwd]}},presence);
    const rows=await native.list();
    const nested=rows.find(s=>s.nativeId==='a222')!;
    assert.equal(nested.spawnedBy?.parentSessionId,`claude:${parent}:agent:a111`);
    assert.equal(nested.spawnedBy?.relation,'spawn');
    assert.equal(nested.spawnedBy?.parentNativeId,parent);
    assert.equal(rows.find(s=>s.nativeId==='a333')?.spawnedBy?.relation,'parent-conversation');
    assert.equal((await native.detail(nested.id))?.messages[0].text,'Child');
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('Codex worktree children remain discoverable through their visible parent without scanning that worktree',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'board-codex-child-'));
  try{
    const nativeRoot=join(dir,'.codex'),sessions=join(nativeRoot,'sessions/2026/10/20');
    await mkdir(sessions,{recursive:true});
    const childId='7a54de14-9a9e-4d7d-a5c2-bbf0f406c211';
    const parentPath=join(sessions,`rollout-${parent}.jsonl`),childPath=join(sessions,`rollout-${childId}.jsonl`);
    const rootCwd=join(dir,'project'),foreignCwd=join(dir,'isolated-worktree');
    await writeFile(parentPath,JSON.stringify({type:'session_meta',payload:{id:parent,cwd:rootCwd,source:'cli'}})+'\n');
    await writeFile(childPath,JSON.stringify({type:'session_meta',payload:{id:childId,cwd:foreignCwd,source:{subagent:{thread_spawn:{parent_thread_id:parent}}}}})+'\n');
    const db=new DatabaseSync(join(nativeRoot,'state_1.sqlite'));
    db.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT,title TEXT,source TEXT,updated_at INTEGER);CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT,status TEXT)');
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?)').run(parent,parentPath,'Parent','','cli',200);
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?)').run(childId,childPath,'Child in worktree','',JSON.stringify({subagent:{thread_spawn:{parent_thread_id:parent}}}),100);
    db.prepare('INSERT INTO thread_spawn_edges VALUES(?,?,?)').run(parent,childId,'closed');db.close();
    const presence={read:async()=>({records:[],sources:[]})} as unknown as LocalPresence;
    const native=new NativeSessions({home:dir,dataDir:dir,port:1,demo:false,config:{sessionRoots:[rootCwd]}},presence);
    const rows=await native.list(),child=rows.find(r=>r.nativeId===childId)!;
    assert.ok(child);assert.equal(child.directory,foreignCwd);assert.equal(child.spawnedBy?.relation,'spawn');
    assert.equal(child.state,'unknown');assert.equal(child.presence,undefined);
    assert.equal((await native.references()).some(r=>r.session.nativeId===childId),false);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('browser answer API enforces origin, bounded format, and first-answer semantics',async()=>{
  const db=new BoardStore(':memory:'),service=new BoardService({config:{sessionRoots:[]},dataDir:'/unused',home:'/unused',demo:true,port:47831},db);
  const api=createApi(service),headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
  try{
    const q=service.attention.ask(caller,{requestId:randomUUID(),document:doc}),body=JSON.stringify(answer(q)),path=`/api/requests/${q.id}/answer`;
    assert.equal((await api.request(path,{method:'POST',headers:{...headers,Origin:'https://foreign.example'},body})).status,403);
    assert.equal((await api.request(path,{method:'POST',headers,body})).status,200);
    assert.equal((await api.request(path,{method:'POST',headers,body:JSON.stringify(answer(q))})).status,409);
    const tool=await api.request('/input-api/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    assert.equal(tool.status,403);
  }finally{db.close();}
});
