import { scanGap } from './scan-pace';
import { open, readdir, stat, realpath } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { boundedRows, childSessionId, CHILD_ID, NATIVE_UUID } from './native-catalog';
import type { LocalReference, NativeSessions } from './native-sessions';
import type { InputRequest, InputSource } from '../shared/attention';
import { AttentionError, type AttentionStore, type Caller } from './attention';
import { projectTranscriptRow, visibleText } from './transcript';
import { repairToolArgs } from './tool-input';
import { CLAUDE_CALLS, CODEX_CALLS, GEMINI_ANY, GEMINI_CALLS, geminiBoardCalls } from './transcript-search';
import { RemoteCallSearch } from './transcript-search-client';

const sha = (value:string) => createHash('sha256').update(value).digest('hex');
/** Context a provider or the board injects in the user role: never your reply. */
const INJECTED=/^\s*(?:\[MASTER_BOARD(?:_|\b)|\[Master Board\b|<board-page\b|<earlier-chat\b|<task-notification>|<system-reminder>|<environment_context>|<user_instructions>|<permissions instructions>|<skills_instructions>|<turn_aborted>|<send_user_message_question_reply>|This session is being continued from a previous conversation)/i;
/** When you wrote in this conversation, by its own record: null for anything else, or without a native timestamp. */
function humanAt(provider:'claude'|'codex',row:any):string|null {
  return humanMessage(provider,row)?.at??null;
}
/** Your own message in a conversation row, with its native id (Claude uuid, Codex row timestamp). Null for injected context. */
function humanMessage(provider:'claude'|'codex',row:any):{at:string;text:string;id:string|null}|null {
  if(typeof row.timestamp!=='string'||!Number.isFinite(Date.parse(row.timestamp))||row.isCompactSummary)return null;
  const text=projectTranscriptRow(provider,row,'input',false).find(m=>m.role==='user')?.text??'';
  if(!text||INJECTED.test(text))return null;
  const id=provider==='claude'?typeof row.uuid==='string'?row.uuid:null:row.timestamp;
  return {at:row.timestamp,text,id};
}
/**
 * Finds the one message you wrote in this conversation after `after`, by native id or by an exact quote.
 * A sub-agent's user turns come from its parent, never from you, so children have none.
 */
export async function findHumanMessage(ref:LocalReference,after:string,select:{nativeMessageId?:string;quote?:string}):Promise<{at:string;text:string;id:string;via?:'chat-question'}> {
  if(ref.session.spawnedBy)throw new AttentionError('CHAT_MESSAGE_CHILD',400);
  const provider=ref.session.provider;if(provider!=='claude'&&provider!=='codex')throw new AttentionError('CHAT_MESSAGE_NOT_FOUND',404);
  const WINDOW=8*1024*1024,rows=await boundedRows(ref.path,true,WINDOW);
  // A quote is unique only if every message after the question was read: the tail must start before it.
  if(select.quote&&(await stat(ref.path)).size>WINDOW){
    const first=rows.find(r=>typeof r.timestamp==='string'&&Number.isFinite(Date.parse(r.timestamp)));
    if(!first||Date.parse(first.timestamp)>Date.parse(after))throw new AttentionError('CHAT_MESSAGE_QUOTE_UNVERIFIABLE',409);
  }
  const mine=rows.filter(row=>provider==='claude'?row.type==='user'&&!row.isSidechain:row.type==='response_item'&&row.payload?.type==='message'&&row.payload.role==='user')
    .map(row=>humanMessage(provider,row)).filter((m):m is {at:string;text:string;id:string}=>m!==null&&m.id!==null&&Date.parse(m.at)>=Date.parse(after))
    .map(m=>({...m,answers:[m.text]}));
  // Your answer to the agent's own chat question tool (#111) counts too: a quote must match what you chose or typed, never only the question.
  // Only the result of a real chat question call in this same transcript counts (Sol, PR 206): never a look-alike tool result.
  const calls=chatQuestionCalls(provider,rows);
  const asked=rows.map(row=>chatQuestionAnswer(provider,row,calls)).filter((m):m is ChatQuestionAnswer=>m!==null&&Date.parse(m.at)>=Date.parse(after));
  const quote=select.quote?.trim();
  const all=[...mine,...asked];
  const matches=select.nativeMessageId?all.filter(m=>m.id===select.nativeMessageId):quote?all.filter(m=>m.answers.some(a=>a.includes(quote))):[];
  if(matches.length!==1)throw new AttentionError(matches.length?'CHAT_MESSAGE_AMBIGUOUS':'CHAT_MESSAGE_NOT_FOUND',matches.length?409:404);
  if(Buffer.byteLength(matches[0].text)>24_576)throw new AttentionError('CHAT_MESSAGE_TOO_LARGE',400);
  const {answers:_answers,...found}=matches[0];
  return found;
}
interface ChatQuestionAnswer { at:string; text:string; id:string; answers:string[]; via:'chat-question' }
/** Every string a native answer holds: a chosen label, several labels, or typed text. */
function answerStrings(value:unknown,depth=0):string[] {
  if(depth>4)return [];
  if(typeof value==='string')return value.trim()?[value.trim()]:[];
  if(Array.isArray(value))return value.flatMap(v=>answerStrings(v,depth+1));
  if(value&&typeof value==='object')return Object.values(value).flatMap(v=>answerStrings(v,depth+1));
  return [];
}
/**
 * Your answer to the agent's own chat question tool, from the tool result in its conversation (#111): Claude's
 * AskUserQuestion result (written by the client, not the model) or Codex's request_user_input output. Null for anything else.
 */
/** The ids of the agent's own chat question calls in its main conversation: Claude AskUserQuestion, Codex request_user_input. */
function chatQuestionCalls(provider:'claude'|'codex',rows:any[]):Set<string> {
  const ids=new Set<string>();
  for(const row of rows){
    if(provider==='claude'){
      if(row.type!=='assistant'||row.isSidechain)continue;
      for(const block of Array.isArray(row.message?.content)?row.message.content:[])
        if(block?.type==='tool_use'&&block.name==='AskUserQuestion'&&typeof block.id==='string')ids.add(block.id);
    }else{
      const p=row.payload;
      if(row.type==='response_item'&&p?.type==='function_call'&&typeof p.call_id==='string'&&/(?:^|[._])request_user_input(?:_async)?$/.test(p.name??''))ids.add(p.call_id);
    }
  }
  return ids;
}
function chatQuestionAnswer(provider:'claude'|'codex',row:any,calls:Set<string>):ChatQuestionAnswer|null {
  if(typeof row.timestamp!=='string'||!Number.isFinite(Date.parse(row.timestamp)))return null;
  let pairs:[string,string[]][]=[],id:string|null=null;
  if(provider==='claude'){
    const result=row.toolUseResult;
    if(row.type!=='user'||row.isSidechain||typeof row.uuid!=='string'||!result||typeof result!=='object'||!Array.isArray(result.questions)||!result.answers||typeof result.answers!=='object')return null;
    // Exactly one result, for an AskUserQuestion call this conversation made.
    const results=(Array.isArray(row.message?.content)?row.message.content:[]).filter((b:any)=>b?.type==='tool_result');
    if(results.length!==1||results[0].is_error===true||typeof results[0].tool_use_id!=='string'||!calls.has(results[0].tool_use_id))return null;
    pairs=Object.entries(result.answers as Record<string,unknown>).map(([question,answer])=>[question,answerStrings(answer)]);
    id=row.uuid;
  } else {
    const p=row.payload;
    if(row.type!=='response_item'||p?.type!=='function_call_output'||typeof p.call_id!=='string'||!calls.has(p.call_id))return null;
    try{
      const parsed=JSON.parse(typeof p.output==='string'?p.output:JSON.stringify(p.output??null));
      if(!parsed||typeof parsed.answers!=='object'||parsed.answers===null)return null;
      pairs=Object.entries(parsed.answers as Record<string,unknown>).map(([question,answer])=>[question,answerStrings(answer)]);
    }catch{return null;}
    id=row.timestamp;
  }
  pairs=pairs.filter(([,answers])=>answers.length>0);
  if(!pairs.length||!id)return null;
  return {at:row.timestamp,id,via:'chat-question',answers:pairs.flatMap(([,answers])=>answers),
    text:pairs.map(([question,answers])=>`${question}\n→ ${answers.join(', ')}`).join('\n\n')};
}
export const CallerSchemaPattern = /^[a-zA-Z0-9:_-]{1,200}$/;
/** The main transcript of a Claude or Codex conversation, found the same way caller confirmation finds it. Children have none here. */
/** A folder under `~/.claude/projects`, or a link to one (`Dirent.isDirectory()` is false for a link): followed with `stat`, only at this level. */
async function isProjectFolder(root:string,dir:Dirent):Promise<boolean>{
  return dir.isDirectory()||dir.isSymbolicLink()&&await stat(join(root,dir.name)).then(s=>s.isDirectory(),()=>false);
}
/** The first line of a file, read within a bound: null when it is longer or not JSON. */
async function firstRow(path:string):Promise<any>{
  const handle=await open(path,'r').catch(()=>null);if(!handle)return null;
  try{
    const buffer=Buffer.alloc(64*1024),{bytesRead}=await handle.read(buffer,0,buffer.length,0);
    const end=buffer.subarray(0,bytesRead).indexOf(10);
    return JSON.parse(buffer.subarray(0,end<0?bytesRead:end).toString('utf8'));
  }catch{return null;}finally{await handle.close();}
}
/** A file whose real path stays inside one of the real `bases`. */
async function inside(path:string,bases:string[]):Promise<string|null>{
  const real=await realpath(path).catch(()=>null);
  return real&&bases.some(base=>real.startsWith(base+sep))&&await stat(real).then(s=>s.isFile(),()=>false)?real:null;
}
/** At most this many Gemini CLI session headers are read for one lookup. */
const GEMINI_HEADERS=400;
/**
 * The transcripts of one Gemini conversation, only in fixed folders under `home`: Antigravity (`~/.gemini/antigravity`,
 * `~/.gemini/antigravity-cli`, each T3 Code Antigravity profile) by its conversation id, `transcript_full.jsonl` first
 * (it never cuts arguments), else `transcript.jsonl`; and Gemini CLI sessions (`~/.gemini/tmp/<project>/chats`) whose
 * first line names this session. A real path outside these folders is never read. The value grants nothing by itself.
 */
export async function geminiTranscripts(home:string,id:string):Promise<string[]>{
  if(!NATIVE_UUID.test(id))return [];
  const t3=join(home,'.t3/userdata/providers/antigravity');
  const bases=(await Promise.all([join(home,'.gemini'),t3].map(p=>realpath(p).catch(()=>null)))).filter((b):b is string=>Boolean(b));
  if(!bases.length)return [];
  const found=new Set<string>();
  const roots=[join(home,'.gemini/antigravity'),join(home,'.gemini/antigravity-cli')];
  for(const entry of await readdir(t3,{withFileTypes:true}).catch(()=>[]))if(entry.isDirectory())roots.push(join(t3,entry.name,'antigravity-acp'));
  for(const root of roots){
    const logs=join(root,'brain',id,'.system_generated/logs');
    for(const name of ['transcript_full.jsonl','transcript.jsonl']){
      const real=await inside(join(logs,name),bases);
      if(real){found.add(real);break;}
    }
  }
  const tmp=join(home,'.gemini/tmp'),tmpReal=await realpath(tmp).catch(()=>null);
  if(tmpReal){
    const files:string[]=[];
    for(const dir of await readdir(tmp,{withFileTypes:true}).catch(()=>[])){
      if(!dir.isDirectory())continue;
      const chats=join(tmp,dir.name,'chats');
      for(const f of await readdir(chats).catch(()=>[] as string[]))if(/^session-[A-Za-z0-9._:-]{1,200}\.jsonl$/.test(f))files.push(join(chats,f));
    }
    // Gemini CLI puts the start of the session id in the file name: those files are read first, and alone when there are some.
    const named=files.filter(f=>f.includes(id.slice(0,8)));
    for(const path of (named.length?named:files).slice(0,GEMINI_HEADERS)){
      const real=await inside(path,[tmpReal]);
      if(real&&(await firstRow(real))?.sessionId===id)found.add(real);
    }
  }
  return [...found];
}
// Antigravity logs carry no cwd. Read T3's native conversation binding.
function antigravityCwd(home: string, nativeId: string): string | undefined {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(home, '.t3/userdata/statev2.sqlite'), { readOnly: true, timeout: 100 });
    const rows = db.prepare(`SELECT DISTINCT json_extract(s.payload_json, '$.cwd') AS cwd
      FROM orchestration_v2_projection_provider_threads t
      JOIN orchestration_v2_projection_provider_sessions s USING (provider_session_id)
      WHERE t.driver = 'antigravity' AND s.driver = 'antigravity'
        AND json_extract(t.payload_json, '$.nativeThreadRef.nativeId') = ?`).all(nativeId);
    if (rows.length === 1 && typeof rows[0].cwd === 'string') return rows[0].cwd;
  } catch { /* T3 may be absent or use a different schema. */ }
  finally { db?.close(); }
}

