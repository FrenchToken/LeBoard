import {createHash, randomUUID} from 'node:crypto';
import {readFileSync, lstatSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {canonical} from './personal-agent-runtime';
import type {KnowledgeAcceptedRevision, KnowledgeActor, KnowledgeActivityEvent, KnowledgeActivityPage, KnowledgeActivityQuery, KnowledgeChangeEvent, KnowledgeChangePage, KnowledgeChangeQuery, KnowledgeChangeSource, KnowledgeEntity, KnowledgeFileDiagnostic, KnowledgeFileImport, KnowledgeWrite, KnowledgeWriteResult} from '../shared/knowledge-changes';

export class KnowledgeChangeError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 = 409) { super(code); }
}
const text=(max:number)=>z.string().trim().min(1).max(max);
const hashSchema=z.string().regex(/^[a-f0-9]{64}$/);
const identifier=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/);
export const KnowledgeEntitySchema=z.object({kind:z.enum(['theme-tree','tree-topic','path','learning-layer','addition','figure-observation','done-event']),id:identifier}).strict();
export const KnowledgeActorSchema=z.object({role:z.enum(['agent','tutor','coach']),agentName:text(180),provider:z.enum(['claude','codex','gemini']),nativeSessionId:identifier}).strict();
const fileImport=z.object({path:z.string().regex(/^(?:library\/tree\.json|tutor\/library\/tree\.json|(?:paths|tutor\/library\/paths|courses)\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}\.json)$/),sha256:hashSchema,
  pointer:z.string().max(500).refine(value=>value===''||value.startsWith('/')&&!/~(?:[^01]|$)/.test(value),'Use an RFC 6901 JSON pointer.')}).strict();
const artifactSource=z.object({kind:z.literal('artifact'),artifactId:identifier,sha256:hashSchema,
  locator:z.object({kind:z.enum(['timestamp','page','section']),value:text(200)}).strict()}).strict();
