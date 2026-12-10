import {createHash} from 'node:crypto';
import {KnowledgeChangeStore,KnowledgeChangeError,knowledgeHash} from './knowledge-changes';
import {ArtifactStore,ArtifactError,CourseSchema} from './artifacts';
import {PageStore,PageError} from './page-store';
import {LibraryCommandSchema,LibraryTreeSchema,LibraryPathSchema,libraryId,libraryQuestionRef,rejectDrafts} from './library-schema';
import type {KnowledgeActor,KnowledgeEntity,KnowledgeFileImport,KnowledgeChangeSource,KnowledgeWriteResult,KnowledgeAcceptedRevision} from '../shared/knowledge-changes';
import {artifactRefs,isArtifactRef} from '../shared/library';
import {pageSteps} from './page-outline';
import type {ArtifactLibraryRef,LibraryTree,LibraryTopic,LibraryPath,LibraryRef,LibraryTreeView,LibraryPathView,LibraryResult,LibraryCommand,LibraryResolution,LibraryPlace,LibraryStep} from '../shared/library';

export const TREE_ENTITY:KnowledgeEntity={kind:'theme-tree',id:'library'};
export const LIBRARY_ENTITY_KINDS=new Set(['theme-tree','tree-topic','learning-layer','path','done-event']);
export class LibraryError extends KnowledgeChangeError {
 constructor(code:string,readonly issues:{artifactId?:string;questionId?:string;blockId?:string;topicId?:string;pageId?:string;step?:string}[]=[],status:400|404|409=400){super(code,status);}
}
const same=(a:unknown,b:unknown)=>knowledgeHash(a)===knowledgeHash(b);
const childRequest=(requestId:string,entity:KnowledgeEntity)=>{const h=createHash('sha256').update(JSON.stringify([requestId,entity])).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;};
export const doneId=(pathId:string,stepId:string)=>'step-'+knowledgeHash([pathId,stepId]);
interface TreeRoot {schema:'board.library-tree/1';writtenBy?:'tutor';builtAt?:string;axes:LibraryTree['axes'];topicIds:string[];versions:Record<string,{topic:string;learning:string|null}>;digest:string}

