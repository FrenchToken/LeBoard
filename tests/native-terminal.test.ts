import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {NativeActions} from '../server/native-actions';
import {NativeTerminal,TmuxControl,decodeTmuxOutput,type TerminalControl} from '../server/native-terminal';
import type {TerminalHost,TerminalInventory,TmuxPane} from '../server/terminal-host';
import type {AgentSession} from '../shared/contracts';
import type {TerminalEvent} from '../shared/terminal';

const nativeId='10000000-0000-4000-8000-000000000001';
const session=():AgentSession=>({id:'claude:'+nativeId,nativeId,provider:'claude',source:'claude',bridgeId:null,title:'Native fixture',directory:'/private/tmp',branch:null,state:'unknown',observation:'history',observedAt:'2026-10-22T12:00:00Z',lastActivityAt:null,controllable:false,controlReason:null,capabilities:{send:false,attach:false,resume:false,switchProvider:false},threadIds:[],presence:{status:'open',pid:100,surface:'terminal',source:'fixture',observedAt:'2026-10-22T12:00:00Z',startedAt:null}});
function fixture(){
 const db=new DatabaseSync(':memory:'),s=session(),pane:TmuxPane={socket:'fixture',session:'$1',window:'@1',pane:'%1',pid:90,tty:'/dev/ttys2',dead:false,name:'fixture'};
 const inv:TerminalInventory={processes:[{pid:100,ppid:90,tty:'/dev/ttys2',command:'claude'},{pid:90,ppid:1,tty:'/dev/ttys2',command:'node'}],panes:[pane],clients:[]};
 const calls:string[]=[],inputs:string[]=[],rows=[s],sources=[{provider:'claude' as const,available:true,checkedAt:'2026-10-22T12:00:00Z',error:null}];
 const host:TerminalHost={inventory:async()=>inv,tabs:async()=>{calls.push('tabs');return [];},focus:async()=>{calls.push('focus');},revealPane:async()=>{calls.push('reveal');return 'iterm-tmux';},launch:async()=>{calls.push('launch');return pane;},showCodex:async()=>{calls.push('desktop');}};
 const fresh=async()=>({sessions:rows,sources}),actions=new NativeActions(db,fresh,host);
 const control:TerminalControl={start:async()=>{},input:async data=>{inputs.push(data);},resize:async()=>{},close:()=>{calls.push('detach');}};
 const terminal=new NativeTerminal(db,fresh,actions,host,()=>control);
 return {db,s,pane,inv,rows,calls,inputs,actions,terminal,control};
}
test('tmux decoding preserves escaped controls, literal backslashes and Unicode',()=>{
 assert.equal(decodeTmuxOutput('a\\015\\012\\134🙂é').toString(),'a\r\n\\🙂é');
});
test('a qualified shared pane attaches without launching or focusing another conversation',async()=>{
 const f=fixture();try{const cap=await f.terminal.capability(f.s);assert.equal(cap.mode,'attach');
  const id=randomUUID(),view=await f.terminal.prepare(f.s,id);assert.equal((await f.terminal.prepare(f.s,id)).id,view.id);
  const unsub=f.terminal.subscribe(view.id,()=>{});await f.terminal.input(view.id,1,'hello\r');await f.terminal.input(view.id,1,'hello\r');
  assert.deepEqual(f.inputs,['hello\r']);assert.deepEqual(f.calls,[]);
  await assert.rejects(f.terminal.input(view.id,1,'different'),/REQUEST_CONFLICT/);
  await assert.rejects(f.terminal.input(view.id,3,'gap'),/TERMINAL_INPUT_ORDER/);
  unsub();assert.deepEqual(f.calls,['detach']);assert.equal(f.pane.dead,false);
 }finally{f.terminal.shutdown();f.db.close();}
});
test('input ownership is checked again, including native conversation switches inside the same pane',async()=>{
 const f=fixture();try{const view=await f.terminal.prepare(f.s,randomUUID());f.rows[0]={...f.s,id:'claude:'+randomUUID(),nativeId:randomUUID()};
  await assert.rejects(f.terminal.input(view.id,1,'must not reach another conversation'),/TERMINAL_OWNER_CHANGED/);assert.deepEqual(f.inputs,[]);
 }finally{f.terminal.shutdown();f.db.close();}
});
test('stream ownership is rechecked and shutdown closes browser streams without killing their pane',async()=>{
 const f=fixture(),events:TerminalEvent[]=[];
 const terminal=new NativeTerminal(f.db,async()=>({sessions:f.rows,sources:[{provider:'claude',available:true,checkedAt:new Date().toISOString(),error:null}]}),f.actions,{inventory:async()=>f.inv,tabs:async()=>[],focus:async()=>{},revealPane:async()=>'iterm-tmux',launch:async()=>f.pane,showCodex:async()=>{}},()=>f.control,false,10);
 try{const view=await terminal.prepare(f.s,randomUUID()),unsub=terminal.subscribe(view.id,e=>events.push(e));await new Promise(r=>setTimeout(r,20));f.rows[0]={...f.s,nativeId:randomUUID()};
  await new Promise(r=>setTimeout(r,30));assert.ok(events.some(e=>e.kind==='closed'&&e.reason==='TERMINAL_OWNER_CHANGED'));assert.equal(f.pane.dead,false);unsub();
  f.rows[0]=f.s;const next=await terminal.prepare(f.s,randomUUID());terminal.subscribe(next.id,e=>events.push(e));terminal.shutdown();assert.ok(events.some(e=>e.kind==='closed'&&e.reason==='TERMINAL_CLOSED'));assert.equal(f.pane.dead,false);
 }finally{terminal.shutdown();f.terminal.shutdown();f.db.close();}
});
test('desktop owners and active terminals without tmux never start competing providers',async()=>{
 const f=fixture();try{f.inv.panes=[];assert.equal((await f.terminal.capability(f.s)).reason,'TERMINAL_NOT_SHARED');
  await assert.rejects(f.terminal.prepare(f.s,randomUUID()),/TERMINAL_NOT_SHARED/);assert.deepEqual(f.calls,[]);
  f.rows[0]={...f.s,presence:{...f.s.presence!,surface:'desktop'}};assert.equal((await f.terminal.capability(f.rows[0])).reason,'TERMINAL_DESKTOP_OWNED');
 }finally{f.terminal.shutdown();f.db.close();}
});
test('sequential inactive browser views are evicted without limiting normal conversation navigation',async()=>{
 const f=fixture();try{let first='';for(let i=0;i<25;i++){const view=await f.terminal.prepare(f.s,randomUUID());if(!i)first=view.id;}
  assert.throws(()=>f.terminal.inspect(first),/TERMINAL_VIEW_EXPIRED/);assert.deepEqual(f.calls,[]);assert.equal(f.pane.dead,false);
 }finally{f.terminal.shutdown();f.db.close();}
});
test('embedded native open shares the launch lock and does not open iTerm',async()=>{
 const f=fixture();try{const receipt=await f.actions.act(f.s,'open',randomUUID(),true);assert.equal(receipt.outcome,'focused');assert.deepEqual(f.calls,[]);
  const id=randomUUID();f.db.prepare('INSERT INTO native_action_receipts VALUES(?,?,?,?,?,NULL,?)').run(id,f.s.id,'claude:'+nativeId,'terminal','2026-10-22T12:00:00Z',process.pid);
  assert.equal((await f.actions.act(f.s,'open',randomUUID())).code,'NATIVE_ACTION_PENDING');
 }finally{f.terminal.shutdown();f.db.close();}
});
test('concurrent keyboard batches preserve sequence and exactly-once bytes',async()=>{
 const f=fixture();let release:()=>void=()=>{};let first=true;const blocker=new Promise<void>(r=>{release=r;});
 f.control.input=async data=>{if(first){first=false;await blocker;}f.inputs.push(data);};
 try{const view=await f.terminal.prepare(f.s,randomUUID()),a=f.terminal.input(view.id,1,'one'),b=f.terminal.input(view.id,2,'two');release();await Promise.all([a,b]);assert.deepEqual(f.inputs,['one','two']);}
 finally{f.terminal.shutdown();f.db.close();}
});

