import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,cpSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {BoardStore} from '../server/store';
import {ArtifactStore,hashArtifact} from '../server/artifacts';
import type {ArtifactManifest,ArtifactAddition,ArtifactCitation} from '../shared/artifacts';
import {BoardService} from '../server/service';
import {createApi} from '../server/app';

export function sourceFixture(){
  const root=mkdtempSync(join(tmpdir(),'board-source-')),db=new BoardStore(join(root,'board.sqlite'));
  const runtime={home:root,dataDir:join(root,'data'),port:47831,demo:true,config:{sessionRoots:[],personal:{learningRoot:join(root,'learning')}}};
  const store=new ArtifactStore(db.db,runtime);store.contentOrigin='http://127.0.0.1:47832';
  function input(text:string,id='retention-source',key='url:https://example.test/retention',extension='txt'){
    const sha256=createHash('sha256').update(text).digest('hex'),bundle=join(root,id,sha256);mkdirSync(join(bundle,'versions'),{recursive:true});
    const file=`versions/${sha256}.${extension}`;writeFileSync(join(bundle,file),text);
    const manifest:ArtifactManifest={schema:'master-board.artifact/1',id,title:'Retention policy',kind:'research',summary:'Synthetic retained original.',
      creator:null,links:[],conceptIds:[],questions:[],externalUrl:'https://example.test/retention',origin:{kind:'external',url:'https://example.test/retention'},source:{key,sha256,file}};
    return {manifest,bundle,sha256};
  }
  return {root,db,runtime,store,input,close(){db.close();rmSync(root,{recursive:true,force:true});}};
}

test('one resource retains two byte versions; retries of either version cannot duplicate or roll back',()=>{
  const f=sourceFixture();try{
    const a=f.input('Keep for 7 days.'),b=f.input('Keep for 30 days.');
    const first=f.store.register(a.manifest,a.bundle).artifact;
    assert.throws(()=>f.store.register(b.manifest,b.bundle),/ARTIFACT_SOURCE_REVISION_REQUIRED/);
    const second=f.store.register(b.manifest,b.bundle,first.revision).artifact;
    assert.equal(f.store.list().length,1);assert.equal(second.source!.versions.length,2);
    assert.equal(second.source!.supersedes,a.sha256);
    assert.equal(f.store.summary(first.id,first.revision).source!.supersededBy,b.sha256);
    assert.equal(f.store.sourceVersion(first.id,a.sha256).revision,first.revision);
    assert.equal(f.store.content(first.id,first.revision,a.manifest.source!.file).bytes.toString(),'Keep for 7 days.');
    assert.equal(f.store.content(first.id,second.revision,b.manifest.source!.file).bytes.toString(),'Keep for 30 days.');
    assert.deepEqual(f.store.register(b.manifest,b.bundle).artifact,second);
    assert.deepEqual(f.store.register(a.manifest,a.bundle).artifact,second);
    assert.equal(f.store.detail(first.id).revisions!.length,2);
    const edited=f.store.register({...b.manifest,summary:'Edited page wording.'},b.bundle,second.revision).artifact;
    assert.equal(edited.source!.versions.length,2);assert.equal(edited.source!.sha256,b.sha256);
  }finally{f.close();}
});

test('a PDF original is retained and served with its verified byte hash',()=>{
  const f=sourceFixture();try{
    const pdf=f.input('%PDF-1.4\nSynthetic retained bytes.','paper','paper-key','pdf');
    const saved=f.store.register(pdf.manifest,pdf.bundle).artifact;
    const original=f.store.content(saved.id,saved.revision,pdf.manifest.source!.file);
    assert.equal(original.mime,'application/pdf');
    assert.equal(createHash('sha256').update(original.bytes).digest('hex'),pdf.sha256);
  }finally{f.close();}
});

