import {createHash} from 'node:crypto';
import type {WorkspaceSnapshot} from '../shared/contracts';
import type {ArtifactSummary,CourseView} from '../shared/artifacts';
import type {WorkEntity,WorkEntityKind,WorkEntityRef,WorkLinkIndex,WorkLinkProvenance,WorkLinkedArtifact,WorkLinkedCourse,WorkRelation,WorkSnapshot} from '../shared/work';
import {ticketReferences} from './work-store';
import {workNavigation} from './work-projection';
import {artifactTicketText,courseTicketText,extractTicketReferences,requestTicketReferences,type ArtifactWorkText,type TicketTextResult} from './ticket-references';
import {lintKnowledge} from './knowledge-lint';
import type {LocalProject} from '../shared/work-projects';
type IndexedProject=Pick<LocalProject,'id'|'slug'|'title'|'private'|'parentId'>;
type Course=Pick<CourseView,'id'|'title'|'goal'|'summary'|'revision'|'artifactIds'|'sections'|'concepts'|'consolidation'>;
const key=(ref:WorkEntityRef)=>`${ref.kind}\0${ref.id}`;
const same=(a:WorkEntityRef,b:WorkEntityRef)=>key(a)===key(b);
const aliasKey=(kind:WorkEntityKind,ref:string)=>`${kind}\0${kind==='ticket'&&/^[^:#]+#\d+$/.test(ref)?ref.toLowerCase():ref}`;