export async function mainTranscript(home:string,sessionId:string):Promise<{provider:'claude'|'codex'|'gemini';path:string;child:boolean;paths?:string[]}|null> {
  const m=/^(claude|codex|gemini):([a-z0-9-]{36})$/i.exec(sessionId);if(!m)return null;
  if(m[1].toLowerCase()==='gemini'){
    const paths=await geminiTranscripts(home,m[2]);
    return paths.length?{provider:'gemini',path:paths[0],child:false,paths}:null;
  }
  const provider=m[1].toLowerCase() as 'claude'|'codex',id=m[2];
  if(provider==='claude'){
    const root=join(home,'.claude/projects');
    for(const dir of await readdir(root,{withFileTypes:true}).catch(()=>[])){
      const path=join(root,dir.name,`${id}.jsonl`);
      if(await isProjectFolder(root,dir)&&await stat(path).then(s=>s.isFile(),()=>false))return {provider,path,child:false};
    }
    return null;
  }
  const codex=join(home,'.codex');
  const files=(await readdir(codex).catch(()=>[])).filter(n=>/^state_\d+\.sqlite$/.test(n)).sort((a,b)=>Number(b.match(/\d+/)![0])-Number(a.match(/\d+/)![0]));
  let db:DatabaseSync|undefined;
  let path:unknown;
  try{if(files[0]){db=new DatabaseSync(join(codex,files[0]),{readOnly:true});path=(db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(id) as any)?.rollout_path;}}
  catch{/* Not yet indexed. */}finally{db?.close();}
  if(typeof path!=='string')return null;
  // A Codex sub-agent records its parent in its own session header.
  const meta=(await boundedRows(path,false,96*1024).catch(()=>[])).find(r=>r.type==='session_meta')?.payload;
  return {provider,path,child:Boolean(meta?.source?.subagent||meta?.parent_thread_id)};
}
export interface ToolIdentity { provider:'claude'|'codex'|'gemini'; parentSessionId:string; toolUseId:string }
/**
 * Size and change time of every file where a caller's call row can appear: the main Claude transcript and its
 * sub-agent transcripts, or the Codex rollout. A proof wait re-reads the transcripts only after this changes.
 * The value identifies nothing and grants nothing.
 */
