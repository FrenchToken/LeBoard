import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {z} from 'zod';
import {AttentionStore,AttentionError} from './attention';
import type {InputRequest} from '../shared/attention';
import type {CalendarConnection} from '../shared/calendar';
import {readingAsObserver} from './observer-scope';

const input=z.object({revision:z.number().int().positive(),contentHash:z.string().regex(/^[a-f0-9]{64}$/),requestId:z.string().uuid()}).strict();
const exec=promisify(execFile);
export class RequestActions {
  constructor(private attention:AttentionStore,private connection:()=>CalendarConnection,private demo=false,
    private openSettings:()=>Promise<void>=async()=>{await exec('/usr/bin/open',['x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars'],{timeout:7000});}){
    attention.db.exec('CREATE TABLE IF NOT EXISTS input_action_bindings(question_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,content_hash TEXT NOT NULL,kind TEXT NOT NULL); CREATE TABLE IF NOT EXISTS input_action_operations(id TEXT PRIMARY KEY,question_id TEXT NOT NULL,payload TEXT NOT NULL);');
  }
  private current(id:string,raw:unknown){
    const v=input.parse(raw),r=this.attention.get(id);
    if(r.revision!==v.revision||r.contentHash!==v.contentHash)throw new AttentionError('STALE_QUESTION');
    return {v,r};
  }
  bind(id:string,raw:unknown){
    const {r}=this.current(id,raw);
    this.attention.db.prepare("INSERT INTO input_action_bindings VALUES(?,?,?,'calendar-access') ON CONFLICT(question_id) DO UPDATE SET revision=excluded.revision,content_hash=excluded.content_hash,kind=excluded.kind").run(id,r.revision,r.contentHash);
    return this.decorate(r);
  }
  private matches(r:InputRequest){
    return r.document?.action==='calendar-access'||Boolean(this.attention.db.prepare("SELECT 1 FROM input_action_bindings WHERE question_id=? AND revision=? AND content_hash=? AND kind='calendar-access'").get(r.id,r.revision,r.contentHash));
  }
  decorate(r:InputRequest):InputRequest{
    if(!this.matches(r))return r;
    const connection=this.connection(),verified=connection.state==='connected'&&!!connection.lastSyncedAt&&Date.parse(connection.lastSyncedAt)>=Date.parse(r.askedAt);
    const last=this.attention.db.prepare('SELECT payload FROM input_action_operations WHERE question_id=? ORDER BY rowid DESC LIMIT 1').get(r.id) as {payload:string}|undefined;
    const operation=last?JSON.parse(last.payload):null;
    return {...r,action:{kind:'calendar-access',state:verified?'verified':connection.state==='unavailable'?'unavailable':'needed',verifiedAt:verified?connection.lastSyncedAt:null,openedAt:operation?.outcome==='opened'?operation.at:null}};
  }
  reconcile(requests:InputRequest[]):InputRequest[]{
    return requests.map(r=>{
      const d=this.decorate(r);
      // #441: an observer's read writes nothing; the owner's next read closes the card.
      if(!d.closed&&!d.answer&&d.action?.state==='verified'&&!readingAsObserver())return this.decorate(this.attention.close(r.id,r.revision,r.contentHash,'source-resolved'));
      return d;
    });
  }
  async open(id:string,raw:unknown){
    const {v,r}=this.current(id,raw);if(!this.matches(r))throw new AttentionError('ACTION_UNAVAILABLE');
    const old=this.attention.db.prepare('SELECT question_id,payload FROM input_action_operations WHERE id=?').get(v.requestId) as {question_id:string;payload:string}|undefined;
    if(old){const prior=JSON.parse(old.payload);if(old.question_id!==id||prior.revision!==v.revision||prior.contentHash!==v.contentHash)throw new AttentionError('QUESTION_CONFLICT');return prior;}
    const now=()=>new Date().toISOString();
    const receipt={requestId:v.requestId,revision:v.revision,contentHash:v.contentHash,outcome:'uncertain',at:now()};
    this.attention.db.prepare('INSERT INTO input_action_operations VALUES(?,?,?)').run(v.requestId,id,JSON.stringify(receipt));
    if(this.decorate(r).action?.state==='verified'){receipt.outcome='verified';this.reconcile([r]);}
    else if(this.demo)receipt.outcome='simulated';
    else try{await this.openSettings();receipt.outcome='opened';}catch{/* Opening is unconfirmed; never replay the same side effect. */}
    this.attention.db.prepare('UPDATE input_action_operations SET payload=? WHERE id=?').run(JSON.stringify(receipt),v.requestId);
    return receipt;
  }
}
