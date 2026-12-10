import { spawn } from 'node:child_process';
import { access, mkdir, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { CompanionProvider } from '../shared/companion';
import { CompanionError } from './companion-store';
import type { ModelId, ModelEffort } from '../shared/model-settings';
import { nativeImageContent } from './native-composer';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MODEL=/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,99}$/;
const EFFORT=/^(none|minimal|low|medium|high|xhigh|max|ultra|ultracode)$/;
export interface CompanionDefaults { model?:string; effort?:string }
export interface CompanionNativeInput {
  provider:CompanionProvider;directory:string;home:string;prompt:string;sessionId:string|null;title:string;
  createDirectory?:boolean;
  /** Private configuration for this board-owned process only. No global MCP settings change. */
  channelConfig?:string;
  coordinator?:boolean;
  /** The side assistant's standing instructions, sent as system/developer text: never inside Owner's message. */
  instructions?:string|null;
  /** The Board checkout the side assistant works in, with shell and file tools. Null or absent: no hands. */
  hands?:string|null;
  attachments?:{path:string;mediaType:string}[];
  model?:ModelId;effort?:ModelEffort|null;onModel?:(model:string)=>void;
  signal:AbortSignal;onSession:(id:string)=>void;onText:(text:string)=>void;
}

/** Read model choices only. Native clients continue to own authentication. */
export async function companionDefaults(home:string,provider:CompanionProvider):Promise<CompanionDefaults>{
  try {
    if(provider==='claude'){
      const config=JSON.parse(await readFile(join(home,'.claude/settings.json'),'utf8'));
      return {model:typeof config.model==='string'&&MODEL.test(config.model)?config.model:undefined,
        effort:typeof config.effortLevel==='string'&&/^(low|medium|high|xhigh|max)$/.test(config.effortLevel)?config.effortLevel:undefined};
    }
    const text=(await readFile(join(home,'.codex/config.toml'),'utf8')).split(/^\s*\[/m)[0];
    const value=(key:string)=>text.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']\\s*(?:#.*)?$`,'m'))?.[1];
    const model=value('model'),effort=value('model_reasoning_effort');
    return {model:model&&MODEL.test(model)?model:undefined,effort:effort&&EFFORT.test(effort)?effort:undefined};
  }catch{return {};}
}
/** The coding tools the side assistant gets in the Board checkout, like Owner's other coding agents. */
export const HANDS_TOOLS=['Read','Edit','Write','Bash','Glob','Grep'];
/** The side assistant's eyes on the page: only with a coordinator channel. */
export const SIGHT_TOOLS=['page_screenshot','page_tree','page_point'];
export interface CompanionCommandOptions { instructions?:string|null; hands?:string|null; attachments?:{path:string;mediaType:string}[] }
export function companionCommand(provider:CompanionProvider,sessionId:string|null,defaults:CompanionDefaults,title:string,channelConfig?:string,coordinator=false,options:CompanionCommandOptions={}):string[]{
  if(sessionId&&!UUID.test(sessionId))throw new CompanionError('COMPANION_INVALID_NATIVE_ID',400);
  const channel=channelConfig?{command:process.execPath,args:[resolve(process.cwd(),'scripts/agent.mjs'),'--config',channelConfig,'mcp']}:null;
  let channelTools=['board_agents','board_messages','board_receive','board_send','board_room_read','board_room_post',...(coordinator?['board_start_agent','board_read_context','board_workflow_settings','calendar_list','calendar_propose','calendar_authorize','calendar_execute',...SIGHT_TOOLS]:[])];
  // Hands only for the side assistant itself: a worker it launches never gets a shell.
  const hands=coordinator&&options.hands?options.hands:null;
  // A turn with a shell never reads another agent's text: no mailbox reads (the server refuses them too).
  if(hands)channelTools=channelTools.filter(tool=>tool!=='board_receive'&&tool!=='board_messages'&&tool!=='board_room_read');
  const instructions=options.instructions?.trim()||null;
  if(provider==='claude')return ['-p','--restricted',...(channel?['--disable-slash-commands','--settings',JSON.stringify({disableAllHooks:true,autoMemoryEnabled:false}),'--system-prompt-snapshot','off']:['--safe-mode']),'--strict-mcp-config','--tools',hands?HANDS_TOOLS.join(','):'','--permission-mode','dontAsk','--setting-sources','',
    ...(hands?['--add-dir',hands]:[]),...(instructions?['--append-system-prompt',instructions]:[]),
    ...(channel||hands?['--allowedTools',[...(hands?HANDS_TOOLS:[]),...(channel?channelTools.map(t=>`mcp__master_board__${t}`):[])].join(',')]:[]),
    ...(channel?['--mcp-config',JSON.stringify({mcpServers:{master_board:channel}})]:[]),
    ...(defaults.model?['--model',defaults.model]:[]),...(defaults.effort?['--effort',defaults.effort]:[]),
    ...(options.attachments?.length?['--input-format','stream-json']:[]),
    '--output-format','stream-json','--verbose','--include-partial-messages',...(sessionId?['--resume',sessionId]:['--name',title.slice(0,100)])];
  const off=['shell_tool','apps','plugins','memories','hooks','multi_agent','multi_agent_v2','computer_use','browser_use','browser_use_external','in_app_browser','view_image','sleep_tool'].filter(flag=>!hands||!['shell_tool','view_image'].includes(flag));
  return ['exec','--ignore-user-config','--skip-git-repo-check','--sandbox',hands?'workspace-write':'read-only','-c','approval_policy="never"','-c','web_search="disabled"','-c','project_doc_max_bytes=0',
    ...(hands?['--add-dir',hands,'-c','sandbox_workspace_write.network_access=true']:[]),...(instructions?['-c',`developer_instructions=${JSON.stringify(instructions)}`]:[]),
    ...(defaults.model?['--model',defaults.model]:[]),...(defaults.effort?['-c',`model_reasoning_effort=${JSON.stringify(defaults.effort)}`]:[]),
    ...off.flatMap(flag=>['--disable',flag]),
    ...(channel?['-c',`mcp_servers.master_board=${JSON.stringify({...channel,required:true,enabled_tools:channelTools,tools:Object.fromEntries(channelTools.map(name=>[name,{approval_mode:'approve'}]))}).replace(/"([a-z_]+)":/g,'$1 = ')}`]:[]),
    '--json',...(sessionId?['resume']:[]),...(options.attachments??[]).flatMap(file=>['--image',file.path]),...(sessionId?[sessionId,'-']:['-'])];
}

/** Claude's structured input accepts image blocks just like a pasted image. Codex reads its --image files. */
export async function companionNativeMessage(input: Pick<CompanionNativeInput, 'provider' | 'prompt' | 'sessionId' | 'attachments'>): Promise<string> {
  if (input.provider !== 'claude' || !input.attachments?.length) return input.prompt;
  return JSON.stringify({ type: 'user', session_id: input.sessionId ?? '', parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'text', text: input.prompt }, ...await nativeImageContent(input.attachments)] } }) + '\n';
}