/** C1/C4 adapters. C8 remains the sole accepted-revision store and transaction journal. */
/** #409: the topics of `raw` that omit `prerequisites` get their stored list back; an explicit list, even [], is kept as sent. */
export function keepPrerequisites(raw:unknown,old:LibraryTree|null):unknown{
 if(!old||!raw||typeof raw!=='object'||!Array.isArray((raw as {topics?:unknown}).topics))return raw;
 const stored=new Map(old.topics.map(t=>[t.id,t.prerequisites]));
 return {...raw as object,topics:((raw as {topics:unknown[]}).topics).map(t=>{
  if(!t||typeof t!=='object'||'prerequisites' in t)return t;
  // A stored list, even [], comes back: omitting the field never changes the topic.
  const kept=stored.get(String((t as {id?:unknown}).id));return kept!==undefined?{...t,prerequisites:kept}:t;})};
}
export class LibraryStore {
 constructor(readonly knowledge:KnowledgeChangeStore,readonly artifacts:ArtifactStore,readonly pages=new PageStore(artifacts.runtime.dataDir)){
  knowledge.db.exec('CREATE TABLE IF NOT EXISTS library_step_identities(path_id TEXT NOT NULL,step_id TEXT NOT NULL,signature TEXT NOT NULL,PRIMARY KEY(path_id,step_id))');
 }
 /** #409: called inside an import-tree, before the new tree is written, with the tree being replaced (set by the service). */
 beforeTreeChange?:(old:LibraryTree|null,revision:string|null)=>void;
 get db(){return this.knowledge.db;}
 recorded(id:string){return this.knowledge.recorded<LibraryResult>(id);}
 private data(accepted:KnowledgeAcceptedRevision|null=this.knowledge.get(TREE_ENTITY)):LibraryTree|null{
  if(!accepted||accepted.state!=='active')return null;
  const root=accepted.value as unknown as TreeRoot;
  const topics=root.topicIds.map(id=>{
   const versions=root.versions[id];if(!versions)throw new LibraryError('LIBRARY_TREE_INCONSISTENT',[],409);
   const topic=this.knowledge.get({kind:'tree-topic',id},versions.topic),layer=versions.learning?this.knowledge.get({kind:'learning-layer',id},versions.learning):null;
   if(!topic||topic.state!=='active')throw new LibraryError('LIBRARY_TREE_INCONSISTENT',[],409);
   return {...topic.value,learning:layer?.state==='active'?layer.value:null} as unknown as LibraryTopic;
  });
  return {schema:root.schema,...(root.writtenBy?{writtenBy:root.writtenBy}:{}),...(root.builtAt?{builtAt:root.builtAt}:{}),axes:root.axes,topics};
 }
 tree():LibraryTreeView{
  const accepted=this.knowledge.get(TREE_ENTITY),tree=this.data(accepted);
  const deletedIds=[...new Set((tree?.topics??[]).map(t=>t.homeArtifactId).filter((id):id is string=>typeof id==='string'&&id.length>0&&(this.artifacts.isDeleted(id)||this.pages.isDeleted(id))))];
  return {revision:accepted?.revision??null,tree,
   aliases:Object.fromEntries(tree?.topics.flatMap(t=>t.aliases.map(a=>[a,t.id]))??[]),diagnostics:this.knowledge.diagnostics(TREE_ENTITY),
   ...(deletedIds.length?{deletedIds}:{})};
 }
 topic(id:string){const tree=this.data();return tree?.topics.find(t=>t.id===id||t.aliases.includes(id))??null;}
 private home(id:string){
  try{if(this.artifacts.isDeleted(id))throw new ArtifactError('ARTIFACT_NOT_FOUND',404);return {kind:'document' as const,record:this.artifacts.revision(id)};}
  catch(error){
   if(!(error instanceof ArtifactError)||error.code!=='ARTIFACT_NOT_FOUND')throw error;
   try{return {kind:'page' as const,page:this.pages.get(id)};}
   catch(pageError){if(pageError instanceof PageError&&pageError.code==='PAGE_NOT_FOUND')throw error;throw pageError;}
  }
 }
 /** #409: every path step that refs a region of this page: a republish must keep each of them. */
 pageRegionRefs(pageId:string){
  return this.paths().flatMap(p=>{try{return this.path(p.id).path.steps.flatMap(step=>step.refs.flatMap(ref=>!isArtifactRef(ref)&&ref.pageId===pageId&&ref.step!==undefined?[{pathId:p.id,stepId:step.id,step:ref.step}]:[]));}catch{return [];}});
 }
 paths(){return this.knowledge.all('path').filter(p=>p.state==='active'&&LibraryPathSchema.safeParse(p.value).success).map(p=>({id:p.entity.id,revision:p.revision,title:(p.value as unknown as LibraryPath).title,next:(p.value as unknown as LibraryPath).next}));}
 path(id:string):LibraryPathView{
  libraryId.parse(id);const record=this.knowledge.get({kind:'path',id});if(!record||record.state!=='active')throw new LibraryError('LIBRARY_PATH_NOT_FOUND',[],404);
  const path=LibraryPathSchema.parse(record.value);
  const deletedIds=[...new Set(path.steps.flatMap(step=>step.refs).flatMap(ref=>{
   const target=isArtifactRef(ref)?ref.artifactId:ref.pageId;
   const gone=isArtifactRef(ref)?this.artifacts.isDeleted(target):this.pages.isDeleted(target);
   return gone?[target]:[];
  }))];
  return {revision:record.revision,path,done:path.steps.map(step=>{
   const event=this.knowledge.get({kind:'done-event',id:doneId(id,step.id)});
   return {pathId:id,stepId:step.id,done:event?.value?.done===true,at:event?.acceptedAt??null,revision:event?.revision??null};
  }),diagnostics:this.knowledge.diagnostics({kind:'path',id}),...(deletedIds.length?{deletedIds}:{})};
 }
 validateRefs(refs:(LibraryRef&{topicId?:string})[]){
  const issues:LibraryError['issues']=[],cache=new Map<string,{questions:Set<string>;blocks:Set<string>}>();
  for(const ref of refs){
   const context=ref.topicId?{topicId:ref.topicId}:{};
   // #409: a page ref names a Board page, and its region when it gives a step.
   if(!isArtifactRef(ref)){
    let html:string|null=null;
    try{const page=this.pages.get(ref.pageId);html=ref.step?this.pages.served(ref.pageId,page.latest.version):'';}catch{html=null;}
    // The region id matches exactly (case included) and only once: a step must say which region he reads.
    if(html===null||ref.step!==undefined&&pageSteps(html).filter(step=>step===ref.step).length!==1)issues.push({...context,pageId:ref.pageId,...(ref.step?{step:ref.step}:{})});
    continue;
   }
   if(!cache.has(ref.artifactId))try{
    const r=this.artifacts.revision(ref.artifactId);let blocks=new Set<string>();
    if(r.manifest.document){const doc=JSON.parse(this.artifacts.content(ref.artifactId,r.revision,r.manifest.document).bytes.toString('utf8'));blocks=new Set(doc.blocks.map((b:{id:string})=>b.id));}
    cache.set(ref.artifactId,{questions:new Set(r.manifest.questions.map(q=>q.id)),blocks});
   }catch{issues.push({...context,artifactId:ref.artifactId,...(ref.questionId?{questionId:ref.questionId}:{})});continue;}
   const known=cache.get(ref.artifactId)!;
   if(ref.questionId&&!known.questions.has(ref.questionId))issues.push({...context,artifactId:ref.artifactId,questionId:ref.questionId});
   if(ref.blockId&&!known.blocks.has(ref.blockId))issues.push({...context,artifactId:ref.artifactId,blockId:ref.blockId});
  }
  if(issues.length)throw new LibraryError('LIBRARY_REFERENCE_NOT_FOUND',issues);
 }
 validateTree(raw:unknown):LibraryTree{
  try{rejectDrafts(raw);}catch{throw new LibraryError('LIBRARY_DRAFT_SCHEMA');}
  const tree=LibraryTreeSchema.parse(raw);
  const refs:(LibraryRef&{topicId?:string})[]=[],issues:LibraryError['issues']=[],homes=new Map<string,ReturnType<LibraryStore['home']>>();
  for(const topic of tree.topics){
   const artifactId=topic.homeArtifactId;if(!artifactId)continue;
   if(!homes.has(artifactId))try{homes.set(artifactId,this.home(artifactId));}catch(error){
    if(error instanceof ArtifactError&&error.code==='ARTIFACT_NOT_FOUND'){issues.push({topicId:topic.id,artifactId});continue;}throw error;
   }
   if(homes.get(artifactId)!.kind==='document')refs.push({artifactId,topicId:topic.id});
   refs.push(...(topic.questionIds??[]).map(id=>({...libraryQuestionRef(id)!,topicId:topic.id})));
  }
  if(issues.length)throw new LibraryError('LIBRARY_REFERENCE_NOT_FOUND',issues);
  this.validateRefs(refs);
  return tree;
 }
 validatePath(raw:unknown):LibraryPath{
  try{rejectDrafts(raw);}catch{throw new LibraryError('LIBRARY_DRAFT_SCHEMA');}
  const path=LibraryPathSchema.parse(raw);this.validateRefs(path.steps.flatMap(s=>s.refs));return path;
 }
 private expected(entity:KnowledgeEntity,revision:string|null){if((this.knowledge.get(entity)?.revision??null)!==revision)throw new KnowledgeChangeError('KNOWLEDGE_REVISION_CONFLICT');}
 private save(actor:KnowledgeActor,requestId:string,entity:KnowledgeEntity,value:Record<string,unknown>|null,reason:string,source?:KnowledgeChangeSource):KnowledgeWriteResult|null{
  const old=this.knowledge.get(entity),state=value===null?'retracted':'active';
  if(!old&&value===null||old&&old.state===state&&same(old.value,value))return null;
  return this.knowledge.writeInTransaction(actor,{requestId,entity,op:value===null?'retract':old?'update':'create',expectedRevision:old?.revision??null,reason,...(value!==null?{value}:{})},source);
 }
 write(actor:KnowledgeActor,raw:unknown):LibraryResult{
  const input=LibraryCommandSchema.parse(raw) as LibraryCommand;
  return this.knowledge.operation(actor,input,confirmed=>{
   const events:KnowledgeWriteResult[]=[];
   if(input.command==='done'){
    const entity:KnowledgeEntity={kind:'done-event',id:doneId(input.pathId,input.stepId)};this.expected(entity,input.expectedRevision);
    const path=this.path(input.pathId);if(path.revision!==input.pathRevision)throw new LibraryError('LIBRARY_PATH_REVISION_CONFLICT',[],409);
    if(!path.path.steps.some(s=>s.id===input.stepId))throw new LibraryError('LIBRARY_STEP_NOT_FOUND',[],404);
    const old=this.knowledge.get(entity);
    if(old?.value?.done===input.done)return {actor:confirmed,changed:false,revision:old.revision,events};
    const event=this.knowledge.writeInTransaction(confirmed,{requestId:input.requestId,entity,op:input.done?'done':old?'update':'done',expectedRevision:input.expectedRevision,reason:input.reason,
     value:{pathId:input.pathId,stepId:input.stepId,done:input.done}});events.push(event);
    return {actor:confirmed,changed:true,revision:event.revision,events};
   }
   const entity=input.command==='import-tree'?TREE_ENTITY:{kind:'path' as const,id:input.id};this.expected(entity,input.expectedRevision);
   const file:KnowledgeFileImport={path:input.command==='import-tree'?'tutor/library/tree.json':input.command==='import-path'?`tutor/library/paths/${input.id}.json`:`courses/${input.id}.json`,sha256:input.sha256,pointer:''};
   const raw=this.knowledge.imported(file,1_000_000);let revision:string;
   if(input.command==='import-tree'){
    // #409: a topic whose file omits `prerequisites` keeps its stored list, so an older writer (one that edits a title)
    // never erases it; `prerequisites: []` erases it on purpose. The merged tree is the one checked and stored.
    const old=this.data(),tree=this.validateTree(keepPrerequisites(raw,old));
    // #409: what each document revision meant under the tree it was read with is kept before the tree changes.
    this.beforeTreeChange?.(old,this.knowledge.get(TREE_ENTITY)?.revision??null);
    for(const [i,topic] of tree.topics.entries()){
     const {learning,...body}=topic;
     for(const [kind,value,pointer] of [['tree-topic',body,`/topics/${i}`],['learning-layer',learning,`/topics/${i}/learning`]] as const){
      const part:KnowledgeEntity={kind,id:topic.id},event=this.save(confirmed,childRequest(input.requestId,part),part,value as Record<string,unknown>|null,input.reason,{kind:'file',...file,pointer});if(event)events.push(event);
     }
    }
    for(const removed of old?.topics.filter(t=>!tree.topics.some(n=>n.id===t.id))??[])for(const kind of ['tree-topic','learning-layer'] as const){
     const part={kind,id:removed.id},event=this.save(confirmed,childRequest(input.requestId,part),part,null,input.reason,{kind:'file',...file});if(event)events.push(event);
    }
    const versions=Object.fromEntries(tree.topics.map(t=>{const layer=this.knowledge.get({kind:'learning-layer',id:t.id});return [t.id,{topic:this.knowledge.get({kind:'tree-topic',id:t.id})!.revision,learning:layer?.state==='active'?layer.revision:null}];}));
    const root:TreeRoot={schema:tree.schema,...(tree.writtenBy?{writtenBy:tree.writtenBy}:{}),...(tree.builtAt?{builtAt:tree.builtAt}:{}),axes:tree.axes,topicIds:tree.topics.map(t=>t.id),versions,digest:knowledgeHash(tree)};
    const saved=this.save(confirmed,input.requestId,entity,root as unknown as Record<string,unknown>,input.reason,{kind:'file',...file});if(saved)events.push(saved);
    revision=this.knowledge.get(entity)!.revision;
   }else{
    const path=input.command==='import-course'?this.convertCourse(raw):this.validatePath(raw);
    if(path.id!==input.id)throw new LibraryError('LIBRARY_ID_MISMATCH');
    for(const step of path.steps){
     const signature=knowledgeHash({kind:step.kind,refs:step.refs,sourcePart:step.sourcePart??null});
     const old=this.db.prepare('SELECT signature FROM library_step_identities WHERE path_id=? AND step_id=?').get(path.id,step.id);
     if(old&&old.signature!==signature)throw new LibraryError('LIBRARY_STEP_ID_REUSED');
     this.db.prepare('INSERT OR IGNORE INTO library_step_identities VALUES(?,?,?)').run(path.id,step.id,signature);
    }
    const event=this.save(confirmed,input.requestId,entity,path as unknown as Record<string,unknown>,input.reason,{kind:'file',...file});if(event)events.push(event);
    revision=this.knowledge.get(entity)!.revision;
   }
   this.knowledge.bindFile(entity,file,revision);
   return {actor:confirmed,changed:events.length>0,revision,events};
  });
 }
 convertCourse(raw:unknown):LibraryPath{
  try{rejectDrafts(raw);}catch{throw new LibraryError('LIBRARY_DRAFT_SCHEMA');}
  const course=CourseSchema.parse(raw),steps:LibraryStep[]=[],seen=new Set<string>();
  const read=(artifactId:string)=>{if(seen.has(artifactId))return;seen.add(artifactId);const artifact=this.artifacts.revision(artifactId).manifest;
   steps.push({id:`read-${artifactId}`,title:artifact.title,estMinutes:0,kind:'read',refs:[{artifactId}]});};
  for(const q of course.questionOrder??[]){read(q.artifactId);const question=this.artifacts.revision(q.artifactId).manifest.questions.find(x=>x.id===q.questionId);
   if(!question)throw new LibraryError('LIBRARY_REFERENCE_NOT_FOUND',[q]);
   steps.push({id:'verify-'+knowledgeHash([q.artifactId,q.questionId]).slice(0,24),title:question.title,estMinutes:0,kind:'verify',refs:[q]});}
  for(const id of [...course.sections.flatMap(s=>s.artifactIds),...course.artifactIds,...course.concepts.flatMap(c=>c.artifactIds)])read(id);
  return this.validatePath({schema:'board.path/1',id:course.id,title:course.title,steps,next:steps[0]?.id??null});
 }
 export(target:'tree'|'path',id?:string){
  const view=target==='tree'?this.tree():this.path(libraryId.parse(id)),document='tree' in view?view.tree:view.path;
  if(!document)throw new LibraryError('LIBRARY_TREE_NOT_FOUND',[],404);
  const text=JSON.stringify(document,null,1)+'\n',sha256=createHash('sha256').update(text).digest('hex');
  return {path:target==='tree'?'tutor/library/tree.json':`tutor/library/paths/${id}.json`,revision:view.revision,document,text,sha256};
 }
 resolve(input:{courseId?:string;artifactId:string;questionId?:string;revision?:string}):LibraryResolution{
  const home=this.home(input.artifactId);
  if(home.kind==='page'){
   if(input.questionId)throw new LibraryError('LIBRARY_REFERENCE_NOT_FOUND',[{artifactId:input.artifactId,questionId:input.questionId}]);
   const version=input.revision?home.page.versions.find(v=>v.sha256===input.revision):home.page.latest;
   if(!version)throw new LibraryError('LIBRARY_PAGE_REVISION_NOT_FOUND',[],404);
   return {status:'resolved',target:{kind:'page',pageId:input.artifactId,ref:{artifactId:input.artifactId},
    url:`/artifacts/${encodeURIComponent(input.artifactId)}${input.revision?`?v=${version.version}`:''}`,...(input.revision?{revision:input.revision}:{})},alternatives:[]};
  }
  const record=input.revision?this.artifacts.revision(input.artifactId,input.revision):home.record;
  if(input.questionId&&!record.manifest.questions.some(q=>q.id===input.questionId))throw new LibraryError('LIBRARY_REFERENCE_NOT_FOUND',[input]);
  const ref:ArtifactLibraryRef={artifactId:input.artifactId,...(input.questionId?{questionId:input.questionId}:{})},keep=input.revision?{revision:input.revision}:{};
  const path=input.courseId?this.knowledge.get({kind:'path',id:input.courseId}):null;
  const parsedPath=LibraryPathSchema.safeParse(path?.value);
  if(path?.state==='active'&&parsedPath.success){
   const steps=parsedPath.data.steps;
   const candidates=steps.flatMap((step,index)=>{
    const refs=artifactRefs(step.refs).filter(r=>r.artifactId===input.artifactId&&(!input.questionId||!r.questionId||r.questionId===input.questionId));if(!refs.length)return [];
    return [{index,rank:input.questionId&&refs.some(r=>r.questionId===input.questionId)?0:1,place:{kind:'path-step' as const,pathId:path.entity.id,stepId:step.id,ref,...keep}}];
   }).sort((a,b)=>a.rank-b.rank||a.index-b.index).map(s=>s.place);
   if(candidates.length)return {status:'resolved',target:candidates[0],alternatives:candidates.slice(1)};
  }
  const topics=this.data()?.topics??[],matchingTopics=topics.filter(t=>t.homeArtifactId===input.artifactId);
  const places:LibraryPlace[]=matchingTopics.map(t=>({kind:'topic',topicId:t.id,ref,...keep}));
  return places.length===1?{status:'resolved',target:places[0],alternatives:[]}:{status:places.length?'ambiguous':'unresolved',target:null,alternatives:places,reason:places.length?'Multiple topics share this transitional home.':'No accepted topic or path references the old location.'};
 }
}
