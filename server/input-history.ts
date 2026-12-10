import {isInferredClosure,type InputRequest} from '../shared/attention';

/**
 * What happened to a card, from Owner's side. `answered-in-chat`: your chat message, linked by the asking agent and checked by the board. `answered-in-conversation`: a native prompt answered in its own conversation (text stays there).
 * `closed-by-chat-message`: a reported or native prompt closed by your next message, which may be about something else. Neither it nor `closed-by-agent` is a confirmed answer.
 */
export type InputOutcome='answered'|'answered-in-chat'|'answered-in-conversation'|'closed-by-chat-message'|'closed-by-agent'|'cancelled-by-agent'|'dismissed'|'refused'|'deleted'|'open';
export interface InputHistoryRow {
 id:string;askerSessionId:string;origin:InputRequest['origin'];ticket:string|null;purpose:string|null;mode:string|null;title:string;
 askedAt:string;outcome:InputOutcome;outcomeAt:string|null;minutesToOutcome:number|null;answerText:string|null;answerLength:number;
 answerIn?:InputRequest['answerIn'];
 closedBy?:NonNullable<InputRequest['closed']>['closedBy'];closeReason?:string;
 /** #464: the role's later sessions that took the card over. */
 roleMoves?:NonNullable<InputRequest['roleMoves']>;
}

export function inputOutcome(r:InputRequest):{outcome:InputOutcome;at:string|null}{
 if(r.disposition?.deletedAt)return {outcome:'deleted',at:r.disposition.deletedAt};
 if(r.disposition?.refusedAt||r.closed?.by==='user-refused')return {outcome:'refused',at:r.disposition?.refusedAt??r.closed?.at??null};
 if(r.answer)return {outcome:'answered',at:r.answer.savedAt};
 if(r.chatAnswer)return {outcome:'answered-in-chat',at:r.chatAnswer.at};
 if(r.conversationAnswer)return {outcome:'answered-in-conversation',at:r.conversationAnswer.at};
 if(isInferredClosure(r))return {outcome:'closed-by-chat-message',at:r.closed!.at};
 if(r.closed?.by==='source-resolved')return {outcome:r.origin==='native'?'answered-in-conversation':r.origin==='reported'?'closed-by-chat-message':'closed-by-agent',at:r.closed.at};
 if(r.closed?.by==='source-cancelled')return {outcome:'cancelled-by-agent',at:r.closed.at};
 if(r.closed?.by==='user')return {outcome:'dismissed',at:r.closed.at};
 return {outcome:'open',at:null};
}

/** #491: the list keeps the first 500 characters; `answerLength` says how long the whole answer is (the card holds it whole). */
const answerFields=(text:string|null)=>({answerText:text?.slice(0,500)??null,answerLength:text?.length??0});

/** One row per card, newest first: who asked, about what, and whether Owner answered. The Coach reviews it. */
export function inputHistory(requests:InputRequest[]):{rows:InputHistoryRow[];counts:Record<InputOutcome,number>}{
 const counts={answered:0,'answered-in-chat':0,'answered-in-conversation':0,'closed-by-chat-message':0,'closed-by-agent':0,'cancelled-by-agent':0,dismissed:0,refused:0,deleted:0,open:0} as Record<InputOutcome,number>;
 const rows=requests.map(r=>{
  const doc=r.document as any,{outcome,at}=inputOutcome(r);counts[outcome]++;
  const minutes=at?Math.round((Date.parse(at)-Date.parse(r.askedAt))/60_000):null;
  return {id:r.id,askerSessionId:r.asker.sessionId,origin:r.origin,ticket:doc?.ticket?.ticket??r.ticketId??null,purpose:doc?.purpose??null,mode:doc?.ticket?.mode??null,
   ...(r.answerIn?{answerIn:r.answerIn}:{}),
   ...(r.closed?.closedBy?{closedBy:r.closed.closedBy}:{}),...(r.closed?.reason?{closeReason:r.closed.reason}:{}),
   title:String(doc?.title??r.text).slice(0,200),askedAt:r.askedAt,outcome,outcomeAt:at,minutesToOutcome:Number.isFinite(minutes)?minutes:null,
   ...(r.roleMoves?.length?{roleMoves:r.roleMoves}:{}),
   // #464: a card with parts saves no free text; its rendered parts are the answer.
   ...answerFields(r.answer?.text||r.answer?.rendered||r.chatAnswer?.text||r.conversationAnswer?.text||null)};
 }).sort((a,b)=>b.askedAt.localeCompare(a.askedAt));
 return {rows,counts};
}
