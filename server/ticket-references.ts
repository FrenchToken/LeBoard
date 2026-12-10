import type {Ticket} from '../shared/contracts';
import {isInferredClosure,type InputRequest} from '../shared/attention';
import type {ArtifactManifest,ArtifactSummary,CourseDocument} from '../shared/artifacts';
import type {NativeDocument} from '../shared/native-documents';
import {resolveWorkTicket} from './work-store';

export interface TicketTextField {field:string;text:string}
export interface TicketTextMatch {field:string;reference:string;ticketId:string}
export interface TicketTextUnresolved {field:string;reference:string;reason:'missing'|'ambiguous'}
export interface TicketTextResult {links:TicketTextMatch[];unresolved:TicketTextUnresolved[]}
export interface ArtifactWorkText {id:string;revision:string;fields:TicketTextField[];problems:string[]}
const full=/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#([1-9]\d*)$/;
const short=/^([A-Za-z0-9_.-]+)#([1-9]\d*)$/;
const issue=/^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/issues\/([1-9]\d*)$/i;

/** Only explicit repository-qualified references and GitHub issue URLs. No branch, number or topic inference. */
export function extractTicketReferences(fields:TicketTextField[],tickets:Ticket[]):TicketTextResult{
 const result:TicketTextResult={links:[],unresolved:[]},seen=new Set<string>();
 const repositories=[...new Map(tickets.flatMap(t=>t.repository?[[t.repository.toLowerCase(),t.repository] as const]:[])).values()];
 for(const {field,text} of fields){
  const refs=new Set<string>();
  for(const m of text.matchAll(/https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[1-9]\d*(?![A-Za-z0-9_/-])/gi))refs.add(m[0]);
  for(const m of text.matchAll(/(?<![A-Za-z0-9_./:@-])(?:[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/)?[A-Za-z0-9][A-Za-z0-9_.-]{0,99}#[1-9]\d*(?![A-Za-z0-9_-])/g))refs.add(m[0]);
  for(const reference of refs){
   const key=`${field}\0${reference}`;if(seen.has(key))continue;seen.add(key);
   const m=issue.exec(reference)??full.exec(reference),s=short.exec(reference);let repository:string|undefined,number:number;
   if(m){repository=`${m[1]}/${m[2]}`;number=Number(m[3]);}
   else if(s){
    const candidates=repositories.filter(r=>r.split('/').at(-1)!.toLowerCase()===s[1].toLowerCase());
    if(!candidates.length)continue; // An unknown file/name followed by #digits is not a known repository reference.
    if(candidates.length!==1){result.unresolved.push({field,reference,reason:'ambiguous'});continue;}
    repository=candidates[0];number=Number(s[2]);
   }else continue;
   const matches=[...new Map(tickets.filter(t=>t.repository?.toLowerCase()===repository!.toLowerCase()&&t.number===number).map(t=>[t.id,t])).values()];
   if(Number.isSafeInteger(number)&&matches.length===1)result.links.push({field,reference,ticketId:matches[0].id});
   else result.unresolved.push({field,reference,reason:matches.length>1?'ambiguous':'missing'});
  }
 }
 return result;
}
const add=(fields:TicketTextField[],field:string,text:unknown)=>{if(typeof text==='string'&&text)fields.push({field,text});};

export function requestTicketReferences(r:InputRequest,tickets:Ticket[]):TicketTextResult{
 const fields:TicketTextField[]=[],d=r.document;
 for(const field of ['title','text','context'] as const)add(fields,field,(r as any)[field]);
 if(d){
  for(const field of ['title','ask','why'] as const)add(fields,`document.${field}`,d[field]);
  for(const [i,b] of (d.context??[]).entries()){
   const prefix=`document.context[${i}]`;
   if(b.type==='text')add(fields,prefix+'.md',b.md);
   if(b.type==='code')add(fields,prefix+'.source',b.source);
   if(b.type==='fallback')add(fields,prefix+'.fallback',b.fallback);
   if(b.type==='steps'){add(fields,prefix+'.title',b.title);b.steps.forEach((s,j)=>{add(fields,`${prefix}.steps[${j}].text`,s.text);add(fields,`${prefix}.steps[${j}].code`,s.code);});}
  }
  d.options?.forEach((o,i)=>{for(const f of ['label','consequence','cost'] as const)add(fields,`document.options[${i}].${f}`,o[f]);});
  d.terms?.forEach((t,i)=>{add(fields,`document.terms[${i}].term`,t.term);add(fields,`document.terms[${i}].meaning`,t.meaning);});
  if(d.ticket)for(const f of ['subject','goal','answerUse','contract'] as const)add(fields,`document.ticket.${f}`,d.ticket[f]);
 }
 // A closed card without an answer leaves its ticket, except a reported decision that only your next chat
 // message closed: that is not an answer, so the ticket keeps it and its delivery stays blocked.
 const inferred=isInferredClosure(r);
 const result=extractTicketReferences(r.closed&&!r.answer&&!r.chatAnswer&&!r.conversationAnswer&&!inferred?[]:fields,tickets);
 for(const [field,reference] of [['ticketId',r.ticketId],['document.ticket.ticket',d?.ticket?.ticket]] as const)if(reference){
  const explicit=extractTicketReferences([{field,text:reference}],tickets);
  if(explicit.links.length||explicit.unresolved.length){result.links.push(...explicit.links);result.unresolved.push(...explicit.unresolved);continue;}
  try{result.links.push({field,reference,ticketId:resolveWorkTicket(reference,tickets).id});}
  catch(error){result.unresolved.push({field,reference,reason:(error as {code?:string}).code==='WORK_TICKET_AMBIGUOUS'?'ambiguous':'missing'});}
 }
 return result;
}

/** Public authored fields only. No answer, rubric, guidance, feedback-gated block, script or raw HTML is scanned. */
export function artifactTicketText(manifest:Pick<ArtifactSummary,'title'|'summary'> & Partial<Pick<ArtifactManifest,'questions'|'links'>>,document:NativeDocument|null=null):TicketTextField[]{
 const fields:TicketTextField[]=[];add(fields,'title',manifest.title);add(fields,'summary',manifest.summary);
 manifest.questions?.forEach((q,i)=>{for(const f of ['title','prompt','context'] as const)add(fields,`questions[${i}].${f}`,q[f]);});
 manifest.links?.forEach((l,i)=>add(fields,`links[${i}].label`,l.label));
 if(document){
  add(fields,'document.lead',document.lead);
  document.blocks.forEach((b,i)=>{
   if(b.requiresFeedbackFor||b.type==='aid')return;
   const prefix=`document.blocks[${i}]`;
   if(b.type==='heading'||b.type==='original')add(fields,prefix+'.text',b.text);
   if(b.type==='text'||b.type==='aside')add(fields,prefix+'.markdown',b.markdown);
   if(b.type==='image'){add(fields,prefix+'.alt',b.alt);add(fields,prefix+'.caption',b.caption);}
   if(b.type==='video'){add(fields,prefix+'.description',b.description);add(fields,prefix+'.caption',b.caption);b.scenes?.forEach((s,j)=>add(fields,`${prefix}.scenes[${j}].title`,s.title));}
   if(b.type==='interactive'){add(fields,prefix+'.title',b.title);add(fields,prefix+'.caption',b.caption);add(fields,prefix+'.fallback.text',b.fallback.text);}
  });
 }
 return fields;
}
export function courseTicketText(course:Pick<CourseDocument,'title'|'goal'|'summary'|'concepts'|'sections'|'consolidation'>):TicketTextField[]{
 const fields:TicketTextField[]=[];for(const f of ['title','goal','summary'] as const)add(fields,f,course[f]);
 for(const collection of ['concepts','sections'] as const)course[collection].forEach((item,i)=>{add(fields,`${collection}[${i}].title`,item.title);add(fields,`${collection}[${i}].summary`,item.summary);});
 add(fields,'consolidation.note',course.consolidation?.note);course.consolidation?.sources.forEach((s,i)=>add(fields,`consolidation.sources[${i}]`,s));
 return fields;
}
