import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { MainAgentEntry, MainAgentsSnapshot } from '../shared/main-agents';
import type { AgentSession } from '../shared/contracts';
import { PERSONAL_ROLE_LABEL, type PersonalRole } from '../shared/personal-agents';
import { defaultAppearance } from '../shared/agents-team';
import { desktopConversations, type DesktopSession } from './native-apps';

export class MainAgentError extends Error {
  constructor(readonly code: string, readonly status: 400 | 404 | 409 = 409) { super(code); }
}
const requestId = z.string().uuid();
export const MainAgentAddSchema = z.object({ requestId, sessionId: z.string().min(1).max(250), label: z.string().trim().min(1).max(180).optional() }).strict();
export const MainAgentRemoveSchema = z.object({ requestId, expectedVersion: z.number().int().min(1) }).strict();
export const MainAgentRenameSchema = MainAgentRemoveSchema.extend({ label: z.string().trim().min(1).max(180) }).strict();
export const MainAgentOrderSchema = MainAgentRemoveSchema.extend({ ids: z.array(z.string().min(1).max(100)).max(26) }).strict();
export const AgentAppearanceSchema = MainAgentRemoveSchema.extend({ label: z.string().trim().min(1).max(180), colour: z.enum(['rose','blue','oat','lilac','clay']), accessory: z.enum(['headset','book','whistle','none']) }).strict();
export const CharacterFamilySchema = MainAgentRemoveSchema.extend({ family: z.enum(['tiles','drops']) }).strict();
type RoleIdentity = { role: PersonalRole; nativeId: string; desktopId?:string };
type Row = { id: string; session_id: string; label: string; provider: 'claude' | 'codex'; position: number; desktop_id:string|null;custom_label:number };

