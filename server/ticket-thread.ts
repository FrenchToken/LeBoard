import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import type {InputRequest} from '../shared/attention';
import type {ThreadAgent,ThreadEntry,ThreadMessage,ThreadQuestion} from '../shared/ticket-thread';
import type {WorkAssignment} from '../shared/work';
import {WorkError} from './work-store';

/*
 * #374: the ticket thread. One ordered table on the Board; a GitHub ticket's entries are mirrored as one issue comment
 * each, with a hidden marker, so a retry finds its comment and never posts a second one.
 * - spec, progress, message: written by an agent with board_work action comment (requestId makes a retry a no-op).
 * - question: written by the card path itself when a card names the ticket; the answer path adds his answer.
 * - end: read from the ended assignments, never stored twice. GitHub already has them in the status comment.
 */
export const ThreadCommentSchema=z.object({
 action:z.literal('comment'),requestId:z.string().uuid(),ticket:z.string().trim().min(1).max(250),
 kind:z.enum(['spec','progress','message']),text:z.string().trim().min(1).max(4000),
 to:z.string().regex(/^(?:claude|codex):[a-f0-9-]{36}(?::agent:[a-z0-9_-]{1,80})?$/i).optional(),
}).strict().superRefine((v,ctx)=>{if((v.kind==='message')!==Boolean(v.to))ctx.addIssue({code:'custom',message:'WORK_THREAD_RECIPIENT'});});
export type ThreadComment=z.infer<typeof ThreadCommentSchema>;

export const threadMarker=(id:string)=>`<!-- master-board:thread ${id} -->`;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
/** A retry may post again only when the marker is still missing this long after the uncertain attempt. */
export const THREAD_REPOST_AFTER_MS=120_000;

interface Row {id:string;ticket_id:string;at:string;kind:ThreadEntry['kind'];author:string|null;recipient:string|null;payload:string;fingerprint:string|null;read_at:string|null;
 mirror_state:'board'|'pending'|'creating'|'uncertain'|'written'|'failed';comment_id:number|null;mirror_hash:string|null;attempted_at:string|null}
interface Payload {text:string|null;question?:ThreadQuestion}

/** The card's copy: who asked, the question and its link; a private card keeps only its link. */
function questionOf(r:InputRequest):{text:string|null;question:ThreadQuestion}{
 const secret=Boolean(r.document?.ticket?.private);
 const answer=r.answer?{text:secret?null:r.answer.rendered,at:r.answer.savedAt,via:'card' as const}
  :r.chatAnswer?{text:secret?null:r.chatAnswer.text,at:r.chatAnswer.at,via:'chat' as const}:null;
 const status=answer?'answered':r.closed||r.disposition?.deletedAt||r.disposition?.refusedAt?'closed':'open';
 return {text:secret?null:(r.document?.ask??r.text).slice(0,4000),question:{cardId:r.id,private:secret,title:secret?null:(r.document?.title??null),status,answer}};
}

