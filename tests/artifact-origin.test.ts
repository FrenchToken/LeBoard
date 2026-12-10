import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { ArtifactStore, ArtifactManifestSchema, questionRevision } from '../server/artifacts';
import type { ArtifactManifest } from '../shared/artifacts';

const manifest:ArtifactManifest={schema:'master-board.artifact/1',id:'work-example',title:'A real storage incident',kind:'explanation',context:'study',summary:'A synthetic work explanation.',document:'document.json',creator:null,
 links:[{kind:'ticket',id:'example/repo#1',label:'A storage incident'}],conceptIds:['storage'],questions:[{id:'predict',title:'What remains?',prompt:'A saved note outlives the process. Where is it?',purpose:'practice',intent:'understanding',taskId:'saved-note',revealPolicy:'after-attempt',reference:'The file keeps it.'}]};
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'mb-origin-')),bundle=join(root,'bundle'),learning=join(root,'learning');mkdirSync(bundle);mkdirSync(learning);
 writeFileSync(join(bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[{id:'intro',type:'text',markdown:'A work explanation that cites https://example.org/a-paper.'},{id:'ask',type:'question',questionId:'predict'}]}));
 const db=new BoardStore(join(root,'board.sqlite')),runtime={home:root,dataDir:root,port:47831,demo:true,config:{sessionRoots:[],personal:{learningRoot:learning}}},store=new ArtifactStore(db.db,runtime);
 return {root,bundle,db,runtime,store,close(){db.close();rmSync(root,{recursive:true,force:true});}};
}

test('reviewed origin changes neither content, routing, drafts, answers nor reading progress',()=>{
 const f=fixture();try{
  const a=f.store.register(manifest,f.bundle).artifact,prior=f.store.detail(a.id);
  f.store.preferences(a.id,{read:true,pinned:true,pagePosition:'intro',position:'question:predict',revision:a.revision});
  const d=f.store.saveDraft(a.id,{questionId:'predict',revision:a.revision,expectedVersion:0,text:'The saved file',requestId:randomUUID()});
  const attempt=f.store.submit(a.id,{questionId:'predict',revision:a.revision,draftVersion:d.version,text:d.text,assistance:'none',requestId:randomUUID()});
  const current=f.store.setOrigin(a.id,{kind:'work'},a.revision),after=f.store.detail(a.id);
  assert.deepEqual(current.origin,{kind:'work',url:null,basis:'declared'});
  assert.equal(current.revision,a.revision);assert.equal(current.registeredAt,a.registeredAt);assert.equal(current.pagePosition,'intro');assert.equal(current.position,'question:predict');assert.equal(current.pinned,true);assert.ok(current.readAt);
  assert.deepEqual(after.questions[0].responseRoute,prior.questions[0].responseRoute);
  assert.equal(after.drafts[0].text,d.text);assert.equal(after.attempts[0].id,attempt.id);
  assert.equal(questionRevision(f.store.revision(a.id).manifest.questions[0]),questionRevision(manifest.questions[0]));
  assert.equal(f.db.db.prepare('SELECT count(*) n FROM artifact_revisions WHERE artifact_id=?').get(a.id)?.n,1);
  assert.equal(new ArtifactStore(f.db.db,f.runtime).summary(a.id).origin?.kind,'work','Classification survives reload');
 }finally{f.close();}
});

