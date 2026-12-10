import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,chmodSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {BoardStore} from '../server/store';
import {PersonalAgentRuntime} from '../server/personal-agent-runtime';
import {LiveRoleHost,selectRoleDriver,liveRoleSettings} from '../server/personal-agent-live';
import {runPersonalAgent} from '../server/personal-agent-native';
import {ManagedInput} from '../server/managed-input';
import {ConfigSchema} from '../server/config';
import type {PersonalRole} from '../shared/personal-agents';

const FAKE=resolve('tests/fixtures/fake-claude-ready.cjs');
type Row={pid:number;kind:string;cancelled?:boolean;args?:string[];uuid?:string;content?:string;token?:string|null;resumeInterrupted?:string|null};

function setup(live:boolean,options:{managed?:boolean;warm?:boolean;settings?:any;assertUnowned?:()=>Promise<void>}={}){
  const root=mkdtempSync(join(tmpdir(),'live-roles-')),bin=join(root,'bin'),coach=join(root,'coach'),log=join(root,'calls.jsonl');
  mkdirSync(bin);mkdirSync(coach);
  writeFileSync(join(bin,'claude'),`#!${process.execPath}\nrequire(${JSON.stringify(FAKE)});\n`);chmodSync(join(bin,'claude'),0o755);
  writeFileSync(join(coach,'CLAUDE.md'),'Synthetic coach');writeFileSync(join(coach,'settings.json'),JSON.stringify({permissions:{allow:['Read'],defaultMode:'dontAsk'}}));
  const old={path:process.env.PATH,log:process.env.FAKE_CLAUDE_LOG,rescue:process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN};
  process.env.PATH=bin+':'+old.path;process.env.FAKE_CLAUDE_LOG=log;process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN='1';
  const store=new BoardStore(':memory:');let roles!:PersonalAgentRuntime;
  const host=new LiveRoleHost({stateDir:join(root,'data'),onPeerTurn:(role,turn)=>roles.recordPeerTurn(role,turn),...(options.warm?{onExit:(role:PersonalRole)=>{void roles.warmLive(role);}}:{})});
  const managed=new ManagedInput({home:root,dataDir:join(root,'data'),demo:false,port:47831,config:{sessionRoots:[]}} as any,store.db,{alive:()=>true,descendant:async()=>true,turnStarted:id=>host.started(id)});
  const liveRoles=new Set<PersonalRole>(live?['coach']:[]);
  roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:coach}],selectRoleDriver(liveRoles,host,runPersonalAgent),{enabled:true,autoPump:false,retryDelaysMs:[0,0],assertUnowned:options.assertUnowned,...(options.settings?{settings:()=>({version:1,settings:options.settings}) as any}:{}),
    ...(options.managed?{prepareInput:(run,ms)=>managed.prepare(run,ms)}:{}),
    live:{enabled:role=>liveRoles.has(role),active:id=>host.active(id),started:id=>host.started(id),preempt:role=>host.preempt(role),release:role=>host.release(role),pids:id=>host.pids(id),shutdown:()=>host.shutdown(),...(options.warm?{warm:(spec:any)=>host.warm(spec)}:{})}});
  const rows=():Row[]=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(l=>JSON.parse(l)):[];
  const until=async(check:()=>boolean)=>{for(let i=0;i<400&&!check();i++)await new Promise(r=>setTimeout(r,10));assert.ok(check(),'condition not reached');};
  const event=(key:string,marker:string)=>roles.enqueue('coach',{type:'evidence',source:'test',key,payload:{note:marker}});
  const cleanup=async()=>{await roles.shutdown();store.close();
    for(const [k,v] of [['PATH',old.path],['FAKE_CLAUDE_LOG',old.log],['CLAUDE_CODE_RESUME_INTERRUPTED_TURN',old.rescue]] as const){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    rmSync(root,{recursive:true,force:true});};
  return {root,roles,host,rows,until,event,cleanup,store,managed};
}


test('a peer-first warm session is reused or resumed by the first Board input',async()=>{
 const t=setup(true,{warm:true});
 try {
  await t.roles.warmLive('coach');await t.until(()=>t.rows().some(r=>r.kind==='ready'));
  const pid=t.host.pid('coach')!;process.kill(pid,'SIGUSR2');
  await t.until(()=>t.roles.snapshot('coach').runs.some(r=>r.turnKind==='peer'));
  t.event('board','MARK-BOARD');await t.roles.pump('coach');
  const spawns=t.rows().filter(r=>r.kind==='spawn');
  console.log('REPRO peer-first',JSON.stringify({spawns:spawns.length,reused:t.host.pid('coach')===pid,lastHasResume:spawns.at(-1)!.args!.includes('--resume'),lastHasSessionId:spawns.at(-1)!.args!.includes('--session-id')}));
  assert.equal(spawns.length,1,'the first Board input must reuse the native conversation that already answered a peer');
 }finally{await t.cleanup();}
});
test('a pending ownership check cannot warm a role after it becomes manual',async()=>{
 let release!:()=>void;const gate=new Promise<void>(r=>release=r);let checking=false;
 const t=setup(true,{warm:true,assertUnowned:async()=>{checking=true;await gate;}});
 try {
  const warming=t.roles.warmLive('coach');await t.until(()=>checking);
  await t.roles.setMode('coach',{mode:'manual',requestId:randomUUID()});release();await warming;
  console.log('REPRO manual race',JSON.stringify({mode:t.roles.snapshot('coach').mode,processAlive:t.host.pid('coach')!==null}));
  assert.equal(t.host.pid('coach'),null,'manual mode must not spawn after a delayed ownership check');
 }finally{release();await t.cleanup();}
});
