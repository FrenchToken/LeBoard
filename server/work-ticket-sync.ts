import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {withoutDomainBump} from './store';
import type {TicketMove,WorkspaceSnapshot} from '../shared/contracts';
import type {WorkAgent,WorkDelivery,WorkDeviation,WorkSnapshot,WorkTicket} from '../shared/work';
import {isInferredClosure,type InputRequest} from '../shared/attention';
import type {MergeCatchUp} from '../shared/work-reconcile';
import {inLanes,laneStatus} from './work-lanes';
import {repositoryState} from '../shared/ticket-repositories';

/** GitHub writes this sync needs. Both are idempotent by marker: a lost reply never creates a second comment. */
export interface TicketWrites {
 statusComment(repository:string,number:number,marker:string,body:string,knownId:number|null):Promise<number>;
 findStatusComment(repository:string,number:number,marker:string):Promise<number|null>;
 prComment(url:string,marker:string,body:string):Promise<number>;
 prState(url:string):Promise<PrState>;
 appendDeviation?(repository:string,number:number,deviation:WorkDeviation):Promise<void>;
}
export interface PrState {state:'open'|'closed'|'merged';mergedAt:string|null;base:string}
const PR_RECHECK_MS=10*60_000;
type Move=(id:string,input:{to:string;expectedFrom:string;projectId:string;requestId:string})=>Promise<TicketMove>;

/** A card blocks a delivery only when it asks for a decision or reserved work (Design, Build). Understand never blocks; unreadable fails closed. */
export function blocksDelivery(document:any):boolean{return !document||document.purpose==='decision'||['design','build'].includes(document.ticket?.mode);}

/**
 * Whether a card on a ticket holds a delivery: an open blocking card, or a reported decision that only your next
 * chat message closed (not an answer). An answered card, or one you closed or refused, never holds it.
 */
export function holdsDelivery(r:Pick<InputRequest,'origin'|'closed'|'answer'|'chatAnswer'|'conversationAnswer'|'disposition'|'document'>):boolean{
 if(r.answer||r.chatAnswer||r.conversationAnswer)return false;
 // Refusing a card, or closing it yourself, is your explicit decision on it.
 // Deleting only hides a card from you: the source may still be waiting, so a deleted blocking card still holds.
 if(r.disposition?.refusedAt||r.disposition?.deletedAt||r.closed?.by==='user-refused'||r.closed?.by==='user-deleted'||r.closed?.by==='agent-deleted'||r.closed?.by==='user')return false;
 const inferred=isInferredClosure(r);
 return (!r.closed||inferred)&&blocksDelivery(r.document);
}

export const STATUS_MARKER='<!-- master-board:status -->';
/** Lanes a delivery moves from. The target is the project's "to validate" Status: 'À valider' or 'To validate'. */
const MOVABLE=['backlog','todo','active'];
export const STATUS_MIN_INTERVAL_MS=60_000;
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const prMarker=(ticketId:string)=>`<!-- master-board:delivery ${ticketId} -->`;
const prLabel=(url:string)=>{const m=/\/([^/]+)\/pull\/(\d+)$/.exec(url);return m?`${m[1]}#${m[2]}`:url;};
const minute=(iso:string)=>iso.slice(0,16).replace('T',' ')+' UTC';
const oneLine=(v:string)=>v.replace(/\s+/g,' ').trim();
const STATE:Record<string,string>={'needs-owner':'waiting for Owner',blocked:'blocked','waiting-agent':'waiting for another agent',working:'working',idle:'idle',unknown:'unknown'};

function agentLine(a:WorkAgent):string{
 // Without a declaration or a fresh observation, say when the board last heard from the agent instead of "unknown".
 const silent=(a.status==='unknown'||a.status==='idle')&&!a.since;
 const state=a.status==='blocked'&&a.reason?`blocked: ${oneLine(a.reason)}`:a.status==='waiting-agent'&&a.waitingOn?`waiting for ${a.waitingOn.name}`:silent?'no recent activity':STATE[a.status]??a.status;
 return `| ${a.name} (${a.provider}) | ${a.role} | ${state} | ${minute(a.since??a.assignment.updatedAt)} |`;
}

