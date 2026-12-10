import type {AgentSession,Provider} from '../shared/contracts';
import type {WorkAgentIdentity,WorkAssignment,WorkLineage} from '../shared/work';
import {agentLabel} from '../shared/work-areas';

const nativeSources=new Set(['Codex thread_spawn_edges','Codex threads.source.subagent.thread_spawn',
 'Claude parent conversation','Claude Agent tool_use and child sidecar','Claude child sidecar, spawnDepth 1','Claude Desktop spawnedFrom','Claude Code subagent transcript','La Régie native launch receipt']);
const provider=(id:string):Provider=>id.startsWith('codex:')?'codex':id.startsWith('claude:')?'claude':'other';

/** Native lineage is independent from assignments, names, worktrees and message relationships. */
export function workLineage(sessions:AgentSession[],synthetic=false,assignments:WorkAssignment[]=[]){
 const index=new Map<string,AgentSession>();
 for(const session of sessions){index.set(session.id,session);for(const alias of session.identity?.aliases??[])if(!index.has(alias))index.set(alias,session);}
 const proven=new Map<string,Set<string>>();
 for(const a of assignments){const p=a.source.actorSessionId,e=a.source.delegationEvidence;
  if(a.source.kind==='delegation'&&p&&e&&nativeSources.has(e.source)&&e.ref===`${p}->${a.sessionId}`){const parents=proven.get(a.sessionId)??new Set<string>();parents.add(p);proven.set(a.sessionId,parents);}
 }
 const identity=(id:string):WorkAgentIdentity=>{const s=index.get(id);return {sessionId:id,name:s?.preferences?.titleOverride??agentLabel(s?.nativeName??s?.title??null,s?.provider??provider(id)),provider:s?.provider??provider(id)};};
 const parentId=(id:string)=>{const p=index.get(id)?.spawnedBy;if(p&&(nativeSources.has(p.source)||synthetic&&p.source==='Synthetic spawn'))return p.parentSessionId;
  const saved=proven.get(id);return saved?.size===1?[...saved][0]:null;};
 const warnings=new Set<string>();
 const get=(id:string):WorkLineage=>{
  const first=parentId(id);let root=id,next=first;const visited=new Set([id]);
  while(next){
   if(visited.has(next)||index.get(next)===index.get(id)&&index.has(id)){
    warnings.add(`Native parentage contains a cycle for ${id}.`);return {parent:null,root:identity(id)};
   }
   visited.add(next);root=next;next=parentId(next);
  }
  return {parent:first?identity(first):null,root:identity(root)};
 };
 return {get,warnings};
}