/** Only visible assistant text leaves this parser. Reasoning, tool payloads and account data are ignored. */
export class CompanionOutput {
  nativeId:string|null=null;text='';completed=false;failed=false;
  private items=new Map<string,string>();
  constructor(readonly provider:CompanionProvider,private expectedId:string|null,private onSession:(id:string)=>void,private onText:(text:string)=>void,private onModel?:(model:string)=>void){}
  event(event:any){
    const usage=event.type==='result'&&event.modelUsage&&typeof event.modelUsage==='object'?Object.keys(event.modelUsage):[];
    const model=this.provider==='claude'?(event.type==='system'&&event.subtype==='init'?event.model:event.type==='assistant'?event.message?.model:usage.length===1?usage[0]:null)
      :['thread.started','turn.started','turn.completed'].includes(event.type)?event.model:null;
    if(typeof model==='string'&&MODEL.test(model))this.onModel?.(model);
    const identity=this.provider==='codex'&&event.type==='thread.started'?event.thread_id
      :this.provider==='claude'&&event.type==='system'&&event.subtype==='init'?event.session_id:null;
    if(identity){
      if(typeof identity!=='string'||!UUID.test(identity)||this.expectedId&&identity!==this.expectedId||this.nativeId&&this.nativeId!==identity)throw new CompanionError('COMPANION_NATIVE_ID_CHANGED');
      if(!this.nativeId){this.nativeId=identity;this.onSession(identity);}
    }
    if(this.provider==='codex'){
      if(event.type==='turn.completed')this.completed=true;
      if(event.type==='turn.failed'||event.type==='error')this.failed=true;
      if(['item.completed','item.updated'].includes(event.type)&&event.item?.type==='agent_message'&&typeof event.item.text==='string'){
        this.items.set(event.item.id??'reply',event.item.text);this.setText([...this.items.values()].join('\n\n'));
      }
    }else{
      const delta=event.type==='stream_event'&&event.event?.type==='content_block_delta'?event.event.delta:null;
      if(delta?.type==='text_delta'&&typeof delta.text==='string')this.setText(this.text+delta.text);
      if(event.type==='assistant'&&Array.isArray(event.message?.content)){
        const visible=event.message.content.filter((x:any)=>x.type==='text'&&typeof x.text==='string').map((x:any)=>x.text).join('\n');
        if(visible)this.setText(visible);
      }
      if(event.type==='result'){
        this.completed=!event.is_error;this.failed=Boolean(event.is_error);
        if(!event.is_error&&typeof event.result==='string')this.setText(event.result);
      }
    }
  }
  private setText(text:string){
    if(text.length>100_000)throw new CompanionError('COMPANION_OUTPUT_LIMIT');
    if(text!==this.text){this.text=text;this.onText(text);}
  }
}

