import test from 'node:test';
import assert from 'node:assert/strict';
import { BoardStore } from '../server/store';
import { WorkBriefStore } from '../server/work-brief-store';
import type { WorkPacket, WorkSource } from '../server/work-brief-source';
import { prepareWorkBrief, qualifyWorkRead, qualifyWorkSynthesis, workLabels, labelWorkChunk, labelWorkNotes } from '../server/work-brief-pipeline';
import { pipelinePrompt } from '../server/routine-prompts';
import type { Runtime } from '../server/config';

// Synthetic IDs with the real shapes: time-ordered Codex UUIDs that share a prefix,
// Claude UUIDs, and a Claude child agent under its parent.
const text={en:'A source-based summary.',fr:'Un résumé fondé sur la source.'};
const runtime:Runtime={config:{sessionRoots:[]},dataDir:'/unused',home:'/unused',demo:true,port:47831};
const uuid=(n:number,prefix='0a0b0c0d')=>`${prefix}-${String(n).padStart(4,'0')}-4615-aa14-55d1f89439${String(n).padStart(2,'0')}`;
function source(id:string,nativeId:string,provider:'claude'|'codex',parentId:string|null,n:number):WorkSource{
  return {session:{id,nativeId,provider,title:`Task ${n}`,cwd:null,parentId,lastInteractionAt:`2026-11-06T${String(10+n).padStart(2,'0')}:00:00Z`,messages:1,readState:'read',summary:null},
    messages:[{id:`m${n}`,at:`2026-11-06T${String(10+n).padStart(2,'0')}:00:00Z`,role:parentId?'agent-input':'user',text:`Work item ${n}. `+'x'.repeat(300)}],githubIds:n===1?['owner/app#12']:[]};
}
function packet():WorkPacket{
  const sources:WorkSource[]=[];
  for(let n=1;n<=8;n++)sources.push(source(`codex:${uuid(n,'01a1b2ce')}`,uuid(n,'01a1b2ce'),'codex',null,n));
  const parent=`claude:${uuid(9)}`;sources.push(source(parent,uuid(9),'claude',null,9));
  sources.push(source(`${parent}:agent:aefc1b758ca19f589`,'aefc1b758ca19f589','claude',parent,10));
  return {sources,github:[{id:'owner/app#12',url:'https://github.com/owner/app/issues/12',repository:'owner/app',number:12,kind:'issue',title:null,state:null,draft:null,checkedAt:'2026-11-07T07:00:00Z',verification:'unavailable',sessionIds:[sources[0].session.id]}],
    coverage:{filesScanned:10,messages:10,skippedRecords:0,excludedInternal:0,warnings:[]}};
}
/** The observed failure: a long ID is copied with one wrong character near its end (7 Nov: …55d1f89… became …55d1d89…). A short label is copied exactly. */
const copy=(id:string)=>id.length<=12?id:id.slice(0,-12)+(id.at(-12)==='d'?'e':'d')+id.slice(-11);
const data=(prompt:string)=>JSON.parse(prompt.slice(prompt.lastIndexOf('DATA:\n')+6));
function copyingModel(calls:string[],extraTopicLink:string|null=null){
  return async(_directory:string,prompt:string,_schema:unknown,_onSession:unknown,validate?:(value:any)=>void)=>{
    calls.push(prompt);const input=data(prompt);let value:any;
    if(Array.isArray(input))value={sessions:input.map((s:any)=>({sessionId:copy(s.session.id),summary:text,outcomes:[],decisions:[],nextStep:text,recall:[],githubIds:s.githubIds}))};
    else{
      const ids=input.notes.map((n:any)=>copy(n.sessionId));
      value={summary:text,topics:[{id:'work',title:text,summary:text,outcomes:[],decisions:[],nextStep:text,sessionIds:extraTopicLink?[...ids,extraTopicLink]:ids,githubIds:[],resumeSessionId:ids[0]}],recall:[],priorityTopicIds:['work']};
    }
    validate?.(value);return value;
  };
}