/** Organisation only: registration never sends, forks, launches, archives or changes role schedules. */
export class MainAgents {
  private desktopFailures=new Map<string,string|null>();
  constructor(private db: DatabaseSync, private roles: () => RoleIdentity[]) {
    db.exec(`CREATE TABLE IF NOT EXISTS main_agent_appearance(id TEXT PRIMARY KEY,label TEXT NOT NULL,colour TEXT NOT NULL,accessory TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS main_agent_style(id INTEGER PRIMARY KEY CHECK(id=1),family TEXT NOT NULL);
      INSERT OR IGNORE INTO main_agent_style VALUES(1,'tiles');
      CREATE TABLE IF NOT EXISTS main_agents(id TEXT PRIMARY KEY,session_id TEXT NOT NULL UNIQUE,label TEXT NOT NULL,provider TEXT NOT NULL,position INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS main_agent_directory(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,ordering TEXT NOT NULL);
      INSERT OR IGNORE INTO main_agent_directory VALUES(1,1,'[]');
      CREATE TABLE IF NOT EXISTS main_agent_requests(id TEXT PRIMARY KEY,payload_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS main_agent_native_history(entry_id TEXT NOT NULL,session_id TEXT NOT NULL,PRIMARY KEY(entry_id,session_id));`);
    const columns=new Set((db.prepare('PRAGMA table_info(main_agents)').all() as {name:string}[]).map(c=>c.name));
    if(!columns.has('desktop_id'))db.exec('ALTER TABLE main_agents ADD COLUMN desktop_id TEXT');
    if(!columns.has('custom_label'))db.exec('ALTER TABLE main_agents ADD COLUMN custom_label INTEGER NOT NULL DEFAULT 0');
  }
  hasDesktopBindings(){return Boolean(this.db.prepare('SELECT 1 FROM main_agents WHERE desktop_id IS NOT NULL').get());}
  retired(sessionId:string){return Boolean(this.db.prepare('SELECT 1 FROM main_agent_native_history h JOIN main_agents a ON a.id=h.entry_id WHERE h.session_id=? AND a.session_id<>h.session_id').get(sessionId));}
  unverified(sessionId:string){const row=this.db.prepare('SELECT desktop_id FROM main_agents WHERE session_id=?').get(sessionId) as {desktop_id:string|null}|undefined;return Boolean(row?.desktop_id&&(this.desktopFailures.get(row.desktop_id)!==null));}
  followDesktop(rows:DesktopSession[]|null){
    if(rows)rows=desktopConversations(rows);
    const failures=new Map(this.desktopFailures);this.db.exec('BEGIN IMMEDIATE');
    try{
    for(const row of this.db.prepare('SELECT * FROM main_agents WHERE desktop_id IS NOT NULL').all() as Row[]){
      const found=rows?.filter(r=>r.desktopId===row.desktop_id&&r.local&&!r.archived)??[];
      if(found.length!==1){failures.set(row.desktop_id!,'MAIN_AGENT_DESKTOP_UNAVAILABLE');continue;}
      const current=found[0],next=`claude:${current.nativeId}`;
      if(next!==row.session_id){
        if(!current.priorNativeIds?.some(id=>`claude:${id}`===row.session_id)){failures.set(row.desktop_id!,'MAIN_AGENT_DESKTOP_IDENTITY_CHANGED');continue;}
        this.db.prepare('INSERT OR IGNORE INTO main_agent_native_history VALUES(?,?)').run(row.id,row.session_id);
        this.db.prepare('INSERT OR IGNORE INTO main_agent_native_history VALUES(?,?)').run(row.id,next);
        this.db.prepare('UPDATE main_agents SET session_id=? WHERE id=?').run(next,row.id);
        this.db.prepare('UPDATE main_agent_directory SET version=version+1 WHERE id=1').run();
      }
      failures.set(row.desktop_id!,null);
    }
    this.db.exec('COMMIT');this.desktopFailures=failures;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  retainedIds(): string[] { return (this.db.prepare('SELECT session_id FROM main_agents').all() as {session_id:string}[]).map(row=>row.session_id); }
  snapshot(): MainAgentsSnapshot {
    const meta = this.db.prepare('SELECT version,ordering FROM main_agent_directory WHERE id=1').get() as {version:number;ordering:string};
    const roles: MainAgentEntry[] = this.roles().map((role, order) => ({ id:`role:${role.role}`, label:PERSONAL_ROLE_LABEL[role.role],
      backing:{kind:'role',role:role.role},sessionId:`claude:${role.nativeId}`,provider:'claude',order,removable:false }));
    const entries = [...roles, ...(this.db.prepare('SELECT * FROM main_agents ORDER BY position,id').all() as Row[])
      .filter(row=>!roles.some(role=>role.sessionId===row.session_id)&&!this.roles().some(role=>row.desktop_id&&role.desktopId===row.desktop_id))
      .map(row=>({id:row.id,label:row.label,backing:{kind:'session' as const,sessionId:row.session_id,...(row.desktop_id?{desktopId:row.desktop_id}:{})},sessionId:row.session_id,provider:row.provider,order:row.position,removable:true,customLabel:Boolean(row.custom_label),unavailableReason:row.desktop_id?(this.desktopFailures.has(row.desktop_id)?this.desktopFailures.get(row.desktop_id)!:'MAIN_AGENT_DESKTOP_UNAVAILABLE'):null}))];
    const order = JSON.parse(meta.ordering) as string[], positions = new Map(order.map((id,i)=>[id,i]));
    entries.sort((a,b)=>(positions.get(a.id)??order.length+a.order)-(positions.get(b.id)??order.length+b.order));
    const appearance = new Map((this.db.prepare('SELECT * FROM main_agent_appearance').all() as {id:string;label:string;colour:import('../shared/agents-team').CharacterColour;accessory:import('../shared/agents-team').CharacterAccessory}[]).map(row=>[row.id,row]));
    const family = (this.db.prepare('SELECT family FROM main_agent_style WHERE id=1').get() as {family:import('../shared/agents-team').CharacterFamily}).family;
    return {version:meta.version,family,entries:entries.map((entry,order)=>{
      const saved=appearance.get(entry.id);
      return {...entry,order,...(saved?{label:saved.label,customLabel:true}:{}),appearance:saved?{colour:saved.colour,accessory:saved.accessory}:defaultAppearance(entry)};
    })};
  }
  private mutate(requestId:string,payload:unknown,expectedVersion:number|undefined,work:()=>boolean):MainAgentsSnapshot {
    const hash=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const receipt=this.db.prepare('SELECT payload_hash FROM main_agent_requests WHERE id=?').get(requestId) as {payload_hash:string}|undefined;
      if(receipt) {
        if(receipt.payload_hash!==hash)throw new MainAgentError('MAIN_AGENT_REQUEST_CONFLICT');
      } else {
        if(expectedVersion!==undefined && this.snapshot().version!==expectedVersion)throw new MainAgentError('MAIN_AGENT_VERSION_CONFLICT');
        if(work())this.db.prepare('UPDATE main_agent_directory SET version=version+1 WHERE id=1').run();
        this.db.prepare('INSERT INTO main_agent_requests VALUES(?,?)').run(requestId,hash);
      }
      const result=this.snapshot();this.db.exec('COMMIT');return result;
    } catch(error) { this.db.exec('ROLLBACK');throw error; }
  }
  add(input:z.infer<typeof MainAgentAddSchema>,session:AgentSession):MainAgentsSnapshot {
    if(!['claude','codex'].includes(session.provider)||!session.nativeId||session.spawnedBy?.address==='task-only')throw new MainAgentError('MAIN_AGENT_NATIVE_SESSION_REQUIRED',400);
    const canonical=`${session.provider}:${session.nativeId}`;
    const desktopId=session.provider==='claude'?session.desktopConversation?.id??null:null;
    return this.mutate(input.requestId,{action:'add',sessionId:canonical,label:input.label??null},undefined,()=>{
      if(this.roles().some(role=>canonical===`claude:${role.nativeId}`||desktopId&&role.desktopId===desktopId))return false;
      if(this.retainedIds().includes(canonical))return false;
      if(desktopId&&this.db.prepare('SELECT 1 FROM main_agents WHERE desktop_id=?').get(desktopId))return false;
      const current=this.snapshot();if(current.entries.length>=26)throw new MainAgentError('MAIN_AGENT_LIMIT',400);
      this.db.prepare('INSERT INTO main_agents(id,session_id,label,provider,position,desktop_id,custom_label) VALUES(?,?,?,?,?,?,?)').run(randomUUID(),canonical,input.label??session.title,session.provider,current.entries.length,desktopId,Number(Boolean(input.label)));
      if(desktopId)this.desktopFailures.set(desktopId,null);
      return true;
    });
  }
  remove(id:string,input:z.infer<typeof MainAgentRemoveSchema>):MainAgentsSnapshot {
    return this.mutate(input.requestId,{action:'remove',id,...input},input.expectedVersion,()=>{
      const current=this.snapshot(),entry=current.entries.find(e=>e.id===id);
      if(entry&&!entry.removable)throw new MainAgentError('MAIN_AGENT_ROLE_REQUIRED',400);
      if(!entry)return false;
      this.db.prepare('DELETE FROM main_agent_native_history WHERE entry_id=?').run(id);
      this.db.prepare('DELETE FROM main_agents WHERE id=?').run(id);
      this.db.prepare('UPDATE main_agent_directory SET ordering=? WHERE id=1').run(JSON.stringify(current.entries.filter(e=>e.id!==id).map(e=>e.id)));
      return true;
    });
  }
  rename(id:string,input:z.infer<typeof MainAgentRenameSchema>):MainAgentsSnapshot {
    return this.mutate(input.requestId,{action:'rename',id,...input},input.expectedVersion,()=>{
      const entry=this.snapshot().entries.find(entry=>entry.id===id);
      if(!entry)throw new MainAgentError('MAIN_AGENT_SESSION_UNAVAILABLE',404);
      if(entry.backing.kind==='role')throw new MainAgentError('MAIN_AGENT_ROLE_REQUIRED',400);
      if(entry.label===input.label&&entry.customLabel)return false;
      this.db.prepare('UPDATE main_agents SET label=?,custom_label=1 WHERE id=?').run(input.label,id);
      return true;
    });
  }
  appearance(id:string,input:z.infer<typeof AgentAppearanceSchema>):MainAgentsSnapshot {
    return this.mutate(input.requestId,{action:'appearance',id,...input},input.expectedVersion,()=>{
      if(!this.snapshot().entries.some(entry=>entry.id===id))throw new MainAgentError('MAIN_AGENT_SESSION_UNAVAILABLE',404);
      this.db.prepare('INSERT INTO main_agent_appearance VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,colour=excluded.colour,accessory=excluded.accessory').run(id,input.label,input.colour,input.accessory);
      return true;
    });
  }
  family(input:z.infer<typeof CharacterFamilySchema>):MainAgentsSnapshot {
    return this.mutate(input.requestId,{action:'family',...input},input.expectedVersion,()=>{
      this.db.prepare('UPDATE main_agent_style SET family=? WHERE id=1').run(input.family);return true;
    });
  }
  order(input:z.infer<typeof MainAgentOrderSchema>):MainAgentsSnapshot {
    return this.mutate(input.requestId,{action:'order',...input},input.expectedVersion,()=>{
      const current=this.snapshot(),ids=current.entries.map(e=>e.id);
      if(input.ids.length!==ids.length||new Set(input.ids).size!==ids.length||input.ids.some(id=>!ids.includes(id)))throw new MainAgentError('MAIN_AGENT_ORDER_INVALID',400);
      if(ids.every((id,i)=>input.ids[i]===id))return false;
      this.db.prepare('UPDATE main_agent_directory SET ordering=? WHERE id=1').run(JSON.stringify(input.ids));return true;
    });
  }
}
