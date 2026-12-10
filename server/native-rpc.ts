import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export function nativeEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of ['OPENAI_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_SIMPLE']) delete env[key];
  return env;
}
/** Never the fast tier: `-c service_tier="default"` wins over the user config the app-server reads. */
export const STANDARD_TIER_ARGS=['-c','service_tier="default"'] as const;
export class NativeRpcError extends Error {
  constructor(readonly code: string, message = code) { super(message); }
}
/** A transport client for the installed native app-server. It never executes model tools itself. */
export class NativeRpc {
  readonly child: ChildProcessWithoutNullStreams;
  private next = 0;
  private pending = new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  private prompts = new Map<string,AbortController>();
  private ended = false;
  private requestedClose = false;
  readonly exited: Promise<void>;
  constructor(cwd: string, readonly notify: (method:string,params:any)=>void = () => {}, readonly answer: (method:string,params:any,signal:AbortSignal)=>Promise<unknown> = async()=>{throw new Error('Unsupported native request');}, executable='codex',configArgs:string[]=[]) {
    // The app-server inherits his Codex config, which selects the fast tier (service_tier = "priority"). The Board never runs
    // fast mode (Owner, 6 Nov): the standard tier is forced here, before any caller's own config arguments.
    this.child=spawn(executable,[...STANDARD_TIER_ARGS,...configArgs,'app-server','--listen','stdio://'],{cwd,env:nativeEnvironment(),stdio:'pipe'});
    const decoder=new StringDecoder('utf8');let buffer='';
    this.child.stderr.resume();
    this.child.stdout.on('data',(chunk:Buffer)=>{
      buffer+=decoder.write(chunk);
      if(buffer.length>8*1024*1024){this.fail(new NativeRpcError('NATIVE_OUTPUT_LIMIT'));this.child.kill('SIGTERM');return;}
      let end:number;
      while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);if(line.trim())try{this.line(line);}catch{this.fail(new NativeRpcError('NATIVE_EVENT_FAILED'));this.child.kill('SIGTERM');}}
    });
    this.child.stdin.on('error',()=>undefined);
    this.exited=new Promise(resolve=>{
      const finish=()=>{if(this.ended)return;this.ended=true;this.fail(new NativeRpcError(this.requestedClose?'NATIVE_CLOSED':'NATIVE_PROCESS_EXITED'));resolve();};
      this.child.once('error',finish);this.child.once('exit',finish);
    });
  }
  private line(line:string){
    let event:any;try{event=JSON.parse(line);}catch{return;}
    if(event.method&&event.id!==undefined){
      const key=String(event.id),controller=new AbortController();this.prompts.set(key,controller);
      void this.answer(event.method,event.params,controller.signal).then(result=>{if(!controller.signal.aborted)this.write({id:event.id,result});},()=>{if(!controller.signal.aborted)this.write({id:event.id,error:{code:-32000,message:'The client could not answer this request.'}});}).finally(()=>{if(this.prompts.get(key)===controller)this.prompts.delete(key);});
    }else if(event.method){
      if(event.method==='serverRequest/resolved'&&event.params?.requestId!==undefined)this.prompts.get(String(event.params.requestId))?.abort();
      this.notify(event.method,event.params);
    }
    else if(typeof event.id==='number'){
      const pending=this.pending.get(event.id);if(!pending)return;this.pending.delete(event.id);clearTimeout(pending.timer);
      if(event.error)pending.reject(new NativeRpcError('NATIVE_RPC_REFUSED',String(event.error.message??'Native request refused').slice(0,1500)));
      else pending.resolve(event.result);
    }
  }
  private write(value:unknown){if(!this.ended)this.child.stdin.write(JSON.stringify(value)+'\n');}
  private fail(error:Error){for(const call of this.pending.values()){clearTimeout(call.timer);call.reject(error);}this.pending.clear();for(const prompt of this.prompts.values())prompt.abort();this.prompts.clear();}
  request(method:string,params:unknown,timeout=30_000):Promise<any>{
    if(this.ended)return Promise.reject(new NativeRpcError('NATIVE_PROCESS_EXITED'));
    const id=++this.next;
    return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(new NativeRpcError('NATIVE_RPC_TIMEOUT'));},timeout);this.pending.set(id,{resolve,reject,timer});this.write({id,method,params});});
  }
  async initialize(){
    await this.request('initialize',{clientInfo:{name:'master_board_native_chat',title:'La Régie',version:'0.1.0'},capabilities:{experimentalApi:true}});
    this.write({method:'initialized'});
  }
  async close(){
    if(this.ended)return;
    this.requestedClose=true;this.child.stdin.end();
    const timer=setTimeout(()=>this.child.kill('SIGTERM'),2000);
    let limit:ReturnType<typeof setTimeout>|undefined;
    try{await Promise.race([this.exited,new Promise<never>((_,reject)=>{limit=setTimeout(()=>reject(new NativeRpcError('NATIVE_RELEASE_UNCONFIRMED')),5000);})]);}
    finally{clearTimeout(timer);if(limit)clearTimeout(limit);}
  }
}
