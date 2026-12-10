import { matrixValues } from '../shared/attention-matrix';
import { configuredLearningRoot } from './config';
import { boardTimezone } from '../shared/board-settings';
import { PAGE_PURPOSES } from '../shared/pages';
import { StatusInputSchema } from './artifact-status-schema';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, lstatSync, readdirSync, realpathSync, copyFileSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { readdir as readdirAsync, lstat as lstatAsync, readFile as readFileAsync, realpath as realpathAsync } from 'node:fs/promises';
import { join, resolve, sep, extname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { parse as parseToml } from 'smol-toml';
import type { Runtime } from './config';
import type { ArtifactManifest, ArtifactOrigin, ArtifactSourceVersion, ArtifactQuestion, ArtifactSummary, ArtifactDetail, ArtifactDraft, ArtifactAttempt, ArtifactReview, ArtifactAnswerDelivery, CourseDocument, CourseView, CoursesSnapshot } from '../shared/artifacts';
import { artifactResponseRoute, canRetryArtifactDelivery } from './artifact-routing';
import { AID_STAGES, documentPath, projectNativeAids, validateNativeDocument } from './native-documents';
import type { AidStage, QuestionAidState, ArtifactCitationResolution } from '../shared/artifacts';
import type { NativeDocument } from '../shared/native-documents';
import {artifactTicketText,type ArtifactWorkText} from './ticket-references';
import {LibraryPathSchema} from './library-schema';
import {artifactRefs,type LibraryPath} from '../shared/library';

export class ArtifactError extends Error { constructor(readonly code:string,readonly status:400|404|409=409){super(code);} }
const text=(max:number)=>z.string().trim().min(1).max(max);
export const artifactId=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const filePath=z.string().min(1).max(240).refine(p=>!p.includes('\\')&&!p.startsWith('/')&&!p.split('/').some(s=>!s||s==='.'||s==='..'));
const httpUrl=z.string().max(2000).url().refine(v=>{const u=new URL(v);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password;});
export const ArtifactOriginSchema=z.discriminatedUnion('kind',[z.object({kind:z.literal('external'),url:httpUrl.optional()}).strict(),z.object({kind:z.literal('work')}).strict()]);
export const ArtifactSourceSchema=z.object({key:text(2000),sha256:digest,file:filePath}).strict().superRefine((v,c)=>{
  if(!new RegExp('^versions/'+v.sha256+'\\.[a-z0-9]+$').test(v.file))c.addIssue({code:'custom',message:'Source file must be versions/<sha256>.<extension>.'});
});
const additionTime=z.string().datetime({offset:true}).refine(value=>Date.parse(value)<=Date.now()+5*60_000,'Addition timestamps cannot be more than five minutes in the future.');
const SourceLocatorSchema=z.object({kind:z.enum(['timestamp','page','section']),value:text(200)}).strict();
export const ArtifactCitationSchema=z.object({artifactId,sha256:digest,locator:SourceLocatorSchema}).strict();
const AdditionRefSchema=z.object({artifactId,additionId:artifactId}).strict();
const ArtifactContradictionSchema=z.object({id:artifactId,additionId:artifactId,at:additionTime,reason:text(500),source:ArtifactCitationSchema,
  status:z.enum(['open','resolved']),resolution:text(500).optional(),resolvedAt:additionTime.optional()}).strict().superRefine((v,c)=>{
    if(v.status==='resolved'&&(!v.resolution||!v.resolvedAt||Date.parse(v.resolvedAt)<Date.parse(v.at)))c.addIssue({code:'custom',message:'Resolved contradictions require a reason and resolution time.'});
    if(v.status==='open'&&(v.resolution||v.resolvedAt))c.addIssue({code:'custom',message:'Open contradictions cannot carry resolution fields.'});
  });
const ArtifactAdditionSchema=z.object({
  id:artifactId,at:additionTime,title:text(180),blockId:artifactId,
  source:z.object({kind:z.enum(['work-session','video','paper','other']),date:z.string().date(),label:text(180),nativeId:z.string().optional(),artifactId:artifactId.optional(),sha256:digest.optional(),locator:SourceLocatorSchema.optional()}).strict(),
  change:z.object({kind:z.enum(['corrected','retracted']),at:additionTime,reason:text(500),source:ArtifactCitationSchema.optional()}).strict().optional(),
  supersedes:AdditionRefSchema.optional(),supersededBy:AdditionRefSchema.optional(),
}).strict();
export const ArtifactManifestSchema=z.object({
  importance:z.enum(['important','not-important']).optional(),learning:z.enum(['high','low']).optional(),
  initiative:z.enum(['asked','pushed']).optional(),
  status:StatusInputSchema.optional(),
  schema:z.literal('master-board.artifact/1'),id:artifactId,title:text(180),kind:z.enum(['course','explanation','strategy','research','demo']),summary:z.string().max(3000),
  entry:filePath.optional(),document:documentPath.optional(),externalUrl:httpUrl.optional(),creator:z.object({provider:z.enum(['claude','codex','gemini']),nativeId:z.string().uuid()}).strict().nullable(),
  links:z.array(z.object({kind:z.enum(['project','ticket','pull-request','concept','artifact']),id:text(250),label:text(180),url:httpUrl.optional()}).strict()).max(40),
  context:z.enum(['work','study']).optional(),courseId:artifactId.optional(),conceptIds:z.array(artifactId).max(60),
  origin:ArtifactOriginSchema.optional(),
  project:z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/).optional(),purpose:z.enum(PAGE_PURPOSES).optional(),
  source:ArtifactSourceSchema.optional(),
  questions:z.array(z.object({id:artifactId,title:text(180),prompt:text(4000),context:z.string().max(6000).optional(),purpose:z.enum(['practice','decision']),
    intent:z.enum(['understanding','participation','design','clarification']),taskId:artifactId,capabilityId:text(180).optional(),revealPolicy:z.enum(['review-only','after-attempt']),reference:z.string().max(8000).optional(),recipient:z.enum(['author','review']).optional(),
    guidance:z.object({hint1:text(8000),hint2:text(8000),solution:text(16000)}).strict().optional(),pretest:z.literal(true).optional()}).strict()).max(40),
  additions:z.array(ArtifactAdditionSchema).max(100).optional(),
  contradictions:z.array(ArtifactContradictionSchema).max(100).optional(),
}).strict().superRefine((v,c)=>{
  if(!v.entry&&!v.document&&!v.externalUrl)c.addIssue({code:'custom',message:'A document, original entry or external URL is required.'});
  if(new Set(v.questions.map(q=>q.id)).size!==v.questions.length)c.addIssue({code:'custom',message:'Duplicate question ID.'});
  if(v.additions?.length&&!v.document)c.addIssue({code:'custom',message:'Additions require a native document.'});
  if(new Set(v.additions?.map(a=>a.id)).size!==(v.additions?.length??0))c.addIssue({code:'custom',message:'Duplicate addition ID.'});
  if(v.source&&(v.origin?.kind!=='external'||!v.origin.url))c.addIssue({code:'custom',message:'A retained source requires an external origin URL.'});
  if(new Set(v.contradictions?.map(x=>x.id)).size!==(v.contradictions?.length??0))c.addIssue({code:'custom',message:'Duplicate contradiction ID.'});
});
export const CourseSchema=z.object({schema:z.literal('master-board.course/1'),id:artifactId,title:text(180),goal:text(2000),summary:text(8000),
  concepts:z.array(z.object({id:artifactId,title:text(180),summary:text(3000),parentId:artifactId.nullable(),relatedIds:z.array(artifactId).max(30),prerequisiteIds:z.array(artifactId).max(30),artifactIds:z.array(artifactId).max(60)}).strict()).max(100),
  sections:z.array(z.object({id:artifactId,title:text(180),summary:text(6000),conceptIds:z.array(artifactId).max(50),artifactIds:z.array(artifactId).max(60)}).strict()).max(60),
  artifactIds:z.array(artifactId).max(100),consolidation:z.object({at:z.string().datetime(),note:text(3000),sources:z.array(text(500)).max(80)}).strict().nullable(),
  questionOrder:z.array(z.object({artifactId,questionId:artifactId}).strict()).max(1000).optional(),
}).strict().superRefine((v,c)=>{
  const nodes=new Map(v.concepts.map(n=>[n.id,n]));
  const fail=(message:string)=>c.addIssue({code:'custom',message});
  if(nodes.size!==v.concepts.length||new Set(v.sections.map(s=>s.id)).size!==v.sections.length)fail('Duplicate concept or section ID. Consolidate existing nodes.');
  if(new Set(v.concepts.map(n=>n.title.trim().toLocaleLowerCase())).size!==v.concepts.length)fail('Duplicate concept title. Reuse the existing concept.');
  if(new Set(v.sections.map(n=>n.title.trim().toLocaleLowerCase())).size!==v.sections.length)fail('Duplicate section title. Extend the existing section.');
  for(const n of v.concepts){
    for(const id of [...n.relatedIds,...n.prerequisiteIds,...(n.parentId?[n.parentId]:[])])if(!nodes.has(id)||id===n.id)fail('Invalid concept relationship.');
    const seen=new Set([n.id]);let parent=n.parentId;
    while(parent){if(seen.has(parent)){fail('Concept hierarchy contains a cycle.');break;}seen.add(parent);parent=nodes.get(parent)?.parentId??null;}
  }
  const checked=new Set<string>(),visiting=new Set<string>();
  const walk=(id:string)=>{if(visiting.has(id)){fail('Prerequisites contain a cycle.');return;}if(checked.has(id))return;visiting.add(id);
    for(const p of nodes.get(id)?.prerequisiteIds??[])walk(p);visiting.delete(id);checked.add(id);};
  for(const id of nodes.keys())walk(id);
  for(const s of v.sections)for(const id of s.conceptIds)if(!nodes.has(id))fail('Section references an unknown concept.');
  if(new Set((v.questionOrder??[]).map(x=>JSON.stringify([x.artifactId,x.questionId]))).size!==(v.questionOrder??[]).length)fail('Duplicate ordered question.');
});
export const hashArtifact=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
// Optional semantic fields join the fingerprint only when present, so earlier questions keep theirs.
export const questionRevision=(q:ArtifactQuestion)=>hashArtifact([q.id,q.prompt,q.context??null,q.reference??null,q.purpose,q.intent,q.taskId,q.capabilityId??null,q.revealPolicy,...(q.guidance?[q.guidance]:[]),...(q.pretest?[{pretest:true}]:[])]);
/**
 * The only text a pre-test card or assistant context ever shows for a completed review. A reviewer's
 * free text, even when it returns `ungraded`, cannot be guaranteed free of a verdict or of the answer.
 */