export async function nativeProviderAvailable(provider:CompanionProvider):Promise<boolean>{
  for(const directory of (process.env.PATH??'').split(':')){
    if(!directory)continue;
    try{await access(join(directory,provider),constants.X_OK);return true;}catch{/* Next path entry. */}
  }
  return false;
}
export async function runCompanionNative(input:CompanionNativeInput):Promise<{nativeId:string;text:string}>{
  if(input.signal.aborted)throw new CompanionError('COMPANION_STOPPED');
  if(input.createDirectory!==false)await mkdir(input.directory,{recursive:true,mode:0o700});
  const defaults=input.model?{model:input.model,effort:input.effort??undefined}:await companionDefaults(input.home,input.provider);
  const args=companionCommand(input.provider,input.sessionId,defaults,input.title,input.channelConfig,input.coordinator,{instructions:input.instructions,hands:input.hands,attachments:input.attachments});
  const message=await companionNativeMessage(input);
  const env={...process.env,MEMORY_CONSOLIDATION:'1',CLAUDE_CODE_DISABLE_CLAUDE_MDS:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'};
  for(const key of ['OPENAI_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_SIMPLE'])delete (env as Record<string,string|undefined>)[key];
  return new Promise((resolve,reject)=>{
    const child=spawn(input.provider,args,{cwd:input.directory,env,stdio:['pipe','pipe','pipe']});
    const decoder=new StringDecoder('utf8');let buffer='',bytes=0,diagnostics='',stopped=false,stopping=false,done=false,failure:Error|null=null;
    const parser=new CompanionOutput(input.provider,input.sessionId,input.onSession,input.onText,input.onModel);
    let force:ReturnType<typeof setTimeout>|undefined,kill:ReturnType<typeof setTimeout>|undefined;
    const stop=()=>{if(done||stopping)return;stopping=true;child.kill('SIGINT');force=setTimeout(()=>{child.kill('SIGTERM');kill=setTimeout(()=>child.kill('SIGKILL'),2500).unref();},2500).unref();};
    const cancel=()=>{stopped=true;stop();};
    const timer=setTimeout(()=>{failure=new CompanionError('COMPANION_TIMEOUT');stop();},10*60_000);
    input.signal.addEventListener('abort',cancel,{once:true});
    const finish=(code:number|null)=>{
      if(done)return;done=true;clearTimeout(timer);if(force)clearTimeout(force);if(kill)clearTimeout(kill);input.signal.removeEventListener('abort',cancel);
      if(stopped){reject(new CompanionError('COMPANION_STOPPED'));return;}
      if(failure){reject(failure);return;}
      if(code!==0||parser.failed||!parser.completed){
        const reason=/not logged in|login required|authentication|unauthorized|401|oauth.*expired/i.test(diagnostics)?'COMPANION_AUTH_REQUIRED'
          :/already.*(use|running)|locked|active session|another process/i.test(diagnostics)?'COMPANION_NATIVE_BUSY':'COMPANION_PROVIDER_FAILED';
        reject(new CompanionError(reason));return;
      }
      if(!parser.nativeId||!parser.text.trim()){reject(new CompanionError('COMPANION_EMPTY_REPLY'));return;}
      resolve({nativeId:parser.nativeId,text:parser.text});
    };
    const line=(value:string)=>{if(done)return;try{const event=JSON.parse(value);
      if(event.type==='error'||event.type==='turn.failed'||event.type==='result'&&event.is_error)diagnostics=(diagnostics+' '+String(event.message??event.error?.message??event.result??'')).slice(-8000);
      parser.event(event);
    }catch(error){if(error instanceof SyntaxError)return;failure=error as Error;stop();}};
    child.stdout.on('data',(chunk:Buffer)=>{
      bytes+=chunk.length;if(bytes>16*1024*1024){failure=new CompanionError('COMPANION_OUTPUT_LIMIT');stop();return;}
      buffer+=decoder.write(chunk);const lines=buffer.split('\n');buffer=lines.pop()??'';for(const value of lines)if(value.trim())line(value);
    });
    child.stderr.on('data',(chunk:Buffer)=>{diagnostics=(diagnostics+chunk.toString()).slice(-8000);});
    child.on('error',()=>{failure=new CompanionError('COMPANION_PROVIDER_UNAVAILABLE');finish(null);});
    child.on('close',code=>{buffer+=decoder.end();if(buffer.trim())line(buffer);finish(code);});
    child.stdin.on('error',()=>{});child.stdin.end(message);
    if(input.signal.aborted)cancel();
  });
}