test('source identity and bytes are checked before publication',()=>{
  const f=sourceFixture();try{
    const a=f.input('A');const first=f.store.register(a.manifest,a.bundle).artifact;
    const duplicate=f.input('B','second-page');assert.throws(()=>f.store.register(duplicate.manifest,duplicate.bundle),/ARTIFACT_SOURCE_KEY_CONFLICT/);
    assert.throws(()=>f.store.register({...a.manifest,source:undefined},a.bundle,first.revision),/ARTIFACT_SOURCE_IDENTITY_CHANGED/);
    assert.throws(()=>f.store.register({...a.manifest,source:{...a.manifest.source!,key:'different'}},a.bundle,first.revision),/ARTIFACT_SOURCE_IDENTITY_CHANGED/);
    const b=f.input('B');writeFileSync(join(b.bundle,b.manifest.source!.file),'wrong bytes');
    assert.throws(()=>f.store.register(b.manifest,b.bundle,first.revision),/ARTIFACT_SOURCE_HASH_MISMATCH/);
    assert.equal(f.store.summary(first.id).revision,first.revision);
    assert.throws(()=>f.store.sourceVersion(first.id,'f'.repeat(64)),/ARTIFACT_SOURCE_VERSION_NOT_FOUND/);
  }finally{f.close();}
});

test('the source-version API resolves an old hash to the retained revision after an update',async()=>{
  const f=sourceFixture(),service=new BoardService(f.runtime,f.db);try{
    const a=f.input('Keep for 7 days.'),b=f.input('Keep for 30 days.');
    const first=service.artifacts.register(a.manifest,a.bundle).artifact;
    service.artifacts.register(b.manifest,b.bundle,first.revision);
    const response=await createApi(service).request(`/api/artifacts/${first.id}/source-versions/${a.sha256}`);
    assert.equal(response.status,200);const version=await response.json();
    assert.equal(version.revision,first.revision);assert.equal(version.supersededBy,b.sha256);
    assert.match(version.url,new RegExp(first.revision));
  }finally{f.close();}
});

function conceptInput(f:ReturnType<typeof sourceFixture>,pin:ArtifactCitation){
  const bundle=join(f.root,'concept');mkdirSync(bundle,{recursive:true});
  writeFileSync(join(bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[{type:'text',id:'retention',markdown:'The retention period depends on the published policy.'}]}));
  const addition:ArtifactAddition={id:'retention-period',at:'2026-10-01T10:00:00Z',title:'Retention period',blockId:'retention',source:{kind:'other',date:'2026-10-01',label:'Retention policy',...pin}};
  const manifest:ArtifactManifest={schema:'master-board.artifact/1',id:'savoir-retention',title:'Retention',kind:'explanation',summary:'One concept.',creator:null,links:[],conceptIds:[],questions:[],document:'document.json',additions:[addition]};
  return {bundle,manifest,addition};
}

test('A says 7 days, B corrects to 30; the old addition still opens A and a correction explicitly cites B',async()=>{
  const f=sourceFixture();try{
    const a=f.input('Keep for 7 days.'),b=f.input('Keep for 30 days.');
    const first=f.store.register(a.manifest,a.bundle).artifact;
    const pinA:ArtifactCitation={artifactId:first.id,sha256:a.sha256,locator:{kind:'section',value:'Retention'}};
    const concept=conceptInput(f,pinA),published=f.store.register(concept.manifest,concept.bundle).artifact;
    f.store.register(b.manifest,b.bundle,first.revision);
    const old=f.store.summary(published.id).additions![0].source;
    assert.equal(old.sha256,a.sha256);
    const resolved=f.store.resolveCitation(old.artifactId!,old.sha256!);
    assert.equal(f.store.content(resolved.artifactId,resolved.revision,a.manifest.source!.file).bytes.toString(),'Keep for 7 days.');
    const pinB={...pinA,sha256:b.sha256};
    const corrected:ArtifactAddition={...concept.addition,source:{...concept.addition.source,...pinB},change:{kind:'corrected',at:'2026-10-02T10:00:00Z',reason:'The policy corrected 7 days to 30 days.',source:pinB}};
    assert.throws(()=>f.store.register({...concept.manifest,additions:[corrected]},concept.bundle),/ARTIFACT_ADDITION_REVISION_REQUIRED/);
    const updated=f.store.register({...concept.manifest,additions:[corrected]},concept.bundle,published.revision).artifact;
    assert.equal(updated.additions![0].change!.source!.sha256,b.sha256);
    assert.equal(f.store.summary(published.id,published.revision).additions![0].source.sha256,a.sha256);
    const service=new BoardService(f.runtime,f.db),response=await createApi(service).request(`/api/artifacts/${first.id}/citations/${a.sha256}`);
    assert.equal(response.status,200);assert.equal((await response.json()).revision,first.revision);
  }finally{f.close();}
});

