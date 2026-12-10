import {PRIVATE_ROUTINE,safeWorkflowText} from './workflow-safe';
import {createHash} from 'node:crypto';
import type {RelationsSnapshot} from '../shared/relations';
import {isCareerText} from '../shared/private-text';

export const PRIVATE_RELATION_TEXT='[Private content]';

/** A long private title matches anywhere; a short one (Sol: "Helios") matches as a whole word, so it is never shown and never over-masks a longer word. */
function privateNameIn(raw:string,name:string):boolean {
 const n=name.trim();if(!n)return false;
 if(n.length>=8)return raw.toLocaleLowerCase().includes(n.toLocaleLowerCase());
 return new RegExp(`(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}($|[^\\p{L}\\p{N}])`,'iu').test(raw);
}

/** Match the catalogue's private-name exclusion as well as the private routine rule. */
export function relationText(raw:string,names:readonly string[]=[],privateProject=false):string {
 if(privateProject||isCareerText(raw)||PRIVATE_ROUTINE.test(raw)||names.some(n=>privateNameIn(raw,n)))return PRIVATE_RELATION_TEXT;
 return safeWorkflowText(raw).markdown;
}

/** Local ticket and workflow IDs can contain private titles. Preserve graph joins
 * with stable opaque IDs; an opaque action target cannot be opened by a client. */
export function maskRelationIdentifiers(snapshot:RelationsSnapshot,names:readonly string[]=[]):RelationsSnapshot {
 const identifier=(raw:string):string=>{
  const node=/^([stq]):(.*)$/.exec(raw);if(node)return node[1]+':'+identifier(node[2]);
  return relationText(raw,names)===PRIVATE_RELATION_TEXT?'private:'+createHash('sha256').update(raw).digest('hex').slice(0,24):raw;
 };
 const idFields=new Set(['id','agentId','parentId','groupId','nextRunId','reviews','targetRunId','runId','asker','ticketId','questionId','target','from','to','routineId','runIds','ticketIds','questionIds','agentIds']);
 const visit=(value:unknown,field=''):unknown=>{
  if(typeof value==='string')return idFields.has(field)?identifier(value):relationText(value,names);
  if(Array.isArray(value))return value.map(v=>visit(v,field));
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==='action'&&v&&typeof v==='object'&&'id' in v&&typeof v.id==='string'&&identifier(v.id)!==v.id?null:visit(v,k)]));
 };
 return visit(snapshot) as RelationsSnapshot;
}