/** The ticket's one Board-owned comment: who works on it now, what waits for Owner, what each agent finished, and the delivery. */
export function statusBody(row:WorkTicket,deliveries:WorkDelivery[],moves:{to:string;outcome:string;at:string}[],at:string,prs:Map<string,PrState>=new Map(),inbox='http://127.0.0.1:47831/inbox',catchups:MergeCatchUp[]=[]):string{
 const pr=(u:string)=>{const s=prs.get(u);return `[${prLabel(u)}](${u})${s?.state==='merged'?` (merged into ${s.base}${s.mergedAt?` ${minute(s.mergedAt)}`:''})`:s?.state==='closed'?' (closed without merge)':''}`;};
 const out=[STATUS_MARKER,`**La Régie status** · updated ${minute(at)}`,''];
 if(row.agents.length)out.push('| Agent | Role | State | Since or last heard |','|---|---|---|---|',...row.agents.map(agentLine),'');
 else out.push('No agent is working on this ticket now.','');
 const waiting=row.requests.filter(r=>r.status==='open'||r.holdsDelivery);
 if(waiting.length)out.push('**Waiting for Owner**',...waiting.map(r=>`- [${r.private?'Private question':oneLine(r.title)}](${inbox}/${encodeURIComponent(r.id)}) · asked by ${r.authorName} at ${minute(r.askedAt)}${r.status==='closed'?' · closed by a chat message, not an answer':''}`),'');
 const finished=row.endedAgents.filter(a=>a.assignment.result);
 if(finished.length)out.push('**Finished work**',...finished.map(a=>{const r=a.assignment.result!;
  return `- ${a.assignment.endedAt?minute(a.assignment.endedAt):''} · ${a.name} (${a.role}): ${oneLine(r.summary)}${r.prs.length?` · PRs: ${r.prs.map(pr).join(', ')}`:''}`;}),'');
 const last=deliveries.at(-1);
 if(last){
  const move=moves.at(-1);
  // An end that delivered already lists its summary and PRs under finished work.
  const same=finished.some(a=>a.assignment.id===last.assignmentId&&a.assignment.result?.summary===last.summary);
  out.push(same?`**Delivered** at ${minute(last.at)} by ${row.endedAgents.find(a=>a.assignment.id===last.assignmentId)?.name??'its agent'}.`:`**Delivered** at ${minute(last.at)}: ${oneLine(last.summary)}`);
  if(!same&&last.prs.length)out.push(`PRs: ${last.prs.map(pr).join(', ')}`);
  if(last.validation?.by==='agent'){
   // #508 B: an agent validates; the ticket never waits in « To validate » for him.
   const v=last.verdict;
   if(!v)out.push('Validation: by an agent, against the acceptance checks on the installed Board. The ticket does not wait for Owner.','');
   else out.push(`**${v.verdict==='pass'?'Validated by an agent':'Returned by an agent'}** at ${minute(v.at)}: ${oneLine(v.summary)}`,`Proof: ${v.proof.join(', ')}`,
    ...(v.checks?.length?['Checks:',...v.checks.map(c=>`- ${oneLine(c.check)}: ${oneLine(c.result)}`)]:[]),
    v.verdict==='pass'?(move?move.outcome==='confirmed'?`Project status moved to ${move.to}. Owner can still reject it.`:`Project status move to ${move.to}: ${move.outcome}, not resent.`:'Project status move pending.'):'The delivery returned to its builder.','');
  }
  else out.push(move?move.outcome==='confirmed'?`Project status moved to ${move.to}. Owner validates.`:move.outcome==='skipped'?'Project status was already past En cours; it was not changed.':`Project status move to ${move.to}: ${move.outcome}, not resent.`:'Project status move pending.','');
 }
 for(const move of catchups)out.push(`**Merge catch-up**: inferred from merged PR ${move.prUrl}.`,
  move.result?.outcome==='confirmed'?'Project status moved to À valider. Owner validates.':`Project status move: ${move.result?.outcome??'awaiting receipt'}, not resent.`,'');
 out.push('_Written by La Régie from agent declarations and explicit merge evidence. The board rewrites this comment; edits here are lost._');
 return out.join('\n');
}

