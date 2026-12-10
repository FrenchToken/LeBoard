import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import type {AgentSession,Ticket} from '../shared/contracts';
import type {WorkRuntimeObservation} from '../shared/work';
import {extractTicketReferences,type TicketTextResult} from './ticket-references';
const exec=promisify(execFile);
export interface WorktreeIdentity {root:string;repository:string;branch:string}
export interface PromptTicketEvidence extends TicketTextResult {at:string|null;line:number|null;complete:boolean;path:string;agentPath:string|null;origin:'user'|'coordinator'|null}
export interface WorkInventoryEvidence {kind:'worktree-branch'|'latest-user-prompt'|'coordinator-prompt';reference:string;field:string;line?:number;at?:string|null;path?:string}
export interface CodexWorkInventoryItem {
 sessionId:string;name:string;parentSessionId:string|null;directory:string;worktree:WorktreeIdentity;
 activity:WorkRuntimeObservation|null;resolution:'single-candidate'|'ambiguous'|'unresolved';
 candidates:{ticketId:string;number:number|null;title:string;url:string|null;evidence:WorkInventoryEvidence[]}[];
 prompt:Omit<PromptTicketEvidence,'links'>;warnings:string[];
}

/** Return only a repository identity. Credentials embedded in a remote URL never leave this function. */
export function githubRepository(remote:string):string|null{
 const ssh=remote.trim().match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i);
 if(ssh)return `${ssh[1]}/${ssh[2]}`;
 try{const u=new URL(remote.trim());if(u.hostname.toLowerCase()!=='github.com')return null;const m=u.pathname.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/);return m?`${m[1]}/${m[2]}`:null;}catch{return null;}
}
export async function inspectWorktree(directory:string):Promise<WorktreeIdentity|null>{
 try{
  const run=async(args:string[])=>((await exec('git',['-C',directory,...args],{timeout:5000,maxBuffer:128*1024,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}})).stdout.trim());
  const [root,branch,remote]=await Promise.all([run(['rev-parse','--show-toplevel']),run(['rev-parse','--abbrev-ref','HEAD']),run(['config','--get','remote.origin.url'])]);
  const repository=githubRepository(remote);return repository?{root,branch,repository}:null;
 }catch{return null;}
}

