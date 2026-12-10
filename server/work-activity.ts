import type {AgentSession,WorkspaceSnapshot} from '../shared/contracts';
import type {WorkAssignment,WorkRuntimeObservation} from '../shared/work';
import {workLineage} from './work-lineage';

export const WORK_OBSERVATION_MAX_AGE_MS=30_000;
export function freshWorkObservation(value:WorkRuntimeObservation|undefined,at:string):value is WorkRuntimeObservation{
 const now=Date.parse(at),observed=Date.parse(value?.evidence.observedAt??''),expires=Date.parse(value?.expiresAt??'');
 return Boolean(value&&Number.isFinite(observed)&&observed<=now&&now-observed<=WORK_OBSERVATION_MAX_AGE_MS&&expires>now&&value.state!=='unknown');
}

/** A resumed conversation runs under a new id. Old id to current id, from the ids its registry declares. */
export function resumedSessionIds(sessions:AgentSession[]){
 const resumed=new Map<string,string>();
 for(const s of sessions)if(s.desktopConversation?.currentSessionId===s.id)for(const id of s.desktopConversation.previousSessionIds)resumed.set(id,s.id);
 return resumed;
}

/** Aggregate only verified live turns. A child's declaration, presence or stale transcript is insufficient. */
export function workActivity(snapshot:WorkspaceSnapshot,assignments:WorkAssignment[],runtime:WorkRuntimeObservation[],at:string){
 const lineage=workLineage(snapshot.sessions,snapshot.demo,assignments),own=new Map<string,WorkRuntimeObservation>(),effective=new Map<string,WorkRuntimeObservation>();
 const claudeAvailable=snapshot.presenceSources?.some(s=>s.provider==='claude'&&s.available)===true;
 const ids=new Set([...snapshot.sessions.map(s=>s.id),...assignments.map(a=>a.sessionId)]);
 for(const id of ids){
  const s=snapshot.sessions.find(s=>s.id===id);
  const candidates=runtime.filter(r=>r.sessionId===id).flatMap(r=>{
   if(!id.startsWith('codex:'))return [r];
   if(['Board-owned native turn','Board-owned coordination turn'].includes(r.evidence.source))return [r];
   if(!r.evidence.source.startsWith('Codex native'))return [];
   return [r.state!=='unknown'&&!r.native?.reconciled?{...r,state:'unknown' as const,reason:'Native Codex turn has not been reconciled.'}:r];
  });
  if(s?.provider==='claude'&&s.nativeSignal){const signal=s.nativeSignal,checked=Date.parse(signal.observedAt);
   candidates.push({sessionId:id,state:claudeAvailable&&s.presence?.status==='open'&&signal.source==='claude agents'?(signal.value==='busy'?'working':signal.value==='idle'?'idle':'unknown'):'unknown',
    since:null,evidence:{source:signal.source,ref:id,observedAt:signal.observedAt},expiresAt:Number.isFinite(checked)?new Date(checked+WORK_OBSERVATION_MAX_AGE_MS).toISOString():at,reason:claudeAvailable?null:'Native presence source is unavailable.'});
  }
  const ranked=candidates.sort((a,b)=>Number(freshWorkObservation(b,at))-Number(freshWorkObservation(a,at))||Number(b.state==='working')-Number(a.state==='working')||Date.parse(b.evidence.observedAt)-Date.parse(a.evidence.observedAt));
  if(ranked[0]){own.set(id,ranked[0]);effective.set(id,ranked[0]);}
 }
 const resumed=resumedSessionIds(snapshot.sessions),current=(id:string|undefined)=>id&&(resumed.get(id)??id);
 const running=new Map<string,WorkRuntimeObservation[]>();
 for(const [id,observation] of own){
  if(!freshWorkObservation(observation,at)||observation.state!=='working')continue;
  let named=lineage.get(id).parent?.sessionId,parent=current(named);const seen=new Set([id]);
  while(parent&&!seen.has(parent)){
   seen.add(parent);const children=running.get(parent)??[];children.push(observation);running.set(parent,children);
   // A resumed conversation can lose its own parent link: the id it had before still names it.
   named=lineage.get(parent).parent?.sessionId??lineage.get(named!).parent?.sessionId;parent=current(named);
  }
 }
 for(const [id,children] of running){
  const observed=own.get(id);if(freshWorkObservation(observed,at)&&observed.state==='working')continue;
  const times=children.map(c=>c.since),since=times.every((t):t is string=>t!==null)?times.sort()[0]:null;
  effective.set(id,{sessionId:id,state:'working',since,evidence:{source:'Native descendant turn activity',ref:children.map(c=>c.sessionId).sort().join(','),observedAt:children.map(c=>c.evidence.observedAt).sort()[0]},
   expiresAt:children.map(c=>c.expiresAt).sort()[0],reason:`Running native child turns: ${children.map(c=>c.sessionId).join(', ')}`,
   children:children.map(c=>({sessionId:c.sessionId,since:c.since,evidence:c.evidence,expiresAt:c.expiresAt}))});
 }
 return {own,effective};
}
