import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { query, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { NativeRpc, NativeRpcError, nativeEnvironment } from './native-rpc';
import type { NativeLaunchSettings } from './terminal-host';
import type { NativeChatActivity, NativeChatAnswerInput, NativeChatPrompt, NativeProvider } from '../shared/native-chat';
import { nativeImageContent } from './native-composer';
import { roomToolNames, roomMcpServer, roomCodexConfig } from './room-native';

const exec=promisify(execFile);
const bounded=(value:unknown,max=12000)=>typeof value==='string'?value.slice(0,max):JSON.stringify(value??{},null,2).slice(0,max);
type PromptSpec=Omit<NativeChatPrompt,'id'|'turnId'|'createdAt'>;
export interface NativeTurnControl {
  turnId: string;
  steer: (message: {requestId: string; text: string; attachments?: {path:string;mediaType:string}[]}) => Promise<'accepted'|'rejected'|'uncertain'>;
}
export interface NativeDriverInput {
  roomTools?:string|null;
  provider:NativeProvider;nativeId:string;directory:string;text:string;requestId:string;settings:NativeLaunchSettings;
  /** A Board role (Coach, Tutor) gets the same permission file in chat turns as in its Board turns. */
  roleSettingsPath?:string|null;
  /** Images that came with the message, on this machine. */
  attachments?:{path:string;mediaType:string}[];
  signal:AbortSignal;
  onPid:(pid:number)=>void;
  onText:(text:string)=>void;
  onActivity:(item:NativeChatActivity)=>void;
  onSettings:(settings:{model:string|null;effort:string|null;permissions:string|null})=>void;
  onControl?:(control:NativeTurnControl|null)=>void;
  ask:(prompt:PromptSpec,signal?:AbortSignal)=>Promise<NativeChatAnswerInput>;
}
export type NativeDriver=(input:NativeDriverInput)=>Promise<{status:'completed'|'interrupted'}>;

function questions(raw:any[],claude=false):NativeChatPrompt['questions']{
  return (raw??[]).slice(0,20).map((q,i)=>({id:String(q.id??(claude?q.question:i)),header:bounded(q.header??'',100),question:bounded(q.question??'',8000),multiSelect:q.multiSelect===true,
    options:Array.isArray(q.options)?q.options.slice(0,30).map((o:any)=>({label:bounded(o.label,500),description:bounded(o.description??'',3000)})):[]}));
}
const basePrompt=(kind:NativeChatPrompt['kind'],title:string,detail:string,toolName:string|null=null):PromptSpec=>({kind,title,detail,toolName,questions:[],schema:null,url:null,decisions:['allow','deny','cancel']});
export function codexApprovalDecisions(available:unknown):NativeChatPrompt['decisions']{
  const allowed=Array.isArray(available)?available:['accept','decline','cancel'];
  return (['allow','deny','cancel'] as const).filter(choice=>allowed.includes({allow:'accept',deny:'decline',cancel:'cancel'}[choice]));
}

/** Injectable RPC for qualification tests; the default is the existing native app-server connection. */
export type ChatRpc = Pick<NativeRpc,'initialize'|'request'|'close'|'exited'> & {child:{pid?:number}};
export type ChatRpcFactory = (directory:string,notify:(method:string,params:any)=>void,answer:(method:string,params:any,signal:AbortSignal)=>Promise<unknown>)=>ChatRpc;
export async function runCodexChat(input:NativeDriverInput,makeRpc:ChatRpcFactory=(...args)=>new NativeRpc(...args,'codex',input.roomTools?['-c',roomCodexConfig(input.roomTools)]:[])):Promise<{status:'completed'|'interrupted'}>{
  let turnId:string|null=null,finished=false,interrupted=false,toolCount=0,lastReplyId:string|null=null;
  const messages=new Map<string,string>(),phases=new Map<string,string>();
  const publishMessage=(id:string,completed=false)=>{
    const text=messages.get(id)??'';
    if(phases.get(id)==='commentary'){
      input.onActivity({id:`message:${id}`,kind:'status',title:text.trim().split('\n')[0].slice(0,200),detail:text.slice(0,12000),status:completed?'completed':'running'});
      return;
    }
    if(lastReplyId&&lastReplyId!==id){
      const previous=messages.get(lastReplyId)??'';
      if(previous)input.onActivity({id:`message:${lastReplyId}`,kind:'status',title:previous.trim().split('\n')[0].slice(0,200),detail:previous.slice(0,12000),status:'completed'});
    }
    lastReplyId=id;input.onText(text.slice(0,300000));
  };
  let finish!:(value:{status:'completed'|'interrupted'})=>void,fail!:(error:Error)=>void;
  const completion=new Promise<{status:'completed'|'interrupted'}>((resolve,reject)=>{finish=resolve;fail=reject;});
  // Attach the rejection handler before native notifications can arrive.
  void completion.catch(()=>undefined);
  const publishControl=()=>{
    if(!turnId||finished)return;
    const expectedTurnId=turnId;
    input.onControl?.({turnId:expectedTurnId,steer:async message=>{
      if(finished||turnId!==expectedTurnId||input.signal.aborted)return 'rejected';
      try{
        const result=await rpc.request('turn/steer',{threadId:input.nativeId,expectedTurnId,clientUserMessageId:message.requestId,
          input:[{type:'text',text:message.text,text_elements:[]},...(message.attachments??[]).map(file=>({type:'localImage',path:file.path}))]});
        return result?.turnId===expectedTurnId?'accepted':'uncertain';
      }catch(error){return error instanceof NativeRpcError&&error.code==='NATIVE_RPC_REFUSED'?'rejected':'uncertain';}
    }});
  };
  const rpc=makeRpc(input.directory,(method,p)=>{
    if(p?.threadId&&p.threadId!==input.nativeId)return;
    if(method==='turn/started'){turnId=p.turn?.id??turnId;publishControl();}
    if(method==='item/agentMessage/delta'){
      const id=String(p.itemId??'reply');messages.set(id,(messages.get(id)??'')+String(p.delta??''));publishMessage(id);
    }
    if(method==='item/started'||method==='item/completed'){
      const item=p.item;if(!item)return;
      if(item.type==='agentMessage'){
        if(item.phase)phases.set(String(item.id),item.phase);
        if(typeof item.text==='string'&&method==='item/completed'){messages.set(String(item.id),item.text);publishMessage(String(item.id),true);}
      }
      if(['commandExecution','fileChange','mcpToolCall','webSearch','imageView','dynamicToolCall','collabAgentToolCall'].includes(item.type)){
        const title=item.command??item.tool??item.type;
        input.onActivity({id:String(item.id??`activity-${++toolCount}`),kind:'tool',title:bounded(title,500),detail:bounded(item.aggregatedOutput??item.output??item.changes??'',12000),status:method==='item/started'?'running':item.status==='failed'?'failed':'completed',
          ...(item.type==='fileChange'&&method==='item/completed'&&item.status==='completed'?{files:(item.changes??[]).flatMap((change:any)=>typeof change.path==='string'?[change.path]:[])}:{})});
      }
    }
    if(method==='turn/completed'){
      if(turnId&&p.turn?.id!==turnId)return;
      finished=true;
      input.onControl?.(null);
      if(p.turn?.status==='failed')fail(new Error(bounded(p.turn.error?.message??'Native Codex turn failed',1200)));
      else finish({status:p.turn?.status==='interrupted'||interrupted?'interrupted':'completed'});
    }
  },async(method,p,signal)=>{
    if(p?.threadId&&p.threadId!==input.nativeId)throw Error('Native request belongs to another conversation');
    if(method==='item/tool/requestUserInput'||method==='tool/requestUserInput'){
      const answer=await input.ask({...basePrompt('question','Codex needs your input',''),questions:questions(p.questions)},signal);
      return {answers:Object.fromEntries((p.questions??[]).map((q:any)=>[q.id,{answers:answer.answers?.[q.id]??[]}]))};
    }
    if(method==='item/commandExecution/requestApproval'||method==='item/fileChange/requestApproval'){
      const allowForSession=Array.isArray(p.availableDecisions)&&p.availableDecisions.includes('acceptForSession');
      const response=await input.ask({...basePrompt('approval',method.includes('commandExecution')?'Approve command':'Approve file changes',bounded({reason:p.reason,command:p.command,cwd:p.cwd,changes:p.changes,network:p.networkApprovalContext,additionalPermissions:p.additionalPermissions,grantRoot:p.grantRoot})),
        ...(typeof p.command==='string'?{command:p.command}:{}),decisions:codexApprovalDecisions(p.availableDecisions),allowForSession},signal);
      return {decision:response.decision==='allow'?(response.scope==='session'&&allowForSession?'acceptForSession':'accept'):response.decision==='cancel'?'cancel':'decline'};
    }
    if(method==='item/permissions/requestApproval'){
      const response=await input.ask(basePrompt('approval','Approve requested permissions',bounded({reason:p.reason,cwd:p.cwd,permissions:p.permissions})),signal);
      return {permissions:response.decision==='allow'?p.permissions??{}:{},scope:'turn'};
    }
    if(method==='mcpServer/elicitation/request'){
      const response=await input.ask({...basePrompt(p.mode==='url'?'url':'form',`Request from ${bounded(p.serverName,100)}`,bounded(p.message??'')),schema:p.requestedSchema??null,url:p.url??null},signal);
      return {action:response.decision==='allow'?'accept':response.decision==='cancel'?'cancel':'decline',content:response.decision==='allow'?response.content??{}:null};
    }
    throw Error('Unsupported native request: '+method);
  });
  if(rpc.child.pid)input.onPid(rpc.child.pid);
  const stop=()=>{interrupted=true;if(turnId)void rpc.request('turn/interrupt',{threadId:input.nativeId,turnId}).catch(()=>undefined);};
  input.signal.addEventListener('abort',stop,{once:true});
  void rpc.exited.then(()=>{if(!finished)fail(new Error('NATIVE_PROCESS_EXITED'));});
  try{
    await rpc.initialize();
    const resumed=await rpc.request('thread/resume',{threadId:input.nativeId,excludeTurns:true,cwd:input.directory,
      ...(input.settings.model?{model:input.settings.model}:{}),sandbox:input.settings.sandbox??'read-only',approvalPolicy:'on-request',approvalsReviewer:'user'});
    if(resumed.thread?.id!==input.nativeId)throw Error('NATIVE_ID_CHANGED');
    input.onSettings({model:resumed.model??null,effort:resumed.reasoningEffort??input.settings.effort??null,permissions:typeof resumed.sandbox==='string'?resumed.sandbox:resumed.sandbox?.type??null});
    if(input.signal.aborted)return {status:'interrupted'};
    const started=await rpc.request('turn/start',{threadId:input.nativeId,input:[{type:'text',text:input.text,text_elements:[]},...(input.attachments??[]).map(file=>({type:'localImage',path:file.path}))],clientUserMessageId:input.requestId,
      ...(input.settings.effort?{effort:input.settings.effort}:{})});
    turnId=started.turn?.id??turnId;
    publishControl();
    if(input.signal.aborted)stop();
    return await completion;
  }finally{input.onControl?.(null);input.signal.removeEventListener('abort',stop);await rpc.close();}
}

/** A tool call as one line that says what it does: "Bash: npm test", "Read: src/app.ts". Provider words, never a guess. */
export function toolTitle(name:unknown,args:unknown):string{
  const tool=bounded(name,200),a=(args&&typeof args==='object'?args:{}) as Record<string,unknown>;
  const what=[a.description,a.command,a.file_path,a.path,a.pattern,a.url,a.query,a.prompt].find(value=>typeof value==='string'&&value.trim()) as string|undefined;
  return what?`${tool}: ${what.trim().split('\n')[0]}`.slice(0,200):tool;
}

/** `binary`: the engine to start; tests name a fake one (#335). By default the `claude` on PATH. */
export async function runClaudeChat(input:NativeDriverInput,binary?:string):Promise<{status:'completed'|'interrupted'}>{
  binary??=(await exec('/usr/bin/which',['claude'])).stdout.trim();
  let child:ChildProcess|null=null,exit:Promise<void>|null=null,done=false,interrupted=false;
  let liveText='',previousMessage:{id:string;text:string}|null=null;
  const archivedMessages=new Set<string>();
  const archivePrevious=()=>{
    if(!previousMessage||archivedMessages.has(previousMessage.id))return;
    archivedMessages.add(previousMessage.id);
    input.onActivity({id:`message:${previousMessage.id}`,kind:'status',title:previousMessage.text.trim().split('\n')[0].slice(0,200),detail:previousMessage.text.slice(0,12000),status:'completed'});
  };
  let finishInput!:()=>void;
  const inputDone=new Promise<void>(resolve=>{finishInput=resolve;});
  async function* stream():AsyncGenerator<SDKUserMessage>{
    const images=await nativeImageContent(input.attachments??[]);
    yield {type:'user',uuid:input.requestId as SDKUserMessage['uuid'],session_id:input.nativeId,message:{role:'user',content:images.length?[{type:'text',text:input.text},...images]:input.text},parent_tool_use_id:null};
    await inputDone;
  }
  const options:Options={cwd:input.directory,resume:input.nativeId,pathToClaudeCodeExecutable:binary,
    env:nativeEnvironment(),settingSources:['user','project','local'],systemPrompt:{type:'preset',preset:'claude_code'},
    ...(input.roleSettingsPath?{settings:input.roleSettingsPath}:{}),
    ...(input.roomTools?{mcpServers:{master_board_rooms:roomMcpServer(input.roomTools)},allowedTools:roomToolNames(input.roomTools).map(name=>`mcp__master_board_rooms__${name}`)}:{}),
    includePartialMessages:true,permissionMode:input.settings.claudePermission??'default',
    ...(input.settings.model?{model:input.settings.model}:{}),
    ...(['low','medium','high','xhigh','max'].includes(input.settings.effort??'')?{effort:input.settings.effort as Options['effort']}:{}),
    spawnClaudeCodeProcess:options=>{
      const process=spawn(options.command,options.args,{cwd:options.cwd,env:options.env,signal:options.signal,stdio:'pipe'});
      child=process;if(process.pid)input.onPid(process.pid);exit=new Promise(resolve=>{process.once('exit',()=>resolve());process.once('error',()=>resolve());});return process;
    },
    canUseTool:async(tool,args,context)=>{
      if(tool==='AskUserQuestion'){
        const response=await input.ask({...basePrompt('question','Claude Code needs your input','',tool),questions:questions(args.questions as any[],true)},context.signal);
        if(response.decision==='cancel'||response.decision==='deny')return {behavior:'deny',message:'The user declined this question.'};
        return {behavior:'allow',updatedInput:{...args,answers:Object.fromEntries((args.questions as any[]??[]).map(q=>[q.question,(response.answers?.[q.question]??[]).join(', ')]))}};
      }
      const response=await input.ask({...basePrompt('approval',context.title??`Approve ${tool}`,bounded({description:context.description,reason:context.decisionReason,input:args}),tool),
        ...(typeof args.command==='string'?{command:args.command}:{})},context.signal);
      return response.decision==='allow'?{behavior:'allow',updatedInput:args}:{behavior:'deny',message:'The user declined this operation.',interrupt:response.decision==='cancel'};
    },
    onElicitation:async(request,context)=>{
      const r=request as any,response=await input.ask({...basePrompt(r.mode==='url'?'url':'form','Native tool request',bounded(r.message??'')),schema:r.requestedSchema??null,url:r.url??null},context.signal);
      const content=Object.fromEntries(Object.entries(response.content??{}).filter(([,v])=>typeof v==='string'||typeof v==='number'||typeof v==='boolean'||Array.isArray(v)&&v.every(x=>typeof x==='string'))) as Record<string,string|number|boolean|string[]>;
      return {action:response.decision==='allow'?'accept':response.decision==='cancel'?'cancel':'decline',content:response.decision==='allow'?content:undefined};
    },
  };
  const q=query({prompt:stream(),options});
  const stop=()=>{interrupted=true;void q.interrupt().catch(()=>q.close());};
  input.signal.addEventListener('abort',stop,{once:true});
  try{
    if(input.signal.aborted)stop();
    for await(const event of q){
      const e=event as any;
      if(e.type==='system'&&e.subtype==='init'&&!e.parent_tool_use_id&&e.session_id!==input.nativeId)throw Error('NATIVE_ID_CHANGED');
      if(e.type==='system'&&e.subtype==='init')input.onSettings({model:e.model??null,effort:input.settings.effort??null,permissions:e.permissionMode??null});
      if(e.type==='stream_event'&&e.event?.type==='content_block_delta'&&e.event.delta?.type==='text_delta'){
        if(!liveText)archivePrevious();
        liveText+=e.event.delta.text;input.onText(liveText.slice(0,300000));
      }
      if(e.type==='assistant'){
        const content=Array.isArray(e.message?.content)?e.message.content:[];
        const text=content.filter((b:any)=>b.type==='text').map((b:any)=>b.text).join('\n');
        if(text){const id=String(e.message.id??e.uuid??'reply');if(previousMessage&&previousMessage.id!==id)archivePrevious();previousMessage={id,text};liveText='';input.onText(text.slice(0,300000));}
        for(const item of content.filter((b:any)=>b.type==='tool_use'))input.onActivity({id:item.id,kind:'tool',title:toolTitle(item.name,item.input),detail:bounded(item.input,6000),status:'running',
          ...(['Write','Edit','MultiEdit'].includes(item.name)&&typeof item.input?.file_path==='string'?{files:[item.input.file_path]}:{})});
      }
      if(e.type==='user'&&Array.isArray(e.message?.content))for(const item of e.message.content.filter((b:any)=>b.type==='tool_result'))input.onActivity({id:item.tool_use_id,kind:'tool',title:'',detail:bounded(item.content,12000),status:item.is_error?'failed':'completed'});
      if(e.type==='result'){
        done=true;finishInput();
        if(e.is_error&&!interrupted)throw Error(bounded(e.errors??e.result??'Native Claude turn failed',1200));
        return {status:interrupted?'interrupted':'completed'};
      }
    }
    if(!done&&!interrupted)throw Error('NATIVE_TURN_UNCONFIRMED');
    return {status:interrupted?'interrupted':'completed'};
  }finally{
    finishInput();input.signal.removeEventListener('abort',stop);q.close();
    if(exit)await Promise.race([exit,new Promise(resolve=>setTimeout(resolve,3000))]);
    if(child&&(child as ChildProcess).exitCode===null&&(child as ChildProcess).signalCode===null)throw Error('NATIVE_RELEASE_UNCONFIRMED');
  }
}
export const runNativeChat:NativeDriver=input=>input.provider==='codex'?runCodexChat(input):runClaudeChat(input);
