#!/usr/bin/env node
// A question/answer transport. Claude Code/Codex own the agent, context and permissions.
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_INSTRUCTIONS } from './default-instructions.mjs';

const args=process.argv.slice(2),configAt=args.indexOf('--config');
if(configAt<0||!args[configAt+1])throw Error('Usage: human-input.mjs --config <private input-tool.json>');
const configPath=args[configAt+1],config=JSON.parse(readFileSync(configPath,'utf8'));
// A live role process outlives one Board run: the Board rewrites this file with each run's
// credential and clears it between runs. Read the current credential at each call.
const credential=()=>{if(!config.live)return config.token;try{return JSON.parse(readFileSync(configPath,'utf8')).token||'';}catch{return '';}};
const base=new URL(config.url);
if(base.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(base.hostname)||base.username||base.password)throw Error('Loopback board required');
// #515: the tool definitions and their handlers come from one entry module. After an install writes a new stamp,
// the same module graph is loaded again (reload-hooks.mjs passes the cache-busting query to every inner import)
// and `live` is swapped in one assignment. A call reads `live` once, so a call in flight keeps its own modules.
register('./reload-hooks.mjs',import.meta.url);
const stampPath=fileURLToPath(new URL('../tools-stamp.json',import.meta.url));
const readStamp=()=>{try{return readFileSync(stampPath,'utf8').trim()||null;}catch{return null;}};
let seenStamp=readStamp();
const loadTools=async(query='')=>{
  const mod=await import(`./tools-entry.mjs${query}`),tools=mod.boardTools({managed:Boolean(config.managed)});
  if(!Array.isArray(tools)||!tools.length||tools.some(t=>typeof t?.name!=='string'||!t.inputSchema))throw Error('Tool definitions are not valid.');
  return{mod,tools};
};
let live=await loadTools();
// #460: the user's standing principles, read from the Board's profile document at `initialize`, for the MCP `instructions`
// every agent with the Board tools receives. Missing document or no Board within 2.5 s: no instructions, never a copy.
// A fresh Board has no profile yet: while none exists, agents get a short generic text (default-instructions.mjs).
const principles=()=>fetch(new URL('/api/profile',base),{signal:AbortSignal.timeout(2500)})
  .then(r=>r.ok?r.json():null).then(p=>p&&typeof p.agentText==='string'&&p.agentText.trim()?p.agentText:p&&p.profile===null?DEFAULT_INSTRUCTIONS:null).catch(()=>null);

