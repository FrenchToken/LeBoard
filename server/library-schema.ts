import {z} from 'zod';
import {topicPrerequisites} from '../shared/library';
export const libraryId=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/);
export function libraryQuestionRef(value:string):{artifactId:string;questionId:string}|null{
 const parts=value.split(':');
 return parts.length===2&&parts.every(part=>libraryId.safeParse(part).success)?{artifactId:parts[0],questionId:parts[1]}:null;
}
const refId=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/),text=(n:number)=>z.string().trim().min(1).max(n);
const learning=z.object({since:z.string().date(),goals:z.array(text(1500)).min(1).max(40),prerequisites:z.array(libraryId).max(100)}).strict();
const topic=z.object({id:libraryId,kind:z.enum(['topic','group']),title:text(250),axis:libraryId,parent:libraryId.nullable().optional().default(null),homeArtifactId:libraryId.nullable(),
 homeKind:z.enum(['savoir','transitional']).nullable(),aliases:z.array(refId).max(100),questionIds:z.array(z.string().max(201)).max(40).optional(),
 // #409: what to know first, on the topic itself: a prerequisite no longer needs a learning layer (« he is learning this »).
 prerequisites:z.array(libraryId).max(100).optional(),learning:learning.nullable()}).strict();
/** #409: the two places a topic names prerequisites; topicPrerequisites reads both. */
type PrereqTopic={id:string;kind:string;prerequisites?:string[];learning:{prerequisites:string[]}|null};
const FIELDS=[['prerequisites',(t:PrereqTopic)=>t.prerequisites??[]],['learning.prerequisites',(t:PrereqTopic)=>t.learning?.prerequisites??[]]] as const;
/** What is wrong in one list: a second mention, the topic itself, an id the tree lacks, a group. */
function listProblems(topics:Map<string,PrereqTopic>,t:PrereqTopic,list:readonly string[]){
 const seen=new Set<string>(),out:{id:string;why:string}[]=[];
 for(const p of list){
  if(seen.has(p))out.push({id:p,why:`"${p}" is named twice`});
  else if(p===t.id)out.push({id:p,why:`"${p}" is the topic itself`});
  else if(!topics.has(p))out.push({id:p,why:`"${p}" is not a topic of this tree`});
  else if(topics.get(p)!.kind==='group')out.push({id:p,why:`"${p}" is a group`});
  seen.add(p);
 }
 return out;
}
/** Whether a cycle of prerequisites can be reached from `start`, through both lists. */
function cycleFrom(topics:Map<string,PrereqTopic>,start:string){
 const active=new Set<string>(),done=new Set<string>();
 const walk=(id:string):boolean=>{if(active.has(id))return true;if(done.has(id))return false;active.add(id);const t=topics.get(id);
  for(const p of t?topicPrerequisites(t):[])if(topics.has(p)&&walk(p))return true;active.delete(id);done.add(id);return false;};
 return walk(start);
}
/**
 * #409: the fix for a topic's prerequisites, as the corrected lists of the fields that change: each list keeps its valid
 * ids once, in order. Printed only when the corrected tree passes the same checks for this topic (no wrong id, no cycle).
 */