export class TicketThread {
 constructor(private db:DatabaseSync,private now=()=>new Date().toISOString()){
  db.exec(`CREATE TABLE IF NOT EXISTS ticket_thread(id TEXT PRIMARY KEY,ticket_id TEXT NOT NULL,at TEXT NOT NULL,kind TEXT NOT NULL,author TEXT,recipient TEXT,payload TEXT NOT NULL,
    fingerprint TEXT,read_at TEXT,mirror_state TEXT NOT NULL,comment_id INTEGER,mirror_hash TEXT,attempted_at TEXT);
   CREATE INDEX IF NOT EXISTS ticket_thread_ticket ON ticket_thread(ticket_id,at);
   CREATE INDEX IF NOT EXISTS ticket_thread_inbox ON ticket_thread(recipient) WHERE recipient IS NOT NULL AND read_at IS NULL;`);
 }
 private row(id:string){return this.db.prepare('SELECT * FROM ticket_thread WHERE id=?').get(id) as unknown as Row|undefined;}
 /** An agent's spec note, progress line or message. The same requestId with the same words returns the first entry. */
 comment(input:ThreadComment,author:string,ticketId:string,github:boolean):{entry:Row;created:boolean}{
  const fingerprint=hash([author,ticketId,input.kind,input.text,input.to??null]);
  const prior=this.row(input.requestId);
  if(prior){if(prior.fingerprint!==fingerprint)throw new WorkError('WORK_REQUEST_CONFLICT');return {entry:prior,created:false};}
  this.db.prepare('INSERT INTO ticket_thread VALUES(?,?,?,?,?,?,?,?,NULL,?,NULL,NULL,NULL)').run(input.requestId,ticketId,this.now(),input.kind,author,input.to??null,
   JSON.stringify({text:input.text} satisfies Payload),fingerprint,github?'pending':'board');
  return {entry:this.row(input.requestId)!,created:true};
 }
 /** The card path: a card that names a ticket adds one question entry. A retry of the same card adds nothing. */
 asked(r:InputRequest){
  if(!r.ticketId||r.origin!=='board-tool')return;
  this.db.prepare('INSERT OR IGNORE INTO ticket_thread VALUES(?,?,?,?,?,NULL,?,NULL,NULL,?,NULL,NULL,NULL)').run(`question:${r.id}`,r.ticketId,r.askedAt,'question',r.asker.sessionId,
   JSON.stringify(questionOf(r) satisfies Payload),r.ticketId.startsWith('github:')?'pending':'board');
 }
 /** The answer path: his answer (card or chat) or a close goes under the question. A GitHub copy is edited, never posted again. */
 changed(r:InputRequest){
  const row=this.row(`question:${r.id}`);if(!row)return;
  const next=JSON.stringify(questionOf(r) satisfies Payload);if(next===row.payload)return;
  this.db.prepare('UPDATE ticket_thread SET payload=? WHERE id=?').run(next,row.id);
 }
 /** Messages written to this session on a ticket thread and not read yet; reading marks them read. */
 takeMessages(sessionId:string,ticketTitle:(ticketId:string)=>string,link:(ticketId:string)=>string,name:(sessionId:string|null)=>string):ThreadMessage[]{
  const rows=this.db.prepare('SELECT * FROM ticket_thread WHERE recipient=? AND read_at IS NULL ORDER BY at,rowid').all(sessionId) as unknown as Row[];
  if(!rows.length)return [];
  const at=this.now();this.db.prepare('UPDATE ticket_thread SET read_at=? WHERE recipient=? AND read_at IS NULL').run(at,sessionId);
  return rows.map(r=>({entryId:r.id,ticketId:r.ticket_id,ticket:ticketTitle(r.ticket_id),from:name(r.author),text:(JSON.parse(r.payload) as Payload).text??'',at:r.at,link:link(r.ticket_id)}));
 }
 /** The ticket's thread in time order, the end summaries of its ended assignments included. */
 list(ticketId:string,assignments:WorkAssignment[],name:(sessionId:string|null)=>string):ThreadEntry[]{
  const agent=(sessionId:string|null):ThreadAgent=>({sessionId,name:name(sessionId)});
  const rows=(this.db.prepare('SELECT * FROM ticket_thread WHERE ticket_id=? ORDER BY at,rowid').all(ticketId) as unknown as Row[]).map((r):ThreadEntry=>{
   const p=JSON.parse(r.payload) as Payload;
   return {id:r.id,ticketId:r.ticket_id,kind:r.kind,at:r.at,author:agent(r.author),text:p.text,
    ...(r.recipient?{to:{...agent(r.recipient),readAt:r.read_at}}:{}),...(p.question?{question:p.question}:{}),
    mirror:{state:r.mirror_state==='board'?'board':r.mirror_state==='written'?'written':r.mirror_state==='failed'?'failed':'pending',commentId:r.comment_id}};
  });
  // Oldest first, so two ends at the same instant keep the order they happened in.
  const ends=[...assignments].reverse().filter(a=>a.ticketId===ticketId&&a.lifecycle==='ended'&&a.result?.summary&&a.endedAt).map((a):ThreadEntry=>({
   id:`end:${a.id}`,ticketId,kind:'end',at:a.endedAt!,author:agent(a.sessionId),text:a.result!.summary,end:{prs:a.result!.prs??[],delivered:Boolean(a.result!.delivered)},mirror:{state:'board',commentId:null}}));
  return [...rows,...ends].sort((a,b)=>a.at.localeCompare(b.at));
 }
 /** Tickets with a GitHub copy still to write or to edit. */
 mirrorTickets():string[]{
  const rows=this.db.prepare("SELECT ticket_id,payload,mirror_state,mirror_hash FROM ticket_thread WHERE mirror_state<>'board'").all() as {ticket_id:string;payload:string;mirror_state:string;mirror_hash:string|null}[];
  return [...new Set(rows.filter(r=>r.mirror_state!=='written'||r.mirror_hash!==hash(r.payload)).map(r=>r.ticket_id))];
 }
 /**
  * Mirrors one ticket's entries to its GitHub issue. A new entry is reserved before its post; after an unconfirmed post,
  * only its marker is looked up, and it is posted again only when the marker is still missing two minutes later.
  * A changed entry (his answer) edits its own comment.
  */
 async mirror(ticketId:string,repository:string,number:number,writes:ThreadWrites,body:(entry:ThreadEntry)=>string,entry:(id:string)=>ThreadEntry|undefined){
  const rows=this.db.prepare("SELECT * FROM ticket_thread WHERE ticket_id=? AND mirror_state<>'board' ORDER BY at,rowid").all(ticketId) as unknown as Row[];
  for(const row of rows){
   const content=hash(row.payload);
   if(row.mirror_state==='written'&&row.mirror_hash===content)continue;
   const view=entry(row.id);if(!view)continue;
   const marker=threadMarker(row.id);let known=row.comment_id;
   if(known===null&&(row.mirror_state==='creating'||row.mirror_state==='uncertain')){
    try{known=await writes.findStatusComment(repository,number,marker);}catch{continue;}
    // The post arrived; its reply was lost. It carries this content: record it, write nothing.
    // mirror_hash holds the content of that post: a later change (his answer) is still edited on the next pass.
    if(known!==null){this.db.prepare("UPDATE ticket_thread SET mirror_state='written',comment_id=? WHERE id=?").run(known,row.id);if(row.mirror_hash===content)continue;}
    if(known===null&&Date.parse(this.now())-Date.parse(row.attempted_at??this.now())<THREAD_REPOST_AFTER_MS)continue;
   }
   if(known===null){
    const reserved=this.db.prepare("UPDATE ticket_thread SET mirror_state='creating',attempted_at=?,mirror_hash=? WHERE id=? AND comment_id IS NULL AND (mirror_state IN ('pending','failed') OR attempted_at=?)")
     .run(this.now(),content,row.id,row.attempted_at).changes;
    if(!reserved)continue;
   }
   try{
    const id=await writes.statusComment(repository,number,marker,body(view),known);
    this.db.prepare("UPDATE ticket_thread SET mirror_state='written',comment_id=?,mirror_hash=? WHERE id=?").run(id,content,row.id);
   }catch{
    this.db.prepare('UPDATE ticket_thread SET mirror_state=?,attempted_at=? WHERE id=?').run(known===null?'uncertain':'failed',this.now(),row.id);
   }
  }
 }
}

