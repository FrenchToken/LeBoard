// A fake `claude` for live-role tests. It speaks stream-json on stdin/stdout like `claude -p` 2.1.312:
// a Board turn's frames (system init, command_lifecycle, result) carry its user_message_uuids;
// a peer turn's frames carry none. Markers in the prompt drive it: SLOW waits for an interrupt
// (unless REDELIVERED), DIE exits mid-turn once. SIGUSR1 starts a peer turn that holds the queue,
// SIGUSR2 finishes it (or runs a whole peer turn when none is open).
const fs=require('node:fs'),readline=require('node:readline');
const a=process.argv.slice(2),log=process.env.FAKE_CLAUDE_LOG;
const arg=name=>{const i=a.indexOf(name);return i<0?null:a[i+1];};
const id=arg('--resume')??arg('--session-id'),model=arg('--model'),live=a.includes('--input-format');
const write=event=>process.stdout.write(JSON.stringify(event)+'\n');
const record=row=>fs.appendFileSync(log,JSON.stringify({pid:process.pid,...row})+'\n');
record({kind:'spawn',args:a,resumeInterrupted:process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN??null});
const token=()=>{const mcp=arg('--mcp-config');if(!mcp)return null;try{const helper=JSON.parse(fs.readFileSync(mcp,'utf8')).mcpServers.master_board;
  return JSON.parse(fs.readFileSync(helper.args[helper.args.indexOf('--config')+1],'utf8')).token;}catch{return 'unreadable';}};
record({kind:'helper-config',token:token()});
let total=0,turn=null,peer=false,busy=false;const queue=[];
const stamp=u=>u?{user_message_uuid:u,user_message_uuids:[u]}:{};
function finish(uuid,text,error){
  total+=0.25;
  if(!error)write({type:'assistant',parent_tool_use_id:null,...stamp(uuid),message:{id:'msg-'+Math.random(),model,content:[{type:'text',text}],usage:{input_tokens:10,output_tokens:2}}});
  write({type:'result',subtype:error?'error_during_execution':'success',is_error:Boolean(error),result:error?undefined:text,total_cost_usd:total,
    usage:{input_tokens:10,output_tokens:2},modelUsage:{[model]:{}},...stamp(uuid)});
  if(uuid)write({type:'command_lifecycle',command_uuid:uuid,state:'completed'});
  busy=false;setImmediate(next);
}
function next(){
  if(busy||peer||!queue.length)return;const message=queue.shift();busy=true;
  const content=String(message.message.content);
  write({type:'command_lifecycle',command_uuid:message.uuid,state:'started'});
  write({type:'system',subtype:'init',session_id:id,model,...stamp(message.uuid)});
  // The Board writes the capability asynchronously after the started frame.
  // Wait for that state instead of assuming the filesystem finishes within 30 ms.
  const deadline=Date.now()+4000;
  const ready=()=>{
    const value=token();
    if(arg('--mcp-config')&&(value===''||value==='unreadable')&&Date.now()<deadline){setTimeout(ready,10);return;}
    run(message,content);
  };
  setTimeout(ready,30);
}
function run(message,content){
  record({kind:'user',uuid:message.uuid,content,token:token()});
  if(content.includes('DIE')&&!fs.existsSync(log+'.died')){fs.writeFileSync(log+'.died','1');process.exit(3);}
  if(content.includes('SLOW')&&!content.includes('REDELIVERED')){turn=message.uuid;return;}
  finish(message.uuid,'Reply to '+(content.match(/MARK-[A-Z0-9]+/g)??['?']).join(','));
}
function peerStart(){peer=true;busy=true;record({kind:'peer-started'});write({type:'system',subtype:'init',session_id:id,model});
  write({type:'assistant',parent_tool_use_id:null,message:{id:'peer-'+Math.random(),model,content:[{type:'text',text:'Peer work in progress'}],usage:{input_tokens:1,output_tokens:1}}});}
if(live){
  readline.createInterface({input:process.stdin}).on('line',line=>{
    const m=JSON.parse(line);
    if(m.type==='user'){write({type:'command_lifecycle',command_uuid:m.uuid,state:'queued'});if(busy||peer)record({kind:'queued-user',uuid:m.uuid,content:String(m.message.content)});queue.push(m);next();}
    if(m.type==='control_request'&&m.request.subtype==='interrupt'){record({kind:'interrupt',during:peer?'peer':turn?'board':'idle'});write({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
      if(turn&&!peer){const u=turn;turn=null;finish(u,'',true);}}
    if(m.type==='control_request'&&m.request.subtype==='cancel_async_message'){
      const at=queue.findIndex(q=>q.uuid===m.request.message_uuid);if(at>=0)queue.splice(at,1);record({kind:'cancel',cancelled:at>=0});
      write({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{cancelled:at>=0}}});
      if(at>=0)write({type:'command_lifecycle',command_uuid:m.request.message_uuid,state:'cancelled'});}
  }).on('close',()=>process.exit(0));
  process.on('SIGUSR1',peerStart);
  process.on('SIGUSR2',()=>{if(!peer)peerStart();peer=false;record({kind:'peer'});finish(null,'Peer reply from the Coach');});
}else{
  let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{
    record({kind:'user',content:input});write({type:'system',subtype:'init',session_id:id,model});finish(null,'One-shot reply');process.exit(0);});
}
