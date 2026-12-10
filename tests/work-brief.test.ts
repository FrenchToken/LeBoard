import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { WorkBriefStore } from '../server/work-brief-store';
import { cleanWorkText, collectWork, githubMentions, workChunks, workDate, workWindow, type WorkPacket } from '../server/work-brief-source';
import { prepareWorkBrief, validateWorkSynthesis, qualifyWorkRead, qualifyWorkSynthesis } from '../server/work-brief-pipeline';
import { recoverWorkBrief } from '../server/work-brief-jobs';
import type { Runtime } from '../server/config';

const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const text={en:'A source-based summary.',fr:'Un résumé fondé sur la source.'};
const session={id:`codex:${id}`,nativeId:id,provider:'codex' as const,title:'Task',cwd:null,parentId:null,lastInteractionAt:'2026-10-20T15:00:00Z',messages:1,readState:'read' as const,summary:null};
const packet:WorkPacket={sources:[{session,messages:[{id:'m1',at:'2026-10-20T15:00:00Z',role:'user',text:'Review the code.'}],githubIds:[]}],github:[],coverage:{filesScanned:1,messages:1,skippedRecords:0,excludedInternal:0,warnings:[]}};
const runtime:Runtime={config:{sessionRoots:[]},dataDir:'/unused',home:'/unused',demo:true,port:47831};
const synthesis={summary:text,topics:[{id:'topic',title:text,summary:text,outcomes:[text],decisions:[],nextStep:text,sessionIds:[session.id],githubIds:[],resumeSessionId:session.id}],recall:[text],priorityTopicIds:['topic']};

test('work-day bounds use Paris calendar days across both DST changes',()=>{
  assert.equal(workDate(new Date('2026-10-20T22:30:00Z')),'2026-10-21');
  const spring=workWindow('2026-03-30'),autumn=workWindow('2026-10-26');
  assert.equal(Date.parse(spring.to)-Date.parse(spring.from),23*3600000);
  assert.equal(Date.parse(autumn.to)-Date.parse(autumn.from),25*3600000);
  assert.equal(workWindow('2026-10-21').from,'2026-10-19T22:00:00.000Z');
  assert.throws(()=>workWindow('2026-02-30'));
});

