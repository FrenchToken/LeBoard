import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { publicSources, canonicalNewsUrl } from './news-validation';
import { SUSPENDED_DEFAULTS, V3_NEW_SOURCE_IDS } from './news-sources';
import { PRIVATE_ROUTINE, safeWorkflowText } from './workflow-safe';
import type { BriefSourceRecord, BriefSourceChange, BriefSourcesResult } from '../shared/workflow-details';

/** The fixed request of the v2 source change (#266): its presence proves the change ran. */
export const SOURCES_V2_REQUEST='266b7e2a-0d6c-4c55-9a26-000000000266';
/** The fixed request of the v3 source change (#276): code collection specs and the new sources. */
export const SOURCES_V3_REQUEST='276b7e2a-0d6c-4c55-9a26-000000000276';
/** The fixed request of the v4 source change (#523): the four Reddit sources start suspended. A fresh install seeds under it. */
export const SOURCES_V4_REQUEST='523b7e2a-0d6c-4c55-9a26-000000000523';
/** Sources in one registry. v3 has about 50 public sources; 40 was the v2 limit. */
export const SOURCE_LIMIT=100;
/**
 * The private-word check reads a source's whole record: name, note and addresses. It always applies. `collect.aiOnly`
 * only narrows which articles the collector keeps; it never skips this check.
 */
export const privateSourceText=(text:string)=>PRIVATE_ROUTINE.test(text);
/**
 * The local allow-list: built-in source ids that skip the private-word check, in `<data folder>/news-source-allow.json`
 * (a JSON array of ids). It lives outside git and is never exported. A missing or invalid file allows nothing.
 */