test('7 Nov WORK_READER_COVERAGE: a reader never has to copy a session UUID, so one wrong character cannot fail the recall',async()=>{
  const input=packet(),chunk=input.sources,labels=workLabels(chunk.map(s=>s.session.id));
  // The coverage rule stays strict: a wrongly copied real ID is still refused.
  const note={sessionId:copy(chunk[9].session.id),summary:text,outcomes:[],decisions:[],nextStep:text,recall:[],githubIds:[]};
  const others=chunk.slice(0,9).map(s=>({...note,sessionId:labels.label.get(s.session.id)!}));
  assert.throws(()=>qualifyWorkRead({sessions:[...others,note]},chunk,labels),/WORK_READER_COVERAGE/);
  // The labelled copy of the same answer covers every session, and maps back to the real IDs.
  const read=qualifyWorkRead({sessions:[...others,{...note,sessionId:'s10'}]},chunk,labels);
  assert.deepEqual(read.value.sessions.map(s=>s.sessionId),chunk.map(s=>s.session.id));
  // What the reader sees: labels, the child's parent as a label, and no UUID at all.
  const shown=labelWorkChunk(chunk,labels);
  assert.deepEqual(shown.map(s=>s.session.id),chunk.map((_s,i)=>`S${i+1}`));
  assert.equal(shown[9].session.parentId,'S9');assert.equal(shown[0].session.parentId,null);
  assert.equal(labelWorkChunk(chunk.slice(9),workLabels([chunk[9].session.id]))[0].session.parentId,null);
  assert.deepEqual(shown[0].messages,chunk[0].messages);assert.deepEqual(shown[0].githubIds,['owner/app#12']);
  // The whole job, with a model that copies long IDs wrongly, as on 7 Nov.
  const board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db),calls:string[]=[];
  try{
    const edition=await prepareWorkBrief(runtime,store,'2026-11-07',{collect:async()=>packet(),github:async ref=>ref,model:copyingModel(calls) as any});
    assert.equal(edition.error,null);assert.equal(edition.status,'partial');
    assert.ok(edition.sessions.every(s=>s.readState==='read'&&s.summary));
    assert.deepEqual(edition.topics[0].sessionIds,input.sources.map(s=>s.session.id));assert.equal(edition.topics[0].resumeSessionId,input.sources[0].session.id);
    // "partial" comes only from the unchecked GitHub state, not from a reference problem.
    assert.deepEqual(edition.coverage.warnings,[]);assert.equal(edition.github[0].verification,'unavailable');
    for(const prompt of calls)for(const s of input.sources){assert.ok(!prompt.includes(s.session.nativeId),'no native ID in a model prompt');assert.ok(!prompt.includes(s.session.id),'no session ID in a model prompt');}
    assert.equal((board.db.prepare('SELECT count(*) n FROM work_brief_processed').get() as any).n,10);
  }finally{board.close();}
});

test('6 Nov WORK_INVALID_REFERENCES: the synthesis links by label, and one wrong link no longer discards the read',async()=>{
  const input=packet(),labels=workLabels(input.sources.map(s=>s.session.id)),ids=input.sources.map(s=>s.session.id);
  // The synthesis input carries labels, never IDs, also in the GitHub states.
  const notes=ids.map(sessionId=>({sessionId,summary:text,outcomes:[],decisions:[],nextStep:text,recall:[],githubIds:[]}));
  const shown=labelWorkNotes(notes,input.github,labels);
  assert.deepEqual(shown.notes.map(n=>n.sessionId),ids.map((_id,i)=>`S${i+1}`));assert.deepEqual(shown.github[0].sessionIds,['S1']);
  assert.ok(!JSON.stringify(shown).includes(input.sources[0].session.nativeId));
  // A topic that cites one near-miss UUID (as on 6 Nov) keeps its real links; the wrong one is dropped and counted.
  const topic={id:'work',title:text,summary:text,outcomes:[],decisions:[],nextStep:text,sessionIds:['S1','S2',copy(ids[2])],githubIds:[],resumeSessionId:copy(ids[3])};
  const qualified=qualifyWorkSynthesis({summary:text,topics:[topic],recall:[],priorityTopicIds:['work']},input,input.github,labels);
  assert.deepEqual(qualified.value.topics[0].sessionIds,[ids[0],ids[1]]);assert.equal(qualified.value.topics[0].resumeSessionId,null);assert.equal(qualified.unknownSessions,2);
  // A topic with no real conversation at all is still an invented topic.
  assert.throws(()=>qualifyWorkSynthesis({summary:text,topics:[{...topic,sessionIds:[copy(ids[0])],resumeSessionId:null}],recall:[],priorityTopicIds:[]},input,input.github,labels),/WORK_INVALID_REFERENCES/);
  // The whole job: the read of every conversation is published, marked partial with the warning.
  const board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db),calls:string[]=[];
  try{
    const edition=await prepareWorkBrief(runtime,store,'2026-11-06',{collect:async()=>packet(),github:async ref=>({...ref,verification:'verified'}),model:copyingModel(calls,copy(ids[4])) as any});
    assert.equal(edition.error,null);assert.equal(edition.status,'partial');assert.deepEqual(edition.coverage.warnings,['WORK_UNQUALIFIED_SESSION_REFERENCES']);
    assert.deepEqual(edition.topics[0].sessionIds,ids);assert.ok(edition.sessions.every(s=>s.readState==='read'));
    assert.ok(calls.at(-1)!.includes('"sessionId":"S10"'));
    assert.equal((board.db.prepare('SELECT count(*) n FROM work_brief_processed').get() as any).n,10);
  }finally{board.close();}
});

test('the reader and synthesis instructions ask for the short labels',()=>{
  assert.match(pipelinePrompt('work-readers'),/short ID such as S3/);
  assert.match(pipelinePrompt('work-synthesis'),/short IDs in sessionIds and resumeSessionId/);
});
