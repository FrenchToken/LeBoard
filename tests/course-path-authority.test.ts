import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {libraryFixture,libraryActor} from './library-fixture';
import {ArtifactStore,CourseSchema} from '../server/artifacts';
import {lessonOrder} from '../src/lib/nativeDocument';
import type {CourseDocument} from '../shared/artifacts';
import type {LibraryPath} from '../shared/library';

function fixture(){
 const f=libraryFixture(),manifest=f.manifests.get('lesson')!,bundle=f.bundles.get('lesson')!;
 const document=JSON.parse(readFileSync(join(bundle,'document.json'),'utf8'));document.blocks.push({type:'question',id:'second-question',questionId:'q2'});
 writeFileSync(join(bundle,'document.json'),JSON.stringify(document));
 f.artifacts.register({...manifest,questions:[...manifest.questions,{...manifest.questions[0],id:'q2',taskId:'case-b',guidance:undefined}]},bundle);
 const course:CourseDocument={schema:'master-board.course/1',id:'course-old',title:'Legacy course',goal:'Understand retained state',summary:'Metadata stays in the course file.',
  concepts:[],sections:[{id:'legacy-first',title:'Legacy order',summary:'Read the old sequence.',conceptIds:[],artifactIds:['lesson','savoir-state']}],artifactIds:['lesson','savoir-state'],
  questionOrder:[{artifactId:'lesson',questionId:'q'},{artifactId:'lesson',questionId:'q2'}],consolidation:null};
 f.file('courses/course-old.json',course);
 const path:LibraryPath={schema:'board.path/1',id:course.id,title:'Accepted path',steps:[
  {id:'read-state',title:'Read state',kind:'read',estMinutes:5,refs:[{artifactId:'savoir-state'}]},
  {id:'verify-second',title:'Second question first',kind:'verify',estMinutes:5,refs:[{artifactId:'lesson',questionId:'q2'}]},
  {id:'verify-first',title:'First question later',kind:'verify',estMinutes:5,refs:[{artifactId:'lesson',questionId:'q'}]},
 ],next:'verify-second'};
 return {...f,course,pathInput:path};
}

test('course navigation follows the accepted path, despite divergent course and path files',()=>{
 const f=fixture();try{
  const original=f.artifacts.course(f.course.id);assert.equal(original.next[0].questionId,'q');assert.deepEqual(lessonOrder(original),['lesson','savoir-state']);
  f.path(f.pathInput);const view=f.artifacts.course(f.course.id);
  assert.equal(view.title,f.pathInput.title);assert.equal(view.summary,f.course.summary);assert.equal(view.revision,original.revision);
  assert.deepEqual(view.sections.map(s=>s.id),f.pathInput.steps.map(s=>s.id));
  assert.equal(CourseSchema.shape.sections.safeParse(view.sections).success,true);
  assert.deepEqual(lessonOrder(view),['savoir-state','lesson']);assert.deepEqual(view.artifacts.map(a=>a.id),['savoir-state','lesson']);
  assert.deepEqual(view.questionOrder,[{artifactId:'lesson',questionId:'q2'},{artifactId:'lesson',questionId:'q'}]);
  assert.deepEqual(view.next,[{artifactId:'lesson',questionId:'q2',reason:'unanswered'}]);
  f.file('courses/course-old.json',{...f.course,artifactIds:['lesson'],sections:[],questionOrder:[{artifactId:'lesson',questionId:'q'}]});
  const edited={...f.pathInput,next:'verify-first',steps:[f.pathInput.steps[2],f.pathInput.steps[0],f.pathInput.steps[1]]};
  f.file('tutor/library/paths/course-old.json',edited);
  assert.deepEqual(f.artifacts.course(f.course.id).next,view.next);assert.deepEqual(lessonOrder(f.artifacts.course(f.course.id)),lessonOrder(view));
  assert.equal(f.library.path(f.course.id).diagnostics[0].code,'KNOWLEDGE_FILE_CHANGED');
  f.path(edited);const accepted=f.artifacts.course(f.course.id);assert.equal(accepted.next[0].questionId,'q');assert.deepEqual(lessonOrder(accepted),['lesson','savoir-state']);
 }finally{f.close();}
});

test('course next does not skip a Tutor-selected question after a pass, and read/done steps invent no question',()=>{
 const f=fixture();try{
  f.path(f.pathInput);const artifact=f.artifacts.summary('lesson');
  const draft=f.artifacts.saveDraft('lesson',{questionId:'q2',revision:artifact.revision,expectedVersion:0,text:'A synthetic attempt.',requestId:randomUUID()});
  const attempt=f.artifacts.submit('lesson',{questionId:'q2',revision:artifact.revision,draftVersion:draft.version,text:draft.text,assistance:'none',requestId:randomUUID()});
  f.artifacts.saveReview('lesson',{id:randomUUID(),attemptId:attempt.id,provider:'claude',nativeId:null,conversationId:randomUUID(),turnId:randomUUID(),status:'completed',
   feedback:'Synthetic pass.',result:'pass',basis:'Fixture rubric.',createdAt:attempt.createdAt,finishedAt:attempt.createdAt,error:null});
  assert.deepEqual(f.artifacts.course(f.course.id).next,[{artifactId:'lesson',questionId:'q2',reason:'retry'}]);
  const read=f.path({...f.pathInput,next:'read-state'});assert.deepEqual(f.artifacts.course(f.course.id).next,[]);
  f.library.write(libraryActor,{command:'done',requestId:randomUUID(),pathId:f.course.id,stepId:'read-state',pathRevision:read.result.revision,expectedRevision:null,done:true,reason:'Complete the read step.'});
  assert.deepEqual(f.artifacts.course(f.course.id).next,[]);assert.equal(f.library.path(f.course.id).path.next,'read-state');
  assert.equal(f.artifacts.detail('lesson').attempts[0].id,attempt.id);
  assert.equal(readFileSync(join(f.learning,'competences.md'),'utf8'),'UNCHANGED_COMPETENCE_LEVELS');
 }finally{f.close();}
});

test('accepted path membership overrides legacy courseId and course files, including for standalone stores and empty paths',()=>{
 const f=fixture();try{
  assert.ok(f.artifacts.summary('lesson').courseIds!.includes(f.course.id));
  f.path({...f.pathInput,steps:[f.pathInput.steps[0]],next:'read-state'});
  const standalone=new ArtifactStore(f.db.db,f.runtime),view=standalone.course(f.course.id);
  assert.deepEqual(view.artifactIds,['savoir-state']);assert.deepEqual(view.artifacts.map(a=>a.id),['savoir-state']);
  assert.equal(standalone.summary('lesson').courseId,f.course.id,'Legacy field remains available for old links');
  assert.deepEqual(standalone.summary('lesson').courseIds,[]);assert.deepEqual(standalone.summary('savoir-state').courseIds,[f.course.id]);
  f.path({...f.pathInput,steps:[],next:null});const empty=standalone.course(f.course.id);
  assert.deepEqual(empty.next,[]);assert.deepEqual(lessonOrder(empty),[]);assert.deepEqual(empty.artifacts,[]);
 }finally{f.close();}
});