function identity(params,mod) {
  const meta=params?._meta??{},parent=config.managed?process.env.CLAUDE_CODE_SESSION_ID:mod.claudeCallerSession();
  const claudeCall=meta['claudecode/toolUseId'];
  if(config.managed){
    if(!claudeCall||parent&&parent!==config.managed.nativeId)throw Error('Managed native caller identity does not match this run.');
    return{provider:'claude',parentSessionId:config.managed.nativeId,toolUseId:claudeCall};
  }
  if(parent&&claudeCall)return{provider:'claude',parentSessionId:parent,toolUseId:claudeCall};
  const thread=meta.threadId??meta['x-codex-turn-metadata']?.thread_id;
  const item=meta.itemId;
  if(thread&&item)return{provider:'codex',parentSessionId:thread,toolUseId:item};
  // Gemini CLI and Antigravity give no call id: the helper names the conversation, the server proves the call in its transcript.
  const gemini=typeof mod.geminiCallerSession==='function'?mod.geminiCallerSession(process.env,{meta,tool:params?.name,args:params?.arguments,fallback:true}):undefined;
  if(gemini)return{provider:'gemini',...gemini};
  throw Error('Native caller identity is unavailable. No question was attributed to another agent. Use the native question tool.');
}
async function call(action,input,who,signal) {
  // A managed run uses its private connection credential; old question tokens grant no additional authority.
  if(config.managed){const {token,...rest}=input;input=rest;}
  const response=await fetch(new URL(`/input-api/${action}`,base),{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:`Bearer ${credential()}`,'X-Master-Board-Input-Version':'2','X-Master-Board-Tools-Version':live.mod.BOARD_TOOLS_VERSION,...(config.managed?{'X-Master-Board-Helper-Pid':String(process.pid)}:{})},
    body:JSON.stringify({identity:who,input}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(action==='ask'||action==='revise'?30000:12000)]):AbortSignal.timeout(action==='ask'||action==='revise'?30000:12000)});
  const payload=await response.json();
  if(!response.ok){const error=Error([payload.error??payload.code??`Board returned ${response.status}`,payload.hint].filter(Boolean).join(': '));error.code=payload.code;error.evidence=payload.evidence;throw error;}
  return payload;
}
async function confirmedCall(action,input,who,signal) {
  // The Board itself waits for this call's transcript row (bounded, server/input-delivery.ts), or stages the call until it appears.
  // #328: in a long session the call row can take longer than the Board's 8-second wait. The Board applies nothing
  // before it finds the row, so project and work-item repeat the same call (same toolUseId) once the row may be there.
  // A row with other arguments (evidence: mismatch) cannot pass: no repeat.
  if(['project','work-item','practice'].includes(action)){
    for(let i=0;;i++){
      try{return await call(action,input,who,signal);}
      catch(e){if(e.code!=='UNCONFIRMED_CALLER'||e.evidence!=='not-found'||i>=2)throw e;await delay(500,undefined,{signal});}
    }
  }
  if(['poll','mailbox','cancel','revise','link-answer','work','mark-delivered','night-block','brief-link','library/evidence'].includes(action))return call(action,input,who,signal);
  for(let i=0;;i++){
    try{return await call(action,input,who,signal);}
    catch(e){if(e.code!=='UNCONFIRMED_CALLER'||i>=6)throw e;await delay(250,undefined,{signal});}
  }
}
function verification(question,token=question.token) {
  if(question.operationId)return question;
  if(!['verifying','delivery-failed'].includes(question.status))return null;
  return{status:question.status,questionId:question.questionId??question.id,...(token?{token}:{}),...(question.code?{code:question.code}:{}),
    instruction:question.status==='verifying'?'Caller verification is pending. Keep questionId and token. Return from this call so the native transcript can flush. Resume later with board_await_answer and token; do not busy-poll. No human answer or approval exists.':'Question delivery failed. No human answer or approval exists. The board records the transmission incident.'};
}
async function wait(question,who,seconds,signal,token=question.token) {
  const initial=verification(question,token);if(initial)return initial;
  const deadline=Date.now()+Math.min(45,Math.max(0,seconds??35))*1000;
  let current=question;
  try {
    while(true){
      if(current.answer){
        const r=await call('collect',{questionId:current.id,receiptId:current.answer.requestId,token},who,signal);
        return{status:'answered',questionId:r.id,revision:r.answer.revision,contentHash:r.answer.contentHash,answer:r.answer.rendered,
          choice:r.answer.choice,step:r.answer.step,code:r.answer.code,...(r.answer.parts?{parts:r.answer.parts}:{}),receiptId:r.answer.requestId,purpose:r.document?.purpose??'decision',activityContext:r.document?.activityContext??null};
      }
      if(current.action?.state==='verified')return {status:'action-completed',questionId:current.id,action:current.action.kind,verifiedAt:current.action.verifiedAt,source:'native-calendar-bridge',instruction:'The requested calendar connection is verified. This is a source observation, not a human answer or a grant of another tool permission.'};
      // An answer Owner gave in chat, linked with board_link_answer: the same result as a board answer, with its source.
      if(current.chatAnswer)return{status:'answered',questionId:current.id,revision:current.chatAnswer.revision,contentHash:current.contentHash,answer:current.chatAnswer.text,
        source:'chat',nativeMessageId:current.chatAnswer.nativeMessageId,answeredAt:current.chatAnswer.at,purpose:current.document?.purpose??'decision',activityContext:current.document?.activityContext??null};
      if(current.closed)return{status:current.closed.by==='user-refused'?'refused':'dismissed',questionId:current.id,reason:current.disposition?.reason??current.closed.by,
        instruction:'The user did not provide an answer or approval. Do not treat this as a learning failure. Continue independent authorized work only.'};
      if(Date.now()>=deadline)return{status:'pending',questionId:current.id,...(token?{token}:{}),revision:current.revision,url:new URL(`/inbox/${encodeURIComponent(current.id)}`,base).href,
        ...(current.answerIn?{answerIn:current.answerIn}:{}),
        instruction:current.answerIn==='chat'?'No human answer yet. Await Owner in your own conversation, then link his actual answer with board_link_answer. Keep questionId and token. Card answers stay allowed; a later message alone is not an answer.':'No human answer yet. Keep questionId and token. Resume with board_await_answer and token; do not infer approval or continuously poll.'};
      await delay(Math.min(1500,deadline-Date.now()),undefined,{signal});
      current=await call('poll',{questionId:current.id,token},who,signal);
    }
  }finally{await call('disconnect',{questionId:current.id,token},who).catch(()=>{});}
}
/** An agent held by Claude Desktop cannot be pushed to: it learns of an answer in the result of its next Board call. */
async function mailNotice(name,who){
  if(name==='board_mailbox')return [];
  try{
    const {unread,notice}=await call('mailbox-count',{},who);
    return [...unread?[{type:'text',text:`Owner answered ${unread} of your cards. Call board_mailbox to read ${unread===1?'it':'them'}.`}]:[],
      ...typeof notice==='string'&&notice?[{type:'text',text:notice}]:[]];
  }catch{return [];}
}
const active=new Map(),lines=createInterface({input:process.stdin});
const reply=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
let initialized=false,changedPending=false,reloading=null;
const notifyChanged=()=>{if(initialized){changedPending=false;process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'})+'\n');}else changedPending=true;};
/** One reload per new stamp. A failed reload keeps the old definitions and waits for the next stamp. */
const retryMs=Number(process.env.MASTER_BOARD_TOOLS_RETRY_MS)||30000;
function attempt(stamp,retry){
  const hash=createHash('sha256').update(stamp).digest('hex').slice(0,16);
  reloading=loadTools(`?v=${hash}${retry?'-retry':''}`)
    .then(next=>{live=next;notifyChanged();})
    .catch(e=>{process.stderr.write(`master-board tool server: new tool definitions not loaded, old ones kept: ${String(e?.message??e).split('\n')[0]}\n`);
      // A read during the app swap can fail once: one retry for the same stamp, then wait for the next stamp.
      if(!retry)setTimeout(()=>{if(readStamp()===stamp&&!reloading)attempt(stamp,true);},retryMs).unref();})
    .finally(()=>{reloading=null;});
  return reloading;
}
function checkStamp(){
  const stamp=readStamp();
  if(!stamp||stamp===seenStamp)return reloading;
  if(reloading)return reloading;
  seenStamp=stamp;
  return attempt(stamp,false);
}
const pollMs=Number(process.env.MASTER_BOARD_TOOLS_POLL_MS)||30000;
setInterval(()=>void checkStamp(),pollMs).unref();
async function dispatch(r){
  if(r.method==='notifications/cancelled'){active.get(r.params?.requestId)?.abort();return;}
  if(r.method==='notifications/initialized'){initialized=true;if(changedPending)notifyChanged();return;}
  if(r.id===undefined)return;
  if(r.method==='initialize'){const instructions=await principles();reply(r.id,{protocolVersion:r.params?.protocolVersion??'2024-11-05',capabilities:{tools:{listChanged:true}},serverInfo:{name:'master-board',version:live.mod.BOARD_TOOLS_VERSION},...(instructions?{instructions}:{})});return;}
  if(r.method==='ping'){reply(r.id,{});return;}
  await checkStamp();
  const {mod}=live;
  if(r.method==='tools/call'&&(typeof mod.toolRoute!=='function'||!mod.pageHandlers||typeof mod.claudeCallerSession!=='function')){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code:-32603,message:'Tool server is older than the installed tools: reconnect the tool server.'}})+'\n');return;}
  if(r.method==='tools/list'){reply(r.id,{tools:live.tools});return;}
  if(r.method!=='tools/call'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code:-32601,message:'Method not found'}})+'\n');return;}
  const controller=new AbortController();active.set(r.id,controller);
  if(mod.pageHandlers?.[r.params?.name]){
    // A page is not a question: the caller's reported native id names the source session; no transcript check.
    try{
      const meta=r.params._meta??{},thread=meta.threadId??meta['x-codex-turn-metadata']?.thread_id;
      const gemini=!meta['claudecode/toolUseId']&&!thread&&typeof mod.geminiCallerSession==='function'?mod.geminiCallerSession(process.env,{meta,tool:r.params.name,args:r.params.arguments}):undefined;
      const source=meta['claudecode/toolUseId']?{provider:'claude',sessionId:process.env.CLAUDE_CODE_SESSION_ID??config.managed?.nativeId??null}:thread?{provider:'codex',sessionId:String(thread)}
        :gemini?{provider:'gemini',sessionId:gemini.parentSessionId}:{provider:'cli',sessionId:null};
      const who={provider:source.provider,sessionId:source.sessionId};
      const result=await mod.pageHandlers[r.params.name](base,credential(),r.params.arguments??{},who,source);
      reply(r.id,{content:[{type:'text',text:JSON.stringify(result)}]});
    }catch(e){reply(r.id,{isError:true,content:[{type:'text',text:String(e.message)}]});}
    finally{active.delete(r.id);}
    return;
  }
  try{
    const who=identity(r.params,mod),name=r.params.name,a=r.params.arguments??{},signal=controller.signal;
    let result;
    const route=mod.toolRoute(name,a);
    if(name==='calendar_propose'&&config.managed) result=await call('calendar-propose',a,who,signal);
    else if(route)result=await(route.confirmed?confirmedCall:call)(route.action,a,who,signal);
    else if(name==='board_ask_human'){
      const{waitSeconds,...input}=a;
      const q=await confirmedCall('ask',input,who,signal);
      result=await wait(q,who,waitSeconds,signal);
    }else if(name==='board_ask_ticket'){
      const{waitSeconds,requestId,answerIn,...fields}=a;
      const q=await confirmedCall('ask',{requestId,...(answerIn!==undefined?{answerIn}:{}),ticket:fields},who,signal);
      result=await wait(q,who,waitSeconds,signal);
    }else if(name==='board_await_answer'){
      const q=await confirmedCall('poll',{questionId:a.questionId,token:a.token},who,signal);
      result=await wait(q,who,a.waitSeconds,signal,a.token);
    }else if(name==='board_revise_question'){
      if(!a.document===!a.ticket)throw Error('Give exactly one of document or ticket.');
      // The server builds and checks ticket cards; it refuses a raw document for them (TICKET_CARD_REVISION).
      result=await confirmedCall('revise',a,who,signal).catch(e=>{
        throw e.message==='TICKET_CARD_REVISION'?Error('TICKET_CARD: this is a ticket card. Revise it with `ticket`, not `document`.'):e;
      });
    }
    else throw Error('Unknown tool');
    if(!route?.plain)result=verification(result,a.token)??result;
    reply(r.id,{content:[{type:'text',text:JSON.stringify(result)},...await mailNotice(name,who)]});
  }catch(e){reply(r.id,{isError:true,content:[{type:'text',text:String(e.message)}]});}
  finally{active.delete(r.id);}
}
// Dispatch independently: a child waiting for input must not block its siblings.
lines.on('line',line=>{let r;try{r=JSON.parse(line);}catch{return;}void dispatch(r);});
lines.on('close',()=>{for(const controller of active.values())controller.abort();});