export const PRETEST_NEUTRAL_FEEDBACK='Réponse enregistrée. Le cours y répond juste en dessous.';
const now=()=>new Date().toISOString();
const parse=<T>(row:any):T=>JSON.parse(row.payload);
interface RevisionRow { manifest:ArtifactManifest; files:{path:string;hash:string;size:number}[]; warnings:string[];registeredAt:string }
interface CourseMembership {id:string;artifacts:Set<string>;acceptedPath?:boolean}
export const ARTIFACT_MIMES:Record<string,string>={'.pdf':'application/pdf','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav','.vtt':'text/vtt; charset=utf-8','.woff':'font/woff','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8','.md':'text/markdown; charset=utf-8'};

export class ArtifactStore {
  contentOrigin:string|null=null;
  private workTextCache=new Map<string,ArtifactWorkText>();
  constructor(readonly db:DatabaseSync,readonly runtime:Runtime){
    db.exec(`CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,revision TEXT NOT NULL,registered_at TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_revisions(artifact_id TEXT NOT NULL,revision TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(artifact_id,revision));
      CREATE TABLE IF NOT EXISTS artifact_preferences(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_origins(artifact_id TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_drafts(artifact_id TEXT,revision TEXT,question_id TEXT,payload TEXT NOT NULL,PRIMARY KEY(artifact_id,revision,question_id));
      CREATE TABLE IF NOT EXISTS artifact_attempts(id TEXT PRIMARY KEY,artifact_id TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_reviews(id TEXT PRIMARY KEY,artifact_id TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_answer_deliveries(attempt_id TEXT PRIMARY KEY,artifact_id TEXT NOT NULL,payload TEXT NOT NULL,owner_pid INTEGER);
      CREATE TABLE IF NOT EXISTS artifact_help(artifact_id TEXT,revision TEXT,question_id TEXT,request_id TEXT PRIMARY KEY,created_at TEXT);
      CREATE TABLE IF NOT EXISTS artifact_aids(artifact_id TEXT,question_id TEXT,question_revision TEXT,task_id TEXT,payload TEXT NOT NULL,PRIMARY KEY(artifact_id,question_id,question_revision));
      CREATE TABLE IF NOT EXISTS artifact_aid_reviews(attempt_id TEXT PRIMARY KEY,review_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_operations(id TEXT PRIMARY KEY,hash TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_run_writes(run_id TEXT NOT NULL,artifact_id TEXT NOT NULL,revision TEXT NOT NULL,recorded_at TEXT NOT NULL,changed INTEGER NOT NULL,PRIMARY KEY(run_id,artifact_id,revision));
      CREATE TABLE IF NOT EXISTS artifact_deletions(artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id),deleted_at TEXT NOT NULL,deleted_by TEXT NOT NULL,reason TEXT);
      CREATE TABLE IF NOT EXISTS artifact_deletion_log(id TEXT PRIMARY KEY,artifact_id TEXT NOT NULL REFERENCES artifacts(id),action TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL,reason TEXT);`);
  }
  private tx<T>(fn:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const v=fn();this.db.exec('COMMIT');return v;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  private operation<T>(id:string,input:unknown,fn:()=>T):T{
    const hash=hashArtifact(input),r=this.db.prepare('SELECT hash,payload FROM artifact_operations WHERE id=?').get(id) as any;
    if(r){if(r.hash!==hash)throw new ArtifactError('ARTIFACT_OPERATION_CONFLICT');return parse<T>(r);}
    const value=fn();this.db.prepare('INSERT INTO artifact_operations VALUES(?,?,?)').run(id,hash,JSON.stringify(value));return value;
  }
  revision(id:string,revision?:string):RevisionRow&{revision:string}{
    artifactId.parse(id);const r=revision?this.db.prepare('SELECT revision,payload FROM artifact_revisions WHERE artifact_id=? AND revision=?').get(id,digest.parse(revision)):
      this.db.prepare('SELECT revision,payload FROM artifacts WHERE id=?').get(id);
    if(!r)throw new ArtifactError('ARTIFACT_NOT_FOUND',404);return {...parse<RevisionRow>(r),revision:(r as any).revision};
  }
  /**
   * runId is the Board role run that made this registration (from the role process environment).
   * It is stored beside the revision, never in the manifest; registrations without it stay "not recorded".
   */
  /** `teachesChecked`: only board_document (server/native-document-tool.ts) checks heading teaches against the Library (#409). */
  /** #608: called before any new revision of `id` is registered (the owner's draft becomes his revision first). */
  beforeRegister?:(id:string)=>void;
  register(raw:unknown,bundle?:string,expectedRevision?:string,runId?:string|null,options:{teachesChecked?:boolean}={}){
    if(expectedRevision!==undefined)digest.parse(expectedRevision);
    if(runId)z.string().uuid().parse(runId);
    const manifest=ArtifactManifestSchema.parse(raw),files:RevisionRow['files']=[],warnings:string[]=[];
    this.beforeRegister?.(manifest.id);
    // #600 review: a deleted document takes no new revision; restore it first (board_delete restore).
    if(this.isDeleted(manifest.id))throw new ArtifactError('ARTIFACT_DELETED',409);
    if(manifest.project && this.runtime.config.projects && manifest.project !== 'none' && !this.runtime.config.projects.some(project => project.id === manifest.project)) throw new ArtifactError('ARTIFACT_PROJECT_UNKNOWN',400);
    if(manifest.questions.length&&!manifest.context)warnings.push('Question context is not declared. Legacy practice uses a separate review; responses are not sent to an author automatically.');
    if(manifest.questions.some(q=>artifactResponseRoute(manifest,q).recipient==='author')&&!manifest.creator)warnings.push('The response recipient is the author, but no author identity is recorded. Answers can be saved, not delivered.');
    let source:string|undefined,total=0;
    if(manifest.entry||manifest.document||manifest.source){
      if(!bundle)throw new ArtifactError('ARTIFACT_BUNDLE_REQUIRED',400);
      if(lstatSync(bundle).isSymbolicLink())throw new ArtifactError('ARTIFACT_SYMLINK',400);
      source=realpathSync(bundle);
      const visit=(dir:string,prefix='',depth=0)=>{
        if(depth>8)throw new ArtifactError('ARTIFACT_BUNDLE_TOO_DEEP',400);
        for(const e of readdirSync(dir,{withFileTypes:true})){
          const name=prefix+e.name,p=join(dir,e.name);if(e.name.startsWith('.'))continue;
          if(e.isSymbolicLink())throw new ArtifactError('ARTIFACT_SYMLINK',400);
          if(e.isDirectory()){visit(p,name+'/',depth+1);continue;}
          if(!e.isFile()||!ARTIFACT_MIMES[extname(name)])continue;
          filePath.parse(name);const bytes=readFileSync(p);total+=bytes.length;
          if(total>150*1024*1024||files.length>=600)throw new ArtifactError('ARTIFACT_BUNDLE_TOO_LARGE',400);
          files.push({path:name,hash:createHash('sha256').update(bytes).digest('hex'),size:bytes.length});
          if(!manifest.document&&/\.(html|css|js)$/.test(name)&&/(?:src|href)\s*=\s*["']https?:|@import\s|url\(\s*["']?https?:/.test(bytes.toString('utf8')))warnings.push('External resources are blocked in the local reader.');
        }
      };visit(source);files.sort((a,b)=>a.path.localeCompare(b.path));
      if(manifest.source&&files.find(f=>f.path===manifest.source!.file)?.hash!==manifest.source.sha256)throw new ArtifactError('ARTIFACT_SOURCE_HASH_MISMATCH',400);
      if(manifest.entry&&!files.some(f=>f.path===manifest.entry))throw new ArtifactError('ARTIFACT_ENTRY_MISSING',400);
      if(manifest.document){
        const file=files.find(f=>f.path===manifest.document);
        if(!file||file.size>2*1024*1024||extname(file.path)!=='.json')throw new ArtifactError('ARTIFACT_INVALID_DOCUMENT',400);
        let doc:NativeDocument;
        try{doc=validateNativeDocument(JSON.parse(readFileSync(join(source,manifest.document),'utf8')),new Set(files.map(f=>f.path)),new Set(manifest.questions.map(q=>q.id)));
          if(doc.blocks.some(b=>b.type==='aid'&&!manifest.questions.find(q=>q.id===b.questionId)?.guidance))throw new Error('Missing aid content');}
        catch{throw new ArtifactError('ARTIFACT_INVALID_DOCUMENT',400);}
        // #409: a heading that teaches is checked and stamped by board_document only; another writer cannot skip that check.
        if(!options.teachesChecked&&doc.blocks.some(b=>b.type==='heading'&&((b as {teaches?:unknown}).teaches!==undefined||(b as {teachesTopics?:unknown}).teachesTopics!==undefined)))throw new ArtifactError('ARTIFACT_TEACHES_UNCHECKED',400);
        const blockIds=new Set(doc.blocks.map(b=>b.id));
        if(manifest.additions?.some(a=>a.change?.kind!=='retracted'&&!blockIds.has(a.blockId)))throw new ArtifactError('ARTIFACT_ADDITION_BLOCK_NOT_FOUND',400);
        const protectedBlockIds=new Set(doc.blocks.filter(b=>b.type==='aid'||b.requiresFeedbackFor!==undefined).map(b=>b.id));
        if(manifest.additions?.some(a=>a.change?.kind!=='retracted'&&protectedBlockIds.has(a.blockId)))throw new ArtifactError('ARTIFACT_ADDITION_BLOCK_PROTECTED',400);
      }else warnings.push('Original page fields are separate from the saved Board response unless the page supports the Board bridge.');
    }
    const revision=hashArtifact({manifest,files}),dest=join(this.runtime.dataDir,'artifacts','bundles',manifest.id,revision);
    if(source&&!existsSync(dest)){
      const stage=dest+'.'+randomUUID()+'.pending';mkdirSync(stage,{recursive:true,mode:0o700});
      for(const f of files){const p=join(stage,f.path);mkdirSync(resolve(p,'..'),{recursive:true,mode:0o700});copyFileSync(join(source,f.path),p);
        if(createHash('sha256').update(readFileSync(p)).digest('hex')!==f.hash)throw new ArtifactError('ARTIFACT_SOURCE_CHANGED');}
      mkdirSync(resolve(dest,'..'),{recursive:true,mode:0o700});renameSync(stage,dest);
    }
    this.tx(()=>{
      const previous=this.db.prepare('SELECT revision,payload FROM artifacts WHERE id=?').get(manifest.id) as {revision:string;payload:string}|undefined;
      const oldCourseId=previous?parse<RevisionRow>(previous).manifest.courseId:undefined;
      if(oldCourseId!==manifest.courseId&&this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='knowledge_entities'").get()){
        for(const id of [oldCourseId,manifest.courseId])if(id&&this.db.prepare("SELECT 1 FROM knowledge_entities WHERE kind='path' AND id=? AND json_extract(payload,'$.state')='active' AND json_extract(payload,'$.value.schema')='board.path/1'").get(id))
          throw new ArtifactError('ARTIFACT_COURSE_READ_ONLY');
      }
      const oldSource=previous?parse<RevisionRow>(previous).manifest.source:undefined;
      if(oldSource&&oldSource.key!==manifest.source?.key)throw new ArtifactError('ARTIFACT_SOURCE_IDENTITY_CHANGED');
      if(manifest.source){
        if(previous&&!oldSource&&expectedRevision!==previous.revision)throw new ArtifactError('ARTIFACT_SOURCE_REVISION_REQUIRED');
        const owner=this.db.prepare("SELECT id FROM artifacts WHERE json_extract(payload,'$.manifest.source.key')=? AND id<>?").get(manifest.source.key,manifest.id);
        if(owner)throw new ArtifactError('ARTIFACT_SOURCE_KEY_CONFLICT');
        // A known earlier snapshot is an import retry, never an implicit rollback of the current page.
        if(oldSource&&oldSource.sha256!==manifest.source.sha256){
          if(this.sourceVersions(manifest.id).some(v=>v.sha256===manifest.source!.sha256))return;
          if(expectedRevision!==previous!.revision)throw new ArtifactError('ARTIFACT_SOURCE_REVISION_REQUIRED');
        }
      }
      // Compare with CURRENT inside the write transaction, including when an older revision already exists.
      if(previous){
        const additions=new Map(manifest.additions?.map(a=>[a.id,a]));
        for(const old of parse<RevisionRow>(previous).manifest.additions??[]){
          const next=additions.get(old.id);
          if(!next)throw new ArtifactError('ARTIFACT_ADDITION_DROPPED');
          if(isDeepStrictEqual(old,next))continue;
          if(old.change?.kind==='retracted'||!next.change||Date.parse(next.change.at)<=Date.parse(old.at)
            ||old.change&&Date.parse(next.change.at)<=Date.parse(old.change.at))throw new ArtifactError('ARTIFACT_ADDITION_CHANGED');
          if(expectedRevision!==previous.revision)throw new ArtifactError('ARTIFACT_ADDITION_REVISION_REQUIRED');
        }
      }
      const previousAdditions=new Map((previous?parse<RevisionRow>(previous).manifest.additions:undefined)?.map(a=>[a.id,a]));
      for(const addition of manifest.additions??[]){
        const old=previousAdditions.get(addition.id);
        if(isDeepStrictEqual(old,addition))continue; // Preserve legacy publications without inventing their provenance.
        for(const ref of [addition.supersedes,addition.supersededBy])if(ref?.artifactId===manifest.id&&ref.additionId===addition.id)throw new ArtifactError('ARTIFACT_ADDITION_SELF_REFERENCE',400);
        if(!old||addition.change?.kind!=='retracted'){
          const pin=ArtifactCitationSchema.safeParse({artifactId:addition.source.artifactId,sha256:addition.source.sha256,locator:addition.source.locator});
          if(!pin.success)throw new ArtifactError('ARTIFACT_ADDITION_CITATION_REQUIRED',400);
          this.resolveCitation(pin.data.artifactId,pin.data.sha256);
        }
        if(addition.change?.kind==='corrected'){
          if(!addition.change.source)throw new ArtifactError('ARTIFACT_ADDITION_CHANGE_CITATION_REQUIRED',400);
          this.resolveCitation(addition.change.source.artifactId,addition.change.source.sha256);
        }
      }
      const previousContradictions=new Map((previous?parse<RevisionRow>(previous).manifest.contradictions:undefined)?.map(x=>[x.id,x]));
      for(const old of previousContradictions.values()){
        const next=manifest.contradictions?.find(x=>x.id===old.id);
        if(!next)throw new ArtifactError('ARTIFACT_CONTRADICTION_DROPPED');
        if(!isDeepStrictEqual(old,next)&&expectedRevision!==previous!.revision)throw new ArtifactError('ARTIFACT_CONTRADICTION_REVISION_REQUIRED');
      }
      for(const contradiction of manifest.contradictions??[]){
        const target=manifest.additions?.find(a=>a.id===contradiction.additionId);
        if(!target||contradiction.status==='open'&&target.change?.kind==='retracted')throw new ArtifactError('ARTIFACT_CONTRADICTION_TARGET_INVALID',400);
        if(!isDeepStrictEqual(previousContradictions.get(contradiction.id),contradiction))this.resolveCitation(contradiction.source.artifactId,contradiction.source.sha256);
      }
      if(expectedRevision!==undefined&&previous?.revision!==expectedRevision)throw new ArtifactError('ARTIFACT_REVISION_CONFLICT');
      if(previous&&previous.revision!==revision){
        const old=parse<RevisionRow>(previous);
        for(const q of manifest.questions){
          const priorQuestion=old.manifest.questions.find(item=>item.id===q.id);
          if(!priorQuestion||questionRevision(priorQuestion)!==questionRevision(q))continue;
          const draft=this.db.prepare('SELECT payload FROM artifact_drafts WHERE artifact_id=? AND revision=? AND question_id=?').get(manifest.id,previous.revision,q.id);
          if(draft){const held=parse<ArtifactDraft>(draft);this.db.prepare('INSERT OR IGNORE INTO artifact_drafts VALUES(?,?,?,?)').run(manifest.id,revision,q.id,JSON.stringify({...held,revision}));}
        }
      }
      const prior=this.db.prepare('SELECT payload FROM artifact_revisions WHERE artifact_id=? AND revision=?').get(manifest.id,revision);
      const row=prior?parse<RevisionRow>(prior):{manifest,files,warnings:[...new Set(warnings)],registeredAt:now()};
      this.db.prepare('INSERT OR IGNORE INTO artifact_revisions VALUES(?,?,?)').run(manifest.id,revision,JSON.stringify(row));
      this.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,registered_at=excluded.registered_at,payload=excluded.payload').run(manifest.id,revision,row.registeredAt,JSON.stringify(row));
      // Origin is durable registry metadata. Omission during a content update preserves a reviewed classification.
      if(manifest.origin)this.writeOrigin(manifest.id,manifest.origin,revision);
      if(runId)this.db.prepare('INSERT OR IGNORE INTO artifact_run_writes VALUES(?,?,?,?,?)').run(runId,manifest.id,revision,now(),previous?.revision===revision?0:1);
    });return {artifact:this.summary(manifest.id),url:`http://127.0.0.1:${this.runtime.port}/bibliotheque/${encodeURIComponent(manifest.id)}`};
  }
  summary(id:string,revision?:string,memberships?:CourseMembership[]):ArtifactSummary{
    const r=this.revision(id,revision),m=r.manifest;
    const originRow=this.db.prepare('SELECT payload FROM artifact_origins WHERE artifact_id=?').get(id);
    const declared:ArtifactOrigin|undefined=originRow?parse<{origin:ArtifactOrigin}>(originRow).origin:m.origin;
    const origin:NonNullable<ArtifactSummary['origin']>=declared?{kind:declared.kind,url:declared.kind==='external'?declared.url??null:null,basis:'declared'}:{kind:'unspecified',url:null,basis:'legacy'};
    const courseIds=this.courseMembership(id,m.courseId,memberships),warnings=[...r.warnings];
    for(const addition of m.additions??[])if(addition.change?.kind!=='retracted'&&addition.source.artifactId&&!this.db.prepare('SELECT 1 FROM artifacts WHERE id=?').get(addition.source.artifactId))warnings.push('An addition references an unavailable supporting document: '+addition.source.artifactId);
    const p=this.db.prepare('SELECT payload FROM artifact_preferences WHERE id=?').get(id);
    const pref=p?parse<{readAt:string|null;pinned:boolean;position:string|null;positions?:Record<string,{position:string|null;pagePosition:string|null}>}>(p):{readAt:null,pinned:false,position:null};
    const resume=pref.positions?.[r.revision]??{position:pref.positions?null:pref.position,pagePosition:null};
    const versions=m.source?this.sourceVersions(id):[],selected=versions.find(v=>v.sha256===m.source?.sha256);
    return {...matrixValues(m),...(m.initiative?{initiative:m.initiative}:{}),id,title:m.title,kind:m.kind,context:m.context??null,origin,project:m.project??null,purpose:m.purpose??null,summary:m.summary,revision:r.revision,creator:m.creator,links:m.links,courseId:m.courseId??null,conceptIds:m.conceptIds,
      registeredAt:r.registeredAt,createdAt:(this.db.prepare("SELECT min(json_extract(payload,'$.registeredAt')) AS at FROM artifact_revisions WHERE artifact_id=?").get(id) as {at:string|null}|undefined)?.at??r.registeredAt,externalUrl:m.externalUrl??null,stored:Boolean(m.entry||m.document||m.source),questionCount:m.questions.length,readAt:pref.readAt,pinned:pref.pinned,...resume,warnings,
      format:m.document?'document':m.entry?'original':'link',courseIds,
      ...(this.boardDocument(id)?{boardDocument:true}:{}),
      ...(m.status?{status:m.status}:{}),
      ...(m.source?{source:{...m.source,versions,...(selected?.supersedes?{supersedes:selected.supersedes}:{}),...(selected?.supersededBy?{supersededBy:selected.supersededBy}:{})}}:{}),
      ...(m.contradictions!==undefined?{contradictions:m.contradictions}:{}),
      ...(m.additions!==undefined?{additions:m.additions.filter(a=>a.change?.kind!=='retracted')}:{})};
  }
  /** #314: the board_document tool marks the documents it publishes (server/native-document-tool.ts). */
  private boardDocument(id:string):boolean{
    if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='board_documents'").get())return false;
    return this.db.prepare('SELECT 1 FROM board_documents WHERE artifact_id=?').get(id)!==undefined;
  }
  /** First retained revision per byte hash. Later page edits do not invent another source version. */
  sourceVersions(id:string):ArtifactSourceVersion[]{
    this.revision(id);
    const versions:ArtifactSourceVersion[]=[],seen=new Set<string>();
    for(const row of this.db.prepare('SELECT revision,payload FROM artifact_revisions WHERE artifact_id=? ORDER BY rowid').all(id) as {revision:string;payload:string}[]){
      const r=parse<RevisionRow>(row),source=r.manifest.source;if(!source||seen.has(source.sha256))continue;seen.add(source.sha256);
      versions.push({...source,revision:row.revision,registeredAt:r.registeredAt,
        url:`/bibliotheque/${encodeURIComponent(id)}?revision=${row.revision}`,
        contentUrl:this.contentOrigin?`${this.contentOrigin}/bundles/${id}/${row.revision}/${source.file}`:null});
    }
    return versions.map((v,i)=>({...v,...(i?{supersedes:versions[i-1].sha256}:{}),...(i+1<versions.length?{supersededBy:versions[i+1].sha256}:{})}));
  }
  sourceVersion(id:string,sha256:string):ArtifactSourceVersion{
    digest.parse(sha256);const version=this.sourceVersions(id).find(v=>v.sha256===sha256);
    if(!version)throw new ArtifactError('ARTIFACT_SOURCE_VERSION_NOT_FOUND',404);return version;
  }
  resolveCitation(id:string,sha256:string):ArtifactCitationResolution{
    digest.parse(sha256);const current=this.revision(id);
    const version=current.manifest.source?this.sourceVersions(id).find(v=>v.sha256===sha256):undefined;
    if(version){const v=version;
      if(!existsSync(join(this.runtime.dataDir,'artifacts','bundles',id,v.revision,v.file)))throw new ArtifactError('ARTIFACT_CITATION_CONTENT_UNAVAILABLE',404);
      return {artifactId:id,sha256,revision:v.revision,url:v.url,contentUrl:v.contentUrl};}
    // Work explanations already have immutable, content-addressed artifact revisions.
    let r:ReturnType<ArtifactStore['revision']>;
    try{r=this.revision(id,sha256);}catch(error){if(current.manifest.source)throw new ArtifactError('ARTIFACT_SOURCE_VERSION_NOT_FOUND',404);throw error;}
    // A citation accepted before raw-source adoption must still resolve to its original work page.
    if(r.manifest.source)throw new ArtifactError('ARTIFACT_SOURCE_VERSION_NOT_FOUND',404);
    if(!r.manifest.document&&!r.manifest.entry)throw new ArtifactError('ARTIFACT_CITATION_ORIGINAL_REQUIRED',400);
    if(!existsSync(join(this.runtime.dataDir,'artifacts','bundles',id,r.revision,(r.manifest.document??r.manifest.entry)!)))throw new ArtifactError('ARTIFACT_CITATION_CONTENT_UNAVAILABLE',404);
    return {artifactId:id,sha256,revision:r.revision,url:`/bibliotheque/${encodeURIComponent(id)}?revision=${r.revision}`,
      contentUrl:r.manifest.entry&&this.contentOrigin?`${this.contentOrigin}/bundles/${id}/${r.revision}/${r.manifest.entry}`:null};
  }
  private writeOrigin(id:string,origin:ArtifactOrigin,revision:string){
    this.db.prepare('INSERT INTO artifact_origins VALUES(?,?) ON CONFLICT(artifact_id) DO UPDATE SET payload=excluded.payload').run(id,JSON.stringify({origin,revision,updatedAt:now()}));
  }
  /** Classify existing material without republishing it or changing drafts, answer routing or reading positions. */
  setOrigin(id:string,raw:unknown,expectedRevision:string):ArtifactSummary{
    const origin=ArtifactOriginSchema.parse(raw);digest.parse(expectedRevision);
    this.tx(()=>{const current=this.revision(id);if(current.revision!==expectedRevision)throw new ArtifactError('ARTIFACT_REVISION_CONFLICT');this.writeOrigin(id,origin,current.revision);});
    return this.summary(id);
  }
  isDeleted(id:string):boolean{
    return this.db.prepare('SELECT 1 FROM artifact_deletions WHERE artifact_id=?').get(id)!==undefined;
  }
  deletedInfo(id:string):{deletedAt:string;deletedBy:string;reason:string|null}|null{
    const row=this.db.prepare('SELECT deleted_at,deleted_by,reason FROM artifact_deletions WHERE artifact_id=?').get(id) as {deleted_at:string;deleted_by:string;reason:string|null}|undefined;
    return row?{deletedAt:row.deleted_at,deletedBy:row.deleted_by,reason:row.reason??null}:null;
  }
  list(){const memberships=this.courseMemberships();return (this.db.prepare('SELECT a.id FROM artifacts a LEFT JOIN artifact_deletions d ON d.artifact_id=a.id WHERE d.artifact_id IS NULL ORDER BY a.registered_at DESC').all() as any[]).map(r=>this.summary(r.id,undefined,memberships));}
  /** Same projection as list(), with course files read off the event loop. No extra staleness window. */
  async listForView(){
    const memberships:CourseMembership[]=this.acceptedCoursePaths().map(path=>({id:path.id,artifacts:new Set(path.steps.flatMap(s=>artifactRefs(s.refs).map(r=>r.artifactId))),acceptedPath:true}));
    for(const {doc} of await this.courseSourcesForView())if(!memberships.some(c=>c.id===doc.id))memberships.push({id:doc.id,artifacts:new Set([...doc.artifactIds,...doc.sections.flatMap(s=>s.artifactIds),...doc.concepts.flatMap(c=>c.artifactIds)])});
    return (this.db.prepare('SELECT a.id FROM artifacts a LEFT JOIN artifact_deletions d ON d.artifact_id=a.id WHERE d.artifact_id IS NULL ORDER BY a.registered_at DESC').all() as {id:string}[]).map(r=>this.summary(r.id,undefined,memberships));
  }
  listDeleted():(ArtifactSummary&{deletedAt:string;deletedBy:string;deleteReason:string|null})[]{
    const memberships=this.courseMemberships();
    return (this.db.prepare('SELECT a.id,d.deleted_at,d.deleted_by,d.reason FROM artifacts a INNER JOIN artifact_deletions d ON d.artifact_id=a.id ORDER BY d.deleted_at DESC').all() as {id:string;deleted_at:string;deleted_by:string;reason:string|null}[])
      .map(r=>({...this.summary(r.id,undefined,memberships),deletedAt:r.deleted_at,deletedBy:r.deleted_by,deleteReason:r.reason??null}));
  }
  /** #600: soft-delete a native document (hidden from lists, search, Learn; bundles & SQLite rows stay on disk). */
  deleteArtifact(id:string,actor:string,reason?:string|null):{artifact:ArtifactSummary;deletedAt:string;deletedBy:string;reason:string|null;alreadyDeleted:boolean}{
    if(!this.db.prepare('SELECT 1 FROM artifacts WHERE id=?').get(id))throw new ArtifactError('ARTIFACT_NOT_FOUND',404);
    return this.tx(()=>{
      const existing=this.deletedInfo(id);
      if(existing)return {artifact:this.summary(id),...existing,alreadyDeleted:true};
      const at=now(),trimmed=reason?.trim()?reason.trim().slice(0,800):null;
      this.db.prepare('INSERT INTO artifact_deletions(artifact_id,deleted_at,deleted_by,reason) VALUES(?,?,?,?)').run(id,at,actor,trimmed);
      this.db.prepare('INSERT INTO artifact_deletion_log(id,artifact_id,action,actor,at,reason) VALUES(?,?,?,?,?,?)').run(randomUUID(),id,'delete',actor,at,trimmed);
      return {artifact:this.summary(id),deletedAt:at,deletedBy:actor,reason:trimmed,alreadyDeleted:false};
    });
  }
  /** #600: restore a soft-deleted native document and record the restore in the log. */
  restoreArtifact(id:string,actor:string,reason?:string|null):{artifact:ArtifactSummary;restoredAt:string;restoredBy:string;reason:string|null;alreadyActive:boolean}{
    if(!this.db.prepare('SELECT 1 FROM artifacts WHERE id=?').get(id))throw new ArtifactError('ARTIFACT_NOT_FOUND',404);
    return this.tx(()=>{
      const at=now(),trimmed=reason?.trim()?reason.trim().slice(0,800):null;
      if(!this.isDeleted(id))return {artifact:this.summary(id),restoredAt:at,restoredBy:actor,reason:trimmed,alreadyActive:true};
      this.db.prepare('DELETE FROM artifact_deletions WHERE artifact_id=?').run(id);
      this.db.prepare('INSERT INTO artifact_deletion_log(id,artifact_id,action,actor,at,reason) VALUES(?,?,?,?,?,?)').run(randomUUID(),id,'restore',actor,at,trimmed);
      return {artifact:this.summary(id),restoredAt:at,restoredBy:actor,reason:trimmed,alreadyActive:false};
    });
  }
  deletionLog(artifactId?:string):{id:string;artifactId:string;action:string;actor:string;at:string;reason:string|null}[]{
    const rows=(artifactId
      ?this.db.prepare('SELECT * FROM artifact_deletion_log WHERE artifact_id=? ORDER BY rowid').all(artifactId)
      :this.db.prepare('SELECT * FROM artifact_deletion_log ORDER BY rowid').all()) as any[];
    return rows.map(r=>({id:r.id,artifactId:r.artifact_id,action:r.action,actor:r.actor,at:r.at,reason:r.reason??null}));
  }
  workTextSources(artifacts:ArtifactSummary[],content:(id:string,revision:string,path:string)=>Buffer=(id,revision,path)=>this.content(id,revision,path).bytes):ArtifactWorkText[]{
    return artifacts.map(a=>{
      const key=`${a.id}:${a.revision}`,cached=this.workTextCache.get(key);if(cached)return cached;
      let r:ReturnType<ArtifactStore['revision']>;
      try{r=this.revision(a.id,a.revision);}catch{return {id:a.id,revision:a.revision,fields:artifactTicketText(a),problems:['Artifact revision could not be indexed.']};}
      let document:NativeDocument|null=null;const problems:string[]=[];
      if(r.manifest.document)try{
        const bytes=content(a.id,a.revision,r.manifest.document);
        if(bytes.length>2*1024*1024)throw Error('Document too large');
        document=validateNativeDocument(JSON.parse(bytes.toString('utf8')),new Set(r.files.map(f=>f.path)),new Set(r.manifest.questions.map(q=>q.id)));
      }catch{problems.push('Native document could not be indexed.');}
      const result={id:a.id,revision:a.revision,fields:artifactTicketText(r.manifest,document),problems};
      if(this.workTextCache.size>=200)this.workTextCache.delete(this.workTextCache.keys().next().value!);
      if(!problems.length)this.workTextCache.set(key,result);return result;
    });
  }
  async workTextSourcesForView(artifacts:ArtifactSummary[]):Promise<ArtifactWorkText[]>{
    const sources:ArtifactWorkText[]=[];
    for(const artifact of artifacts){
      if(this.workTextCache.has(`${artifact.id}:${artifact.revision}`)){sources.push(...this.workTextSources([artifact]));continue;}
      let bytes:Buffer|undefined,error:unknown;
      try{
        const revision=this.revision(artifact.id,artifact.revision),path=revision.manifest.document;
        if(path){
          if(!revision.files.some(file=>file.path===path))throw new ArtifactError('ARTIFACT_ASSET_NOT_FOUND',404);
          const root=await realpathAsync(join(this.runtime.dataDir,'artifacts','bundles',artifact.id,artifact.revision)),file=resolve(root,path);
          if(!file.startsWith(root+sep)||await realpathAsync(file)!==file)throw new ArtifactError('ARTIFACT_ASSET_NOT_FOUND',404);
          bytes=await readFileAsync(file);
        }
      }catch(cause){error=cause;}
      sources.push(...this.workTextSources([artifact],()=>{if(error)throw error;if(!bytes)throw new ArtifactError('ARTIFACT_ASSET_NOT_FOUND',404);return bytes;}));
    }
    return sources;
  }
  private async courseSourcesForView(){
    const dir=join(this.learningRoot,'courses'),sources:{doc:CourseDocument;source:string}[]=[];
    for(const file of (await readdirAsync(dir).catch(()=>[])).filter(name=>name.endsWith('.json')).slice(0,100)){
      try{const source=join(dir,file),stat=await lstatAsync(source);if(stat.isSymbolicLink()||!stat.isFile()||stat.size>1_000_000)continue;
        sources.push({source,doc:CourseSchema.parse(JSON.parse(await readFileAsync(source,'utf8')))});
      }catch{/* Invalid courses are absent from the index, as in courses(). */}
    }
    return sources;
  }
  /** The work index needs course metadata, not question attempts or next-question projections. */
  async coursesForWork(){
    const paths=new Map(this.acceptedCoursePaths().map(path=>[path.id,path]));
    return (await this.courseSourcesForView()).map(({doc})=>({ ...this.courseDocument(doc,paths.get(doc.id)),revision:hashArtifact(doc) }));
  }
  /** What Artifacts search reads of one revision: public authored text only, as the ticket index reads it. No answer, guidance or locked block. */
  searchText(id:string,revision:string){
    const r=this.revision(id,revision);let document:NativeDocument|null=null,html:string|null=null;
    if(r.manifest.document)try{
      const bytes=this.content(id,revision,r.manifest.document).bytes;
      if(bytes.length<=2*1024*1024)document=validateNativeDocument(JSON.parse(bytes.toString('utf8')),new Set(r.files.map(f=>f.path)),new Set(r.manifest.questions.map(q=>q.id)));
    }catch{/* The manifest's own text is still searched. */}
    if(!document&&r.manifest.entry)try{html=this.content(id,revision,r.manifest.entry).bytes.toString('utf8');}catch{/* No original to read. */}
    return {fields:artifactTicketText(r.manifest,document),hasVideo:Boolean(document?.blocks.some(block=>block?.type==='video'))||Boolean(html&&/<video\b/i.test(html)),html};
  }
  /** Internal graders may hold the hidden reference. Their public result is the projected card review. */
  privateReviewConversation(conversationId:string):boolean{
    const rows=this.db.prepare("SELECT artifact_id,payload FROM artifact_reviews WHERE json_extract(payload,'$.conversationId')=?").all(conversationId) as {artifact_id:string;payload:string}[];
    return rows.some(row=>{
      try{
        const review=parse<ArtifactReview>(row);
        const record=this.db.prepare('SELECT payload FROM artifact_attempts WHERE id=?').get(review.attemptId);
        if(!record)return true;
        const a=parse<ArtifactAttempt>(record),{q}=this.question(row.artifact_id,a.revision,a.questionId);
        // A pre-test review holds the reviewer's own text, which the card never publishes.
        return q.revealPolicy==='review-only'||Boolean(q.guidance)||q.pretest===true;
      }catch{return true;}
    });
  }
  privateReviewNativeIds():Set<string>{
    const ids=new Set<string>();
    for(const row of this.db.prepare('SELECT payload FROM artifact_reviews').all()){
      const review=parse<ArtifactReview>(row);if(!this.privateReviewConversation(review.conversationId))continue;
      let id=review.nativeId;
      if(!id)try{const turn=this.db.prepare('SELECT payload FROM companion_turns WHERE id=?').get(review.turnId);if(turn)id=JSON.parse((turn as {payload:string}).payload).nativeId;}catch{/* No bound native identity yet. */}
      if(id)ids.add(`${review.provider}:${id}`);
    }
    return ids;
  }
  attempts(id?:string):ArtifactAttempt[]{
    this.reconcileDeliveries(id);
    const rows=id?this.db.prepare('SELECT payload FROM artifact_attempts WHERE artifact_id=? ORDER BY rowid').all(id):this.db.prepare('SELECT payload FROM artifact_attempts ORDER BY rowid').all();
    return rows.map(row=>{const a=parse<ArtifactAttempt>(row);let fingerprint=a.questionRevision;
      if(!fingerprint){try{fingerprint=questionRevision(this.question(a.artifactId,a.revision,a.questionId).q);}catch{/* Unavailable old context remains unknown. */}}
      const record=this.db.prepare('SELECT payload FROM artifact_answer_deliveries WHERE attempt_id=?').get(a.id);
      const delivery=record?parse<ArtifactAnswerDelivery>(record):null;
      return {...a,questionRevision:fingerprint,delivery:delivery?{...delivery,retryable:canRetryArtifactDelivery(delivery)}:null,reviews:(this.db.prepare('SELECT payload FROM artifact_reviews WHERE artifact_id=? ORDER BY rowid').all(a.artifactId) as any[]).map(parse<ArtifactReview>).filter(r=>r.attemptId===a.id)};});
  }
  detail(id:string,revision?:string,options?:{includeDeleted?:boolean}):ArtifactDetail{
    if(!options?.includeDeleted&&this.isDeleted(id))throw new ArtifactError('ARTIFACT_DELETED',404);
    this.reconcileReviews(id);
    const r=this.revision(id,revision),artifact=this.summary(id,r.revision);
    let document:NativeDocument|null=null;const documentProblems:string[]=[];
    if(r.manifest.document)try{
      const bytes=this.content(id,r.revision,r.manifest.document).bytes;
      if(bytes.length>2*1024*1024)throw new Error('Document is too large.');
      document=validateNativeDocument(JSON.parse(bytes.toString('utf8')),new Set(r.files.map(f=>f.path)),new Set(r.manifest.questions.map(q=>q.id)));
    }catch{documentProblems.push('The native document is invalid or unavailable. The original is preserved.');}
    const revisions=(this.db.prepare('SELECT revision,payload FROM artifact_revisions WHERE artifact_id=? ORDER BY rowid DESC LIMIT 50').all(id) as {revision:string;payload:string}[])
      .map(row=>{const source=parse<RevisionRow>(row);return {revision:row.revision,registeredAt:source.registeredAt,title:source.manifest.title,questionCount:source.manifest.questions.length};});
    const aids=r.manifest.questions.filter(q=>q.guidance).map(q=>this.aidState(id,q));
    const projected=projectNativeAids(document,r.manifest.questions,aids);
    return {artifact,...projected,aids,documentProblems,revisions,contentBase:this.contentOrigin?`${this.contentOrigin}/bundles/${id}/${r.revision}/`:null,
      questions:r.manifest.questions.map(q=>{const {reference,guidance,...visible}=q;return {...visible,revision:questionRevision(q),responseRoute:artifactResponseRoute(r.manifest,q)};}),
      contentUrl:r.manifest.entry&&this.contentOrigin?`${this.contentOrigin}/bundles/${id}/${r.revision}/${r.manifest.entry.split('/').map(encodeURIComponent).join('/')}`:null,
      drafts:(this.db.prepare('SELECT payload FROM artifact_drafts WHERE artifact_id=? AND revision=?').all(id,r.revision) as any[]).map(parse<ArtifactDraft>),attempts:this.attempts(id)};
  }
  private acceptedCoursePaths():LibraryPath[]{
    if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='knowledge_entities'").get())return [];
    return this.db.prepare("SELECT id,payload FROM knowledge_entities WHERE kind='path' AND json_extract(payload,'$.state')='active'").all().flatMap(row=>{
      const path=LibraryPathSchema.safeParse(parse<{value:unknown}>(row).value);
      return path.success&&path.data.id===row.id?[path.data]:[];
    });
  }
  /** Accepted paths own membership. Legacy course sources remain the fallback before migration. */
  /** Parse each source once per list read, not once per document. No cross-request cache can hide edits. */
  private courseMemberships():CourseMembership[]{
    const dir=join(this.learningRoot,'courses'),courses:CourseMembership[]=this.acceptedCoursePaths().map(path=>({id:path.id,artifacts:new Set(path.steps.flatMap(s=>artifactRefs(s.refs).map(r=>r.artifactId))),acceptedPath:true}));
    if(!existsSync(dir))return courses;
    for(const file of readdirSync(dir).filter(name=>name.endsWith('.json')).slice(0,100)){
      try{const path=join(dir,file),stat=lstatSync(path);if(stat.isSymbolicLink()||!stat.isFile()||stat.size>1_000_000)continue;
        const doc=CourseSchema.parse(JSON.parse(readFileSync(path,'utf8')));
        if(!courses.some(c=>c.id===doc.id))courses.push({id:doc.id,artifacts:new Set([...doc.artifactIds,...doc.sections.flatMap(s=>s.artifactIds),...doc.concepts.flatMap(c=>c.artifactIds)])});
      }catch{/* Invalid sources are already reported by courses(). */}
    }
    return courses;
  }
  private courseMembership(id:string,declared?:string,courses=this.courseMemberships()):string[]{
    return [...new Set(courses.filter(doc=>!doc.acceptedPath&&doc.id===declared||doc.artifacts.has(id)).map(doc=>doc.id))];
  }
  preferences(id:string,raw:unknown){
    const input=z.object({pinned:z.boolean().optional(),read:z.boolean().optional(),position:z.string().max(300).nullable().optional(),pagePosition:z.string().max(300).nullable().optional(),revision:digest.optional()}).strict().parse(raw),s=this.summary(id,input.revision);
    const row=this.db.prepare('SELECT payload FROM artifact_preferences WHERE id=?').get(id),prior=row?parse<any>(row):{};
    const positions={...(prior.positions??{[s.revision]:{position:prior.position??null,pagePosition:null}})};
    if(input.position!==undefined||input.pagePosition!==undefined)positions[s.revision]={position:input.position===undefined?s.position:input.position,pagePosition:input.pagePosition===undefined?s.pagePosition??null:input.pagePosition};
    // #409 D: a Read mark keeps the revision it was given (or the current one), so an old reading never names a later revision.
    const readRevision=input.read===undefined?prior.readRevision??null:input.read?s.revision:null;
    const p={pinned:input.pinned??s.pinned,readAt:input.read===undefined?s.readAt:input.read?now():null,readRevision,position:null,positions};
    this.db.prepare('INSERT INTO artifact_preferences VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(id,JSON.stringify(p));return this.summary(id);
  }
  question(id:string,revision:string,qid:string){const r=this.revision(id,revision),q=r.manifest.questions.find(q=>q.id===qid);if(!q)throw new ArtifactError('ARTIFACT_QUESTION_NOT_FOUND',404);return {r,q};}
  saveDraft(id:string,raw:unknown){
    const v=z.object({questionId:artifactId,revision:digest,expectedVersion:z.number().int().min(0),text:z.string().max(16_000),requestId:z.string().uuid()}).strict().parse(raw);
    this.question(id,v.revision,v.questionId);
    return this.tx(()=>this.operation(v.requestId,['draft',id,v],()=>{
      const old=this.db.prepare('SELECT payload FROM artifact_drafts WHERE artifact_id=? AND revision=? AND question_id=?').get(id,v.revision,v.questionId);
      const prior=old?parse<ArtifactDraft>(old):null;
      if((prior?.version??0)!==v.expectedVersion)throw new ArtifactError('ARTIFACT_DRAFT_CONFLICT');
      const d:ArtifactDraft={questionId:v.questionId,revision:v.revision,version:v.expectedVersion+1,text:v.text,savedAt:now()};
      this.db.prepare('INSERT INTO artifact_drafts VALUES(?,?,?,?) ON CONFLICT(artifact_id,revision,question_id) DO UPDATE SET payload=excluded.payload').run(id,v.revision,v.questionId,JSON.stringify(d));return d;
    }));
  }
  submit(id:string,raw:unknown){
    const v=z.object({questionId:artifactId,revision:digest,draftVersion:z.number().int().min(0),text:text(16_000),assistance:z.enum(['unknown','none','docs','hint','solution']),requestId:z.string().uuid()}).strict().parse(raw);
    const {r,q}=this.question(id,v.revision,v.questionId);
    return this.tx(()=>this.operation(v.requestId,['attempt',id,v],()=>{
      const d=this.db.prepare('SELECT payload FROM artifact_drafts WHERE artifact_id=? AND revision=? AND question_id=?').get(id,v.revision,v.questionId);
      if(!d||parse<ArtifactDraft>(d).version!==v.draftVersion||parse<ArtifactDraft>(d).text.trim()!==v.text)throw new ArtifactError('ARTIFACT_DRAFT_CONFLICT');
      // Feedback on this same task is help for a later response, not independent practice.
      const helped=this.attempts(id).some(a=>a.taskId===q.taskId&&(a.reviews.some(r=>r.status==='completed'&&r.feedback)||Boolean(a.delivery?.reply)))
        ||this.hasCompletedHelp(id,v.revision,v.questionId);
      const aid=this.aidState(id,q),exposed=this.db.prepare('SELECT payload FROM artifact_aids WHERE artifact_id=? AND task_id=?').all(id,q.taskId) as {payload:string}[];
      const priorAid=exposed.map(r=>parse<QuestionAidState>(r)).reduce<AidStage>((stage,s)=>AID_STAGES.indexOf(s.stage)>AID_STAGES.indexOf(stage)?s.stage:stage,'locked');
      const assistance=priorAid==='solution'?'solution':priorAid!=='locked'&&['none','docs','unknown'].includes(v.assistance)?'hint':helped&&v.assistance==='none'?'unknown':v.assistance;
      const a:ArtifactAttempt={id:v.requestId,artifactId:id,revision:v.revision,questionId:q.id,questionRevision:questionRevision(q),taskId:q.taskId,text:v.text,
        assistance,createdAt:now(),reviews:[],recorded:null,responseRoute:artifactResponseRoute(r.manifest,q),...(q.guidance?{aidStageAtSubmit:aid.stage}:{})};
      this.db.prepare('INSERT INTO artifact_attempts VALUES(?,?,?)').run(a.id,id,JSON.stringify(a));return a;
    }));
  }
  claimDelivery(a:ArtifactAttempt,requestId:string){
    return this.tx(()=>{
      const old=this.db.prepare('SELECT payload FROM artifact_answer_deliveries WHERE attempt_id=?').get(a.id);
      const prior=old?parse<ArtifactAnswerDelivery>(old):null;
      if(prior&&!canRetryArtifactDelivery(prior))return {claimed:false,delivery:prior};
      const {r,q}=this.question(a.artifactId,a.revision,a.questionId);
      const route=a.responseRoute??artifactResponseRoute(r.manifest,q);
      const delivery:ArtifactAnswerDelivery={requestId:prior?.requestId??requestId,route,state:'sending',transport:null,receiptId:null,nativeTurnId:null,reply:null,code:null,updatedAt:now()};
      this.db.prepare('INSERT INTO artifact_answer_deliveries VALUES(?,?,?,?) ON CONFLICT(attempt_id) DO UPDATE SET payload=excluded.payload,owner_pid=excluded.owner_pid').run(a.id,a.artifactId,JSON.stringify(delivery),process.pid);
      return {claimed:true,delivery};
    });
  }
  saveDelivery(a:ArtifactAttempt,delivery:ArtifactAnswerDelivery){
    const old=this.db.prepare('SELECT payload FROM artifact_answer_deliveries WHERE attempt_id=? AND artifact_id=?').get(a.id,a.artifactId);
    if(!old||hashArtifact(parse<ArtifactAnswerDelivery>(old).route)!==hashArtifact(delivery.route))throw new ArtifactError('ARTIFACT_OPERATION_CONFLICT');
    this.db.prepare('UPDATE artifact_answer_deliveries SET payload=?,owner_pid=? WHERE attempt_id=?').run(JSON.stringify(delivery),delivery.state==='sending'?process.pid:null,a.id);
  }
  /** Deliveries cut by a stop before they had a receipt. This process takes them over, so a read does not call them interrupted. */
  takeInterruptedDeliveries(){
    const found:{artifactId:string;attemptId:string;delivery:ArtifactAnswerDelivery}[]=[];
    for(const row of this.db.prepare('SELECT * FROM artifact_answer_deliveries').all() as {attempt_id:string;artifact_id:string;payload:string;owner_pid:number|null}[]){
      const delivery=parse<ArtifactAnswerDelivery>(row);if(delivery.state!=='sending')continue;
      let alive=false;if(row.owner_pid)try{process.kill(row.owner_pid,0);alive=true;}catch(error){alive=(error as NodeJS.ErrnoException).code!=='ESRCH';}
      if(alive)continue;
      this.db.prepare('UPDATE artifact_answer_deliveries SET owner_pid=? WHERE attempt_id=?').run(process.pid,row.attempt_id);
      found.push({artifactId:row.artifact_id,attemptId:row.attempt_id,delivery});
    }
    return found;
  }
  /** It could not be taken up: the next read says it was interrupted, and he can see that. */
  releaseDelivery(attemptId:string){this.db.prepare('UPDATE artifact_answer_deliveries SET owner_pid=NULL WHERE attempt_id=?').run(attemptId);}
  private queueHold(sessionId:string,requestId:string):string|null{
    try{
      const row=this.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(sessionId);if(!row)return null;
      const binding=parse<{queue?:{requestId:string}[];queueHold?:string|null}>(row);
      return binding.queue?.some(item=>item.requestId===requestId)?binding.queueHold??null:null;
    }catch{return null;}
  }
  /** Read native receipts without starting or resuming an agent. Author prose is never a grade. */
  reconcileDeliveries(id?:string){
    const rows=(id?this.db.prepare('SELECT * FROM artifact_answer_deliveries WHERE artifact_id=?').all(id):this.db.prepare('SELECT * FROM artifact_answer_deliveries').all()) as {attempt_id:string;payload:string;owner_pid:number|null}[];
    for(const row of rows){
      const d=parse<ArtifactAnswerDelivery>(row);if(!['sending','uncertain','queued','delivered'].includes(d.state))continue;
      let turn:any;
      try{const record=this.db.prepare('SELECT payload FROM native_chat_turns WHERE request_id=?').get(d.requestId);if(record)turn=parse<any>(record);}catch{/* No native transport receipt. */}
      if(turn&&d.route.target&&turn.nativeId===d.route.target.nativeId&&turn.provider===d.route.target.provider){
        d.transport='native-chat';d.nativeTurnId=turn.id;d.receiptId=turn.requestId;
        if(turn.status==='completed'){d.reply=typeof turn.reply==='string'?turn.reply:null;d.state=d.reply?.trim()?'replied':'delivered';d.code=d.reply?.trim()?null:'ARTIFACT_AUTHOR_NO_REPLY';}
        else if(['failed','interrupted','uncertain'].includes(turn.status)){d.state='uncertain';d.code=turn.error??'NATIVE_TURN_UNCONFIRMED';}
        else d.state='queued';
      }else if(d.state==='sending'){
        let alive=false;if(row.owner_pid)try{process.kill(row.owner_pid,0);alive=true;}catch(error){alive=(error as NodeJS.ErrnoException).code!=='ESRCH';}
        if(alive)continue;d.state='uncertain';d.code='ARTIFACT_DELIVERY_INTERRUPTED';
      }else if(d.state==='queued'&&d.route.target){
        // Not started yet: it waits in the author's chat, and what holds it is said with the answer.
        const code=this.queueHold(`${d.route.target.provider}:${d.route.target.nativeId}`,d.requestId);
        if(code===d.code)continue;d.code=code;
      }else continue;
      d.updatedAt=turn?.finishedAt??d.updatedAt;
      this.db.prepare('UPDATE artifact_answer_deliveries SET payload=?,owner_pid=NULL WHERE attempt_id=?').run(JSON.stringify(d),row.attempt_id);
    }
  }
  noteHelp(id:string,questionId:string,revision:string|undefined,requestId:string){
    const r=this.revision(id,revision);this.question(id,r.revision,questionId);
    this.db.prepare('INSERT OR IGNORE INTO artifact_help VALUES(?,?,?,?,?)').run(id,r.revision,questionId,requestId,now());
  }
  private hasCompletedHelp(id:string,revision:string,questionId:string){
    const requests=this.db.prepare('SELECT request_id FROM artifact_help WHERE artifact_id=? AND revision=? AND question_id=?').all(id,revision,questionId) as any[];
    for(const r of requests){try{const row=this.db.prepare('SELECT payload FROM companion_turns WHERE request_id=?').get(r.request_id);if(row){const t=parse<any>(row);if(t.status==='completed'&&t.reply?.trim())return true;}}catch{/* No native response is proof of no delivered help. */}}
    return false;
  }
  attempt(id:string,attemptId:string){const a=this.attempts(id).find(a=>a.id===attemptId);if(!a)throw new ArtifactError('ARTIFACT_ATTEMPT_NOT_FOUND',404);return a;}
  /** An attempt on this question's current fingerprint, from any bundle revision that kept it. */
  attemptedCurrent(id:string,q:ArtifactQuestion){
    const fingerprint=questionRevision(q);
    return this.attempts(id).some(a=>a.questionId===q.id&&a.questionRevision===fingerprint);
  }
  aidState(id:string,q:ArtifactQuestion):QuestionAidState{
    const revision=questionRevision(q),row=this.db.prepare('SELECT payload FROM artifact_aids WHERE artifact_id=? AND question_id=? AND question_revision=?').get(id,q.id,revision);
    return row?parse<QuestionAidState>(row):{questionId:q.id,questionRevision:revision,stage:'locked',version:0};
  }
  private setAid(id:string,q:ArtifactQuestion,stage:AidStage){
    const state=this.aidState(id,q);if(AID_STAGES.indexOf(stage)<=AID_STAGES.indexOf(state.stage))return state;
    const next={...state,stage,version:state.version+1};
    this.db.prepare('INSERT INTO artifact_aids VALUES(?,?,?,?,?) ON CONFLICT(artifact_id,question_id,question_revision) DO UPDATE SET payload=excluded.payload').run(id,q.id,state.questionRevision,q.taskId,JSON.stringify(next));
    return next;
  }
  explainAid(id:string,raw:unknown){
    const v=z.object({questionId:artifactId,revision:digest,expectedVersion:z.number().int().min(0),requestId:z.string().uuid()}).strict().parse(raw);
    const {q}=this.question(id,v.revision,v.questionId);if(!q.guidance)throw new ArtifactError('ARTIFACT_GUIDANCE_REQUIRED');
    this.tx(()=>this.operation(v.requestId,['explain-aid',id,v],()=>{
      if(this.revision(id).revision!==v.revision||this.aidState(id,q).version!==v.expectedVersion)throw new ArtifactError('ARTIFACT_AID_CONFLICT');
      // Try first: no hint or solution opens before an attempt on this question as it reads now.
      if(!this.attemptedCurrent(id,q))throw new ArtifactError('ARTIFACT_AID_ATTEMPT_REQUIRED');
      return this.setAid(id,q,'solution');
    }));return this.detail(id,v.revision);
  }
  saveReview(id:string,r:ArtifactReview){
    this.tx(()=>{
      const old=this.db.prepare('SELECT artifact_id,payload FROM artifact_reviews WHERE id=?').get(r.id) as {artifact_id:string;payload:string}|undefined;
      if(old&&(old.artifact_id!==id||parse<ArtifactReview>(old).attemptId!==r.attemptId))throw new ArtifactError('ARTIFACT_OPERATION_CONFLICT');
      const a=this.attempt(id,r.attemptId),{q}=this.question(id,a.revision,a.questionId);
      let visible=r;
      if(q.pretest){
        // The one place that owns the pre-test rule: never a verdict, never the answer.
        // Whatever the reviewer returns, the result is ungraded and the published feedback is the fixed
        // neutral line. The reviewer's own text stays in its private review conversation.
        // No aid stage opens; the course below answers the question.
        visible={...r,result:'ungraded',...(r.status==='completed'?{feedback:PRETEST_NEUTRAL_FEEDBACK}:{})};
      }else if(q.guidance&&r.status==='completed'&&['partial','fail'].includes(r.result)){
        const stage=AID_STAGES[Math.min(3,AID_STAGES.indexOf(a.aidStageAtSubmit??'locked')+1)] as Exclude<AidStage,'locked'>;
        // A grader sees the reference. Its free-form reply must not bypass progressive disclosure.
        visible={...r,feedback:q.guidance[stage]};
        if(a.aidStageAtSubmit&&!this.db.prepare('SELECT 1 FROM artifact_aid_reviews WHERE attempt_id=?').get(a.id)){
          this.setAid(id,q,stage);this.db.prepare('INSERT INTO artifact_aid_reviews VALUES(?,?)').run(a.id,r.id);
        }
      }else if(q.guidance&&r.status==='completed'&&r.result==='ungraded')visible={...r,feedback:'This attempt is ungraded. The Tutor must verify the reference before assessment.'};
      this.db.prepare('INSERT INTO artifact_reviews VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(r.id,id,JSON.stringify(visible));
    });
  }
  /** Reconcile native completion receipts even when the reader is no longer open. No model call. */
  reconcileReviews(id?:string){
    const rows=id?this.db.prepare("SELECT artifact_id,payload FROM artifact_reviews WHERE artifact_id=? AND json_extract(payload,'$.status')='running'").all(id):
      this.db.prepare("SELECT artifact_id,payload FROM artifact_reviews WHERE json_extract(payload,'$.status')='running'").all();
    for(const row of rows as any[]){const next=this.receivedReview(row.artifact_id,parse<ArtifactReview>(row));if(next)this.saveReview(row.artifact_id,next);}
  }
  /**
   * What a running review becomes from its native receipt, computed without writing; null while no receipt settles it.
   * reconcileReviews stores it; the read model (#409 D) reads it as is, so a received verdict counts before any page opens.
   */
  private receivedReview(artifactId:string,review:ArtifactReview):ArtifactReview|null{
    let turn:any;
    try{const t=this.db.prepare('SELECT payload FROM companion_turns WHERE id=?').get(review.turnId);if(t)turn=parse<any>(t);}catch{/* No native receipt. */}
    if(!turn)return null;
    if(turn.status==='completed'){
      let feedback=turn.reply||'The reviewer completed without a usable response.',result:ArtifactReview['result']='ungraded';
      try{const value=z.object({feedback:z.string().min(1).max(12000),result:z.enum(['pass','partial','fail','ungraded'])}).parse(JSON.parse(turn.reply.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'')));feedback=value.feedback;result=value.result;}catch{/* Conversational feedback remains ungraded. */}
      const row=this.db.prepare('SELECT payload FROM artifact_attempts WHERE id=? AND artifact_id=?').get(review.attemptId,artifactId);
      if(!row)throw new ArtifactError('ARTIFACT_ATTEMPT_NOT_FOUND',404);
      const a=parse<ArtifactAttempt>(row),{q}=this.question(artifactId,a.revision,a.questionId);
      if(!q.reference||q.purpose!=='practice'||q.pretest)result='ungraded'; // saveReview also owns the pre-test feedback.
      return {...review,status:'completed',feedback,result,nativeId:turn.nativeId??null,finishedAt:turn.completedAt??now()};
    }
    if(['failed','interrupted'].includes(turn.status))return {...review,status:'failed',error:turn.error??turn.status,finishedAt:turn.completedAt??null,nativeId:turn.nativeId??null};
    return null;
  }
  /**
   * #409 D: one document's answers with their reviews, read only: no delivery or review reconcile, no write. A running
   * review whose native receipt arrived reads as reconcileReviews will store it.
   */
  readAttempts(id:string):Pick<ArtifactAttempt,'id'|'questionId'|'assistance'|'createdAt'|'reviews'>[]{
    const reviews=(this.db.prepare('SELECT payload FROM artifact_reviews WHERE artifact_id=? ORDER BY rowid').all(id) as any[]).map(parse<ArtifactReview>).map(review=>{
      if(review.status!=='running')return review;
      try{return this.receivedReview(id,review)??review;}catch{return review;}
    });
    return (this.db.prepare('SELECT payload FROM artifact_attempts WHERE artifact_id=? ORDER BY rowid').all(id) as any[]).map(parse<ArtifactAttempt>)
      .map(a=>({id:a.id,questionId:a.questionId,assistance:a.assistance,createdAt:a.createdAt,reviews:reviews.filter(r=>r.attemptId===a.id)}));
  }
  /** #409 D: the document's Read mark: when, and the revision it was on (null for a mark stored before the revision was kept). */
  readMark(id:string):{at:string;revision:string|null}|null{
    const row=this.db.prepare('SELECT payload FROM artifact_preferences WHERE id=?').get(id);if(!row)return null;
    const p=parse<{readAt?:string|null;readRevision?:string|null}>(row);return p.readAt?{at:p.readAt,revision:p.readRevision??null}:null;
  }
  /** #409 D: every stored revision of a document, oldest first: when it was registered and the concept ids it named. */
  revisionMarks(id:string):{revision:string;at:string;conceptIds:string[]}[]{
    return (this.db.prepare('SELECT revision,payload FROM artifact_revisions WHERE artifact_id=?').all(id) as {revision:string;payload:string}[]).flatMap(row=>{
      try{const r=JSON.parse(row.payload) as RevisionRow;return [{revision:row.revision,at:r.registeredAt,conceptIds:r.manifest.conceptIds??[]}];}catch{return [];}
    }).sort((a,b)=>a.at.localeCompare(b.at));
  }
  markRecorded(a:ArtifactAttempt,recorded:NonNullable<ArtifactAttempt['recorded']>){
    this.tx(()=>{const current=this.attempt(a.artifactId,a.id);if(current.recorded&&current.recorded.reviewId!==recorded.reviewId)throw new ArtifactError('ARTIFACT_REVIEW_ALREADY_RECORDED');
      this.db.prepare('UPDATE artifact_attempts SET payload=? WHERE id=?').run(JSON.stringify({...current,reviews:[],recorded}),a.id);});
  }
  content(id:string,revision:string,path:string){
    const r=this.revision(id,revision);if(!r.files.some(f=>f.path===path))throw new ArtifactError('ARTIFACT_ASSET_NOT_FOUND',404);
    const root=realpathSync(join(this.runtime.dataDir,'artifacts','bundles',id,revision)),file=resolve(root,path);
    if(!file.startsWith(root+sep)||realpathSync(file)!==file)throw new ArtifactError('ARTIFACT_ASSET_NOT_FOUND',404);
    const bytes=readFileSync(file);
    if(extname(file)==='.json'){
      try{if(JSON.parse(bytes.toString('utf8')).schema==='master-board.artifact/1')throw new ArtifactError('ARTIFACT_PRIVATE_MANIFEST',404);}catch(e){if(e instanceof ArtifactError)throw e;}
    }
    return {bytes,mime:ARTIFACT_MIMES[extname(file)]??'application/octet-stream'};
  }
  get learningRoot(){return configuredLearningRoot(this.runtime);}
  /** #409 D: every course concept id → the union of its `prerequisiteIds`, from the valid course files only (as courses()). */
  coursePrerequisites():Map<string,string[]>{
    const dir=join(this.learningRoot,'courses'),out=new Map<string,string[]>();
    if(existsSync(dir))for(const f of readdirSync(dir).filter(n=>n.endsWith('.json')).slice(0,100)){
      try{const path=join(dir,f);if(lstatSync(path).isSymbolicLink()||lstatSync(path).size>1_000_000)continue;
        for(const c of CourseSchema.parse(JSON.parse(readFileSync(path,'utf8'))).concepts)out.set(c.id,[...new Set([...(out.get(c.id)??[]),...c.prerequisiteIds])]);
      }catch{/* Invalid courses are absent, as in courses(). */}
    }
    return out;
  }
  /** #409 D: the aid stages stored for one question, any revision of it. */
  aidStages(id:string,questionId:string):string[]{
    return (this.db.prepare('SELECT payload FROM artifact_aids WHERE artifact_id=? AND question_id=?').all(id,questionId) as {payload:string}[]).flatMap(row=>{try{return [String(JSON.parse(row.payload).stage)];}catch{return [];}});
  }
  courses():CoursesSnapshot{
    this.reconcileReviews();
    const dir=join(this.learningRoot,'courses'),courses:CourseView[]=[],problems:string[]=[],paths=new Map(this.acceptedCoursePaths().map(p=>[p.id,p]));
    if(existsSync(dir))for(const f of readdirSync(dir).filter(n=>n.endsWith('.json')).slice(0,100)){
      try{const path=join(dir,f);if(lstatSync(path).isSymbolicLink()||lstatSync(path).size>1_000_000)throw new Error('Invalid course source');
        const doc=CourseSchema.parse(JSON.parse(readFileSync(path,'utf8')));courses.push(this.courseView(doc,path,paths.get(doc.id)));
      }catch(e){problems.push(`${f}: invalid or unavailable course source`);}
    }
    let evening:CoursesSnapshot['evening']={hour:18,minute:30,timezone:boardTimezone(),enabled:false,lastRun:null};
    try{const data=JSON.parse(readFileSync(join(this.runtime.dataDir,'artifacts','evening.json'),'utf8'));evening={...evening,...data};
      if(typeof data.automationId==='string'&&/^[a-z0-9-]+$/.test(data.automationId)){
        try{const config=parseToml(readFileSync(join(this.runtime.home,'.codex','automations',data.automationId,'automation.toml'),'utf8'));evening.enabled=config.status==='ACTIVE';}catch{evening.enabled=false;}
      }
    }catch{/* Not configured. */}
    return {courses,problems,evening};
  }
  course(id:string){artifactId.parse(id);const c=this.courses().courses.find(c=>c.id===id);if(!c)throw new ArtifactError('COURSE_NOT_FOUND',404);return c;}
  private courseView(doc:CourseDocument,source:string,path?:LibraryPath):CourseView{
    const revision=hashArtifact(doc); // Remains the legacy metadata writer's concurrency token.
    doc=this.courseDocument(doc,path);
    const ids=new Set([...doc.artifactIds,...doc.sections.flatMap(s=>s.artifactIds),...doc.concepts.flatMap(c=>c.artifactIds)]);
    const orderedArtifacts=[...new Set([...doc.sections.flatMap(s=>s.artifactIds),...doc.artifactIds,...doc.concepts.flatMap(c=>c.artifactIds)])];
    const rank=(id:string)=>{const i=orderedArtifacts.indexOf(id);return i<0?Number.MAX_SAFE_INTEGER:i;};
    const artifacts=this.list().filter(a=>ids.has(a.id)||!path&&a.courseId===doc.id).sort((a,b)=>rank(a.id)-rank(b.id)||a.id.localeCompare(b.id)),attempts=this.attempts().filter(a=>artifacts.some(x=>x.id===a.artifactId));
    return this.finishCourseView(doc,source,revision,artifacts,attempts,path,ids);
  }
  private courseDocument(doc:CourseDocument,path?:LibraryPath):CourseDocument{
    if(path){
      const artifactIds=[...new Set(path.steps.flatMap(s=>artifactRefs(s.refs).map(r=>r.artifactId)))],members=new Set(artifactIds);
      const questionOrder=[...new Map(path.steps.flatMap(s=>artifactRefs(s.refs).flatMap(r=>r.questionId?[{artifactId:r.artifactId,questionId:r.questionId}]:[])).map(r=>[JSON.stringify(r),r])).values()];
      const concepts=doc.concepts.map(c=>({...c,artifactIds:c.artifactIds.filter(id=>members.has(id))}));
      doc={...doc,title:path.title,artifactIds,questionOrder,concepts,sections:path.steps.map(step=>({id:step.id,title:step.title,summary:step.title,
        artifactIds:[...new Set(artifactRefs(step.refs).map(r=>r.artifactId))],conceptIds:concepts.filter(c=>c.artifactIds.some(id=>artifactRefs(step.refs).some(r=>r.artifactId===id))).map(c=>c.id)}))};
    }
    return doc;
  }
  private finishCourseView(doc:CourseDocument,source:string,revision:string,artifacts:ArtifactSummary[],attempts:ArtifactAttempt[],path:LibraryPath|undefined,ids:Set<string>):CourseView{
    let next:CourseView['next']=[];
    for(const a of artifacts)for(const q of this.revision(a.id).manifest.questions){
      if(q.purpose!=='practice')continue;
      const last=attempts.filter(x=>x.artifactId===a.id&&x.questionId===q.id&&x.questionRevision===questionRevision(q)).at(-1);
      if(!last)next.push({artifactId:a.id,questionId:q.id,reason:'unanswered'});
      else if(q.pretest)continue; // One try is the whole pre-test: no review to wait for, nothing to retry.
      else {const review=last.reviews.at(-1);if(!review||review.status!=='completed'||review.result==='ungraded')next.push({artifactId:a.id,questionId:q.id,reason:'review-pending'});
        else if(review.result!=='pass')next.push({artifactId:a.id,questionId:q.id,reason:'retry'});}
    }
    const questionRank=new Map((doc.questionOrder??[]).map((q,i)=>[JSON.stringify([q.artifactId,q.questionId]),i]));
    next.sort((a,b)=>(questionRank.get(JSON.stringify([a.artifactId,a.questionId]))??Number.MAX_SAFE_INTEGER)-(questionRank.get(JSON.stringify([b.artifactId,b.questionId]))??Number.MAX_SAFE_INTEGER));
    if(path){
      const statuses=new Map(next.map(q=>[JSON.stringify([q.artifactId,q.questionId]),q.reason]));
      const refs=artifactRefs(path.steps.find(s=>s.id===path.next)?.refs??[]);
      next=[...new Map(refs.flatMap(ref=>ref.questionId?[{artifactId:ref.artifactId,questionId:ref.questionId}]:[]).map(ref=>[JSON.stringify(ref),ref])).values()]
        .map(ref=>({...ref,reason:statuses.get(JSON.stringify([ref.artifactId,ref.questionId]))??(attempts.some(a=>a.artifactId===ref.artifactId&&a.questionId===ref.questionId)?'retry':'unanswered')}));
    }
    return {...doc,revision,source,warnings:[...ids].filter(id=>!artifacts.some(a=>a.id===id)).map(id=>`Artifact unavailable: ${id}`),artifacts,attempts,next};
  }
  putCourse(raw:unknown,expectedRevision:string|null){
    const doc=CourseSchema.parse(raw),dir=join(this.learningRoot,'courses'),path=join(dir,doc.id+'.json');
    const members=new Set([...doc.artifactIds,...doc.sections.flatMap(s=>s.artifactIds),...doc.concepts.flatMap(c=>c.artifactIds)]);
    mkdirSync(dir,{recursive:true,mode:0o700});if(lstatSync(dir).isSymbolicLink())throw new ArtifactError('COURSE_SOURCE_SYMLINK');
    const lock=path+'.lock';let fd:number;
    try{fd=openSync(lock,'wx',0o600);}catch{throw new ArtifactError('COURSE_WRITER_BUSY');}
    // The CLI is the writer; explicit expected revisions prevent stale consolidation.
    try{
    const prior=existsSync(path)?CourseSchema.parse(JSON.parse(readFileSync(path,'utf8'))):null;
    if((prior?hashArtifact(prior):null)!==expectedRevision)throw new ArtifactError('COURSE_REVISION_CONFLICT');
    // Check only the order entries this write adds. An entry kept unchanged from the stored course can go stale
    // when a page is republished with new question ids (8 Nov: cs336-2026-cours-01-video). Before this, every
    // later write of that course failed with COURSE_ORDER_UNKNOWN_QUESTION, also a write that never touched
    // the order, such as the evening course. The course view already ignores an entry with no question.
    const kept=new Set((prior?.questionOrder??[]).map(item=>JSON.stringify([item.artifactId,item.questionId])));
    for(const item of doc.questionOrder??[]){
      if(kept.has(JSON.stringify([item.artifactId,item.questionId])))continue;
      const artifact=this.revision(item.artifactId);
      if((!members.has(item.artifactId)&&artifact.manifest.courseId!==doc.id)||!artifact.manifest.questions.some(q=>q.id===item.questionId))throw new ArtifactError('COURSE_ORDER_UNKNOWN_QUESTION');
    }
    const tmp=path+'.'+randomUUID()+'.tmp';writeFileSync(tmp,JSON.stringify(doc,null,2)+'\n',{mode:0o600});renameSync(tmp,path);return this.course(doc.id);
    }finally{closeSync(fd);unlinkSync(lock);}
  }
}
