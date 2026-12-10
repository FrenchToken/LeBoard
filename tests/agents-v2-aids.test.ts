import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { CompanionContexts } from '../server/companion-context';
import type { ArtifactManifest, ArtifactReview, CourseDocument } from '../shared/artifacts';

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'agents-v2-aids-')),bundle=join(root,'bundle');mkdirSync(bundle);
  const db=new BoardStore(join(root,'board.sqlite'));
  const runtime={home:root,dataDir:join(root,'data'),demo:true,port:47831,config:{sessionRoots:[],personal:{learningRoot:join(root,'learning')}}};
  let store=new ArtifactStore(db.db,runtime);
  const manifest:ArtifactManifest={schema:'master-board.artifact/1',id:'lesson',title:'Synthetic lesson',kind:'course',summary:'Fixture',document:'document.json',creator:null,links:[],courseId:'course',conceptIds:[],questions:[{
    id:'q',title:'Predict',prompt:'What remains?',purpose:'practice',intent:'understanding',taskId:'case-a',revealPolicy:'review-only',reference:'PRIVATE_REFERENCE',
    guidance:{hint1:'FIRST_HINT',hint2:'SECOND_HINT',solution:'WORKED_SOLUTION'},
  }]};
  const doc={schema:'master-board.document/1',lang:'en',blocks:[{type:'question',id:'ask',questionId:'q'},
    ...(['hint1','hint2','solution'] as const).map(stage=>({type:'aid',id:stage,questionId:'q',stage})),
    {type:'text',id:'legacy',markdown:'LEGACY_SOLUTION',requiresFeedbackFor:'q'}]};
  writeFileSync(join(bundle,'document.json'),JSON.stringify(doc));writeFileSync(join(bundle,'artifact.json'),JSON.stringify(manifest));
  const artifact=store.register(manifest,bundle).artifact;let version=0;
  return {root,bundle,db,runtime,manifest,artifact,get store(){return store;},
    reload(){store=new ArtifactStore(db.db,runtime);return store.detail(artifact.id);},
    attempt(){const draft=store.saveDraft(artifact.id,{questionId:'q',revision:artifact.revision,expectedVersion:version,text:'Synthetic partial answer '+version,requestId:randomUUID()});version=draft.version;
      return store.submit(artifact.id,{questionId:'q',revision:artifact.revision,draftVersion:version,text:draft.text,assistance:'none',requestId:randomUUID()});},
    review(attemptId:string){const review:ArtifactReview={id:randomUUID(),attemptId,provider:'claude',nativeId:null,conversationId:randomUUID(),turnId:randomUUID(),status:'completed',feedback:'Try the next hint.',result:'partial',basis:'Synthetic reference',createdAt:new Date().toISOString(),finishedAt:new Date().toISOString(),error:null};store.saveReview(artifact.id,review);return review;},
    context(){return new CompanionContexts({artifact:()=>store.detail(artifact.id)} as any).capture({kind:'artifact',id:artifact.id,questionId:'q'});},
    close(){db.close();rmSync(root,{recursive:true,force:true});}};
}

test('LOT 3: partial attempts unlock one aid each; reload and another assistant cannot read the solution',async()=>{
  const f=fixture();try{
    assert.doesNotMatch(JSON.stringify(f.store.detail(f.artifact.id)),/PRIVATE_REFERENCE|FIRST_HINT|SECOND_HINT|WORKED_SOLUTION|LEGACY_SOLUTION/);
    const a=f.attempt(),review=f.review(a.id);
    f.store.saveReview(f.artifact.id,{...review,feedback:'A model reply that accidentally contains WORKED_SOLUTION'});
    let d=f.reload();assert.equal(d.aids?.[0].stage,'hint1');assert.match(JSON.stringify(d),/FIRST_HINT/);assert.doesNotMatch(JSON.stringify(d),/SECOND_HINT|WORKED_SOLUTION|LEGACY_SOLUTION|PRIVATE_REFERENCE/);
    assert.doesNotMatch((await f.context()).text,/SECOND_HINT|WORKED_SOLUTION|LEGACY_SOLUTION|PRIVATE_REFERENCE/);
    f.store.saveReview(f.artifact.id,review);f.review(a.id);assert.equal(f.reload().aids?.[0].stage,'hint1');
    const b=f.attempt();assert.equal(b.assistance,'hint');f.review(b.id);
    d=f.reload();assert.equal(d.aids?.[0].stage,'hint2');assert.doesNotMatch(JSON.stringify(d),/WORKED_SOLUTION|LEGACY_SOLUTION/);
    f.review(f.attempt().id);d=f.reload();assert.equal(d.aids?.[0].stage,'solution');
    assert.match(JSON.stringify(d),/WORKED_SOLUTION/);assert.match((await f.context()).text,/WORKED_SOLUTION/);
    assert.equal(f.attempt().assistance,'solution');
    assert.throws(()=>f.store.content(f.artifact.id,f.artifact.revision,'artifact.json'),/PRIVATE_MANIFEST/);
  }finally{f.close();}
});

