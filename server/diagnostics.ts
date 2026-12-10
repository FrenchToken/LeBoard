import { boardTimezone } from '../shared/board-settings';
import { open, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { Provider, UsageDiagnosticDay, UsageSnapshot } from '../shared/contracts';
import { withoutDomainBump, type BoardStore } from './store';
import type { LocalReference } from './native-sessions';

export type DiagnosticKind = 'finish' | 'error' | 'retry' | 'interrupt' | 'first-token';
type Category = keyof UsageDiagnosticDay['errorCategories'];
export interface DiagnosticState { model: string | null; models: string[]; turnId: string | null; startedAt: string | null; active: boolean; lastErrorKey?: string | null; rerouted?: boolean }
export interface DiagnosticEvent { key: string; at: string; model: string | null; kind: DiagnosticKind; durationMs: number | null; category: Category | null }
export const initialDiagnosticState = (): DiagnosticState => ({ model: null, models: [], turnId: null, startedAt: null, active: false });
const validModel = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && !value.startsWith('<');
const positive = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const day = (at: string) => new Intl.DateTimeFormat('en-CA', { timeZone:boardTimezone(),year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date(at));

/** Use structured codes/status only. Error text, prompts and tool results never enter analytics. */
export function errorCategory(error: unknown): Category {
  const e = error as any;
  const nested = e && typeof e==='object' ? Object.values(e).find(v=>v && typeof v==='object' && 'http_status_code' in v) as any : null;
  const status = e?.status ?? e?.statusCode ?? e?.http_status_code ?? nested?.http_status_code;
  const rawCode = typeof e === 'string' ? e : typeof e?.type === 'string' ? e.type : typeof e?.code === 'string' ? e.code : e && typeof e === 'object' ? Object.keys(e).join(' ') : '';
  const code=rawCode.replace(/([a-z])([A-Z])/g,'$1_$2');
  if (status===429 || /rate_limit|usage_limit/i.test(code)) return 'rateLimit';
  if (status===401 || status===403 || /unauthorized|authentication|permission_error/i.test(code)) return 'authentication';
  if (/connection|network|stream_disconnected|timeout/i.test(code)) return 'network';
  if (typeof status==='number' && status>=500 || /internal_server|api_error|server_error|server_overloaded|overloaded_error|flex_unavailable/i.test(code)) return 'provider';
  return 'other';
}

export function parseDiagnosticLine(provider: Provider, row: any, state: DiagnosticState, ordinal: number): DiagnosticEvent[] {
  const at=typeof row.timestamp==='string' && Number.isFinite(Date.parse(row.timestamp)) ? row.timestamp : null;
  if (!at) return [];
  const out: DiagnosticEvent[]=[];
  const event=(kind:DiagnosticKind,model:string|null,durationMs:number|null=null,category:Category|null=null,key?:string) => {
    out.push({key:key ?? `${row.uuid ?? ordinal}:${kind}`,at,model,kind,durationMs,category});
  };
  const duration=(reported:unknown) => {
    const native=positive(reported);if(native!==null)return native;
    const elapsed=state.active && state.startedAt ? Date.parse(at)-Date.parse(state.startedAt) : -1;
    return elapsed>=0?elapsed:null;
  };
  const oneModel=() => state.models.length===1 ? state.models[0] : null;
  if(provider==='codex') {
    if(row.type==='turn_context') {
      if(validModel(row.payload?.model)) {state.model=row.payload.model;state.models=[row.payload.model];}
      if(typeof row.payload?.turn_id==='string')state.turnId=row.payload.turn_id;
      return out;
    }
    const p=row.type==='event_msg'?row.payload:null;if(!p)return out;
    if(['task_started','turn_started'].includes(p.type)) {
      state.active=true;state.startedAt=at;state.turnId=typeof p.turn_id==='string'?p.turn_id:null;state.model=null;state.models=[];state.lastErrorKey=null;state.rerouted=false;
    } else if(p.type==='model_reroute' && validModel(p.to_model)) {
      state.model=p.to_model;state.models=[...new Set([...state.models,p.to_model])];state.rerouted=true;
    } else if(p.type==='error' || p.type==='stream_error') {
      // Terminal copies of a separately reported error in the same turn count once.
      const category=errorCategory(p.codex_error_info ?? p.error);
      const identity=createHash('sha256').update(JSON.stringify([state.turnId,at,p.codex_error_info ?? null])).digest('hex');
      state.lastErrorKey=identity;
      event('error',state.active?state.model:null,null,category,identity);
      if(p.type==='stream_error')event('retry',state.active?state.model:null,null,category,identity+':retry');
    } else if(['task_complete','turn_complete','turn_aborted'].includes(p.type)) {
      const id=typeof p.turn_id==='string'?p.turn_id:state.turnId;
      const matches=!id||!state.turnId||id===state.turnId;
      event(p.type==='turn_aborted'?'interrupt':'finish',matches?oneModel():null,p.type==='turn_aborted'?null:matches?duration(p.duration_ms):positive(p.duration_ms),null,id?`${id}:${p.type==='turn_aborted'?'interrupt':'finish'}`:undefined);
      const firstToken=positive(p.time_to_first_token_ms);
      if(p.type!=='turn_aborted' && firstToken!==null)event('first-token',matches?oneModel():null,firstToken,null,id?`${id}:first-token`:undefined);
      if(p.error && (!matches||!state.lastErrorKey))event('error',matches?state.model:null,null,errorCategory(p.error.codex_error_info ?? p.error),id?`${id}:terminal-error`:undefined);
      if(matches){state.active=false;state.startedAt=null;state.turnId=null;state.model=null;state.models=[];state.lastErrorKey=null;state.rerouted=false;}
    }
  } else if(provider==='claude' && !row.isSidechain) {
    if(row.type==='user' && !row.isMeta) {
      const content=row.message?.content;
      if(typeof content==='string' || Array.isArray(content)&&content.some((c:any)=>c?.type==='text')) {
        state.active=true;state.startedAt=at;state.model=null;state.models=[];state.turnId=row.uuid ?? null;
      }
    } else if(row.type==='assistant' && !row.isApiErrorMessage && validModel(row.message?.model)) {
      state.model=row.message.model;
      state.models=[...new Set([...state.models,row.message.model as string])];
      for(const iteration of row.message.usage?.iterations ?? [])if(validModel(iteration.model))state.models=[...new Set([...state.models,iteration.model])];
    } else if(row.type==='system' && row.subtype==='turn_duration') {
      event('finish',oneModel(),positive(row.durationMs));
      state.active=false;state.startedAt=null;state.turnId=null;state.model=null;state.models=[];
    }
    if(row.type==='system' && row.subtype==='api_error' || row.type==='assistant' && row.isApiErrorMessage===true) {
      // Claude errors can precede any response and may involve fallback models. Do not guess the model.
      const model=validModel(row.model)?row.model:null;
      const category=errorCategory(row.error);
      event('error',model,null,category);
      if(positive(row.retryInMs)!==null)event('retry',model,null,category);
    }
  }
  return out;
}

export class DiagnosticsSource {
  private coverage:NonNullable<UsageSnapshot['diagnosticCoverage']>={files:0,pending:0,skipped:0,sampleCap:512};
  constructor(private store:BoardStore) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS diagnostic_files(path TEXT PRIMARY KEY,offset INTEGER NOT NULL,identity TEXT NOT NULL,state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS diagnostic_events(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,provider TEXT NOT NULL,model TEXT,at TEXT NOT NULL,day TEXT NOT NULL,kind TEXT NOT NULL,duration_ms REAL,category TEXT);
      CREATE INDEX IF NOT EXISTS diagnostic_events_day_at ON diagnostic_events(day, at);`);
  }
  async ingest(refs:LocalReference[]) {
    let budget=16*1024*1024,pending=0,skipped=0;
    for(const ref of refs) {
      if(budget<=0){pending++;continue;}
      try {
        const info=await stat(ref.path),identity=`${info.dev}:${info.ino}`;
        const old=this.store.db.prepare('SELECT * FROM diagnostic_files WHERE path=?').get(ref.path) as any;
        let offset=old && old.identity===identity && old.offset<=info.size?old.offset:0;
        const state:DiagnosticState=offset && old?JSON.parse(old.state):initialDiagnosticState();
        if(offset===info.size)continue;
        const bytes=Math.min(info.size-offset,budget,4*1024*1024),buffer=Buffer.alloc(bytes);
        const file=await open(ref.path,'r');try{await file.read(buffer,0,bytes,offset);}finally{await file.close();}
        budget-=bytes;const end=buffer.lastIndexOf(10);if(end<0){skipped++;continue;}
        withoutDomainBump(this.store.db, () => {
          this.store.db.exec('BEGIN');
          try {
            let position=offset;
            for(const line of buffer.subarray(0,end).toString('utf8').split('\n')) {
              let row:any;try{row=JSON.parse(line);}catch{position+=Buffer.byteLength(line)+1;continue;}
              for(const event of parseDiagnosticLine(ref.session.provider,row,state,position)) {
                const id=`${ref.session.provider==='claude'?'claude':ref.session.id}:${event.key}`;
                this.store.db.prepare('INSERT OR IGNORE INTO diagnostic_events VALUES(?,?,?,?,?,?,?,?,?)').run(id,ref.session.id,ref.session.provider,event.model,event.at,day(event.at),event.kind,event.durationMs,event.category);
              }
              if(ref.session.provider==='codex' && state.rerouted && state.model && row.type==='event_msg' && row.payload?.type==='token_count' && typeof row.timestamp==='string') {
                // Repair older declared-model attribution using an explicit native reroute, without recounting tokens.
                this.store.db.prepare('UPDATE usage_events SET model=? WHERE session_id=? AND at=?').run(state.model,ref.session.id,row.timestamp);
              }
              position+=Buffer.byteLength(line)+1;
            }
            offset+=end+1;
            this.store.db.prepare('INSERT OR REPLACE INTO diagnostic_files VALUES(?,?,?,?)').run(ref.path,offset,identity,JSON.stringify(state));
            this.store.db.exec('COMMIT');
          } catch(error){this.store.db.exec('ROLLBACK');throw error;}
        });
        if(offset<info.size)pending++;
      } catch{skipped++;}
    }
    this.coverage={files:refs.length,pending,skipped,sampleCap:512};
  }
  snapshot(cutoff:string,today:string):Pick<UsageSnapshot,'diagnostics'|'diagnosticCoverage'> {
    const groups=new Map<string,UsageDiagnosticDay>();
    const group=(r:any)=>{
      const key=JSON.stringify([r.day,r.session_id,r.provider,r.model]);let found=groups.get(key);
      if(!found){found={date:r.day,sessionId:r.session_id,provider:r.provider,model:r.model,finishedTurns:0,reportedErrors:0,retries:0,interruptions:0,turnDurationsMs:[],durationSamples:0,firstTokenMs:[],firstTokenSamples:0,intervalRates:[],intervalSamples:0,errorCategories:{rateLimit:0,authentication:0,network:0,provider:0,other:0},lastObservedAt:r.at};groups.set(key,found);}
      if(r.at>found.lastObservedAt)found.lastObservedAt=r.at;return found;
    };
    // Deterministic reservoir over the full period, not only its newest durations.
    const retain=(values:number[],value:number,total:number,id:string) => {
      if(values.length<512){values.push(value);return;}
      const slot=createHash('sha256').update(id).digest().readUInt32BE(0)%total;
      if(slot<512)values[slot]=value;
    };
    const rows=this.store.db.prepare('SELECT * FROM diagnostic_events WHERE day>=? AND day<=? ORDER BY at DESC,id').all(cutoff,today) as any[];
    for(const r of rows){
      const g=group(r);
      if(r.kind==='finish'){
        g.finishedTurns++;
        if(r.duration_ms!==null){g.durationSamples++;retain(g.turnDurationsMs,r.duration_ms,g.durationSamples,r.id);}
      }else if(r.kind==='first-token' && r.duration_ms!==null){g.firstTokenSamples=(g.firstTokenSamples??0)+1;retain(g.firstTokenMs!,r.duration_ms,g.firstTokenSamples,r.id);}
      else if(r.kind==='error'){g.reportedErrors++;if(r.category in g.errorCategories)g.errorCategories[r.category as Category]++;}
      else if(r.kind==='retry')g.retries++;
      else if(r.kind==='interrupt')g.interruptions++;
    }
    for(const r of this.store.db.prepare('SELECT id,session_id,provider,model,at,day,tokens,seconds FROM usage_events WHERE day>=? AND day<=? AND seconds>0 ORDER BY at DESC,id').all(cutoff,today) as any[]) {
      if(typeof r.model==='string' && r.model.startsWith('<'))continue;
      const output=JSON.parse(r.tokens).output;
      if(typeof output!=='number'||!Number.isFinite(output))continue;
      const g=group(r);g.intervalSamples++;retain(g.intervalRates,output/r.seconds,g.intervalSamples,r.id);
    }
    return {diagnostics:[...groups.values()],diagnosticCoverage:this.coverage};
  }
}