test('source extraction includes resumed old files and child work but excludes reasoning, tool payloads and generated summaries',async()=>{
  const home=await mkdtemp(join(tmpdir(),'work-source-'));
  async function fixture(path:string,rows:any[]){const target=join(home,path);await mkdir(join(target,'..'),{recursive:true});await writeFile(target,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');await utimes(target,new Date('2026-10-21'),new Date('2026-10-21'));}
  const message=(role:string,content:string,at='2026-10-20T09:00:00Z',channel='final')=>({timestamp:at,type:'response_item',payload:{type:'message',role,channel,content:[{type:'text',text:content}]}});
  try{
    await fixture('.codex/sessions/2026/01/01/resumed-old.jsonl',[
      {type:'session_meta',payload:{id,cwd:'/not-a-git-project'}},
      message('user','Yesterday at https://github.com/example/app/issues/12'),
      message('assistant','private internal thought',undefined,'analysis'),
      {timestamp:'2026-10-20T09:00:00Z',type:'response_item',payload:{type:'function_call_output',output:'SECRET_TOOL_RESULT'}},
      message('assistant','Implemented the change. API_KEY=secret-value ```py\nprivate_code()\n```'),
      message('user','Today is outside the interval.','2026-10-20T22:00:00Z'),
    ]);
    await fixture('.codex/sessions/generated.jsonl',[{type:'session_meta',payload:{id:other,cwd:'/tmp/work-brief/runs/test'}},message('user','[MASTER_BOARD_WORK_BRIEF] prior digest')]);
    await fixture('.claude/projects/project/'+other+'/subagents/agent-child.jsonl',[
      {type:'user',sessionId:other,agentId:'child',isSidechain:true,timestamp:'2026-10-20T10:00:00Z',message:{content:'Parent assignment is not Owner.'}},
      {type:'assistant',sessionId:other,agentId:'child',isSidechain:true,timestamp:'2026-10-20T10:00:01Z',message:{content:[{type:'thinking',thinking:'PRIVATE'},{type:'text',text:'Child investigated the defect.'}]}},
    ]);
    await fixture('.claude/projects/project/compaction.jsonl',[
      {type:'user',sessionId:other,isCompactSummary:true,timestamp:'2026-10-20T10:00:00Z',message:{content:'OLD_CONTEXT_NOT_NEW_WORK'}},
    ]);
    const result=await collectWork(home,'2026-10-21');
    assert.equal(result.sources.length,2);assert.equal(result.coverage.excludedInternal,1);
    const raw=JSON.stringify(result);for(const absent of ['private internal thought','SECRET_TOOL_RESULT','private_code','secret-value','outside the interval','Parent assignment','OLD_CONTEXT_NOT_NEW_WORK'])assert.ok(!raw.includes(absent),absent);
    assert.ok(raw.includes('Child investigated'));assert.ok(raw.includes('[redacted]'));
    const child=result.sources.find(s=>s.session.provider==='claude')!;assert.equal(child.session.parentId,`claude:${other}`);assert.equal(child.session.id,`claude:${other}:agent:child`);
    assert.equal(result.github[0].id,'example/app#12');
  }finally{await rm(home,{recursive:true,force:true});}
});

test('bare issue numbers stay unqualified even inside another repository',()=>{
  assert.deepEqual(githubMentions('Discuss #42 and https://evil.test/x'),[]);
  assert.deepEqual(githubMentions('Discuss #654','sample-owner/memory'),[]);
  assert.equal(githubMentions('Discuss repo#42','owner/repo')[0].repository,'owner/repo');
  assert.equal(githubMentions('https://github.com/owner/repo/pull/42 owner/repo#42').length,1);
  assert.ok(!cleanWorkText(("Bearer abcdef sk-" + "test1234567890")).includes('abcdef'));
});

test('long session batching preserves every character rather than taking a tail snapshot',()=>{
  const input=structuredClone(packet);input.sources[0].messages[0].text='0123456789'.repeat(2000);
  const chunks=workChunks(input,4000);assert.ok(chunks.length>1);
  assert.equal(chunks.flat().flatMap(s=>s.messages).map(m=>m.text).join(''),input.sources[0].messages[0].text);
});

test('synthesis rejects invented sessions, issues and priorities',()=>{
  assert.deepEqual(validateWorkSynthesis(synthesis,packet,[]),synthesis);
  for(const value of [
    {...synthesis,topics:[{...synthesis.topics[0],sessionIds:['foreign']}]},
    {...synthesis,topics:[{...synthesis.topics[0],githubIds:['invented#1']}]},
    {...synthesis,priorityTopicIds:['missing']},
  ])assert.throws(()=>validateWorkSynthesis(value,packet,[]));
});

test('unqualified optional ticket links do not discard valid work or invent a repository',async()=>{
  const note={sessionId:session.id,summary:text,outcomes:[],decisions:[],nextStep:text,recall:[],githubIds:['short-repo#42','memory#8']};
  const read=qualifyWorkRead({sessions:[note]},packet.sources);
  assert.equal(read.omitted,2);assert.deepEqual(read.value.sessions[0].githubIds,[]);assert.deepEqual(read.value.sessions[0].summary,text);
  assert.throws(()=>qualifyWorkRead({sessions:[{...note,sessionId:'foreign'}]},packet.sources),/WORK_READER_COVERAGE/);
  const qualified=qualifyWorkSynthesis({...synthesis,topics:[{...synthesis.topics[0],githubIds:['short-repo#42']}]},packet,[]);
  assert.equal(qualified.omitted,1);assert.deepEqual(qualified.value.topics[0].githubIds,[]);
  assert.throws(()=>qualifyWorkSynthesis({...synthesis,topics:[{...synthesis.topics[0],sessionIds:['foreign']}]},packet,[]),/WORK_INVALID_REFERENCES/);
  const board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db);let calls=0,githubCalls=0;
  try{
    const edition=await prepareWorkBrief(runtime,store,'2026-10-22',{collect:async()=>structuredClone(packet),github:async (ref:WorkPacket['github'][number])=>{githubCalls++;return ref;},model:async()=>++calls===1?{sessions:[note]}:qualified.value} as any);
    assert.equal(edition.status,'partial');assert.equal(edition.sessions[0].readState,'read');assert.equal(edition.topics.length,1);
    assert.deepEqual(edition.coverage.warnings,['WORK_UNQUALIFIED_GITHUB_REFERENCES']);assert.equal(edition.github.length,0);assert.equal(githubCalls,0);
    assert.equal((board.db.prepare('SELECT count(*) n FROM work_brief_processed').get() as any).n,1);
  }finally{board.close();}
});

test('resuming a linked child through its proven parent includes that parent, unlinks other known conversations and drops unknown ones',()=>{
  const parent={...session,id:`claude:${other}`,nativeId:other,provider:'claude' as const};
  const input=structuredClone(packet);input.sources[0].session.parentId=parent.id;input.sources.push({session:parent,messages:[],githubIds:[]});
  const candidate={...synthesis,topics:[{...synthesis.topics[0],resumeSessionId:parent.id}]};
  const valid=qualifyWorkSynthesis(candidate,input,[]).value;
  assert.deepEqual(valid.topics[0].sessionIds,[session.id,parent.id]);assert.equal(valid.topics[0].resumeSessionId,parent.id);
  // 3 Nov: the model pointed a topic's resume link at a known conversation of
  // another topic. That link is dropped; the topic and its coverage stay.
  input.sources[0].session.parentId=null;
  const unlinked=qualifyWorkSynthesis(candidate,input,[]);
  assert.deepEqual(unlinked.value.topics[0].sessionIds,[session.id]);assert.equal(unlinked.value.topics[0].resumeSessionId,null);assert.equal(unlinked.unlinkedResumes,1);
  assert.throws(()=>validateWorkSynthesis(candidate,input,[]),/WORK_INVALID_REFERENCES/);
  // 6 Nov: a resume link to a conversation outside the recall is a wrong link. It is
  // dropped and counted; the strict validator alone still refuses it.
  input.sources[0].session.parentId=parent.id;input.sources.pop();
  const unknown=qualifyWorkSynthesis(candidate,input,[]);
  assert.equal(unknown.value.topics[0].resumeSessionId,null);assert.deepEqual(unknown.value.topics[0].sessionIds,[session.id]);assert.equal(unknown.unknownSessions,1);
  assert.throws(()=>validateWorkSynthesis(candidate,input,[]),/WORK_INVALID_REFERENCES/);
});

test('a resume link to another topic\'s conversation no longer fails the whole brief (3 Nov WORK_INVALID_REFERENCES)',async()=>{
  const second={...session,id:`claude:${other}`,nativeId:other,provider:'claude' as const};
  const input=structuredClone(packet);input.sources.push({session:second,messages:[{id:'m2',at:'2026-10-20T16:00:00Z',role:'user',text:'Fix the board.'}],githubIds:[]});
  const note=(sessionId:string)=>({sessionId,summary:text,outcomes:[],decisions:[],nextStep:text,recall:[],githubIds:[]});
  const answer={...synthesis,topics:[
    {...synthesis.topics[0],id:'board',sessionIds:[second.id],resumeSessionId:second.id},
    {...synthesis.topics[0],id:'memory',sessionIds:[session.id],resumeSessionId:second.id},
  ],priorityTopicIds:['board']};
  const board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db);let calls=0;
  try{
    const edition=await prepareWorkBrief(runtime,store,'2026-10-22',{collect:async()=>structuredClone(input),github:async()=>{throw Error('unexpected');},model:async(_d:string,_p:string,_s:any,_o:any,validate?:(v:any)=>void)=>{const value=++calls===1?{sessions:[note(session.id),note(second.id)]}:structuredClone(answer);validate?.(value);return value;}} as any);
    assert.equal(edition.error,null);assert.equal(edition.status,'complete');assert.deepEqual(edition.coverage.warnings,[]);
    assert.deepEqual(edition.topics.map(t=>[t.id,t.resumeSessionId]),[['board',second.id],['memory',null]]);
  }finally{board.close();}
});