test('course membership and citations never infer external origin; source declaration is independent from work routing',()=>{
 const f=fixture();try{
  const a=f.store.register({...manifest,context:'work',externalUrl:'https://example.org/cited-paper'},f.bundle).artifact;
  f.store.putCourse({schema:'master-board.course/1',id:'storage',title:'Storage',goal:'Explain storage',summary:'A consolidated concept.',concepts:[{id:'storage',title:'Storage',summary:'Saved state.',parentId:null,relatedIds:[],prerequisiteIds:[],artifactIds:[a.id]}],sections:[],artifactIds:[a.id],consolidation:null},null);
  assert.deepEqual(f.store.summary(a.id).origin,{kind:'unspecified',url:null,basis:'legacy'});
  const work=f.store.setOrigin(a.id,{kind:'work'},a.revision);assert.equal(work.origin?.kind,'work');assert.deepEqual(work.courseIds,['storage']);
  const source=f.store.setOrigin(a.id,{kind:'external',url:'https://example.org/original-lecture'},a.revision);
  assert.equal(source.context,'work');assert.equal(source.origin?.url,'https://example.org/original-lecture');
  assert.equal(f.store.detail(a.id).questions[0].responseRoute?.recipient,'author');
  f.store.setOrigin(a.id,{kind:'external'},a.revision);assert.equal(f.store.summary(a.id).origin?.url,null,'A missing original URL never falls back to a citation or externalUrl');
 }finally{f.close();}
});

test('origin backfill rejects stale content and invalid metadata, and survives later unclassified content updates',()=>{
 const f=fixture();try{
  const a=f.store.register(manifest,f.bundle).artifact;
  assert.throws(()=>f.store.setOrigin(a.id,{kind:'work'},'0'.repeat(64)),/REVISION_CONFLICT/);
  assert.throws(()=>f.store.setOrigin(a.id,{kind:'external',url:'https://user:secret@example.org/'},a.revision));
  assert.throws(()=>f.store.setOrigin(a.id,{kind:'work',url:'https://example.org'},a.revision));
  f.store.setOrigin(a.id,{kind:'work'},a.revision);
  const updated=f.store.register({...manifest,summary:'Updated work explanation'},f.bundle,a.revision).artifact;
  assert.equal(updated.origin?.kind,'work');
  const declared=f.store.register({...manifest,origin:{kind:'external',url:'https://example.org/lecture'}},f.bundle,updated.revision).artifact;
  assert.equal(declared.origin?.kind,'external');assert.equal(declared.origin?.url,'https://example.org/lecture');
  assert.equal(ArtifactManifestSchema.parse(manifest).origin,undefined,'Legacy manifest hashes do not gain a default field');
 }finally{f.close();}
});

test('new attributed additions require a pinned source and reject escaping artifact identities',()=>{
 const f=fixture();try{
  const additions=[{id:'addition',at:'2026-10-26T12:00:00Z',title:'A storage example',blockId:'intro',source:{kind:'work-session' as const,date:'2026-10-26',label:'A work note',artifactId:'missing-work'}}];
  assert.throws(()=>f.store.register({...manifest,additions},f.bundle),/ARTIFACT_ADDITION_CITATION_REQUIRED/);
  assert.equal(ArtifactManifestSchema.safeParse({...manifest,additions:[{...additions[0],source:{...additions[0].source,artifactId:'../../secret'}}]}).success,false);
 }finally{f.close();}
});

test('batched course membership reflects edits immediately and preserves declared membership',()=>{
 const f=fixture();try{
  const first=f.store.register(manifest,f.bundle).artifact,second=f.store.register({...manifest,id:'second'},f.bundle).artifact;
  const declared=f.store.register({...manifest,id:'declared',courseId:'storage'},f.bundle).artifact;
  const doc={schema:'master-board.course/1' as const,id:'storage',title:'Storage',goal:'Explain storage',summary:'One mechanism.',concepts:[],sections:[],artifactIds:[first.id],consolidation:null};
  const saved=f.store.putCourse(doc,null),before=new Map(f.store.list().map(a=>[a.id,a.courseIds]));
  assert.deepEqual(before.get(first.id),['storage']);assert.deepEqual(before.get(second.id),[]);assert.deepEqual(before.get(declared.id),['storage']);
  f.store.putCourse({...doc,artifactIds:[second.id]},saved.revision);const after=new Map(f.store.list().map(a=>[a.id,a.courseIds]));
  assert.deepEqual(after.get(first.id),[]);assert.deepEqual(after.get(second.id),['storage']);assert.deepEqual(after.get(declared.id),['storage']);
 }finally{f.close();}
});