export const NEWS_SOURCE_ALLOW_FILE='news-source-allow.json';
export function readNewsSourceAllow(dataDir:string|null|undefined):ReadonlySet<string>{
  if(!dataDir)return new Set();
  try{
    const raw=JSON.parse(readFileSync(join(dataDir,NEWS_SOURCE_ALLOW_FILE),'utf8'));
    return Array.isArray(raw)&&raw.every(id=>typeof id==='string'&&id.length>0&&id.length<=100)?new Set(raw):new Set();
  }catch{return new Set();}
}
export class NewsSourceError extends Error{constructor(readonly code:string,readonly status:400|404|409=409){super(code);}}
const safeText=z.string().trim().min(1).max(1000).refine(v=>!PRIVATE_ROUTINE.test(v)&&!safeWorkflowText(v).redacted);
const base={requestId:z.string().uuid(),expectedVersion:z.number().int().positive(),reason:safeText};
const add=z.object({...base,source:z.object({name:safeText.max(100),url:z.string().max(2000),feedUrl:z.string().max(2000).nullable().optional(),group:z.enum(['papers','engineering','releases','clinical','analysis','community']),kind:z.enum(['primary','analysis','community'])}).strict()}).strict();
const remove=z.object({...base,sourceId:z.string().min(1).max(100)}).strict();
const rollback=z.object({...base,targetVersion:z.number().int().positive()}).strict();
const suspend=z.object({...base,sourceId:z.string().min(1).max(100),by:z.enum(['owner','agent']).default('owner')}).strict();
const resume=z.object({...base,sourceId:z.string().min(1).max(100)}).strict();
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function sourceUrl(value:string):string{
  try{
    if(/[\s\u0000-\u001f]/.test(value)||PRIVATE_ROUTINE.test(decodeURIComponent(value))||safeWorkflowText(decodeURIComponent(value)).redacted)throw Error();
    const u=new URL(canonicalNewsUrl(value));
    if(u.hostname.endsWith('.')||/\.(lan|home|onion|invalid)$/.test(u.hostname)||[...u.searchParams.keys()].some(k=>/token|secret|key|auth|signature|password|credential|code|session/i.test(k)))throw Error();
    return u.toString();
  }catch{throw new NewsSourceError('NEWS_SOURCE_URL_REFUSED',400);}
}
export class NewsSourceRegistry{
  /** A source the check refuses is never seeded, never added, and never listed, even when an older change stored it. */
  private readonly hidden:(s:BriefSourceRecord)=>boolean;
  constructor(private db:DatabaseSync,isPrivate:(text:string)=>boolean=privateSourceText,allow:ReadonlySet<string>=new Set()){
    // Only a built-in source can be allowed: a source he adds never skips the check.
    const builtIn=new Set(publicSources().map(s=>s.id));
    this.hidden=s=>!(allow.has(s.id)&&builtIn.has(s.id))&&isPrivate(JSON.stringify(s));
    db.exec('CREATE TABLE IF NOT EXISTS news_source_changes(version INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL)');
    this.tx(()=>{if(!this.latest())this.append('seed',publicSources().filter(s=>!this.hidden(s)),SOURCES_V4_REQUEST,'Sources publiques configurées du brief.',null,'seed');});
    this.tx(()=>this.migrateV2());
    this.tx(()=>this.migrateV3());
    this.tx(()=>this.migrateV4());
    this.tx(()=>this.restoreAllowed(allow));
  }
  /**
   * Morning brief v3 (#276), once per installation and as one versioned change: each default source gets the way the
   * code collector reads it (and a working feed address where the old one stopped), and the new sources are added
   * (labs, tech news, Reddit, YouTube channels, health AI journals). A source he removed after this change is never
   * added again. A source he added keeps its addresses; the collector derives how to read it.
   */
  private migrateV3(){
    if(this.db.prepare('SELECT 1 FROM news_source_changes WHERE request_id IN (?,?)').get(SOURCES_V3_REQUEST,SOURCES_V4_REQUEST))return;
    const defaults=new Map(publicSources().map(s=>[s.id,s]));
    const items=this.current().items.map(s=>{const d=defaults.get(s.id);return d&&s.access!=='personal'?{...s,feedUrl:d.feedUrl,...(d.collect?{collect:d.collect}:{})}:s;});
    const urls=new Set(items.flatMap(s=>[s.url,s.feedUrl].filter((u):u is string=>!!u).map(canonicalNewsUrl)));
    for(const id of V3_NEW_SOURCE_IDS){
      const source=defaults.get(id);
      if(!source||items.some(s=>s.id===source.id)||[source.url,source.feedUrl].some(u=>u&&urls.has(canonicalNewsUrl(u)))||items.length>=SOURCE_LIMIT||this.hidden(source))continue;
      items.push(source);
    }
    this.append('seed',items,SOURCES_V3_REQUEST,'Brief v3 : sources lues par le code (flux, API, pages) et nouvelles sources (labos, presse tech, Reddit, YouTube, revues).',null,'seed-v3');
  }
  /**
   * #523, once per installation and as one versioned change: the four Reddit sources and npj Digital Medicine that the store still holds get the
   * default suspension (Reddit ended RSS on 13/11/2026). The change is recorded even when nothing moved, so a source he
   * resumes later is never suspended again by a restart, and a source he removed is never added back. History is never
   * rewritten: the change is a new version that keeps the one before it.
   */
  private migrateV4(){
    if(this.db.prepare('SELECT 1 FROM news_source_changes WHERE request_id=?').get(SOURCES_V4_REQUEST))return;
    const items=this.current().items.map(s=>SUSPENDED_DEFAULTS[s.id]&&!s.suspended?{...s,suspended:{...SUSPENDED_DEFAULTS[s.id]}}:s);
    this.append('seed',items,SOURCES_V4_REQUEST,'Brief #523 : les quatre sources Reddit (fin du RSS le 13/11/2026) et npj Digital Medicine (page de connexion) sont suspendues.',null,'seed-v4');
  }
  /**
   * Morning brief v2 (#266), once per installation and as a versioned change: the lab news pages and the agent
   * release notes read together as "releases", and the new release and clinical sources are added. A source he removed
   * after this change is never added again, because the change is recorded even when nothing moved.
   */
  private migrateV2(){
    // A fresh install since #276 seeds the v3 sources under the v3 request: v2 is already inside it.
    if(this.db.prepare('SELECT 1 FROM news_source_changes WHERE request_id IN (?,?,?)').get(SOURCES_V2_REQUEST,SOURCES_V3_REQUEST,SOURCES_V4_REQUEST))return;
    const defaults=publicSources(),prior=this.current().items,regroup=new Map(defaults.filter(s=>s.group==='releases'||s.group==='clinical').map(s=>[s.id,s]));
    const items=prior.map(s=>regroup.has(s.id)&&s.access!=='personal'?{...s,group:regroup.get(s.id)!.group,feedUrl:s.feedUrl??regroup.get(s.id)!.feedUrl}:s);
    const urls=new Set(items.map(s=>canonicalNewsUrl(s.url)));
    for(const source of regroup.values())if(!items.some(s=>s.id===source.id)&&!urls.has(canonicalNewsUrl(source.url))&&items.length<SOURCE_LIMIT)items.push(source);
    this.append('seed',items,SOURCES_V2_REQUEST,'Brief v2 : sources des nouveaux usages (Claude, Codex, autres agents) et de l’IA clinique.',null,'seed-v2');
  }
  /**
   * On every start: a built-in source on the local allow-list that the registry no longer holds (filtered out while the
   * list was missing, or removed) comes back, as one versioned system change.
   */
  private restoreAllowed(allow:ReadonlySet<string>){
    const stored=this.latest()?.after??[],missing=publicSources().filter(s=>allow.has(s.id)&&!stored.some(item=>item.id===s.id));
    const room=Math.max(0,SOURCE_LIMIT-stored.length),added=missing.slice(0,room);
    if(added.length)this.append('seed',[...stored,...added],randomUUID(),'Sources autorisées localement rétablies.',null,'seed-allow');
  }
  private tx<T>(f:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const r=f();this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  private latest():BriefSourceChange|null{const r=this.db.prepare('SELECT payload FROM news_source_changes ORDER BY version DESC LIMIT 1').get() as {payload:string}|undefined;return r?JSON.parse(r.payload):null;}
  current(){const change=this.latest()!;return {version:change.version,items:change.after.filter(s=>!this.hidden(s))};}
  at(version:number){const r=this.db.prepare('SELECT payload FROM news_source_changes WHERE version=?').get(version) as {payload:string}|undefined;if(!r)throw new NewsSourceError('NEWS_SOURCE_VERSION_NOT_FOUND',404);return (JSON.parse(r.payload) as BriefSourceChange).after.filter(s=>!this.hidden(s));}
  history(){return {changes:this.db.prepare('SELECT payload FROM news_source_changes ORDER BY version DESC LIMIT 100').all().map(r=>JSON.parse(r.payload as string) as BriefSourceChange)};}
  private append(action:BriefSourceChange['action'],after:BriefSourceRecord[],requestId:string,reason:string,rollbackOf:number|null,inputHash:string,actor:BriefSourceChange['actor']=action==='seed'?'system':'Owner'):BriefSourcesResult{
    const prior=this.latest(),change:BriefSourceChange={id:randomUUID(),version:(prior?.version??0)+1,at:new Date().toISOString(),actor,requestId,reason,action,rollbackOf,before:prior?.after??[],after};
    this.db.prepare('INSERT INTO news_source_changes VALUES(?,?,?,?,?)').run(change.version,change.id,requestId,inputHash,JSON.stringify(change));return {version:change.version,items:after,change};
  }
  /** #523: the Board suspends sources that failed with a permanent answer in several editions. One change, actor `system`. */
  suspendByBoard(entries:{id:string;reason:string}[]):BriefSourcesResult|null{
    return this.tx(()=>{
      const prior=this.current(),since=new Date().toISOString(),wanted=new Map(entries.map(e=>[e.id,e.reason]));
      const items=prior.items.map(s=>wanted.has(s.id)&&!s.suspended&&s.access!=='personal'?{...s,suspended:{reason:wanted.get(s.id)!,since,by:'board' as const}}:s);
      if(items.every((s,i)=>s===prior.items[i]))return null;
      return this.append('suspend',items,randomUUID(),[...wanted.values()][0].slice(0,300),null,hash(['suspend-board',[...wanted.keys()]]),'system');
    });
  }
  mutate(action:'add'|'remove'|'rollback'|'suspend'|'resume',raw:unknown):BriefSourcesResult{
    const parsed=(action==='add'?add:action==='remove'?remove:action==='suspend'?suspend:action==='resume'?resume:rollback).safeParse(raw);
    if(!parsed.success)throw new NewsSourceError('NEWS_SOURCE_INPUT_INVALID',400);
    const v=parsed.data,inputHash=hash([action,v]);
    return this.tx(()=>{
      const replay=this.db.prepare('SELECT input_hash,payload FROM news_source_changes WHERE request_id=?').get(v.requestId) as {input_hash:string;payload:string}|undefined;
      if(replay){if(replay.input_hash!==inputHash)throw new NewsSourceError('NEWS_SOURCE_REQUEST_CONFLICT');const change=JSON.parse(replay.payload);return {version:change.version,items:(change.after as BriefSourceRecord[]).filter(s=>!this.hidden(s)),change};}
      const prior=this.current();if(prior.version!==v.expectedVersion)throw new NewsSourceError('NEWS_SOURCE_VERSION_CONFLICT');
      let items=[...prior.items],target:number|null=null;
      if('source' in v){
        const url=sourceUrl(v.source.url),feedUrl=v.source.feedUrl?sourceUrl(v.source.feedUrl):null;
        if(items.length>=SOURCE_LIMIT)throw new NewsSourceError('NEWS_SOURCE_LIMIT');
        const urls=new Set(items.flatMap(s=>[s.url,s.feedUrl].filter(Boolean).map(u=>canonicalNewsUrl(u!))));
        if([url,feedUrl].filter(Boolean).some(u=>urls.has(canonicalNewsUrl(u!))))throw new NewsSourceError('NEWS_SOURCE_DUPLICATE');
        items.push({...v.source,id:'custom-'+hash(url).slice(0,20),url,feedUrl,access:'public',note:'URL validée ; lecture et accès non encore vérifiés.'});
      }else if('sourceId' in v){
        const found=items.find(s=>s.id===v.sourceId);if(!found)throw new NewsSourceError('NEWS_SOURCE_NOT_FOUND',404);
        if(action==='suspend'){
          if(found.access==='personal')throw new NewsSourceError('NEWS_SOURCE_INPUT_INVALID',400);
          items=items.map(s=>s.id===v.sourceId?{...s,suspended:{reason:v.reason,since:new Date().toISOString(),by:(v as unknown as {by:'owner'|'agent'}).by}}:s);
        }else if(action==='resume'){
          items=items.map(s=>{if(s.id!==v.sourceId)return s;const{suspended:_gone,...rest}=s;return rest;});
        }else items=items.filter(s=>s.id!==v.sourceId);
      }else{target=v.targetVersion;items=this.at(target);}
      if(items.some(this.hidden))throw new NewsSourceError('NEWS_SOURCE_PRIVATE',400);
      return this.append(action,items,v.requestId,v.reason,target,inputHash,action==='suspend'&&(v as {by?:string}).by==='agent'?'agent':'Owner');
    });
  }
}
