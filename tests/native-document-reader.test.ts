import test from 'node:test';
import assert from 'node:assert/strict';
import { gatesOf, outlineOf, documentLinks, isLesson, lessonCourseId, parseVtt, scenesOf } from '../src/lib/nativeDocument';
import { nativeDocumentExcerpt, validateNativeDocument } from '../server/native-documents';
import type { NativeDocument } from '../shared/native-documents';
import type { ArtifactAttempt, ArtifactSummary } from '../shared/artifacts';

const revision='a'.repeat(64);
const questions=['a','b'].map(id=>({id,title:'Predict '+id,prompt:'What remains?',purpose:'practice' as const,intent:'understanding' as const,taskId:'task-'+id,revealPolicy:'review-only' as const,revision:'fp-'+id}));
const document:NativeDocument={schema:'master-board.document/1',lang:'en',blocks:[
 {type:'question',id:'ask-a',questionId:'a'}, {type:'question',id:'ask-b',questionId:'b'},
 {type:'heading',id:'worked-title',level:2,text:'Hidden conclusion',requiresFeedbackFor:['a','b']},
 {type:'text',id:'worked',markdown:'WORKED_BASIS',requiresFeedbackFor:['a','b']},
]};
function attempt(id:string,fingerprint='fp-'+id):ArtifactAttempt{return {id:'attempt-'+id,artifactId:'doc',revision,questionId:id,questionRevision:fingerprint,taskId:'task-'+id,text:'Saved answer',assistance:'unknown',createdAt:'2026-10-25T00:00:00Z',recorded:null,reviews:[{id:'review-'+id,attemptId:'attempt-'+id,provider:'codex',nativeId:null,conversationId:'c',turnId:'t',status:'completed',feedback:'Response',result:'ungraded',basis:'Source page',createdAt:'2026-10-25T00:00:00Z',finishedAt:'2026-10-25T00:00:01Z',error:null}]};}

test('joint feedback gates keep worked blocks and outline hidden until every current question is reviewed',()=>{
 const pending=gatesOf(document,questions,[attempt('a'),attempt('b','older')],revision);
 assert.deepEqual([...pending.locked],['worked-title','worked']);
 assert.equal(pending.runs.size,1);assert.deepEqual(pending.runs.get('worked-title')?.waitingOn,['b']);
 assert.deepEqual(outlineOf(document,questions,pending.locked).map(x=>x.kind),['question','question']);
 assert.doesNotMatch(nativeDocumentExcerpt(document,2000,new Set(['a']))??'',/WORKED_BASIS/);
 assert.match(nativeDocumentExcerpt(document,2000,new Set(['a','b']))??'',/WORKED_BASIS/);
 assert.equal(gatesOf(document,questions,[attempt('a'),attempt('b')],revision).locked.size,0);
 const link=documentLinks('http://127.0.0.1:47832/bundles/doc/'+revision+'/',pending,'Missing');
 assert.deepEqual(link('#s-worked-title'),{kind:'fragment',href:'#b-worked-title'});
 assert.deepEqual(link('#b-worked'),{kind:'fragment',href:'#b-worked-title'});
 assert.equal(link('asset:../private.txt')?.kind,'missing');
 assert.equal(link('asset:https://example.test/private.txt')?.kind,'missing');
 assert.equal(link('asset:media/figure.svg')?.kind,'external');
});

test('all-feedback gates reject unknown questions; native prose cannot add another page heading or embed',()=>{
 assert.equal(validateNativeDocument(document,new Set(),new Set(['a','b'])).blocks.length,4);
 assert.throws(()=>validateNativeDocument(document,new Set(),new Set(['a'])));
 for(const markdown of ['# Another page title','![remote](https://example.test/x.png)','<iframe src="x"></iframe>'])assert.throws(()=>validateNativeDocument({...document,blocks:[{type:'text',id:'invalid',markdown}]},new Set(),new Set()));
 assert.equal(validateNativeDocument({...document,blocks:[{type:'text',id:'code',markdown:'```html\n<h1>Code sample</h1>\n```\n\nA literal tokenizer marker <s>.'}]},new Set(),new Set()).blocks.length,1);
});

test('only declared external course lessons leave Documents; work evidence and consolidated pages stay distinct',()=>{
 const artifact={id:'lesson',kind:'explanation',courseIds:['course'],courseId:null,origin:{kind:'external',url:null,basis:'declared'}} as unknown as ArtifactSummary;
 assert.equal(isLesson(artifact),true);
 assert.equal(lessonCourseId(artifact,null),'course');
 assert.equal(isLesson({...artifact,courseIds:[]}),false);
 assert.equal(isLesson({...artifact,origin:{kind:'work',url:null,basis:'declared'}}),false);
 assert.equal(isLesson({...artifact,origin:undefined}),false);
 assert.equal(isLesson({...artifact,id:'savoir-storage'}),false);
});

 test('video transcript preserves timed text and scene ranges never run into the next scene',()=>{
  const cues=parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n<v narrator>A &amp; B</v>\n\n00:00:04.000 --> 00:00:03.000\nInvalid');
  assert.deepEqual(cues,[{start:1,end:2.5,text:'A & B'}]);
  assert.equal(parseVtt('not captions'),null);
  const video={type:'video' as const,id:'v',src:'video.mp4',width:100,height:100,mime:'video/mp4' as const,captions:[],description:'A clip',scenes:[{id:'a',title:'One',start:0,end:7},{id:'b',title:'Two',start:5}]};
  assert.deepEqual(scenesOf(video,10).map(s=>[s.start,s.end]),[[0,5],[5,10]]);
 });