test('new citations require an existing exact version and locator, and corrections require their own source',()=>{
  const f=sourceFixture();try{
    const a=f.input('Keep for 7 days.'),first=f.store.register(a.manifest,a.bundle).artifact;
    const pin:ArtifactCitation={artifactId:first.id,sha256:a.sha256,locator:{kind:'page',value:'1'}},c=conceptInput(f,pin);
    for(const source of [{...c.addition.source,sha256:undefined},{...c.addition.source,locator:undefined}])
      assert.throws(()=>f.store.register({...c.manifest,additions:[{...c.addition,source}]},c.bundle),/ARTIFACT_ADDITION_CITATION_REQUIRED/);
    assert.throws(()=>f.store.register({...c.manifest,additions:[{...c.addition,source:{...c.addition.source,sha256:'f'.repeat(64)}}]},c.bundle),/ARTIFACT_SOURCE_VERSION_NOT_FOUND/);
    const published=f.store.register(c.manifest,c.bundle).artifact;
    const change={kind:'corrected' as const,at:'2026-10-02T10:00:00Z',reason:'A correction.'};
    assert.throws(()=>f.store.register({...c.manifest,additions:[{...c.addition,title:'Updated',change}]},c.bundle,published.revision),/ARTIFACT_ADDITION_CHANGE_CITATION_REQUIRED/);
    assert.throws(()=>f.store.register({...c.manifest,additions:[{...c.addition,supersedes:{artifactId:c.manifest.id,additionId:c.addition.id},change:{...change,source:pin}}]},c.bundle,published.revision),/ARTIFACT_ADDITION_SELF_REFERENCE/);
  }finally{f.close();}
});

test('unchanged legacy additions remain readable and can be retracted without inventing a citation',()=>{
  const f=sourceFixture();try{
    const a=f.input('A');f.store.register(a.manifest,a.bundle);
    const c=conceptInput(f,{artifactId:a.manifest.id,sha256:a.sha256,locator:{kind:'section',value:'Retention'}});
    const published=f.store.register(c.manifest,c.bundle).artifact;
    const {revision:oldRevision,...row}=f.store.revision(published.id);
    const legacy={...c.addition,source:{kind:'other' as const,date:'2026-10-01',label:'Legacy attribution'}};
    row.manifest.additions=[legacy];const revision=hashArtifact({manifest:row.manifest,files:row.files});
    cpSync(join(f.runtime.dataDir,'artifacts','bundles',published.id,oldRevision),join(f.runtime.dataDir,'artifacts','bundles',published.id,revision),{recursive:true});
    f.db.db.prepare('INSERT INTO artifact_revisions VALUES(?,?,?)').run(published.id,revision,JSON.stringify(row));
    f.db.db.prepare('UPDATE artifacts SET revision=?,payload=? WHERE id=?').run(revision,JSON.stringify(row),published.id);
    const cosmetic=f.store.register({...row.manifest,summary:'Cosmetic edit.'},c.bundle,revision).artifact;
    assert.deepEqual(cosmetic.additions,[legacy]);
    const retracted={...legacy,change:{kind:'retracted' as const,at:'2026-10-02T10:00:00Z',reason:'Unverifiable old attribution.'}};
    assert.deepEqual(f.store.register({...row.manifest,additions:[retracted]},c.bundle,cosmetic.revision).artifact.additions,[]);
  }finally{f.close();}
});