/** Rebuildable read index. Canonical manifests, courses and request records remain the sources of truth. */
export function indexWork(work:WorkSnapshot,workspace:WorkspaceSnapshot,artifacts:ArtifactSummary[],courses:Course[],artifactText:ArtifactWorkText[]=[],citationAvailable?:(artifactId:string,sha256:string)=>boolean,localProjects:IndexedProject[]=[]):WorkSnapshot{
 const entities=new Map<string,WorkEntity>(),aliases=new Map<string,Set<string>>(),relations=new Map<string,WorkRelation>();
 const unresolved:WorkLinkIndex['unresolved']=[];
 const add=(entity:WorkEntity,refs:(string|null|undefined)[]=[]):WorkEntityRef=>{
  const k=key(entity);if(!entities.has(k)||entity.available)entities.set(k,entity);
  for(const ref of [entity.id,...refs])if(ref){const alias=aliasKey(entity.kind,ref),set=aliases.get(alias)??new Set<string>();set.add(k);aliases.set(alias,set);}
  return {kind:entity.kind,id:entity.id};
 };
 const edge=(kind:WorkRelation['kind'],from:WorkEntityRef,to:WorkEntityRef,provenance:WorkLinkProvenance)=>{
  const id=createHash('sha256').update(JSON.stringify([kind,from,to])).digest('hex').slice(0,24),old=relations.get(id);
  if(old){if(!old.provenance.some(p=>JSON.stringify(p)===JSON.stringify(provenance)))old.provenance.push(provenance);}
  else relations.set(id,{id,kind,from,to,provenance:[provenance]});return id;
 };
 const textRelations=(from:WorkEntityRef,result:TicketTextResult,provenance:WorkLinkProvenance)=>{
  for(const link of result.links)edge('subject',from,{kind:'ticket',id:link.ticketId},{...provenance,field:link.field,reference:link.reference});
  for(const link of result.unresolved)unresolved.push({from,targetKind:'ticket',reference:link.reference,reason:link.reason,provenance:{...provenance,field:link.field,reference:link.reference}});
 };
 const resolve=(kind:WorkEntityKind,refs:string[],from:WorkEntityRef,p:WorkLinkProvenance):WorkEntityRef|null=>{
  const candidates=refs.map(ref=>entities.has(key({kind,id:ref}))?new Set([key({kind,id:ref})]):aliases.get(aliasKey(kind,ref))??new Set<string>());
  const single=candidates.filter(c=>c.size===1).map(c=>[...c][0]),ids=new Set(single);
  if(ids.size===1&&candidates.every(c=>!c.size||c.has([...ids][0]))){const e=entities.get([...ids][0])!;return {kind:e.kind,id:e.id};}
  unresolved.push({from,targetKind:kind,reference:refs.join(' | '),reason:ids.size?'conflicting':candidates.some(c=>c.size>1)?'ambiguous':'missing',provenance:p});return null;
 };
 for(const t of work.tickets)add({kind:'ticket',id:t.ticket.id,label:t.ticket.title,url:t.ticket.url,available:workspace.tickets.some(v=>v.id===t.ticket.id)},ticketReferences(t.ticket));
 for(const s of work.sessions)add({kind:'session',id:s.sessionId,label:s.name,url:null,available:true});
 for(const p of workspace.projects??[]){
  const path=p.url.match(/github\.com\/(?:orgs\/)?([^/]+)\/projects\/(\d+)/);
  add({kind:'project',id:`github-project:${p.id}`,label:p.title,url:p.url,available:p.available},[p.id,p.url,p.title,path?`${path[1]}/projects/${path[2]}`:null]);
 }
 for(const t of workspace.tickets)if(t.repository)add({kind:'project',id:`repository:${t.repository}`,label:t.repository,url:`https://github.com/${t.repository}`,available:true},[t.repository,`https://github.com/${t.repository}`]);
 for(const s of workspace.sessions)if(s.project)add({kind:'project',id:`workspace:${s.project.id}`,label:s.project.name,url:null,available:true},[s.project.id,s.project.name,s.project.root]);
 // #339: Board-owned projects, their parent and their local tasks. A private project's name stays out of the index.
 const local=new Map(localProjects.map(p=>[p.id,p]));
 for(const p of localProjects)add({kind:'project',id:p.id,label:p.private?'Private project':p.title,url:`/projects/${encodeURIComponent(p.slug)}`,available:true},[p.slug]);
 const store=(sourceId:string,field:string):WorkLinkProvenance=>({source:'project-store',sourceId,revision:null,field,observedAt:work.observedAt,attributedBy:null});
 for(const p of localProjects)if(p.parentId&&local.has(p.parentId))edge('parent',{kind:'project',id:p.id},{kind:'project',id:p.parentId},store(p.id,'parentId'));
 for(const t of workspace.tickets)if(t.source==='local'&&t.localProjectId&&local.has(t.localProjectId)){
  const ref={kind:'ticket' as const,id:t.id};
  if(!entities.has(key(ref)))add({...ref,label:local.get(t.localProjectId)!.private?'Private task':t.title,url:null,available:true});
  edge('in-project',ref,{kind:'project',id:t.localProjectId},store(t.id,'localProjectId'));
 }
 for(const a of artifacts)add({kind:'artifact',id:a.id,label:a.title,url:`/bibliotheque/${encodeURIComponent(a.id)}`,available:true},[a.externalUrl,a.origin?.url]);
 for(const c of courses){
  add({kind:'course',id:c.id,label:c.title,url:`/cours/${encodeURIComponent(c.id)}`,available:true});
  for(const concept of c.concepts)add({kind:'concept',id:concept.id.startsWith(c.id+'.')?concept.id:`${c.id}.${concept.id}`,label:concept.title,url:`/cours/${encodeURIComponent(c.id)}`,available:true},[concept.id]);
 }
 for(const a of artifacts)for(const concept of a.conceptIds)if(!aliases.has(aliasKey('concept',concept)))add({kind:'concept',id:concept,label:concept,url:null,available:false});
 for(const a of artifacts){
  const from:WorkEntityRef={kind:'artifact',id:a.id};
  const provenance=(field:string):WorkLinkProvenance=>({source:'artifact-manifest',sourceId:a.id,revision:a.revision,field,observedAt:a.registeredAt,attributedBy:null});
  const fields=artifactText.find(s=>s.id===a.id&&s.revision===a.revision)?.fields??artifactTicketText(a);
  textRelations(from,extractTicketReferences(fields,workspace.tickets),provenance(''));
  if(a.creator){const id=`${a.creator.provider}:${a.creator.nativeId}`,known=entities.get(key({kind:'session',id}));edge('author',from,add(known??{kind:'session',id,label:id,url:null,available:false}),provenance('creator'));}
  a.links.forEach((link,i)=>{
   const p=provenance(`links[${i}]`),kind=link.kind as WorkEntityKind;
   if(kind==='pull-request'){
    const url=[link.url,link.id].find(v=>v&&/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(v));
    if(url)edge('subject',from,add({kind,id:url,label:link.label,url,available:true},[link.id]),p);
    else unresolved.push({from,targetKind:kind,reference:link.id,reason:'missing',provenance:p});
   }else{
    const target=resolve(kind,[link.id,...link.url?[link.url]:[]],from,p);if(target)edge('subject',from,target,p);
   }
  });
  for(const concept of a.conceptIds){const p=provenance('conceptIds'),target=resolve('concept',[concept],from,p);if(target)edge('subject',from,target,p);}
  for(const [i,addition] of (a.additions??[]).entries())if(addition.source.artifactId){
   const p=provenance(`additions[${i}].source`),target=resolve('artifact',[addition.source.artifactId],from,p);if(target)edge('subject',from,target,p);
  }
  // courseIds is derived by the artifact API. Only the authored courseId is a manifest claim.
  if(a.courseId){const target=resolve('course',[a.courseId],from,provenance('courseId'));if(target)edge('in-course',from,target,provenance('courseId'));}
 }
 for(const c of courses){
  textRelations({kind:'course',id:c.id},extractTicketReferences(courseTicketText(c),workspace.tickets),{source:'course-document',sourceId:c.id,revision:c.revision,field:'',observedAt:work.observedAt,attributedBy:null});
  for(const [i,reference] of (c.consolidation?.sources??[]).entries())if(aliases.has(aliasKey('artifact',reference))){
   const from:WorkEntityRef={kind:'course',id:c.id},p:WorkLinkProvenance={source:'course-document',sourceId:c.id,revision:c.revision,field:`consolidation.sources[${i}]`,observedAt:work.observedAt,attributedBy:null,reference};
   const target=resolve('artifact',[reference],from,p);if(target)edge('subject',from,target,p);
  }
  const refs=[...c.artifactIds.map(id=>({id,field:'artifactIds'})),...c.sections.flatMap((s,i)=>s.artifactIds.map(id=>({id,field:`sections[${i}].artifactIds`}))),...c.concepts.flatMap((s,i)=>s.artifactIds.map(id=>({id,field:`concepts[${i}].artifactIds`})))];
  for(const ref of refs){const p:WorkLinkProvenance={source:'course-document',sourceId:c.id,revision:c.revision,field:ref.field,observedAt:work.observedAt,attributedBy:null},from:WorkEntityRef={kind:'course',id:c.id};
   const artifact=resolve('artifact',[ref.id],from,p);if(artifact)edge('in-course',artifact,from,p);
  }
 }
 for(const t of work.tickets)for(const r of t.requests){
  const question=add({kind:'question',id:r.id,label:r.title,url:`/inbox/${encodeURIComponent(r.id)}`,available:true}),original=workspace.inputRequests?.find(q=>q.id===r.id);
  const p:WorkLinkProvenance={source:'question-metadata',sourceId:r.id,revision:original?String(original.revision):null,field:'document.ticket.ticket',observedAt:original?.evidence.observedAt??r.askedAt,attributedBy:r.sessionId};
  for(const proof of r.ticketEvidence??[{field:'document.ticket.ticket',reference:t.ticket.id}])edge('subject',question,{kind:'ticket',id:t.ticket.id},{...p,field:proof.field,reference:proof.reference});
  const author=entities.get(key({kind:'session',id:r.sessionId}))??{kind:'session' as const,id:r.sessionId,label:r.authorName,url:null,available:false};
  edge('author',question,add(author),{...p,field:'asker.sessionId'});
 }
 for(const r of workspace.inputRequests??[])if(!r.disposition?.deletedAt){
  const missing=requestTicketReferences(r,workspace.tickets).unresolved;if(!missing.length)continue;
  const from=add({kind:'question',id:r.id,label:r.document?.title??r.text,url:`/inbox/${encodeURIComponent(r.id)}`,available:true});
  for(const link of missing)unresolved.push({from,targetKind:'ticket',reference:link.reference,reason:link.reason,provenance:{source:'question-metadata',sourceId:r.id,revision:String(r.revision),field:link.field,reference:link.reference,observedAt:r.evidence.observedAt,attributedBy:r.asker.sessionId}});
 }
 const index:WorkLinkIndex={entities:[...entities.values()],relations:[...relations.values()],unresolved};
 index.lint=lintKnowledge(artifacts,index,citationAvailable);
 const artifactsById=new Map(artifacts.map(a=>[a.id,a]));
 const byTarget=new Map<string,Map<string,WorkRelation[]>>(),memberships=new Map<string,WorkRelation[]>();
 for(const relation of index.relations)if(relation.from.kind==='artifact'){
  const target=byTarget.get(key(relation.to))??new Map<string,WorkRelation[]>(),edges=target.get(relation.from.id)??[];
  edges.push(relation);target.set(relation.from.id,edges);byTarget.set(key(relation.to),target);
  if(relation.kind==='in-course'){const existing=memberships.get(relation.from.id)??[];existing.push(relation);memberships.set(relation.from.id,existing);}
 }
 const linkedArtifact=(a:ArtifactSummary,edges:WorkRelation[]):WorkLinkedArtifact=>{
  const author=a.creator?`${a.creator.provider}:${a.creator.nativeId}`:null;
  return {id:a.id,title:a.title,kind:a.kind,format:a.format,summary:a.summary,revision:a.revision,creator:a.creator,author:author?{sessionId:author,name:entities.get(key({kind:'session',id:author}))?.label??author}:null,
   relationIds:edges.map(e=>e.id),courseIds:(memberships.get(a.id)??[]).map(r=>r.to.id)};
 };
 const forTarget=(target:WorkEntityRef)=>[...byTarget.get(key(target))??[]].flatMap(([id,edges])=>{const artifact=artifactsById.get(id);return artifact?[linkedArtifact(artifact,edges)]:[];});
 const workTickets=work.tickets.map(t=>{
  const linked=forTarget({kind:'ticket',id:t.ticket.id});
  const linkedCourses:WorkLinkedCourse[]=courses.flatMap(c=>{
   const via=linked.filter(a=>a.courseIds.includes(c.id)),direct=index.relations.filter(r=>r.kind==='subject'&&r.from.kind==='course'&&r.from.id===c.id&&r.to.kind==='ticket'&&r.to.id===t.ticket.id);if(!via.length&&!direct.length)return [];
   const membershipEdges=via.flatMap(a=>(memberships.get(a.id)??[]).filter(r=>r.to.id===c.id));
   return [{id:c.id,title:c.title,revision:c.revision,viaArtifactIds:via.map(a=>a.id),relationIds:[...new Set([...direct.map(r=>r.id),...via.flatMap(a=>a.relationIds),...membershipEdges.map(r=>r.id)])]}];
  });
  return {...t,artifacts:linked,courses:linkedCourses};
 });
 const sessionViews=[...work.sessions];
 for(const entity of index.entities.filter(e=>e.kind==='session'))if(!sessionViews.some(s=>s.sessionId===entity.id)){
  const identity={sessionId:entity.id,name:entity.label,provider:entity.id.startsWith('claude:')?'claude' as const:entity.id.startsWith('codex:')?'codex' as const:'other' as const};
  sessionViews.push({...identity,parent:null,root:identity,navigation:workNavigation(entity.id),tickets:[],artifacts:[]});
 }
 return {...work,index,tickets:workTickets,sessions:sessionViews.map(s=>({...s,artifacts:forTarget({kind:'session',id:s.sessionId})})),warnings:[...work.warnings,...artifactText.flatMap(s=>s.problems.map(p=>`${s.id}: ${p}`)),...(unresolved.length?[`${unresolved.length} link reference(s) remain unresolved; inspect index.unresolved.`]:[])]};
}