export function prBody(ticket:WorkTicket['ticket'],d:WorkDelivery):string{
 const ref=ticket.repository&&ticket.number!==null?`${ticket.repository}#${ticket.number}`:ticket.title;
 return [prMarker(ticket.id),`**Delivered for ${ref}** (${oneLine(ticket.title)})`,'',oneLine(d.summary),'',`Ticket: ${ticket.url??ref}. ${d.validation?.by==='agent'?'An agent validates the ticket against its acceptance checks.':'Owner validates the ticket.'}`,'_Written by La Régie._'].join('\n');
}

interface CommentRow {ticket_id:string;comment_id:number|null;hash:string|null;written_at:string|null;state:string}

/** Keeps each worked ticket's GitHub comment, its delivery move and its PR comments in step with the board. */
export class TicketSync {
 /** #374: the ticket thread's GitHub copies, after the status comments of the same pass. */
 threadPass?:(snapshot:WorkspaceSnapshot,work:WorkSnapshot)=>Promise<void>;
 private inflight:Promise<void>|null=null;private timer:ReturnType<typeof setTimeout>|undefined;private started=false;
 constructor(private db:DatabaseSync,private observe:()=>Promise<{snapshot:WorkspaceSnapshot;work:WorkSnapshot}>,private deliveries:(ticketId:string)=>WorkDelivery[],
  private move:Move,private writes:TicketWrites,private now=()=>new Date().toISOString(),private project:{owner:string;number:number}|null=null,private inbox='http://127.0.0.1:47831/inbox',private catchups:()=>MergeCatchUp[]=()=>[]){
  db.exec(`CREATE TABLE IF NOT EXISTS ticket_status_comments(ticket_id TEXT PRIMARY KEY,comment_id INTEGER,hash TEXT,written_at TEXT,state TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS ticket_delivery_moves(delivery_id TEXT NOT NULL,project_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(delivery_id,project_id));
   CREATE TABLE IF NOT EXISTS ticket_pr_comments(delivery_id TEXT NOT NULL,pr_url TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(delivery_id,pr_url));
   CREATE TABLE IF NOT EXISTS ticket_deviation_sync(id TEXT PRIMARY KEY,synced_at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS ticket_pr_states(pr_url TEXT PRIMARY KEY,payload TEXT NOT NULL,checked_at TEXT NOT NULL);`);
 }
 start(){if(this.started)return;this.started=true;this.trigger();}
 stop(){this.started=false;clearTimeout(this.timer);}
 trigger(){
  if(!this.started)return;clearTimeout(this.timer);
  this.timer=setTimeout(()=>{void this.sync().catch(()=>undefined).finally(()=>{if(this.started){clearTimeout(this.timer);this.timer=setTimeout(()=>this.trigger(),30_000);this.timer.unref();}});},0);this.timer.unref();
 }
 sync():Promise<void>{if(this.inflight)return this.inflight;this.inflight=this.reconcile().finally(()=>{this.inflight=null;});return this.inflight;}
 moves(deliveryId:string):{to:string;outcome:string;at:string}[]{return (this.db.prepare('SELECT payload FROM ticket_delivery_moves WHERE delivery_id=? ORDER BY rowid').all(deliveryId) as {payload:string}[]).map(r=>JSON.parse(r.payload));}
 private async reconcile(){
  const {snapshot,work}=await this.observe();
  for(const row of work.tickets){
   const ticket=snapshot.tickets.find(t=>t.id===row.ticket.id);
   if(!ticket||ticket.source!=='github'||!ticket.repository||ticket.number===null)continue;
   const coverage=repositoryState(snapshot,ticket);
   if(coverage.stale||!coverage.complete||!coverage.projectsComplete)continue;
   for(const deviation of [...row.deviations??[]].reverse()){
    if(!this.writes.appendDeviation||this.db.prepare('SELECT 1 FROM ticket_deviation_sync WHERE id=?').get(deviation.id))continue;
    try{
     await this.writes.appendDeviation(ticket.repository,ticket.number,deviation);
     this.db.prepare('INSERT OR IGNORE INTO ticket_deviation_sync VALUES(?,?)').run(deviation.id,this.now());
    }catch{/* Read the fresh body and its marker again after an uncertain write. Never replay a stale body. */}
   }
   const deliveries=this.deliveries(ticket.id);
   const inferred=this.catchups().filter(m=>m.ticketId===ticket.id);
   if(!row.agents.length&&!row.endedAgents.some(a=>a.assignment.result)&&!deliveries.length&&!inferred.length)continue;
   const last=deliveries.at(-1);
   if(last)await this.deliver(ticket,last,snapshot);
   const urls=[...new Set([...row.endedAgents.flatMap(a=>a.assignment.result?.prs??[]),...deliveries.flatMap(d=>d.prs)])];
   const body=statusBody(row,deliveries,last?this.moves(last.requestId):[],this.now(),await this.prStates(urls),this.inbox,inferred);
   await this.writeStatus(ticket.id,ticket.repository,ticket.number,body);
  }
  await this.threadPass?.(snapshot,work);
 }
 /** One claimed move per delivery and project, and one claimed comment per delivery and PR. Uncertain writes are never resent. */
 private async deliver(ticket:WorkspaceSnapshot['tickets'][number],d:WorkDelivery,snapshot:WorkspaceSnapshot){
  for(const member of ticket.projects??[]){
   const project=snapshot.projects?.find(p=>p.id===member.projectId);
   // A delivery moves the configured board's project only; other projects keep their own status.
   const configured=this.project&&new RegExp(`^https://github\\.com/(?:orgs|users)/${this.project.owner.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}/projects/${this.project.number}$`,'i');
   // #508 B: an `agent` delivery never goes to « To validate ». Its pass moves the ticket where his own validation does (Done);
   // its fail moves it back to In progress when it sits in To validate. Nothing moves before the verdict.
   const agent=d.validation?.by==='agent';
   const plan=!agent?{lane:'review' as const,from:MOVABLE,key:d.requestId}
    :d.verdict?.verdict==='pass'?{lane:'done' as const,from:[...MOVABLE,'review'],key:d.requestId}
    :d.verdict?{lane:'active' as const,from:['review'],key:`${d.requestId}:returned`}:null;
   const target=plan&&project?.available?laneStatus(project.statuses,plan.lane):null;
   if(!plan||!target||configured&&!configured.test(project!.url??''))continue;
   const at=this.now(),movable=inLanes(member.status,plan.from);
   const claim={to:target,from:member.status,outcome:movable?'claimed':'skipped',at,requestId:randomUUID()};
   if(this.db.prepare('INSERT OR IGNORE INTO ticket_delivery_moves VALUES(?,?,?)').run(plan.key,member.projectId,JSON.stringify(claim)).changes===0||!movable)continue;
   let outcome:string;
   try{outcome=(await this.move(ticket.id,{to:target,expectedFrom:member.status,projectId:member.projectId,requestId:claim.requestId})).outcome;}catch{outcome='uncertain';}
   this.db.prepare('UPDATE ticket_delivery_moves SET payload=? WHERE delivery_id=? AND project_id=?').run(JSON.stringify({...claim,outcome,at:this.now()}),plan.key,member.projectId);
  }
  for(const url of d.prs){
   if(this.db.prepare('INSERT OR IGNORE INTO ticket_pr_comments VALUES(?,?,?)').run(d.requestId,url,JSON.stringify({state:'claimed',at:this.now()})).changes===0)continue;
   let state='written',id:number|null=null;
   try{id=await this.writes.prComment(url,prMarker(ticket.id),prBody(ticket,d));}catch{state='uncertain';}
   this.db.prepare('UPDATE ticket_pr_comments SET payload=? WHERE delivery_id=? AND pr_url=?').run(JSON.stringify({state,id,at:this.now()}),d.requestId,url);
  }
 }
 /** A PR's state, read again until it is merged (a closed PR can reopen), at most every ten minutes. A failed read keeps the last one. */
 private async prStates(urls:string[]):Promise<Map<string,PrState>>{
  const out=new Map<string,PrState>(),now=Date.parse(this.now());
  for(const url of urls){
   const row=this.db.prepare('SELECT payload,checked_at FROM ticket_pr_states WHERE pr_url=?').get(url) as {payload:string;checked_at:string}|undefined;
   let state=row?JSON.parse(row.payload) as PrState:null;
   if(!state||state.state!=='merged'&&now-Date.parse(row!.checked_at)>=PR_RECHECK_MS){
    try{state=await this.writes.prState(url);withoutDomainBump(this.db,()=>this.db.prepare('INSERT INTO ticket_pr_states VALUES(?,?,?) ON CONFLICT(pr_url) DO UPDATE SET payload=excluded.payload,checked_at=excluded.checked_at').run(url,JSON.stringify(state),this.now()));}
    catch{/* Keep the last known state; a missing one is shown as a plain link. */}
   }
   if(state)out.set(url,state);
  }
  return out;
 }
 /** Rewritten only when its content changes, at most once a minute per ticket. Timestamps alone never cause a write. */
 private async writeStatus(ticketId:string,repository:string,number:number,body:string){
  const content=hash(body.replace(/updated [^\n]+/,'')),row=this.db.prepare('SELECT * FROM ticket_status_comments WHERE ticket_id=?').get(ticketId) as unknown as CommentRow|undefined;
  if(row?.hash===content)return;
  if(row?.written_at&&Date.parse(this.now())-Date.parse(row.written_at)<STATUS_MIN_INTERVAL_MS)return;
  let known=row?.comment_id??null;
  if(!known){
   // A creation is sent once. After an unconfirmed one, only look the comment up by its marker; never post again.
   if(row?.state==='creating'||row?.state==='uncertain-create'){
    try{known=await this.writes.findStatusComment(repository,number,STATUS_MARKER);}catch{return;}
    if(!known)return;
    this.db.prepare("UPDATE ticket_status_comments SET comment_id=?,state='found' WHERE ticket_id=?").run(known,ticketId);
   }else{
    // Two board processes on one database must not both create the comment: reserve the creation first.
    const reserved=this.db.prepare(`INSERT INTO ticket_status_comments VALUES(?,NULL,NULL,?,'creating') ON CONFLICT(ticket_id) DO UPDATE SET state='creating',written_at=excluded.written_at
     WHERE ticket_status_comments.comment_id IS NULL AND ticket_status_comments.state NOT IN ('creating','uncertain-create')`).run(ticketId,this.now()).changes;
    if(!reserved)return;
   }
  }
  const creating=!known;
  try{
   const id=await this.writes.statusComment(repository,number,STATUS_MARKER,body,known);
   this.db.prepare('INSERT INTO ticket_status_comments VALUES(?,?,?,?,?) ON CONFLICT(ticket_id) DO UPDATE SET comment_id=excluded.comment_id,hash=excluded.hash,written_at=excluded.written_at,state=excluded.state').run(ticketId,id,content,this.now(),'written');
  }catch{
   // Editing by marker is idempotent, so a later pass may retry after the interval.
   this.db.prepare('INSERT INTO ticket_status_comments VALUES(?,?,?,?,?) ON CONFLICT(ticket_id) DO UPDATE SET written_at=excluded.written_at,state=excluded.state').run(ticketId,known,row?.hash??null,this.now(),creating?'uncertain-create':'failed');
  }
 }
}