function jsonValue(value:unknown,depth=0):boolean {
  if(depth>30)return false;
  if(value===null||typeof value==='string'||typeof value==='boolean')return true;
  if(typeof value==='number')return Number.isFinite(value);
  if(Array.isArray(value))return value.every(v=>jsonValue(v,depth+1));
  return typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype&&Object.values(value).every(v=>jsonValue(v,depth+1));
}
export const KnowledgeWriteSchema=z.object({requestId:z.string().uuid(),entity:KnowledgeEntitySchema,op:z.enum(['create','update','correct','retract','done']),
  expectedRevision:hashSchema.nullable(),reason:text(500),value:z.record(z.string(),z.unknown()).optional(),import:fileImport.optional(),source:artifactSource.optional(),
}).strict().superRefine((v,c)=>{
  if(v.op==='retract'){
    if(v.value!==undefined||v.import)c.addIssue({code:'custom',message:'A retraction carries no value or import.'});
  }else if((v.value!==undefined)===(v.import!==undefined))c.addIssue({code:'custom',message:'Give one value or one attributed import.'});
  if(v.value!==undefined&&(!jsonValue(v.value)||Buffer.byteLength(canonical(v.value))>48_000))c.addIssue({code:'custom',message:'Value must be bounded JSON data.'});
  if(v.import&&v.source)c.addIssue({code:'custom',message:'An import uses its verified file as provenance.'});
  if(v.op==='done'&&v.entity.kind!=='done-event')c.addIssue({code:'custom',message:'Done applies only to a done-event entity.'});
});
const iso=z.string().datetime({offset:true}).transform(value=>new Date(value).toISOString());
export const KnowledgeChangeQuerySchema=z.object({entity:KnowledgeEntitySchema.optional(),actor:KnowledgeActorSchema.partial().strict().optional(),from:iso.optional(),to:iso.optional(),
  after:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),limit:z.number().int().min(1).max(100).default(50),
}).strict().refine(v=>!v.from||!v.to||v.from<v.to,'The time range must have from before to.');
export const KnowledgeActivityQuerySchema=z.object({
  limit:z.coerce.number().int().min(1).max(100).default(50),
  before:z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict();
type ActivityRecord=Omit<KnowledgeChangeEvent,'entity'>&{entity:KnowledgeActivityEvent['entity']};
export const knowledgeHash=(value:unknown)=>createHash('sha256').update(canonical(value)).digest('hex');
const bytesHash=(value:Buffer)=>createHash('sha256').update(value).digest('hex');
interface Binding {kind:KnowledgeEntity['kind'];id:string;path:string;pointer:string;sha256:string;revision:string}

/** Accepted content, request receipt and redacted event commit together. Files never override accepted state. */
export class KnowledgeChangeStore {
  constructor(readonly db:DatabaseSync,readonly learningRoot:string,private options:{now?:()=>string;beforeCommit?:()=>void;
    validateSource?:(source:Extract<KnowledgeChangeSource,{kind:'artifact'}>)=>void}={}){
    db.exec(`CREATE TABLE IF NOT EXISTS knowledge_entities(kind TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS knowledge_revisions(kind TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id,revision));
      CREATE TABLE IF NOT EXISTS knowledge_changes(sequence INTEGER PRIMARY KEY AUTOINCREMENT,event_id TEXT UNIQUE NOT NULL,request_id TEXT UNIQUE NOT NULL,at TEXT NOT NULL,kind TEXT NOT NULL,entity_id TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS knowledge_changes_entity ON knowledge_changes(kind,entity_id,sequence);
      CREATE INDEX IF NOT EXISTS knowledge_changes_time ON knowledge_changes(at,sequence);
      CREATE TABLE IF NOT EXISTS knowledge_write_receipts(request_id TEXT PRIMARY KEY,parameters_hash TEXT NOT NULL,actor_hash TEXT NOT NULL,result TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS knowledge_file_bindings(kind TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,pointer TEXT NOT NULL,sha256 TEXT NOT NULL,revision TEXT NOT NULL,PRIMARY KEY(kind,id));`);
  }
  private fileBytes(path:string):Buffer {
    // Only explicit import/export paths are admitted. Never follow a link into another private tree.
    const root=realpathSync(this.learningRoot);let file=root;
    for(const part of path.split('/')){file=join(file,part);if(lstatSync(file).isSymbolicLink())throw new KnowledgeChangeError('KNOWLEDGE_IMPORT_SYMLINK',400);}
    const stat=lstatSync(file);if(!stat.isFile()||stat.size>1_000_000)throw new KnowledgeChangeError('KNOWLEDGE_IMPORT_SIZE',400);
    return readFileSync(file);
  }
  imported(raw:KnowledgeFileImport,maxBytes=48_000):Record<string,unknown>{
    const input=fileImport.parse(raw);
    let bytes:Buffer;try{bytes=this.fileBytes(input.path);}catch(error){if(error instanceof KnowledgeChangeError)throw error;throw new KnowledgeChangeError('KNOWLEDGE_IMPORT_UNAVAILABLE',400);}
    if(bytesHash(bytes)!==input.sha256)throw new KnowledgeChangeError('KNOWLEDGE_IMPORT_CHANGED');
    let value:unknown;try{value=JSON.parse(bytes.toString('utf8'));}catch{throw new KnowledgeChangeError('KNOWLEDGE_IMPORT_INVALID',400);}
    if(input.pointer)for(const segment of input.pointer.slice(1).split('/')){
      const key=segment.replace(/~1/g,'/').replace(/~0/g,'~');
      if(value===null||typeof value!=='object'||!Object.hasOwn(value,key))throw new KnowledgeChangeError('KNOWLEDGE_IMPORT_POINTER',400);
      value=(value as Record<string,unknown>)[key];
    }
    if(!value||Array.isArray(value)||typeof value!=='object'||!jsonValue(value)||Buffer.byteLength(canonical(value))>maxBytes)throw new KnowledgeChangeError('KNOWLEDGE_IMPORT_VALUE',400);
    return value as Record<string,unknown>;
  }
  get(entity:KnowledgeEntity,revision?:string):KnowledgeAcceptedRevision|null{
    const e=KnowledgeEntitySchema.parse(entity);if(revision)hashSchema.parse(revision);
    const row=revision?this.db.prepare('SELECT payload FROM knowledge_revisions WHERE kind=? AND id=? AND revision=?').get(e.kind,e.id,revision):
      this.db.prepare('SELECT payload FROM knowledge_entities WHERE kind=? AND id=?').get(e.kind,e.id);
    return row?JSON.parse(row.payload as string):null;
  }
  /** Internal transport recovery only. No request payload is stored in this receipt. */
  recorded<T=KnowledgeWriteResult>(requestId:string):{parametersHash:string;result:T}|null{
    z.string().uuid().parse(requestId);const row=this.db.prepare('SELECT parameters_hash,result FROM knowledge_write_receipts WHERE request_id=?').get(requestId);
    return row?{parametersHash:row.parameters_hash as string,result:JSON.parse(row.result as string)}:null;
  }
  /** Actor comes only from the caller-confirming service. Tool arguments have no actor field. */
  write(actor:KnowledgeActor,raw:unknown):KnowledgeWriteResult{
    const input=KnowledgeWriteSchema.parse(raw);
    return this.operation(actor,input,confirmed=>this.writeInTransaction(confirmed,input));
  }
  /** A domain command can accept several related entities without publishing a partial tree. */
  operation<T>(actor:KnowledgeActor,input:{requestId:string},apply:(confirmed:KnowledgeActor)=>T):T{
    const confirmed=KnowledgeActorSchema.parse(actor);z.string().uuid().parse(input.requestId);
    const parametersHash=knowledgeHash(input),actorHash=knowledgeHash(confirmed);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const prior=this.db.prepare('SELECT parameters_hash,actor_hash,result FROM knowledge_write_receipts WHERE request_id=?').get(input.requestId);
      if(prior){
        if(prior.parameters_hash!==parametersHash||prior.actor_hash!==actorHash)throw new KnowledgeChangeError('KNOWLEDGE_REQUEST_CONFLICT');
        const result=JSON.parse(prior.result as string) as T;this.db.exec('COMMIT');return result;
      }
      const result=apply(confirmed);
      this.db.prepare('INSERT INTO knowledge_write_receipts VALUES(?,?,?,?)').run(input.requestId,parametersHash,actorHash,JSON.stringify(result));
      this.options.beforeCommit?.();this.db.exec('COMMIT');return result;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  /** Internal domain adapter entry point; the caller owns the SQLite transaction and request receipt. */
  writeInTransaction(actor:KnowledgeActor,raw:unknown,sourceOverride?:KnowledgeChangeSource):KnowledgeWriteResult{
      const confirmed=KnowledgeActorSchema.parse(actor),input=KnowledgeWriteSchema.parse(raw),current=this.get(input.entity);
      if((current?.revision??null)!==input.expectedRevision)throw new KnowledgeChangeError('KNOWLEDGE_REVISION_CONFLICT');
      if(input.op==='create'?current!==null:input.op!=='done'&&current===null)throw new KnowledgeChangeError('KNOWLEDGE_OPERATION_CONFLICT');
      if(input.source)this.options.validateSource?.(input.source);
      const value=input.op==='retract'?null:input.import?this.imported(input.import):input.value!;
      const state=input.op==='retract'?'retracted' as const:'active' as const,at=(this.options.now??(()=>new Date().toISOString()))();
      // A -> B -> A must not revive the first A's concurrency token.
      const revision=knowledgeHash({entity:input.entity,state,value,requestId:input.requestId,revisionBefore:current?.revision??null}),accepted:KnowledgeAcceptedRevision={entity:input.entity,revision,state,value,acceptedAt:at};
      const source:KnowledgeChangeSource|undefined=sourceOverride??(input.import?{kind:'file',...input.import}:input.source);
      const event:KnowledgeChangeEvent={eventId:randomUUID(),requestId:input.requestId,at,actor:confirmed,entity:input.entity,op:input.op,
        revisionBefore:current?.revision??null,revisionAfter:revision,reason:input.reason,...(source?{source}:{})};
      const result:KnowledgeWriteResult={entity:input.entity,revision,event};
      this.db.prepare('INSERT OR IGNORE INTO knowledge_revisions VALUES(?,?,?,?)').run(input.entity.kind,input.entity.id,revision,JSON.stringify(accepted));
      this.db.prepare('INSERT INTO knowledge_entities VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload').run(input.entity.kind,input.entity.id,revision,JSON.stringify(accepted));
      this.db.prepare('INSERT INTO knowledge_changes(event_id,request_id,at,kind,entity_id,payload) VALUES(?,?,?,?,?,?)').run(event.eventId,input.requestId,at,input.entity.kind,input.entity.id,JSON.stringify(event));
      if(input.import)this.bindFile(input.entity,input.import,revision);
      return result;
  }
  bindFile(entity:KnowledgeEntity,raw:KnowledgeFileImport,revision:string){
    const input=fileImport.parse(raw);
    this.db.prepare('INSERT INTO knowledge_file_bindings VALUES(?,?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET path=excluded.path,pointer=excluded.pointer,sha256=excluded.sha256,revision=excluded.revision')
      .run(entity.kind,entity.id,input.path,input.pointer,input.sha256,revision);
  }
  all(kind:KnowledgeEntity['kind']):KnowledgeAcceptedRevision[]{
    KnowledgeEntitySchema.shape.kind.parse(kind);
    return this.db.prepare('SELECT payload FROM knowledge_entities WHERE kind=? ORDER BY id').all(kind).map(row=>JSON.parse(row.payload as string));
  }
  diagnostics(entity?:KnowledgeEntity):KnowledgeFileDiagnostic[]{
    const e=entity?KnowledgeEntitySchema.parse(entity):undefined;
    const rows=(e?this.db.prepare('SELECT * FROM knowledge_file_bindings WHERE kind=? AND id=?').all(e.kind,e.id):this.db.prepare('SELECT * FROM knowledge_file_bindings ORDER BY kind,id').all()) as unknown as Binding[];
    const hashes=new Map<string,string|null>();
    return rows.flatMap(binding=>{
      const entity:KnowledgeEntity={kind:binding.kind,id:binding.id},accepted=this.get(entity);if(!accepted)return [];
      if(!hashes.has(binding.path)){let hash:string|null=null;try{hash=bytesHash(this.fileBytes(binding.path));}catch{/* Keep accepted state. */}hashes.set(binding.path,hash);}
      const observedSha256=hashes.get(binding.path)!;
      const imported=this.get(entity,binding.revision);
      const stale=imported&&(knowledgeHash({state:accepted.state,value:accepted.value})!==knowledgeHash({state:imported.state,value:imported.value}));
      const code=observedSha256===null?'KNOWLEDGE_FILE_UNAVAILABLE':observedSha256!==binding.sha256?'KNOWLEDGE_FILE_CHANGED':stale?'KNOWLEDGE_EXPORT_STALE':null;
      return code?[{code,entity,path:binding.path,pointer:binding.pointer,acceptedRevision:accepted.revision,importedRevision:binding.revision,acceptedSha256:binding.sha256,observedSha256}]:[];
    });
  }
  private activityTarget(event:ActivityRecord):string|null{
    const {kind,id}=event.entity,encoded=encodeURIComponent(id);
    if(kind==='tree-topic'||kind==='learning-layer')return `/apprendre/savoir/${encoded}`;
    if(kind==='path')return `/apprendre/savoir?path=${encoded}`;
    if(kind==='artifact')return `/bibliotheque/${encoded}`;
    if(kind==='done-event'||kind==='addition'||kind==='figure-observation'){
      // Resolve the owner from this event's immutable revision, never its cited source or latest content.
      const entity={kind,id},current=this.get(entity,event.revisionAfter);
      const value=current?.value??(event.revisionBefore?this.get(entity,event.revisionBefore)?.value:null);
      const owner=value?.[kind==='done-event'?'pathId':'artifactId'];
      if(typeof owner==='string'&&identifier.safeParse(owner).success)
        return kind==='done-event'?`/apprendre/savoir?path=${encodeURIComponent(owner)}`:`/bibliotheque/${encodeURIComponent(owner)}`;
    }
    return null;
  }
  /** UI allowlist, deliberately separate from the richer agent read and its file diagnostics. */
  activity(raw:KnowledgeActivityQuery={}):KnowledgeActivityPage{
    const q=KnowledgeActivityQuerySchema.parse(raw);
    const rows=(q.before===undefined?
      this.db.prepare('SELECT sequence,payload FROM knowledge_changes ORDER BY sequence DESC LIMIT ?').all(q.limit+1):
      this.db.prepare('SELECT sequence,payload FROM knowledge_changes WHERE sequence<? ORDER BY sequence DESC LIMIT ?').all(q.before,q.limit+1)) as {sequence:number;payload:string}[];
    const selected=rows.slice(0,q.limit),hasMore=rows.length>q.limit;
    const events=selected.map(row=>{
      const event=JSON.parse(row.payload) as ActivityRecord;
      return {eventId:event.eventId,at:event.at,actor:{role:event.actor.role,agentName:event.actor.agentName,provider:event.actor.provider},
        entity:{kind:event.entity.kind,id:event.entity.id},op:event.op,revisionAfter:event.revisionAfter,reason:event.reason,target:this.activityTarget(event)};
    });
    return {events,nextBefore:hasMore?selected.at(-1)!.sequence:null,hasMore};
  }
  changes(raw:KnowledgeChangeQuery={}):KnowledgeChangePage{
    const q=KnowledgeChangeQuerySchema.parse(raw),where=['sequence>?'],values:(string|number)[]=[q.after];
    if(q.entity){where.push('kind=?','entity_id=?');values.push(q.entity.kind,q.entity.id);}
    for(const field of ['role','agentName','provider','nativeSessionId'] as const)if(q.actor?.[field]){where.push(`json_extract(payload,'$.actor.${field}')=?`);values.push(q.actor[field]!);}
    if(q.from){where.push('at>=?');values.push(q.from);}if(q.to){where.push('at<?');values.push(q.to);}
    const rows=this.db.prepare(`SELECT sequence,payload FROM knowledge_changes WHERE ${where.join(' AND ')} ORDER BY sequence LIMIT ?`).all(...values,q.limit+1) as {sequence:number;payload:string}[];
    const current=q.entity?this.get(q.entity):null;
    const selected=rows.slice(0,q.limit);return {events:selected.map(r=>JSON.parse(r.payload)),nextAfter:selected.at(-1)?.sequence??q.after,hasMore:rows.length>q.limit,diagnostics:this.diagnostics(q.entity),
      ...(q.entity?{current:current?{entity:current.entity,revision:current.revision,state:current.state,acceptedAt:current.acceptedAt}:null}:{})};
  }
}