test('a completed daily brief is idempotent, linked to source sessions and recoverable from storage',async()=>{
  const board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db);let calls=0;
  const dependencies:any={collect:async()=>structuredClone(packet),github:async()=>{throw Error('unexpected')},model:async(_dir:string,_prompt:string,_schema:any,onSession:(id:string)=>void)=>{onSession(other);return ++calls===1?{sessions:[{sessionId:session.id,summary:text,outcomes:[],decisions:[],nextStep:text,recall:[],githubIds:[]}]}:synthesis;}};
  try{
    const first=await prepareWorkBrief(runtime,store,'2026-10-21',dependencies);assert.equal(first.status,'complete');assert.equal(first.sessions[0].readState,'read');assert.equal(first.nativeSessionIds[0],other);
    await prepareWorkBrief(runtime,store,'2026-10-21',dependencies);assert.equal(calls,2);
    assert.equal((board.db.prepare('SELECT count(*) n FROM work_brief_processed').get() as any).n,1);
    store.mark('2026-10-21','topic',{viewed:true},'2026-10-21T08:30:00Z');
    assert.equal(store.snapshot(new Date('2026-10-21T09:00:00Z')).reading[0].readAt,null);
    store.mark('2026-10-21','topic',{read:true},'2026-10-21T08:31:00Z');
    const resumed=new WorkBriefStore(board.db).snapshot(new Date('2026-10-21T09:00:00Z'));
    assert.equal(resumed.reading[0].readAt,'2026-10-21T08:31:00Z');assert.equal(resumed.bookmark?.topicId,'topic');
    assert.equal(store.mark('2026-10-21','foreign',{read:true}),null);
    store.mark('2026-10-21','topic',{read:false});assert.equal(store.snapshot(new Date('2026-10-21T09:00:00Z')).reading[0].readAt,null);
    store.mark('2026-10-21','topic',{viewed:true,viewedAt:'2026-10-21T08:40:00Z'},'2026-10-21T08:40:01Z');
    store.mark('2026-10-21','topic',{viewed:true,viewedAt:'2026-10-21T08:32:00Z'},'2026-10-21T08:40:02Z');
    assert.equal(store.snapshot(new Date('2026-10-21T09:00:00Z')).bookmark?.at,'2026-10-21T08:40:00Z');
    const next=store.snapshot(new Date('2026-10-22T07:00:00Z'));assert.equal(next.edition,null);assert.equal(next.lastGood?.date,'2026-10-21');assert.equal(next.catchUpDue,true);
    assert.deepEqual(store.pendingDates('2026-10-24'),['2026-10-22','2026-10-23','2026-10-24']);
    store.settingsUpdate({enabled:false});assert.equal(store.snapshot(new Date('2026-10-22T07:00:00Z')).catchUpDue,false);
  }finally{board.close();}
});