const exec=promisify(execFile);
test('two real tmux views share input/output; detaching one leaves the same process alive',{timeout:20_000},async()=>{
 const socket='mb-web-test-'+randomUUID(),args=['-L',socket],events:TerminalEvent[][]=[[],[]],controls:TmuxControl[]=[];
 try{
  await exec('tmux',[...args,'-f','/dev/null','new-session','-d','-s','fixture',process.execPath,'-e',"process.stdin.setRawMode(true);process.stdin.resume();console.log('NATIVE_FIXTURE_READY');process.stdin.on('data',d=>process.stdout.write('SEEN:'+d.toString()+'\\r\\n'));setInterval(()=>{},1000);"]);
  const line=(await exec('tmux',[...args,'list-panes','-F','#{session_id}|#{window_id}|#{pane_id}|#{pane_pid}|#{pane_tty}'])).stdout.trim();
  const [sess,win,paneId,pid,tty]=line.split('|');const pane:TmuxPane={socket,session:sess,window:win,pane:paneId,pid:Number(pid),tty,dead:false,name:'fixture'};
  for(let i=0;i<2;i++){const control=new TmuxControl(pane,e=>events[i].push(e));controls.push(control);await control.start();}
  const rendered=(i:number)=>events[i].filter(e=>e.kind==='output').map(e=>Buffer.from(e.kind==='output'?e.data:'','base64').toString()).join('');
  async function waitFor(predicate:()=>boolean){const until=Date.now()+4000;while(!predicate()){if(Date.now()>until)throw Error('tmux output not observed');await new Promise(r=>setTimeout(r,25));}}
  await controls[0].input('FIRST_VIEW');await waitFor(()=>rendered(0).includes('FIRST_VIEW')&&rendered(1).includes('FIRST_VIEW'));
  controls[0].close();await controls[1].input('SECOND_VIEW;not-a-tmux-command');await waitFor(()=>rendered(1).includes('SECOND_VIEW'));
  process.kill(pane.pid,0);assert.ok((await exec('tmux',[...args,'list-panes','-F','#{pane_pid}'])).stdout.includes(String(pane.pid)));
  assert.ok(events[1].some(e=>e.kind==='ready'));await controls[1].resize(96,30);
 }finally{for(const c of controls)c.close();await exec('tmux',[...args,'kill-server']).catch(()=>undefined);}
});