/** #339: a local project and every sub-project under it, through the index's `parent` relations. */
export function projectTree(index:WorkLinkIndex,id:string):string[]{
 const ids=[id];
 for(let i=0;i<ids.length;i++)for(const r of index.relations)if(r.kind==='parent'&&r.to.id===ids[i]&&!ids.includes(r.from.id))ids.push(r.from.id);
 return ids;
}
export function workEntityView(work:WorkSnapshot,kind:'artifact'|'course'|'project',id:string){
 const entity=work.index.entities.find(e=>e.kind===kind&&e.id===id);if(!entity)return null;
 const relations=work.index.relations.filter(r=>same(r.from,entity)||same(r.to,entity));
 // #339: a local project's view lists the tasks of its whole tree, each with the project it sits in.
 const tree=kind==='project'?projectTree(work.index,id):[];
 const tasks=work.index.relations.filter(r=>r.kind==='in-project'&&tree.includes(r.to.id)).flatMap(r=>{
  const task=work.index.entities.find(e=>same(e,r.from));return task?[{...task,projectId:r.to.id,relationId:r.id}]:[];
 });
 return {observedAt:work.observedAt,entity,relations,entities:work.index.entities.filter(e=>same(e,entity)||relations.some(r=>same(r.from,e)||same(r.to,e))),
  ...(kind==='project'?{subProjects:tree.slice(1),tasks}:{}),
  tickets:work.tickets.flatMap(t=>{
   const artifact=kind==='artifact'?t.artifacts.find(a=>a.id===id):null,course=kind==='course'?t.courses.find(c=>c.id===id):null;
   return artifact||course?[{ticket:t.ticket,viaArtifactIds:artifact?[artifact.id]:course!.viaArtifactIds,relationIds:artifact?.relationIds??course!.relationIds}]:[];
  }),unresolved:work.index.unresolved.filter(r=>same(r.from,entity))};
}