export async function transcriptSignature(source:{provider:'claude'|'codex'|'gemini';path:string;paths?:string[]}):Promise<string>{
  const paths=source.provider==='gemini'&&source.paths?.length?[...source.paths]:[source.path];
  if(source.provider==='claude'){
    const children=join(source.path.slice(0,-'.jsonl'.length),'subagents');
    for(const f of await readdir(children).catch(()=>[] as string[]))if(f.endsWith('.jsonl'))paths.push(join(children,f));
  }
  const parts=await Promise.all(paths.map(path=>stat(path).then(s=>`${path}:${s.size}:${s.mtimeMs}`,()=>`${path}:-`)));
  return parts.join('|');
}
/**
 * What the native tool call must be: one of `tools` (names without the `mcp__master_board__` prefix) and, for each
 * field, the same value in its arguments (a fresh requestId or the card's questionId). Without a field, the call must be
 * at most `maxAgeMs` old. This stops a caller from reusing another, older call's id. Codex records Board calls inside
 * script cells, so only Claude calls are bound; Codex keeps the item-id proof.
 */
export interface ToolExpectation { tools:readonly string[]; fields?:Record<string,string>; maxAgeMs?:number;
  /** The call's own arguments must give this request: same content, not only the same ids. */
  accept?:(tool:string,args:Record<string,unknown>)=>boolean }