test('a complete JSON record without its terminating newline waits for the next pass',async()=>{
  const home=await mkdtemp(join(tmpdir(),'work-incomplete-'));
  try{
    await mkdir(join(home,'.codex/sessions'),{recursive:true});await mkdir(join(home,'.claude/projects'),{recursive:true});
    const file=join(home,'.codex/sessions/live.jsonl');
    const header=JSON.stringify({type:'session_meta',payload:{id}})+'\n';
    const row=JSON.stringify({timestamp:'2026-10-20T09:00:00Z',type:'response_item',payload:{type:'message',role:'user',content:[{type:'text',text:'A complete visible request.'}]}});
    await writeFile(file,header+row);await utimes(file,new Date('2026-10-21'),new Date('2026-10-21'));
    assert.equal((await collectWork(home,'2026-10-21')).sources.length,0);
    await writeFile(file,header+row+'\n');await utimes(file,new Date('2026-10-21'),new Date('2026-10-21'));
    assert.equal((await collectWork(home,'2026-10-21')).sources.length,1);
  }finally{await rm(home,{recursive:true,force:true});}
});

test('failed atomic publication cannot advance processed markers',async()=>{
  const board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db);
  try{
    const e=await prepareWorkBrief(runtime,store,'2026-10-21',{collect:async()=>({...packet,sources:[]}),github:async v=>v,model:async()=>{throw Error('unused');}});
    const later={...e,date:'2026-10-22',id:'work:2026-10-22'};
    board.db.exec("CREATE TRIGGER refuse_marker BEFORE INSERT ON work_brief_processed BEGIN SELECT RAISE(ABORT, 'test'); END");
    assert.throws(()=>store.publish(later,[{sessionId:session.id,lastMessageId:'m',lastMessageAt:'2026-10-21T12:00:00Z',messageHash:'h'}]));
    assert.equal(store.get('2026-10-22'),null);assert.equal((board.db.prepare('SELECT count(*) n FROM work_brief_processed').get() as any).n,0);
  }finally{board.close();}
});

test('missing reader coverage fails visibly without claiming completion',async()=>{
  const board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db);
  try{
    const e=await prepareWorkBrief(runtime,store,'2026-10-21',{collect:async()=>packet,github:async v=>v,model:async()=>({sessions:[]}) as any});
    assert.equal(e.status,'failed');assert.equal(e.error,'WORK_READER_COVERAGE');assert.equal(e.sessions[0].readState,'failed');assert.equal(e.summary,null);
    assert.equal((board.db.prepare('SELECT count(*) n FROM work_brief_processed').get() as any).n,0);
  }finally{board.close();}
});

test('the API protects actions and treats selected historical dates independently',async()=>{
  const board=new BoardStore(':memory:'),service=new BoardService(runtime,board),app=createApi(service);
  const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
  try{
    assert.equal((await app.request('/api/work-brief?date=2026-02-30')).status,400);
    assert.equal((await app.request('/api/work-brief/preferences',{method:'PATCH',headers:{...headers,Origin:'https://evil.test'},body:'{"enabled":false}'})).status,403);
    assert.equal((await app.request('/api/work-brief/preferences',{method:'PATCH',headers,body:'{"enabled":false}'})).status,200);
    const s=await(await app.request('/api/work-brief')).json();assert.equal(s.enabled,false);assert.equal(s.catchUpDue,false);
    const r=await(await app.request('/api/work-brief/run',{method:'POST',headers,body:JSON.stringify({requestId:id,trigger:'manual'})})).json();assert.equal(r.accepted,false);
  }finally{board.close();}
});