export interface ThreadWrites {
 statusComment(repository:string,number:number,marker:string,body:string,knownId:number|null):Promise<number>;
 findStatusComment(repository:string,number:number,marker:string):Promise<number|null>;
}

const minute=(iso:string)=>iso.slice(0,16).replace('T',' ')+' UTC';
const quote=(text:string)=>text.split('\n').map(line=>`> ${line}`).join('\n');
/** One GitHub comment for one thread entry. A private card keeps only its link. */
export function threadCommentBody(entry:ThreadEntry,links:{card:(id:string)=>string;item:string}):string{
 const head=(label:string)=>`**${label}** · ${entry.author.name} · ${minute(entry.at)}`;
 const out=[threadMarker(entry.id)];
 if(entry.kind==='question'&&entry.question){
  const q=entry.question;
  if(q.private)out.push(head('Private question'),'',`A private question to Owner. [Open the card](${links.card(q.cardId)}).`);
  else{
   out.push(head('Question to Owner'),'',...(q.title?[`**${q.title}**`,'']:[]),quote(entry.text??''),'',`[Open the card](${links.card(q.cardId)})`);
   if(q.answer)out.push('',`**Answer from Owner** · ${minute(q.answer.at)}${q.answer.via==='chat'?' · in the chat':''}`,'',quote(q.answer.text??''));
   else if(q.status==='closed')out.push('','_Closed without an answer._');
  }
 }else{
  const label=entry.kind==='spec'?'Spec note':entry.kind==='progress'?'Progress':`Message to ${entry.to?.name??'an agent'}`;
  out.push(head(label),'',entry.text??'');
 }
 out.push('',`_Copied by La Régie from the [ticket thread](${links.item})._`);
 return out.join('\n');
}