/** Advisory only. This function is never used by assignment creation or the subject-link index. */
export function branchTicketHints(branch:string,repository:string,tickets:Ticket[]){
 const withoutDates=branch.replace(/20\d{2}[-/]\d{2}[-/]\d{2}/g,''),numbers=new Set([...withoutDates.matchAll(/(?:^|[-_/])([1-9]\d*)(?=$|[-_/])/g)].map(m=>Number(m[1])));
 return tickets.filter(t=>t.repository?.toLowerCase()===repository.toLowerCase()&&t.number!==null&&numbers.has(t.number));
}
const instruction=(text:string)=>/^\s*(?:# AGENTS\.md instructions|<environment_context>|<skills_instructions>|<permissions instructions>)/.test(text);
export async function latestPromptTickets(path:string,nativeId:string,tickets:Ticket[],limit=64*1024*1024):Promise<PromptTicketEvidence>{
 const size=(await stat(path)).size;if(!size||limit<1)return {links:[],unresolved:[],at:null,line:null,complete:false,path,agentPath:null,origin:null};
 const stream=createReadStream(path,{start:0,end:Math.min(size,limit)-1}),reader=createInterface({input:stream,crlfDelay:Infinity});
 let header=false,line=0,agentPath:string|null=null,latest:PromptTicketEvidence={links:[],unresolved:[],at:null,line:null,complete:size<=limit,path,agentPath:null,origin:null};
 try{
  for await(const text of reader){
   line++;if(!text.trim())continue;let row:any;
   try{row=JSON.parse(text);}catch{latest.complete=false;continue;}
   if(!header){if(row.type!=='session_meta'||row.payload?.id!==nativeId)throw Error('Native session identity does not match');header=true;agentPath=typeof row.payload.agent_path==='string'?row.payload.agent_path:null;latest.agentPath=agentPath;}
   const p=row.payload,fields:{field:string;text:string}[]=[];
   if(row.type==='event_msg'&&p?.type==='user_message'&&typeof p.message==='string'&&!instruction(p.message))fields.push({field:'event_msg.payload.message',text:p.message});
   if(row.type==='response_item'&&p?.type==='message'&&p.role==='user'){
    for(const [i,part] of (Array.isArray(p.content)?p.content:[]).entries())if(['input_text','text'].includes(part.type)&&typeof part.text==='string'&&!instruction(part.text))fields.push({field:`response_item.payload.content[${i}].text`,text:part.text});
   }
   const coordinator=row.type==='response_item'&&p?.type==='agent_message'&&agentPath&&p.recipient===agentPath&&p.author===agentPath.slice(0,agentPath.lastIndexOf('/'));
   if(coordinator)for(const [i,part] of (Array.isArray(p.content)?p.content:[]).entries())if(['input_text','text'].includes(part.type)&&typeof part.text==='string')fields.push({field:`response_item.payload.content[${i}].text`,text:part.text});
   if(!fields.length)continue;
   const at=typeof row.timestamp==='string'?row.timestamp:null;
   if(latest.at&&at&&Date.parse(at)<Date.parse(latest.at))continue;
   latest={...extractTicketReferences(fields,tickets),at,line,complete:latest.complete,path,agentPath,origin:coordinator?'coordinator':'user'};
  }
 }finally{reader.close();stream.destroy();}
 if(!header||!latest.complete)return {...latest,links:[],complete:false};
 return latest;
}

export async function codexWorkInventory(sessions:AgentSession[],tickets:Ticket[],repository:string,activity:WorkRuntimeObservation[],
 reference:(id:string)=>Promise<{path:string}|null>,inspect:typeof inspectWorktree=inspectWorktree):Promise<CodexWorkInventoryItem[]>{
 const worktrees=new Map<string,Promise<WorktreeIdentity|null>>(),rows:CodexWorkInventoryItem[]=[];
 for(const s of sessions){
  if(s.provider!=='codex'||!s.nativeId||s.presence?.status!=='open'||!s.directory)continue;
  if(!worktrees.has(s.directory))worktrees.set(s.directory,inspect(s.directory));
  const worktree=await worktrees.get(s.directory)!;if(!worktree||worktree.repository.toLowerCase()!==repository.toLowerCase())continue;
  const catalog=tickets.filter(t=>t.repository?.toLowerCase()===repository.toLowerCase());
  let prompt:PromptTicketEvidence={links:[],unresolved:[],at:null,line:null,complete:false,path:'',agentPath:null,origin:null};
  const ref=await reference(s.id);if(ref)try{prompt=await latestPromptTickets(ref.path,s.nativeId,catalog);}catch{/* Unavailable evidence is not an assignment. */}
  const candidates=new Map<string,CodexWorkInventoryItem['candidates'][number]>();
  const add=(ticket:Ticket,evidence:WorkInventoryEvidence)=>{const item=candidates.get(ticket.id)??{ticketId:ticket.id,number:ticket.number,title:ticket.title,url:ticket.url,evidence:[]};item.evidence.push(evidence);candidates.set(ticket.id,item);};
  for(const t of branchTicketHints(worktree.branch,repository,catalog))add(t,{kind:'worktree-branch',reference:worktree.branch,field:'git branch',path:worktree.root});
  for(const match of prompt.links){const t=catalog.find(t=>t.id===match.ticketId);if(t)add(t,{kind:prompt.origin==='coordinator'?'coordinator-prompt':'latest-user-prompt',reference:match.reference,field:match.field,line:prompt.line??undefined,at:prompt.at,path:prompt.path});}
  const {links,...promptInfo}=prompt;
  rows.push({sessionId:s.id,name:s.preferences?.titleOverride??s.nativeName??(s.title.startsWith('Codex ·')&&prompt.agentPath?prompt.agentPath:s.title),parentSessionId:s.spawnedBy?.parentSessionId??null,directory:s.directory,worktree,
   activity:activity.find(a=>a.sessionId===s.id)??null,resolution:prompt.unresolved.length?'unresolved':candidates.size===1?'single-candidate':candidates.size?'ambiguous':'unresolved',candidates:[...candidates.values()],prompt:promptInfo,
   warnings:[...(!prompt.complete?['Latest prompt evidence is unavailable or incomplete.']:[]),...(prompt.unresolved.length?['Some explicit prompt references could not be resolved.']:[]),...(!candidates.size?['No ticket can be established from the current branch or latest explicit prompt reference.']:[])]});
 }
 return rows;
}
