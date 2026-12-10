import {createHash, randomBytes} from 'node:crypto';
import type {Caller} from './attention';
import {confirmCaller, type ToolExpectation, type ToolIdentity} from './native-inputs';
import {KnowledgeChangeError, KnowledgeWriteSchema, knowledgeHash} from './knowledge-changes';
import type {KnowledgeActor, KnowledgeWrite, KnowledgeWriteResult} from '../shared/knowledge-changes';

interface CommandStore<R> { db: import('node:sqlite').DatabaseSync; recorded(id:string):{parametersHash:string;result:R}|null; write(actor:KnowledgeActor,raw:unknown):R }
interface Pending {request_id:string;identity:string;input:string|null;parameters_hash:string;result:string|null}
interface Token {identity:string;request_id:string;expires:number}
const tokenHash=(token:string)=>createHash('sha256').update(token).digest('hex');
const unconfirmed=(error:unknown)=>(error as {code?:string})?.code==='UNCONFIRMED_CALLER';

/** Receipt-driven caller confirmation. No content is accepted before native proof; no background worker is added. */
export class KnowledgeWriteDelivery<C extends {requestId:string}=KnowledgeWrite,R=KnowledgeWriteResult> {
  private pendingTable:string; private tokensTable:string; private tool:string;
  private parse:(raw:unknown)=>C; private resultActor:(result:R)=>KnowledgeActor;
  constructor(private store:CommandStore<R>,private home:string,private stamp:(caller:Caller)=>Promise<KnowledgeActor>,
    private confirm:(home:string,identity:ToolIdentity,expect?:ToolExpectation)=>Promise<Caller>=confirmCaller,private now=Date.now,adapter?:{namespace:'library';parse:(raw:unknown)=>C;actor:(result:R)=>KnowledgeActor}){
    const prefix=adapter?.namespace??'knowledge';this.tool=prefix==='library'?'board_library':'board_knowledge_write';this.pendingTable=prefix+'_pending_writes';this.tokensTable=prefix+'_write_tokens';
    this.parse=adapter?.parse??(raw=>KnowledgeWriteSchema.parse(raw) as unknown as C);
    this.resultActor=adapter?.actor??(result=>(result as unknown as KnowledgeWriteResult).event.actor);
    store.db.exec(`CREATE TABLE IF NOT EXISTS ${this.pendingTable}(request_id TEXT PRIMARY KEY,identity TEXT NOT NULL,input TEXT,parameters_hash TEXT NOT NULL,result TEXT);
      CREATE TABLE IF NOT EXISTS ${this.tokensTable}(hash TEXT PRIMARY KEY,request_id TEXT NOT NULL,identity TEXT NOT NULL,expires INTEGER NOT NULL);`);
  }
  private pending(id:string){return this.store.db.prepare(`SELECT * FROM ${this.pendingTable} WHERE request_id=?`).get(id) as unknown as Pending|undefined;}
  /** The native write call with this request's exact parameters. */
  private writeCall(requestId:string,fingerprint:string):ToolExpectation{return {tools:[this.tool],fields:{requestId},accept:(_tool,args)=>{const {action,...command}=args;return action==='apply'&&knowledgeHash(this.parse(command))===fingerprint;}};}
  /** The native receipt call for this request. */
  private receiptCall(requestId:string):ToolExpectation{return {tools:[this.tool],fields:{requestId,action:'receipt'}};}
  private async actor(identity:ToolIdentity,expect:ToolExpectation){return this.stamp(await this.confirm(this.home,identity,expect));}
  private async owner(row:Pending):Promise<KnowledgeActor>{return row.result?this.resultActor(JSON.parse(row.result) as R):this.actor(JSON.parse(row.identity),this.writeCall(row.request_id,row.parameters_hash));}
  private sameActor(a:KnowledgeActor,b:KnowledgeActor){if(knowledgeHash(a)!==knowledgeHash(b))throw new KnowledgeChangeError('KNOWLEDGE_REQUEST_CONFLICT');}
  private finish(row:Pending,actor:KnowledgeActor,check:()=>void):R{
    check();
    if(row.result){const result=JSON.parse(row.result) as R;this.sameActor(actor,this.resultActor(result));return result;}
    const result=this.store.write(actor,JSON.parse(row.input!));
    // A crash between these two commits is safe: write() returns its original durable receipt on retry.
    this.store.db.prepare(`UPDATE ${this.pendingTable} SET input=NULL,result=? WHERE request_id=?`).run(JSON.stringify(result),row.request_id);
    return result;
  }
  /** `check` is the call's turn check (ManagedInput.gate): it runs after the last read, before a write or a result. The same requestId can retry after a refusal. */
  async submit(identity:ToolIdentity,raw:unknown,check:()=>void){
    const input=this.parse(raw),fingerprint=knowledgeHash(input),prior=this.pending(input.requestId),recorded=this.store.recorded(input.requestId);
    if(recorded?recorded.parametersHash!==fingerprint:prior&&prior.parameters_hash!==fingerprint)throw new KnowledgeChangeError('KNOWLEDGE_REQUEST_CONFLICT');
    let actor:KnowledgeActor|null=null;try{actor=await this.actor(identity,this.writeCall(input.requestId,fingerprint));}catch(error){if(!unconfirmed(error))throw error;}
    if(actor){
      if(prior&&!recorded){this.sameActor(actor,await this.owner(prior));return {status:'applied' as const,result:this.finish(prior,actor,check)};}
      check();
      return {status:'applied' as const,result:this.store.write(actor,input)};
    }
    if(recorded)this.store.db.prepare(`INSERT INTO ${this.pendingTable} VALUES(?,?,NULL,?,?) ON CONFLICT(request_id) DO UPDATE SET input=NULL,parameters_hash=excluded.parameters_hash,result=excluded.result`)
      .run(input.requestId,JSON.stringify(identity),fingerprint,JSON.stringify(recorded.result));
    else if(prior){const original:ToolIdentity=JSON.parse(prior.identity);if(original.provider!==identity.provider||original.parentSessionId!==identity.parentSessionId)throw new KnowledgeChangeError('KNOWLEDGE_REQUEST_CONFLICT');}
    else {
      if(Number(this.store.db.prepare(`SELECT count(*) n FROM ${this.pendingTable} WHERE result IS NULL`).get()?.n)>=200)throw new KnowledgeChangeError('KNOWLEDGE_VERIFICATION_CAPACITY');
      this.store.db.prepare(`INSERT OR IGNORE INTO ${this.pendingTable} VALUES(?,?,?,?,NULL)`).run(input.requestId,JSON.stringify(identity),JSON.stringify(input),fingerprint);
      const winner=this.pending(input.requestId)!;
      if(winner.parameters_hash!==fingerprint||knowledgeHash(JSON.parse(winner.identity))!==knowledgeHash(identity))throw new KnowledgeChangeError('KNOWLEDGE_REQUEST_CONFLICT');
    }
    const token=randomBytes(32).toString('hex');
    this.store.db.prepare(`DELETE FROM ${this.tokensTable} WHERE expires<=?`).run(this.now());
    this.store.db.prepare(`INSERT INTO ${this.tokensTable} VALUES(?,?,?,?)`).run(tokenHash(token),input.requestId,JSON.stringify(identity),this.now()+120_000);
    return {status:'verifying' as const,requestId:input.requestId,token,instruction:'Caller verification is pending. Keep the same requestId and retrieve its receipt with this private token. An earlier result may already exist.'};
  }
  async receipt(identity:ToolIdentity,requestId:string,token:string,check:()=>void){
    const cap=this.store.db.prepare(`SELECT * FROM ${this.tokensTable} WHERE hash=?`).get(tokenHash(token)) as unknown as Token|undefined;
    if(!cap||cap.request_id!==requestId||cap.expires<=this.now())throw new KnowledgeChangeError('KNOWLEDGE_RECEIPT_TOKEN',403);
    const issued:ToolIdentity=JSON.parse(cap.identity),row=this.pending(requestId);
    if(!row||issued.provider!==identity.provider||issued.parentSessionId!==identity.parentSessionId)throw new KnowledgeChangeError('KNOWLEDGE_RECEIPT_OWNER',403);
    let actor:KnowledgeActor;
    try{actor=await this.actor(issued,this.writeCall(requestId,row.parameters_hash));this.sameActor(actor,await this.owner(row));}
    catch(error){if(!unconfirmed(error))throw error;return {status:'verifying' as const,requestId,token,instruction:'Caller proof is still unavailable. Keep the same requestId; an earlier result may already exist.'};}
    try{this.sameActor(actor,await this.actor(identity,this.receiptCall(requestId)));}catch(error){if(!unconfirmed(error))throw error;}
    return {status:'applied' as const,result:this.finish(row,actor,check)};
  }
}