test('the public work index exposes authored contradictions and detects a missing retained file',async()=>{
  const f=sourceFixture();try{
    const a=f.input('Keep for 7 days.'),b=f.input('Keep for 30 days.'),first=f.store.register(a.manifest,a.bundle).artifact;
    const pinA:ArtifactCitation={artifactId:first.id,sha256:a.sha256,locator:{kind:'section',value:'Retention'}};
    const c=conceptInput(f,pinA),published=f.store.register(c.manifest,c.bundle).artifact;
    f.store.register(b.manifest,b.bundle,first.revision);
    const contradiction={id:'policy-conflict',additionId:c.addition.id,at:'2026-10-02T10:00:00Z',reason:'The updated policy states 30 days.',source:{...pinA,sha256:b.sha256},status:'open' as const};
    const updated=f.store.register({...c.manifest,contradictions:[contradiction]},c.bundle,published.revision).artifact;
    const service=new BoardService(f.runtime,f.db),app=createApi(service);
    const index=await(await app.request('/api/work/index')).json();
    assert.ok(index.lint.some((x:any)=>x.kind==='superseded-claim'&&x.additionId===c.addition.id));
    assert.ok(index.lint.some((x:any)=>x.kind==='contradiction'&&x.reference==='policy-conflict'&&x.citations[0].sha256===b.sha256));
    assert.throws(()=>f.store.register(c.manifest,c.bundle,updated.revision),/ARTIFACT_CONTRADICTION_DROPPED/);
    const resolved={...contradiction,status:'resolved',resolution:'Checked against the revised policy.',resolvedAt:'2026-10-03T10:00:00Z'};
    assert.throws(()=>f.store.register({...c.manifest,contradictions:[resolved]},c.bundle),/ARTIFACT_CONTRADICTION_REVISION_REQUIRED/);
    f.store.register({...c.manifest,contradictions:[resolved]},c.bundle,updated.revision);
    rmSync(join(f.runtime.dataDir,'artifacts','bundles',first.id,first.revision,a.manifest.source!.file));
    const after=await(await app.request('/api/work/index')).json();
    assert.ok(!after.lint.some((x:any)=>x.kind==='contradiction'));
    assert.ok(after.lint.some((x:any)=>x.code==='SOURCE_VERSION_MISSING'&&x.additionId===c.addition.id));
  }finally{f.close();}
});

test('adopting raw versions for an existing work page preserves its earlier accepted citations',async()=>{
  const f=sourceFixture();try{
    const bundle=join(f.root,'work');mkdirSync(bundle);
    writeFileSync(join(bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[{id:'policy',type:'text',markdown:'A checked work explanation.'}]}));
    const work:ArtifactManifest={schema:'master-board.artifact/1',id:'work-source',title:'Policy',kind:'explanation',summary:'A work page.',origin:{kind:'work'},document:'document.json',creator:null,links:[],conceptIds:[],questions:[]};
    const before=f.store.register(work,bundle).artifact;
    const c=conceptInput(f,{artifactId:before.id,sha256:before.revision,locator:{kind:'section',value:'policy'}});
    f.store.register(c.manifest,c.bundle);
    const raw=f.input('The retained policy.','work-source','policy-key');
    assert.throws(()=>f.store.register(raw.manifest,raw.bundle),/ARTIFACT_SOURCE_REVISION_REQUIRED/);
    f.store.register(raw.manifest,raw.bundle,before.revision);
    assert.equal(f.store.resolveCitation(before.id,before.revision).revision,before.revision);
    const service=new BoardService(f.runtime,f.db),index=await(await createApi(service).request('/api/work/index')).json();
    assert.ok(!index.lint.some((x:any)=>x.code==='SOURCE_VERSION_MISSING'&&x.additionId===c.addition.id));
  }finally{f.close();}
});
