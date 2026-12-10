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

const FAKE=resolve('tests/fixtures/fake-claude-cancel-error.cjs');
type Row={pid:number;kind:string;cancelled?:boolean;args?:string[];uuid?:string;content?:string;token?:string|null;resumeInterrupted?:string|null};

function setup(live:boolean,options:{managed?:boolean}={}){
  const root=mkdtempSync(join(tmpdir(),'live-roles-')),bin=join(root,'bin'),coach=join(root,'coach'),log=join(root,'calls.jsonl');
  mkdirSync(bin);mkdirSync(coach);
  writeFileSync(join(bin,'claude'),`#!${process.execPath}\nrequire(${JSON.stringify(FAKE)});\n`);chmodSync(join(bin,'claude'),0o755);
  writeFileSync(join(coach,'CLAUDE.md'),'Synthetic coach');writeFileSync(join(coach,'settings.json'),JSON.stringify({permissions:{allow:['Read'],defaultMode:'dontAsk'}}));
  const old={path:process.env.PATH,log:process.env.FAKE_CLAUDE_LOG,rescue:process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN};
  process.env.PATH=bin+':'+old.path;process.env.FAKE_CLAUDE_LOG=log;process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN='1';
  const store=new BoardStore(':memory:');let roles!:PersonalAgentRuntime;
  const host=new LiveRoleHost({stateDir:join(root,'data'),onPeerTurn:(role,turn)=>roles.recordPeerTurn(role,turn)});
  const managed=new ManagedInput({home:root,dataDir:join(root,'data'),demo:false,port:47831,config:{sessionRoots:[]}} as any,store.db,{alive:()=>true,descendant:async()=>true,turnStarted:id=>host.started(id)});
  const liveRoles=new Set<PersonalRole>(live?['coach']:[]);
  roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:coach}],selectRoleDriver(liveRoles,host,runPersonalAgent),{enabled:true,autoPump:false,retryDelaysMs:[0,0],
    ...(options.managed?{prepareInput:(run,ms)=>managed.prepare(run,ms)}:{}),
    live:{enabled:role=>liveRoles.has(role),active:id=>host.active(id),started:id=>host.started(id),preempt:role=>host.preempt(role),release:role=>host.release(role),pids:id=>host.pids(id),shutdown:()=>host.shutdown()}});
  const rows=():Row[]=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(l=>JSON.parse(l)):[];
  const until=async(check:()=>boolean)=>{for(let i=0;i<400&&!check();i++)await new Promise(r=>setTimeout(r,10));assert.ok(check(),'condition not reached');};
  const event=(key:string,marker:string)=>roles.enqueue('coach',{type:'evidence',source:'test',key,payload:{note:marker}});
  const cleanup=async()=>{await roles.shutdown();store.close();
    for(const [k,v] of [['PATH',old.path],['FAKE_CLAUDE_LOG',old.log],['CLAUDE_CODE_RESUME_INTERRUPTED_TURN',old.rescue]] as const){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    rmSync(root,{recursive:true,force:true});};
  return {root,roles,host,rows,until,event,cleanup,store,managed};
}


test('a cancellation error cannot disable the deadline for an unstarted Board input',async()=>{
 const t=setup(true);let work:Promise<void>|undefined;
 try {
  t.event('first','MARK-FIRST');await t.roles.pump('coach');
  process.kill(t.host.pid('coach')!,'SIGUSR1');
  await t.until(()=>t.rows().some(r=>r.kind==='peer-started'));
  t.event('auto','MARK-AUTO');let settled=false;work=t.roles.pump('coach').then(()=>{settled=true;});
  await t.until(()=>t.rows().some(r=>r.kind==='queued-user'));
  const automatic=t.roles.snapshot('coach').runs.find(r=>r.status==='running')!;
  t.roles.humanMessage('coach',{requestId:randomUUID(),text:'MARK-HUMAN'});
  await t.until(()=>t.rows().some(r=>r.kind==='cancel-error'));
  await new Promise(resolve=>setTimeout(resolve,11000));
  const view=t.roles.snapshot('coach'),run=view.runs.find(r=>r.id===automatic.id)!;
  console.log('REPRO cancellation error',JSON.stringify({afterMs:11000,status:run.status,settled,processAlive:t.host.pid('coach')!==null,humanEventState:view.events.find(e=>e.type==='human-message')?.state}));
  assert.equal(run.status,'uncertain','failure to withdraw must settle as uncertain within the documented deadline');
 } finally {
  const pid=t.host.pid('coach');if(pid)try{process.kill(pid,'SIGKILL');}catch{}
  await work;await t.cleanup();
 }
});