/** JSON with sorted keys: the same arguments give the same text. */
export function canonicalJson(value:unknown):string{
  if(Array.isArray(value))return `[${value.map(canonicalJson).join(',')}]`;
  if(value&&typeof value==='object')return `{${Object.keys(value).filter(k=>(value as Record<string,unknown>)[k]!==undefined).sort().map(k=>`${JSON.stringify(k)}:${canonicalJson((value as Record<string,unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
/** The call gives exactly this input (the helper passes the tool arguments unchanged). */
export const sameArgs=(input:unknown)=>(_tool:string,args:Record<string,unknown>)=>canonicalJson(args)===canonicalJson(input);
const RECENT_CALL_MS=10*60_000;
const callers=new Map<string,Caller>();
const calls=new Map<string,{name:string;input:Record<string,unknown>;at:number}>();
/** A Gemini call row proves one toolUseId: its file and call key, to the toolUseId it proved. */
const claims=new Map<string,string>();
function matches(call:{name:string;input:Record<string,unknown>;at:number},expect:ToolExpectation|undefined,now:number){
  if(!expect)return true;
  const tool=expect.tools.find(tool=>call.name===`mcp__master_board__${tool}`);if(!tool)return false;
  // #296: the same repair the server gave this call's input (tool-input.ts), so a stale tool list still proves its call.
  const args=repairToolArgs(tool,call.input);
  const fields=Object.entries(expect.fields??{});
  if(!fields.every(([key,value])=>args[key]===value))return false;
  try{if(expect.accept&&!expect.accept(tool,args))return false;}catch{return false;}
  return fields.length>0||Number.isFinite(call.at)&&now-call.at<=(expect.maxAgeMs??RECENT_CALL_MS);
}

/** #369: the call was not in the part of the transcripts that one proof may read. Nothing was applied. */
export const TRANSCRIPT_TOO_LARGE_HINT = 'The Board read the last 16 MB of your transcripts and did not find this call. Nothing was applied. Make the same call again once.';
const BOARD_TOOL=/^mcp__master_board__board_(ask_human|ask_ticket|await_answer|mailbox|revise_question|cancel_question|link_answer|mark_delivered|work|knowledge_write|knowledge_changes|library|night_block|brief_link|project|work_item|practice|delete|room_read|room_post|room_needs_you)$/;
/** One search per call being proven: its budget for older bytes holds over all its attempts and sweeps. */
const searches=new Map<string,RemoteCallSearch>();
function searchFor(key:string,identity:ToolIdentity){
  let search=searches.get(key);
  if(search){searches.delete(key);searches.set(key,search);return search;}
  search=identity.provider==='gemini'?new RemoteCallSearch(key,GEMINI_CALLS,GEMINI_ANY)
    :new RemoteCallSearch(key,identity.provider==='codex'?CODEX_CALLS:CLAUDE_CALLS,identity.toolUseId);
  searches.set(key,search);
  if(searches.size>1024){const old=searches.keys().next().value!;searches.get(old)?.dispose();searches.delete(old);}
  return search;
}
function drop(key:string){searches.get(key)?.dispose();searches.delete(key);}
const tooLarge=()=>new AttentionError('UNCONFIRMED_CALLER',409,TRANSCRIPT_TOO_LARGE_HINT,false,'transcript-too-large');

/** Claude supplies toolUseId out of band in MCP _meta. Do not trust an agent's chosen name. */
export async function confirmCaller(home:string, identity:ToolIdentity, expect?:ToolExpectation, now=Date.now()):Promise<Caller> {
  if(!NATIVE_UUID.test(identity.parentSessionId)||!CallerSchemaPattern.test(identity.toolUseId))throw new AttentionError('UNCONFIRMED_CALLER',403);
  const cacheKey=`${home}:${identity.provider}:${identity.parentSessionId}:${identity.toolUseId}`;
  const cached=callers.get(cacheKey);
  if(cached&&(identity.provider==='codex'||matches(calls.get(cacheKey)!,expect,now)))return cached;
  if(cached)throw new AttentionError('UNCONFIRMED_CALLER',409,undefined,true);
  const search=searchFor(cacheKey,identity);
  const scan:typeof search.run=(paths,visit)=>search.run(paths,visit).catch(()=>{throw new AttentionError('UNCONFIRMED_CALLER',409);});
  if(identity.provider==='gemini')return confirmGemini(home,identity,expect,now,cacheKey,scan);
  if(identity.provider==='codex') {
    // Codex supplies threadId + itemId even for MCP calls inside an exec cell.
    // Confirm the owning native tool item, not a model-provided session label.
    const codex=join(home,'.codex');
    const files=(await readdir(codex).catch(()=>[])).filter(n=>/^state_\d+\.sqlite$/.test(n)).sort((a,b)=>Number(b.match(/\d+/)![0])-Number(a.match(/\d+/)![0]));
    let path:string|null=null,db:DatabaseSync|undefined;
    try {
      if(files[0]){db=new DatabaseSync(join(codex,files[0]),{readOnly:true});path=(db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(identity.parentSessionId) as any)?.rollout_path??null;}
    }catch{/* Not yet indexed. */}finally{db?.close();}
    const root=await realpath(join(codex,'sessions')).catch(()=>null);
    const canonical=path?await realpath(path).catch(()=>null):null;
    if(root&&canonical?.startsWith(root+sep)&&canonical.endsWith('.jsonl')) {
      // Resumed desktop threads can have a compound filename. The native index
      // and session_meta establish identity; a filename suffix cannot do so.
      // The header is read again on each attempt (96 KiB): a rewritten file can carry another session id.
      const meta=(await boundedRows(canonical,false,96*1024).catch(()=>[])).find(r=>r.type==='session_meta')?.payload;
      const headId=meta?.id;
      if(headId!==identity.parentSessionId)throw new AttentionError('UNCONFIRMED_CALLER',409);
      let found=false;
      const end=await scan([canonical],(_path,r)=>{
        found=r?.type==='response_item'&&['function_call','custom_tool_call'].includes(r.payload?.type)&&[r.payload?.id,r.payload?.call_id].includes(identity.toolUseId);
        return found;
      });
      if(found) {
        const caller:Caller={sessionId:`codex:${identity.parentSessionId}`,cwd:!meta?.source?.subagent&&!meta?.parent_thread_id&&typeof meta?.cwd==='string'?meta.cwd:undefined,parent:identity.parentSessionId,toolUseId:identity.toolUseId,attribution:'confirmed-transcript'};
        if(callers.size>=2048)callers.delete(callers.keys().next().value!);
        callers.set(cacheKey,caller);drop(cacheKey);return caller;
      }
      if(end==='too-large')throw tooLarge();
    }
    throw new AttentionError('UNCONFIRMED_CALLER',409);
  }
  const root=join(home,'.claude/projects');
  const dirs=await readdir(root,{withFileTypes:true}).catch(()=>[]);
  // The main transcript and its sub-agent transcripts, in every project folder that holds this session.
  const owners=new Map<string,string|null>();
  // Links to one folder name one file: each file is scanned once, against the one read budget.
  const files=new Set<string>(),fresh=async(path:string)=>{const real=await realpath(path).catch(()=>path);if(files.has(real))return false;files.add(real);return true;};
  for(const dir of dirs) {
    if(!await isProjectFolder(root,dir))continue;
    const parent=join(root,dir.name,`${identity.parentSessionId}.jsonl`);
    if(!await stat(parent).catch(()=>null)||!await fresh(parent))continue;
    owners.set(parent,null);
    const children=join(root,dir.name,identity.parentSessionId,'subagents');
    for(const f of await readdir(children,{withFileTypes:true}).catch(()=>[])) {
      const id=f.name.match(/^agent-([a-z0-9_-]+)\.jsonl$/i)?.[1];
      if(f.isFile()&&id&&CHILD_ID.test(id)&&await fresh(join(children,f.name)))owners.set(join(children,f.name),id);
    }
  }
  if(!owners.size)throw new AttentionError('UNCONFIRMED_CALLER',409);
  // This is a recent native tool call: it is read from the end, within a bound. Missing evidence fails closed.
  let found:{call:{name:string;input:Record<string,unknown>;at:number};caller:Caller}|null=null;
  const end=await scan([...owners.keys()],(path,row)=>{
    const child=owners.get(path)??null;
    if(row?.type!=='assistant')return false;
    if(row.sessionId!==identity.parentSessionId||child&&(row.agentId!==child))return false;
    if(!child&&(row.agentId||row.isSidechain))return false;
    const blocks=Array.isArray(row.message?.content)?row.message.content:[];
    const block=blocks.find((b:any)=>b?.type==='tool_use'&&b.id===identity.toolUseId&&BOARD_TOOL.test(b.name));
    if(!block)return false;
    found={call:{name:String(block.name),input:block.input&&typeof block.input==='object'?block.input as Record<string,unknown>:{},at:Date.parse(row.timestamp)},
      caller:{sessionId:child?childSessionId(identity.parentSessionId,child):`claude:${identity.parentSessionId}`,
        cwd:typeof row.cwd==='string'?row.cwd:undefined,parent:identity.parentSessionId,toolUseId:identity.toolUseId,attribution:'confirmed-transcript'}};
    return true;
  });
  if(found) {
    const {call,caller}=found as {call:{name:string;input:Record<string,unknown>;at:number};caller:Caller};
    drop(cacheKey);
    if(!matches(call,expect,now))throw new AttentionError('UNCONFIRMED_CALLER',409,undefined,true);
    if(callers.size>=2048){const oldest=callers.keys().next().value!;callers.delete(oldest);calls.delete(oldest);}
    callers.set(cacheKey,caller);calls.set(cacheKey,call);return caller;
  }
  if(end==='too-large')throw tooLarge();
  throw new AttentionError('UNCONFIRMED_CALLER',409);
}

type Call={name:string;input:Record<string,unknown>;at:number};
/** The key of a call as a toolUseId holds it (scripts/native-caller.mjs `geminiCallKey`). */
const callKey=(key:string)=>key.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,160);
/** The helper names a row by its key alone, or as `<nonce>:<key>` so that each call has its own toolUseId. */
const namesCall=(toolUseId:string,key:string)=>{const k=callKey(key);return toolUseId===k||toolUseId.endsWith(`:${k}`);};
/**
 * Gemini CLI and Antigravity. The conversation's own transcript, found only in fixed folders under `home`, must hold
 * a Board call row of the model that proves this call:
 * - the row the helper named (a Gemini CLI call id, or an Antigravity `step-<index>-<call>` key) with the expected
 *   tool and arguments; a named row with other arguments refuses the call (409) unless another row proves it;
 * - or, when the helper could not name it, a row with the exact expected tool, fields and arguments that no other
 *   toolUseId proved before;
 * - without an expectation (an advisory observation only), any Board call row of the last 10 minutes. Such a proof is
 *   never cached, so it can never stand for a later bound call.
 * Missing, mismatched or unreadable evidence fails closed.
 */
async function confirmGemini(home:string,identity:ToolIdentity,expect:ToolExpectation|undefined,now:number,cacheKey:string,
  scan:(paths:string[],visit:(path:string,row:any)=>boolean)=>Promise<'found'|'not-found'|'too-large'>):Promise<Caller>{
  const paths=await geminiTranscripts(home,identity.parentSessionId);
  if(!paths.length)throw new AttentionError('UNCONFIRMED_CALLER',409);
  let strong:{call:Call;claim:string}|null=null,weak=false,mismatch=false;
  const end=await scan(paths,(path,row)=>{
    const compact=path.endsWith(`${sep}transcript.jsonl`);
    for(const c of geminiBoardCalls(row)){
      if(!BOARD_TOOL.test(c.name))continue;
      const claim=`${path}#${c.key}`,owner=claims.get(claim);
      // A row another toolUseId proved never proves this one: a repeated call with the same arguments waits for its own row.
      if(owner&&owner!==identity.toolUseId)continue;
      const named=[c.id,c.key].some(key=>key!==null&&namesCall(identity.toolUseId,key));
      const inputs=compact&&c.compactInput?[c.input,c.compactInput]:[c.input];
      const proven=inputs.map(input=>({name:c.name,input,at:c.at})).find(call=>matches(call,expect,now));
      if(named){
        if(proven){strong={call:proven,claim};return true;}
        mismatch=true;continue;
      }
      if(expect&&proven){strong={call:proven,claim};return true;}
      if(!expect&&Number.isFinite(c.at)&&now-c.at<=RECENT_CALL_MS){weak=true;return true;}
    }
    return false;
  });
  const caller:Caller={sessionId:`gemini:${identity.parentSessionId}`,parent:identity.parentSessionId,toolUseId:identity.toolUseId,attribution:'confirmed-transcript'};
  if(strong){
    const {call,claim}=strong as {call:Call;claim:string};
    const path = claim.slice(0, claim.lastIndexOf('#'));
    const header = await firstRow(path);
    const cwd = header?.sessionId === identity.parentSessionId && typeof header.cwd === 'string'
      ? header.cwd : antigravityCwd(home, identity.parentSessionId);
    if (cwd) caller.cwd = cwd;
    drop(cacheKey);
    if(callers.size>=2048){const oldest=callers.keys().next().value!;callers.delete(oldest);calls.delete(oldest);}
    if(claims.size>=4096)claims.delete(claims.keys().next().value!);
    callers.set(cacheKey,caller);calls.set(cacheKey,call);claims.set(claim,identity.toolUseId);return caller;
  }
  if(weak){drop(cacheKey);return caller;}
  if(mismatch){drop(cacheKey);throw new AttentionError('UNCONFIRMED_CALLER',409,undefined,true);}
  if(end==='too-large')throw tooLarge();
  throw new AttentionError('UNCONFIRMED_CALLER',409);
}

export function projectNativeInputs(ref:LocalReference,rows:any[],existing:InputRequest[]=[],at=new Date().toISOString()):InputRequest[] {
  const provider=ref.session.provider, requests=new Map<string,InputRequest>();
  const byCall=new Map(existing.filter(r=>r.asker.sessionId===ref.session.id&&r.origin==='native').map(r=>[r.evidence.ref,r]));
  /*
   * A decision an agent only reported in its text has no native answer to wait for: your next message in that same
   * conversation answers it, or replaces it. Its card then closes as resolved at the source; a new STOP-DECISION makes a new card.
   */
  const reported=new Map(existing.filter(r=>r.asker.sessionId===ref.session.id&&r.origin==='reported'&&!r.closed&&!r.answer).map(r=>[r.id,{...r}]));
  const repliedAt=(timestamp:string)=>{
    for(const r of reported.values())if(!r.closed&&Date.parse(r.askedAt)<Date.parse(timestamp)){r.closed={at:timestamp,by:'source-resolved',inferred:true};requests.set(r.id,r);}
    // A Codex question you answered in plain chat, not in its own form: closed the same way, still marked inferred.
    // Its own answer, if it comes later, replaces this closure. A Claude question always ends with its tool result.
    if(provider==='codex')for(const r of byCall.values()){
      if(r.origin==='native'&&r.nativeInput&&!r.closed&&!r.conversationAnswer&&Date.parse(r.askedAt)<Date.parse(timestamp)){r.closed={at:timestamp,by:'source-resolved',inferred:true};requests.set(r.id,r);}
    }
  };
  const make=(call:string,text:string,options:InputRequest['options'],origin:InputRequest['origin'],askedAt:string) => {
    const id=`${origin}:${sha(`${ref.session.id}:${call}`)}`;
    const r:InputRequest={id,revision:1,contentHash:sha(text),document:null,follows:null,origin,kind:'question',
      asker:{sessionId:ref.session.id,attribution:'native'},text:text.slice(0,16000),context:null,options,allowText:false,
      askedAt,evidence:{source:`${provider} transcript`,ref:call,observedAt:at},closed:null,answer:null,waitingClient:null,
      routes:[{kind:'native-only',target:ref.session.id,available:false,reason:'Answer this native prompt in its owning conversation.'}]};
    requests.set(id,r);byCall.set(call,r);if(origin==='reported')reported.set(id,r);return r;
  };
  const close=(call:string,cancelled=false,timestamp=at,answer?:string)=>{
    const r=byCall.get(call);if(!r)return;
    if(!r.closed||r.closed.inferred)r.closed={at:timestamp,by:cancelled?'source-cancelled':'source-resolved'};
    if(!cancelled&&answer?.trim())r.conversationAnswer??={text:answer.trim(),callId:call,at:timestamp};
    requests.set(r.id,r);
  };
  const codexAnswers=new Map<string,string[]>();
  for(const row of rows) {
    const timestamp=typeof row.timestamp==='string'&&Number.isFinite(Date.parse(row.timestamp))?row.timestamp:at;
    if(provider==='claude') {
      const parent=ref.session.spawnedBy;
      if(parent?.address==='task-only'?(row.sessionId!==parent.parentNativeId||row.agentId!==parent.childRef):row.isSidechain)continue;
      const replied=row.type==='user'?humanAt('claude',row):null;
      if(replied)repliedAt(replied);
      for(const block of Array.isArray(row.message?.content)?row.message.content:[]) {
        if(block.type==='tool_use'&&block.name==='AskUserQuestion'&&typeof block.id==='string'&&Array.isArray(block.input?.questions)) {
          const qs=block.input.questions.filter((q:any)=>typeof q.question==='string');
          if(qs.length)make(block.id,qs.map((q:any)=>q.question).join('\n\n'),qs.length===1?(qs[0].options??[]).map((o:any,i:number)=>({id:String(i),label:String(o.label??'')})):[],'native',timestamp);
        }
        if(block.type==='tool_result'&&typeof block.tool_use_id==='string')close(block.tool_use_id,block.is_error===true,timestamp,typeof block.content==='string'?block.content:visibleText(block.content));
      }
      if(row.type==='assistant') {
        const text=visibleText(row.message?.content);
        if(/^\s*STOP-DECISION\b/m.test(text)&&row.uuid)make(String(row.uuid),text,[],'reported',timestamp);
      }
    } else if(provider==='codex'&&row.type==='response_item') {
      const p=row.payload;
      const replied=p?.type==='message'&&p.role==='user'?humanAt('codex',row):null;
      if(replied)repliedAt(replied);
      if(p?.type==='function_call'&&/(?:^|[._])request_user_input(?:_async)?$/.test(p.name??'')&&p.call_id) {
        try {
          const args=JSON.parse(p.arguments),qs=(args.questions??[]).filter((q:any)=>typeof (q.question??q.title)==='string');
          if(qs.length){
            const r=make(p.call_id,qs.map((q:any)=>q.question??q.title).join('\n\n'),[],'native',timestamp);
            r.nativeInput={required:qs.length,answered:existing.find(e=>e.id===r.id)?.nativeInput?.answered??[]};
          }
        } catch { /* Unrecognized native schema: no guessed question. */ }
      }
      if(p?.type==='function_call_output'&&p.call_id) {
        // An async request's immediate acknowledgement is not a human answer.
        const output=typeof p.output==='string'?p.output:JSON.stringify(p.output??null);
        try {
          const parsed=JSON.parse(output);
          if(parsed&&typeof parsed.answers==='object'&&parsed.answers!==null)close(p.call_id,false,timestamp,JSON.stringify(parsed.answers));
        } catch { /* A queue acknowledgement is not a human answer. */ }
        if(/^request_user_input is unavailable in Default mode[.]?$/i.test(output.trim()))close(p.call_id,true,timestamp);
      }
      if(p?.type==='message'&&p.role==='user') {
        const text=visibleText(p.content);
        const m=text.match(/^\s*<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>\s*$/);
        if(m)try{
          const answers=JSON.parse(m[1]);
          if(Array.isArray(answers))for(const a of answers){
            const key=JSON.parse(a.questionItemId);
            if(!Array.isArray(key)||!['request_user_input','request_user_input_async'].includes(key[0])||!Number.isInteger(key[2])||typeof a.answer!=='string')continue;
            const r=byCall.get(key[1]);if(!r?.nativeInput||key[2]<0||key[2]>=r.nativeInput.required)continue;
            r.nativeInput.answered=[...new Set([...r.nativeInput.answered,key[2]])];
            codexAnswers.set(key[1],[...codexAnswers.get(key[1])??[],a.answer]);
            requests.set(r.id,r);
            if(r.nativeInput.answered.length===r.nativeInput.required)close(key[1],false,timestamp,codexAnswers.get(key[1])!.join('\n'));
          }
        }catch{/* Not a native correlated reply. */}
      }
      if(p?.type==='message'&&p.role==='assistant'&&['final','commentary',undefined].includes(p.channel)) {
        const text=visibleText(p.content);
        if(/^\s*STOP-DECISION\b/m.test(text)&&row.timestamp)make(`reported:${row.timestamp}`,text,[],'reported',timestamp);
      }
    }
  }
  return [...requests.values()];
}

export class NativeInputs {
  private cache=new Map<string,string>();
  private last=0;
  private inflight:Promise<InputSource[]>|null=null;
  private sources:InputSource[]=[];
  constructor(private native:NativeSessions,private store:AttentionStore){}
  private took=0;
  /** One full read has finished: a page can use what is known while the next one runs. */
  get ready(){return this.last>0;}
  forView():InputSource[]{if(Date.now()-this.last>=scanGap(this.took))void this.read().catch(()=>undefined);return this.sources;}
  async read():Promise<InputSource[]> {
    if(this.inflight)return this.inflight;
    if(Date.now()-this.last<10_000)return this.sources;
    const started=Date.now();this.inflight=this.scan().finally(()=>{this.inflight=null;this.took=Date.now()-started;});return this.inflight;
  }
  private async scan():Promise<InputSource[]> {
    const at=new Date().toISOString(),refs=await this.native.conversationReferences();
    const errors=new Set<string>(),existing=this.store.list();
    for(const ref of refs) {
      if(ref.session.historyAccess==='on-demand'&&ref.session.presence?.status!=='open'&&!ref.session.spawnedBy&&!existing.some(r=>r.asker.sessionId===ref.session.id&&!r.closed&&!r.answer))continue;
      try {
        const st=await stat(ref.path),key=`${st.ino}:${st.size}:${st.mtimeMs}`;
        if(this.cache.get(ref.path)===key)continue;
        const rows=await boundedRows(ref.path,true,768*1024);
        for(const r of projectNativeInputs(ref,rows,existing,at))this.store.import(r);
        this.cache.set(ref.path,key);
      }catch{errors.add(ref.session.provider);}
    }
    this.sources=(['claude','codex'] as const).map(provider=>({provider,available:!errors.has(provider),checkedAt:at,error:errors.has(provider)?'Some native question records could not be read. Saved questions are preserved.':null}));
    this.last=Date.now();return this.sources;
  }
}
