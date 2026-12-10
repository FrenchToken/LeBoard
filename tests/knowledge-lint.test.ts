import test from 'node:test';
import assert from 'node:assert/strict';
import {lintKnowledge} from '../server/knowledge-lint';
import type {ArtifactSummary,ArtifactAddition,ArtifactCitation} from '../shared/artifacts';
import type {WorkLinkIndex,WorkLinkProvenance} from '../shared/work';
const a='a'.repeat(64),b='b'.repeat(64),at='2026-10-01T10:00:00Z';
const proof:WorkLinkProvenance={source:'artifact-manifest',sourceId:'concept',revision:a,field:'links[0]',observedAt:at,attributedBy:null};
const pin:ArtifactCitation={artifactId:'source',sha256:a,locator:{kind:'page',value:'1'}};
function artifact(id:string):ArtifactSummary{return {id,title:id,kind:'explanation',summary:'Synthetic.',revision:a,creator:null,links:[],courseId:null,conceptIds:[],registeredAt:at,externalUrl:null,stored:true,questionCount:0,readAt:null,pinned:false,position:null,warnings:[]};}
function fixture(){
  const source=artifact('source');source.source={key:'source-key',sha256:b,file:`versions/${b}.txt`,versions:[
    {key:'source-key',sha256:a,file:`versions/${a}.txt`,revision:a,registeredAt:at,url:`/source?revision=${a}`,contentUrl:null,supersededBy:b},
    {key:'source-key',sha256:b,file:`versions/${b}.txt`,revision:b,registeredAt:at,url:`/source?revision=${b}`,contentUrl:null,supersedes:a}]};
  const concept=artifact('concept'),addition:ArtifactAddition={id:'period',at,title:'Retention',blockId:'period',source:{kind:'other',date:'2026-10-01',label:'Policy',...pin}};
  concept.additions=[addition];return {source,concept,addition,index:{entities:[],relations:[],unresolved:[]} as WorkLinkIndex};
}

test('an old source version is a review candidate; only authored records become contradictions',()=>{
  const f=fixture(),before=JSON.stringify(f);
  const first=lintKnowledge([f.source,f.concept],f.index);
  assert.equal(first.length,1);assert.equal(first[0].code,'SOURCE_VERSION_SUPERSEDED');
  assert.equal(first[0].citations[0].sha256,a);assert.equal(JSON.stringify(f),before);
  assert.deepEqual(lintKnowledge([f.source,f.concept],f.index),first,'A read is deterministic and never writes a correction');
  f.concept.contradictions=[{id:'retention-conflict',additionId:'period',at,reason:'The updated policy states 30 days.',source:{...pin,sha256:b},status:'open'}];
  const conflict=lintKnowledge([f.source,f.concept],f.index).find(x=>x.kind==='contradiction')!;
  assert.equal(conflict.reference,'retention-conflict');assert.equal(conflict.provenance[0].revision,a);assert.equal(conflict.citations[0].sha256,b);
  f.concept.contradictions[0]={...f.concept.contradictions[0],status:'resolved',resolution:'Corrected against B.',resolvedAt:at};
  f.concept.additions![0].source={...f.addition.source,sha256:b};
  assert.deepEqual(lintKnowledge([f.source,f.concept],f.index),[]);
});

test('orphan detection ignores authorship; citations connect both pages and broken references keep their evidence',()=>{
  const f=fixture(),orphan=artifact('orphan');
  f.index.relations=[{id:'author',kind:'author',from:{kind:'artifact',id:orphan.id},to:{kind:'session',id:'claude:synthetic'},provenance:[proof]}];
  f.index.unresolved=[{from:{kind:'artifact',id:orphan.id},targetKind:'artifact',reference:'missing-page',reason:'missing',provenance:proof}];
  const lint=lintKnowledge([f.source,f.concept,orphan],f.index);
  assert.deepEqual(lint.filter(x=>x.kind==='orphan').map(x=>x.entity.id),['orphan']);
  const broken=lint.find(x=>x.kind==='broken-reference')!;assert.equal(broken.reference,'missing-page');assert.deepEqual(broken.provenance,[proof]);
  const missing=lintKnowledge([f.source,f.concept],f.index,()=>false).find(x=>x.code==='SOURCE_VERSION_MISSING')!;
  assert.equal(missing.additionId,'period');assert.equal(missing.citations[0].sha256,a);
});

test('reciprocal replacement links yield one diagnostic, and dangling addition links remain visible',()=>{
  const f=fixture();f.concept.additions![0].source.sha256=b;
  const replacement={...f.addition,id:'period-new',supersedes:{artifactId:f.concept.id,additionId:'period'}};
  f.concept.additions![0].supersededBy={artifactId:f.concept.id,additionId:'period-new'};f.concept.additions!.push(replacement);
  const items=lintKnowledge([f.source,f.concept],f.index).filter(x=>x.code==='ADDITION_SUPERSEDED');
  assert.equal(items.length,1);assert.equal(items[0].additionId,'period');assert.equal(items[0].provenance.length,2);
  replacement.supersedes={artifactId:'missing',additionId:'period'};
  assert.ok(lintKnowledge([f.source,f.concept],f.index).some(x=>x.code==='ADDITION_MISSING'&&x.reference==='missing:period'));
});