test('LOT 3: explicit explanation is idempotent; a new task revision starts locked',async()=>{
  const f=fixture();try{
    const request={questionId:'q',revision:f.artifact.revision,expectedVersion:0,requestId:randomUUID()};
    // Try first: the solution cannot open before an attempt on this question.
    assert.throws(()=>f.store.explainAid(f.artifact.id,request),/AID_ATTEMPT_REQUIRED/);
    assert.equal(f.reload().aids?.[0].stage,'locked');
    f.attempt();
    assert.equal(f.store.explainAid(f.artifact.id,request).aids?.[0].stage,'solution');
    assert.equal(f.store.explainAid(f.artifact.id,request).aids?.[0].version,1);
    assert.equal(f.attempt().assistance,'solution');
    const variant={...f.manifest,questions:f.manifest.questions.map(q=>({...q,taskId:'case-b',prompt:'A different scenario'}))};
    const revised=f.store.register(variant,f.bundle).artifact;
    const current=f.store.detail(revised.id);assert.equal(current.aids?.[0].stage,'locked');
    assert.doesNotMatch(JSON.stringify(current.document),/WORKED_SOLUTION|LEGACY_SOLUTION/);
    assert.throws(()=>f.store.explainAid(revised.id,{...request,requestId:randomUUID(),expectedVersion:1}),/AID_CONFLICT/);
    // An attempt on the earlier scenario does not count for the changed one.
    assert.throws(()=>f.store.explainAid(revised.id,{...request,revision:revised.revision,requestId:randomUUID(),expectedVersion:0}),/AID_ATTEMPT_REQUIRED/);
  }finally{f.close();}
});

test('Tutor questionOrder controls next independently of registration time',()=>{
  const f=fixture();try{
    f.store.register({...f.manifest,id:'newer'},f.bundle);
    const doc:CourseDocument={schema:'master-board.course/1',id:'course',title:'Course',goal:'Understand',summary:'Fixture',concepts:[],sections:[],artifactIds:['newer','lesson'],consolidation:null,
      questionOrder:[{artifactId:'lesson',questionId:'q'},{artifactId:'newer',questionId:'q'}]};
    assert.deepEqual(f.store.putCourse(doc,null).next.map(q=>q.artifactId),['lesson','newer']);
    assert.throws(()=>f.store.putCourse({...doc,questionOrder:[{artifactId:'lesson',questionId:'missing'}]},f.store.course('course').revision),/ORDER_UNKNOWN_QUESTION/);
  }finally{f.close();}
});

test('a course write keeps an order entry that went stale when its page was republished (evening course, 8 Nov)',()=>{
  const f=fixture();try{
    f.store.register({...f.manifest,id:'newer'},f.bundle);
    const doc:CourseDocument={schema:'master-board.course/1',id:'course',title:'Course',goal:'Understand',summary:'Fixture',concepts:[],sections:[],artifactIds:['newer','lesson'],consolidation:null,
      questionOrder:[{artifactId:'lesson',questionId:'q'},{artifactId:'newer',questionId:'q'}]};
    const source=f.store.putCourse(doc,null).source;
    // The page was republished with new question ids; the stored order still names the old one.
    const stale={...doc,questionOrder:[...doc.questionOrder!,{artifactId:'newer',questionId:'renamed-since'}]};
    writeFileSync(source,JSON.stringify(stale,null,2)+'\n');
    const saved=f.store.putCourse({...stale,summary:'Consolidated tonight'},f.store.course('course').revision);
    assert.equal(saved.summary,'Consolidated tonight');
    // A new entry is still checked: the writer cannot add a question that does not exist.
    assert.throws(()=>f.store.putCourse({...stale,questionOrder:[...stale.questionOrder,{artifactId:'newer',questionId:'missing'}]},saved.revision),/ORDER_UNKNOWN_QUESTION/);
  }finally{f.close();}
});
