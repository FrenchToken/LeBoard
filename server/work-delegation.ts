import {readdir,realpath,stat} from 'node:fs/promises';
import {dirname,join,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {NativeApps} from './native-apps';
import {desktopCatalog} from './desktop-catalog';
import {CHILD_ID,NATIVE_UUID} from './native-catalog';
import type {LocalReference} from './native-sessions';
import {WorkError} from './work-store';
import type {WorkEvidence} from '../shared/work';

/** Read the native edge for exactly two IDs. A claimed parent, shared cwd or branch is never proof. */
export async function codexDelegation(home:string,parentSessionId:string,childSessionId:string):Promise<WorkEvidence>{
 const parent=parentSessionId.startsWith('codex:')?parentSessionId.slice(6):'',child=childSessionId.startsWith('codex:')?childSessionId.slice(6):'';
 if(!NATIVE_UUID.test(parent)||!NATIVE_UUID.test(child)||parent===child)throw new WorkError('WORK_DELEGATION_UNCONFIRMED',403);
 const directory=join(home,'.codex'),files=(await readdir(directory).catch(()=>[])).filter(n=>/^state_\d+\.sqlite$/.test(n)).sort((a,b)=>Number(b.match(/\d+/)![0])-Number(a.match(/\d+/)![0]));
 if(!files.length)throw new WorkError('WORK_DELEGATION_SOURCE_UNAVAILABLE');
 let db:DatabaseSync|undefined;
 try{
  db=new DatabaseSync(join(directory,files[0]),{readOnly:true});
  const row=db.prepare('SELECT source FROM threads WHERE id=?').get(child) as {source:string}|undefined;
  if(!row||!db.prepare('SELECT 1 FROM threads WHERE id=?').get(parent))throw new WorkError('WORK_DELEGATION_UNCONFIRMED',403);
  let source:any;try{source=JSON.parse(row.source);}catch{/* Legacy plain source. */}
  if(source?.subagent?.other==='guardian')throw new WorkError('WORK_DELEGATION_UNCONFIRMED',403);
  let recordedParent:string|undefined;
  try{recordedParent=(db.prepare('SELECT parent_thread_id FROM thread_spawn_edges WHERE child_thread_id=?').get(child) as {parent_thread_id:string}|undefined)?.parent_thread_id;}catch{/* Older native schemas retain the source field. */}
  if(recordedParent&&recordedParent!==parent)throw new WorkError('WORK_DELEGATION_UNCONFIRMED',403);
  const sourceParent=source?.subagent?.thread_spawn?.parent_thread_id;
  if(sourceParent&&sourceParent!==parent)throw new WorkError('WORK_DELEGATION_UNCONFIRMED',403);
  if(recordedParent!==parent&&sourceParent!==parent)throw new WorkError('WORK_DELEGATION_UNCONFIRMED',403);
  return {source:recordedParent?'Codex thread_spawn_edges':'Codex threads.source.subagent.thread_spawn',ref:`${parentSessionId}->${childSessionId}`,observedAt:new Date().toISOString()};
 }catch(error){if(error instanceof WorkError)throw error;throw new WorkError('WORK_DELEGATION_SOURCE_UNAVAILABLE');}
 finally{db?.close();}
}

/** Only the current, unique Desktop spawn edge grants authority. Forks and historical native IDs do not. */
export async function claudeDelegation(home:string,parentSessionId:string,childSessionId:string):Promise<WorkEvidence>{
 if(!/^claude:[a-f0-9-]{36}$/i.test(parentSessionId)||!/^claude:[a-f0-9-]{36}$/i.test(childSessionId)||parentSessionId===childSessionId)throw new WorkError('WORK_OWNER',403);
 let rows;try{rows=await new NativeApps(home).claudeForOwnership();}catch{throw new WorkError('WORK_DELEGATION_SOURCE_UNAVAILABLE');}
 const catalog=desktopCatalog(rows),parent=catalog.get(parentSessionId),child=catalog.get(childSessionId);
 if(!parent||!child||parent.conversation.currentSessionId!==parentSessionId||child.conversation.currentSessionId!==childSessionId||
  child.conversation.parent?.sessionId!==parentSessionId||child.conversation.parent.relation!=='spawn'||parent.row.scope!==child.row.scope)throw new WorkError('WORK_OWNER',403);
 return {source:'Claude Desktop spawnedFrom',ref:`${parentSessionId}->${childSessionId}`,observedAt:new Date().toISOString()};
}

const SUBAGENT=/^claude:([a-f0-9-]{36}):agent:([^:]+)$/i;
export const isClaudeSubagent=(id:string)=>SUBAGENT.test(id);
/**
 * A Claude Code in-process sub-agent (Agent tool) has no session of its own: it lives in its parent's transcript folder.
 * Only the exact parent `claude:<P>` may declare `claude:<P>:agent:<A>`. The native index must list that child under P,
 * and both transcripts must exist now under `~/.claude/projects`. A shared folder, branch or claimed parent is never proof.
 */
export async function claudeSubagentDelegation(home:string,parentSessionId:string,childSessionId:string,lookup:(id:string)=>Promise<LocalReference|null>):Promise<WorkEvidence>{
 const m=SUBAGENT.exec(childSessionId),parent=m?.[1]??'',agent=m?.[2]??'';
 if(!m||!NATIVE_UUID.test(parent)||!CHILD_ID.test(agent)||parentSessionId!==`claude:${parent}`)throw new WorkError('WORK_OWNER',403);
 let ref:LocalReference|null;try{ref=await lookup(childSessionId);}catch{throw new WorkError('WORK_DELEGATION_SOURCE_UNAVAILABLE');}
 const s=ref?.session;
 if(!ref||!s||s.id!==childSessionId||s.provider!=='claude'||s.spawnedBy?.parentNativeId!==parent||s.spawnedBy.childRef!==agent)throw new WorkError('WORK_OWNER',403);
 // The index may hold a path read before the file was removed. Check the files on disk now.
 const [root,file]=await Promise.all([realpath(join(home,'.claude/projects')).catch(()=>null),realpath(ref.path).catch(()=>null)]);
 const tail=join(parent,'subagents',`agent-${agent}.jsonl`);
 if(!root||!file||!file.startsWith(root+sep)||!file.endsWith(sep+tail))throw new WorkError('WORK_OWNER',403);
 const main=join(dirname(dirname(dirname(file))),`${parent}.jsonl`);
 const [child,owner]=await Promise.all([stat(file).catch(()=>null),stat(main).catch(()=>null)]);
 if(!child?.isFile()||!owner?.isFile())throw new WorkError('WORK_OWNER',403);
 return {source:'Claude Code subagent transcript',ref:`${parentSessionId}->${childSessionId}`,observedAt:new Date().toISOString()};
}