function prerequisiteFix(tree:{topics:PrereqTopic[]},t:PrereqTopic){
 const topics=new Map(tree.topics.map(x=>[x.id,x]));
 const fixed=Object.fromEntries(FIELDS.map(([field,read])=>{const list=read(t),bad=listProblems(topics,t,list);
  return [field,bad.length?list.filter((p,i)=>list.indexOf(p)===i&&p!==t.id&&topics.has(p)&&topics.get(p)!.kind!=='group'):null];})) as Record<string,string[]|null>;
 const corrected:PrereqTopic={...t,...(fixed.prerequisites?{prerequisites:fixed.prerequisites}:{}),...(fixed['learning.prerequisites']&&t.learning?{learning:{...t.learning,prerequisites:fixed['learning.prerequisites']}}:{})};
 topics.set(t.id,corrected);
 const valid=FIELDS.every(([,read])=>!listProblems(topics,corrected,read(corrected)).length)&&!cycleFrom(topics,t.id);
 const lines=valid?Object.entries(fixed).filter(([,list])=>list).map(([field,list])=>` Example: ${field}: ${JSON.stringify(list).replaceAll('","','", "')} on the topic "${t.id}".`):[];
 return ` Fix: in each field named, keep only topics (kind topic) of this tree, once each, never the topic itself or a group.${lines.join('')}`;
}
export const LibraryTreeSchema=z.object({schema:z.literal('board.library-tree/1'),writtenBy:z.literal('tutor').optional(),builtAt:z.string().date().optional(),
 axes:z.array(z.object({id:libraryId,label:z.object({fr:text(250),en:text(250)}).strict(),competences:z.array(refId).max(200)}).strict()).min(1).max(50),topics:z.array(topic).max(2000),
}).strict().superRefine((tree,c)=>{
 const fail=(message:string)=>c.addIssue({code:'custom',message});
 const axes=new Set(tree.axes.map(a=>a.id)),topics=new Map(tree.topics.map(t=>[t.id,t])),aliases=new Map<string,string>();
 if(axes.size!==tree.axes.length||topics.size!==tree.topics.length)fail('Duplicate axis or topic ID.');
 for(const t of tree.topics){
  if(!axes.has(t.axis))fail('Unknown topic axis.');
  if(t.kind==='group'&&(t.homeArtifactId!==null||t.homeKind!==null||t.learning!==null||t.aliases.length||t.questionIds?.length||t.prerequisites?.length||!tree.topics.some(child=>child.parent===t.id)))fail('A group has children only, without a home, aliases, questions, prerequisites or learning layer.');
  if(t.questionIds&&new Set(t.questionIds).size!==t.questionIds.length)fail(`Topic "${t.id}": duplicate qualified question ID.`);
  for(const id of t.questionIds??[])if(!libraryQuestionRef(id))fail(`Topic "${t.id}": questionIds must use "<artifactId>:<questionId>"; received "${id}". Bare question IDs are not accepted.`);
  if(t.kind==='topic'&&(!t.homeArtifactId||!t.homeKind))fail('A topic requires its home and home kind.');
  if(t.parent&&(!topics.has(t.parent)||topics.get(t.parent)!.axis!==t.axis))fail('A parent must exist on the same axis.');
  for(const alias of t.aliases){if(aliases.has(alias)||topics.has(alias)&&alias!==t.id)fail('Ambiguous topic alias.');aliases.set(alias,t.id);}
  const seen=new Set([t.id]);let parent=t.parent;
  while(parent){if(seen.has(parent)){fail('Topic hierarchy contains a cycle.');break;}seen.add(parent);parent=topics.get(parent)?.parent??null;}
  // Each field is checked on its own and named in the refusal; the union (topicPrerequisites) is what readers see.
  const wrong=FIELDS.map(([field,read])=>[field,listProblems(topics,t,read(t))] as const).filter(([,list])=>list.length);
  if(wrong.length)fail(`Topic "${t.id}": ${wrong.map(([field,list])=>`${field}: ${list.map(item=>item.why).join(', ')}`).join('; ')}.${prerequisiteFix(tree,t)}`);
 }
 const visited=new Set<string>(),active=new Set<string>();
 // The cycle check walks the union of both lists (topicPrerequisites).
 const path:string[]=[];
 // The refusal names, for each step of the cycle, the field that holds it.
 // Every field of `from` that names `to`: a link held by both lists must leave both.
 const fieldsOf=(from:string,to:string)=>{const t=topics.get(from);return FIELDS.filter(([,read])=>t?read(t).includes(to):false).map(([field])=>field);};
 const via=(from:string,to:string)=>`${fieldsOf(from,to).join(' and ')} of "${from}"`;
 // The example removes the first link from every field that holds it, and is printed only when no cycle is left from there.
 const cut=(from:string,to:string)=>{const t=topics.get(from)!,others=new Map(topics);
  others.set(from,{...t,...(t.prerequisites?{prerequisites:t.prerequisites.filter(p=>p!==to)}:{}),...(t.learning?{learning:{...t.learning,prerequisites:t.learning.prerequisites.filter(p=>p!==to)}}:{})});
  return cycleFrom(others,from)?'':` Example: remove "${to}" from ${via(from,to)}.`;};
 const walk=(id:string)=>{if(active.has(id)){const ring=[...path.slice(path.indexOf(id)),id];
   fail(`Prerequisites contain a cycle: ${ring.join(' → ')} (${ring.slice(0,-1).map((from,i)=>`${from} → ${ring[i+1]} in ${via(from,ring[i+1])}`).join('; ')}). Fix: remove one of these links from every field named for it.${cut(ring[0],ring[1])}`);return;}if(visited.has(id))return;
  active.add(id);path.push(id);const t=topics.get(id);for(const p of t?topicPrerequisites(t):[])if(topics.has(p))walk(p);path.pop();active.delete(id);visited.add(id);};
 for(const t of tree.topics)walk(t.id);
});
export const ArtifactRefSchema=z.object({artifactId:libraryId,questionId:libraryId.optional(),blockId:libraryId.optional()}).strict();
/** #409: a path step may ref a Board HTML page, at one data-mb-step region. */
export const PageRefSchema=z.object({pageId:libraryId,step:refId.optional()}).strict();
export const LibraryRefSchema=z.union([ArtifactRefSchema,PageRefSchema]);
export const LibraryPathSchema=z.object({schema:z.literal('board.path/1'),id:libraryId,title:text(300),steps:z.array(z.object({id:refId,title:text(300),estMinutes:z.number().int().min(0).max(10000),
 kind:z.enum(['read','verify','build']),refs:z.array(LibraryRefSchema).min(1).max(100),sourcePart:text(200).optional()}).strict()).max(1000),next:refId.nullable()}).strict().superRefine((p,c)=>{
 if(new Set(p.steps.map(s=>s.id)).size!==p.steps.length)c.addIssue({code:'custom',message:'Duplicate path step ID.'});
 if(p.next!==null&&!p.steps.some(s=>s.id===p.next)||p.steps.length>0&&p.next===null)c.addIssue({code:'custom',message:'The next step must belong to the path.'});
 for(const step of p.steps)if(new Set(step.refs.map(r=>JSON.stringify(r))).size!==step.refs.length)c.addIssue({code:'custom',message:'Duplicate step reference.'});
});
const base={requestId:z.string().uuid(),expectedRevision:z.string().regex(/^[a-f0-9]{64}$/).nullable(),reason:text(500)};
const sha256=z.string().regex(/^[a-f0-9]{64}$/);
export const LibraryCommandSchema=z.discriminatedUnion('command',[
 z.object({...base,command:z.literal('import-tree'),sha256}).strict(),
 z.object({...base,command:z.literal('import-path'),id:libraryId,sha256}).strict(),
 z.object({...base,command:z.literal('import-course'),id:libraryId,sha256}).strict(),
 z.object({...base,command:z.literal('done'),pathId:libraryId,stepId:refId,pathRevision:sha256,done:z.boolean()}).strict(),
]);
export function rejectDrafts(value:unknown):void{
 if(!value||typeof value!=='object')return;
 if(!Array.isArray(value)&&typeof (value as any).schema==='string'&&(value as any).schema.endsWith('-draft'))throw Error('LIBRARY_DRAFT_SCHEMA');
 for(const child of Object.values(value))rejectDrafts(child);
}
