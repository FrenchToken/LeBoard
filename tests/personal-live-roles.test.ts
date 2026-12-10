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

const FAKE=resolve('tests/fixtures/fake-claude-stream.cjs');
type Row={pid:number;kind:string;cancelled?:boolean;args?:string[];uuid?:string;content?:string;token?:string|null;resumeInterrupted?:string|null};

function setup(live:boolean,options:{managed?:boolean;warm?:boolean;settings?:any}={}){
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
  roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:coach}],selectRoleDriver(liveRoles,host,runPersonalAgent),{enabled:true,autoPump:false,retryDelaysMs:[0,0],...(options.settings?{settings:()=>({version:1,settings:options.settings}) as any}:{}),
    ...(options.managed?{prepareInput:(run,ms)=>managed.prepare(run,ms)}:{}),
    live:{enabled:role=>liveRoles.has(role),active:id=>host.active(id),started:id=>host.started(id),preempt:role=>host.preempt(role),release:role=>host.release(role),pids:id=>host.pids(id),shutdown:()=>host.shutdown(),...(options.warm?{warm:(spec:any,eligible:()=>boolean)=>host.warm(spec,eligible)}:{})}});
  const rows=():Row[]=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(l=>JSON.parse(l)):[];
  const until=async(check:()=>boolean)=>{for(let i=0;i<400&&!check();i++)await new Promise(r=>setTimeout(r,10));assert.ok(check(),'condition not reached');};
  const event=(key:string,marker:string)=>roles.enqueue('coach',{type:'evidence',source:'test',key,payload:{note:marker}});
  const cleanup=async()=>{await roles.shutdown();store.close();
    for(const [k,v] of [['PATH',old.path],['FAKE_CLAUDE_LOG',old.log],['CLAUDE_CODE_RESUME_INTERRUPTED_TURN',old.rescue]] as const){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    rmSync(root,{recursive:true,force:true});};
  return {root,roles,host,rows,until,event,cleanup,store,managed};
}

test('two Board events reach one live process in order, with peer tools and a per-run credential',async()=>{
  const t=setup(true,{managed:true});
  try{
    t.event('a','MARK-A');await t.roles.pump('coach');
    t.event('b','MARK-B');await t.roles.pump('coach');
    const spawns=t.rows().filter(r=>r.kind==='spawn'),users=t.rows().filter(r=>r.kind==='user');
    assert.equal(spawns.length,1,'one process for both turns');
    const args=spawns[0].args!;assert.ok(args.includes('--input-format'));assert.ok(args.includes('--session-id'));
    assert.ok(!args.includes('--max-turns'),'steps are counted by the Board, not the CLI');
    const tools=args[args.indexOf('--tools')+1].split(',');assert.ok(tools.includes('SendMessage')&&tools.includes('ListAgents')&&tools.includes('Read'));
    const settings=JSON.parse(args[args.indexOf('--settings')+1]);assert.equal(settings.crossSessionInbound,'accept');
    assert.ok(!args.includes('--setting-sources'),'the coach keeps its normal setting sources');
    assert.equal(spawns[0].resumeInterrupted,null,'the CLI rescue turn is disabled');
    assert.deepEqual(users.map(u=>u.pid),[spawns[0].pid,spawns[0].pid]);
    assert.match(users[0].content!,/MARK-A/);assert.match(users[1].content!,/MARK-B/);
    assert.ok(users[0].token&&users[1].token&&users[0].token!==users[1].token,'each run has its own credential');
    assert.equal(t.rows().find(r=>r.kind==='helper-config')?.token,'','the helper config exists at spawn, without a credential');
    const runs=t.roles.snapshot('coach').runs;assert.deepEqual(runs.map(r=>r.status),['completed','completed']);
    assert.deepEqual(runs.map(r=>r.reply).reverse(),['Reply to MARK-A','Reply to MARK-B']);
    assert.ok(runs.every(r=>r.transport==='live'));
    await t.until(()=>{const mcp=JSON.parse(readFileSync(join(t.root,'data','live-coach','input-tool.json'),'utf8'));return mcp.token==='';});
    assert.equal(t.roles.snapshot('coach').status,'idle','an idle live process is not a running turn');
    assert.ok(t.host.pid('coach'),'the process stays alive between turns');
  }finally{await t.cleanup();}
});

test('a human message preempts a running automatic turn; the automatic event runs once more after the reply',async()=>{
  const t=setup(true);
  try{
    t.event('slow','MARK-AUTO SLOW');const first=t.roles.pump('coach');
    await t.until(()=>t.rows().some(r=>r.kind==='user'));
    t.roles.humanMessage('coach',{requestId:randomUUID(),text:'MARK-HUMAN question'});
    await first;
    assert.ok(t.rows().some(r=>r.kind==='interrupt'),'interrupt control request sent');
    let runs=t.roles.snapshot('coach').runs;assert.equal(runs[0].resolution,'preempted');
    await t.roles.pump('coach');await t.roles.pump('coach');
    const users=t.rows().filter(r=>r.kind==='user').map(r=>r.content!);
    assert.equal(users.length,3);assert.match(users[1],/MARK-HUMAN/);assert.match(users[2],/REDELIVERED/);assert.match(users[2],/MARK-AUTO/);
    runs=t.roles.snapshot('coach').runs;
    assert.equal(runs.filter(r=>r.status==='completed').length,2);
    const events=t.roles.snapshot('coach').events;assert.ok(events.every(e=>e.state==='completed'));
    assert.equal(new Set(t.rows().map(r=>r.pid)).size,1,'the same process served all three turns');
  }finally{await t.cleanup();}
});

test('a live process that dies mid-turn is respawned with --resume and the event completes once',async()=>{
  const t=setup(true);
  try{
    t.event('die','MARK-DIE DIE');await t.roles.pump('coach');
    assert.equal(t.roles.snapshot('coach').runs[0].status,'retrying');
    await t.roles.pump('coach');
    const spawns=t.rows().filter(r=>r.kind==='spawn');assert.equal(spawns.length,2);
    const id=t.roles.snapshot('coach').nativeId;
    assert.equal(spawns[1].args![spawns[1].args!.indexOf('--resume')+1],id,'same native id');
    const run=t.roles.snapshot('coach').runs;assert.equal(run.length,1);assert.equal(run[0].status,'completed');assert.equal(run[0].attempts?.length,2);
    const events=t.roles.snapshot('coach').events;assert.equal(events.length,1);assert.equal(events[0].state,'completed');
    assert.equal(t.rows().filter(r=>r.kind==='user'&&r.pid===spawns[1].pid).length,1,'delivered once to the new process');
  }finally{await t.cleanup();}
});

test('a message from another session starts a peer turn whose reply and cost the Board records',async()=>{
  const t=setup(true);
  try{
    t.event('a','MARK-A');await t.roles.pump('coach');
    process.kill(t.host.pid('coach')!,'SIGUSR2');
    await t.until(()=>t.roles.snapshot('coach').runs.some(r=>r.turnKind==='peer'));
    const view=t.roles.snapshot('coach'),peer=view.runs.find(r=>r.turnKind==='peer')!;
    assert.equal(peer.reply,'Peer reply from the Coach');assert.equal(view.inbox?.latestReply?.text,'Peer reply from the Coach');
    assert.equal(peer.attempts?.[0].costUsd,0.25);assert.equal(view.budget?.reportedUsd,0.5);
    assert.equal(view.status,'idle');
  }finally{await t.cleanup();}
});

test('the fallback setting keeps one native process per turn',async()=>{
  const t=setup(false);
  try{
    t.event('a','MARK-A');await t.roles.pump('coach');
    t.event('b','MARK-B');await t.roles.pump('coach');
    const spawns=t.rows().filter(r=>r.kind==='spawn');assert.equal(spawns.length,2);
    assert.ok(spawns.every(s=>!s.args!.includes('--input-format')));
    assert.deepEqual(t.roles.snapshot('coach').runs.map(r=>r.status),['completed','completed']);
    assert.ok(t.roles.snapshot('coach').runs.every(r=>r.transport===undefined));
    assert.equal(t.host.pid('coach'),null);
    assert.deepEqual(ConfigSchema.parse({sessionRoots:[],personal:{liveRoles:['coach']}}).personal?.liveRoles,['coach']);
    assert.equal(ConfigSchema.safeParse({sessionRoots:[],personal:{liveRoles:['reader']}}).success,false);
  }finally{await t.cleanup();}
});

test('live settings add peer messaging without editing the role file',()=>{
  const base=JSON.stringify({permissions:{allow:['Read','SendMessage'],deny:['Bash']}});
  const live=JSON.parse(liveRoleSettings(base));
  assert.equal(live.crossSessionInbound,'accept');assert.deepEqual(live.permissions.allow,['Read','SendMessage','ListAgents']);assert.deepEqual(live.permissions.deny,['Bash']);
});

test('a Board restart during a live turn keeps the native id and never replays the interrupted event on its own',async()=>{
  const t=setup(true);
  try{
    t.event('slow','MARK-OLD SLOW');const first=t.roles.pump('coach');
    await t.until(()=>t.rows().some(r=>r.kind==='user'));
    const id=t.roles.snapshot('coach').nativeId;
    await t.roles.shutdown();await first;
    assert.equal(t.host.pid('coach'),null,'shutdown ends the live process');
    const stopped=t.roles.snapshot('coach').runs[0];assert.equal(stopped.status,'uncertain');
    // Restart: a new runtime and host on the same ledger.
    const host=new LiveRoleHost({stateDir:join(t.root,'data')});
    const again=new PersonalAgentRuntime(t.store.db,[{role:'coach',directory:join(t.root,'coach')}],selectRoleDriver(new Set(['coach']),host,runPersonalAgent),{enabled:true,autoPump:false,
      live:{enabled:()=>true,active:x=>host.active(x),started:x=>host.started(x),preempt:r=>host.preempt(r),release:r=>host.release(r),pids:x=>host.pids(x),shutdown:()=>host.shutdown()}});
    try{
      assert.equal(again.snapshot('coach').nativeId,id);
      again.enqueue('coach',{type:'evidence',source:'test',key:'new',payload:{note:'MARK-NEW'}});await again.pump('coach');
      assert.equal(t.rows().filter(r=>r.kind==='spawn').length,1,'an uncertain turn waits for Owner; nothing runs');
      await again.resolve('coach',{runId:stopped.id,requestId:randomUUID(),action:'confirm',note:'Checked the journal.'});await again.pump('coach');
      const spawns=t.rows().filter(r=>r.kind==='spawn');assert.equal(spawns.length,2);
      assert.equal(spawns[1].args![spawns[1].args!.indexOf('--resume')+1],id);
      const delivered=t.rows().filter(r=>r.kind==='user').map(r=>r.content!);
      assert.equal(delivered.filter(c=>c.includes('MARK-OLD')).length,1,'the interrupted event is not delivered twice');
      assert.equal(delivered.filter(c=>c.includes('MARK-NEW')).length,1);
    }finally{await again.shutdown();}
  }finally{await t.cleanup();}
});

test('a peer result does not settle a Board input queued behind it; the Board turn completes on its own result',async()=>{
  const t=setup(true);
  try{
    t.event('first','MARK-FIRST');await t.roles.pump('coach');
    process.kill(t.host.pid('coach')!,'SIGUSR1');await t.until(()=>t.rows().some(r=>r.kind==='peer-started'));
    t.event('queued','MARK-QUEUED');const work=t.roles.pump('coach');
    await t.until(()=>t.rows().some(r=>r.kind==='queued-user'));
    assert.equal(t.roles.snapshot('coach').runs[0].status,'running');
    process.kill(t.host.pid('coach')!,'SIGUSR2');await work;
    const runs=t.roles.snapshot('coach').runs,board=runs.find(r=>r.eventIds.length&&r.reply.includes('MARK-QUEUED'));
    assert.ok(board&&board.status==='completed','the Board run ends on its own result');
    assert.equal(runs.find(r=>r.turnKind==='peer')?.reply,'Peer reply from the Coach');
    assert.ok(!t.rows().some(r=>r.kind==='interrupt'));
  }finally{await t.cleanup();}
});

test('a human message withdraws a Board input waiting behind a peer turn and never interrupts the peer',async()=>{
  const t=setup(true);
  try{
    t.event('first','MARK-FIRST');await t.roles.pump('coach');
    process.kill(t.host.pid('coach')!,'SIGUSR1');await t.until(()=>t.rows().some(r=>r.kind==='peer-started'));
    t.event('auto','MARK-AUTO');const work=t.roles.pump('coach');
    await t.until(()=>t.rows().some(r=>r.kind==='queued-user'));
    t.roles.humanMessage('coach',{requestId:randomUUID(),text:'MARK-HUMAN question'});await work;
    assert.ok(!t.rows().some(r=>r.kind==='interrupt'),'the peer turn is not interrupted');
    assert.deepEqual(t.rows().filter(r=>r.kind==='cancel').map(r=>r.cancelled),[true]);
    assert.equal(t.roles.snapshot('coach').runs[0].resolution,'withdrawn');
    const human=t.roles.pump('coach');await t.until(()=>t.rows().some(r=>r.kind==='queued-user'&&/MARK-HUMAN/.test(r.content!)));
    process.kill(t.host.pid('coach')!,'SIGUSR2');await human;await t.roles.pump('coach');
    const delivered=t.rows().filter(r=>r.kind==='user').map(r=>r.content!);
    assert.match(delivered[1],/MARK-HUMAN/);assert.match(delivered[2],/MARK-AUTO/);assert.doesNotMatch(delivered[2],/REDELIVERED/,'a withdrawn input never ran');
    assert.equal(delivered.filter(c=>c.includes('MARK-AUTO')).length,1);
  }finally{await t.cleanup();}
});

test('the Board question credential is valid only during the own started turn of its run',async()=>{
  const t=setup(true,{managed:true});
  try{
    t.event('first','MARK-FIRST');await t.roles.pump('coach');
    process.kill(t.host.pid('coach')!,'SIGUSR1');await t.until(()=>t.rows().some(r=>r.kind==='peer-started'));
    t.event('queued','MARK-QUEUED SLOW');const work=t.roles.pump('coach');
    await t.until(()=>t.rows().some(r=>r.kind==='queued-user'));
    const config=join(t.root,'data','live-coach','input-tool.json');
    assert.equal(JSON.parse(readFileSync(config,'utf8')).token,'','no credential while a peer turn runs');
    const run=t.roles.snapshot('coach').activeRunId!;
    const leaseToken=JSON.parse(readFileSync(join(t.root,'data','managed-input',run+'-1','input-tool.json'),'utf8')).token;
    const who={provider:'claude' as const,parentSessionId:t.roles.snapshot('coach').nativeId,toolUseId:'toolu_peer_active'};
    await assert.rejects(t.managed.authorize(leaseToken,who,1),/MANAGED_RUN_NOT_ACTIVE/,'even the raw run token is refused before its turn starts');
    process.kill(t.host.pid('coach')!,'SIGUSR2');
    await t.until(()=>t.host.started(run));
    await t.until(()=>JSON.parse(readFileSync(config,'utf8')).token===leaseToken);
    const caller=await t.managed.authorize(leaseToken,{...who,toolUseId:'toolu_board_own'},1);assert.equal(caller.runId,run);
    await t.until(()=>t.rows().some(r=>r.kind==='user'&&/MARK-QUEUED/.test(r.content!)));
    t.roles.stop('coach',run);await work;
    await t.until(()=>JSON.parse(readFileSync(config,'utf8')).token==='');
    await assert.rejects(t.managed.authorize(leaseToken,{...who,toolUseId:'toolu_after'},1),/MANAGED_RUN/);
  }finally{await t.cleanup();}
});

const boundedCoach=(enabled=true)=>({enabled,provider:'claude',model:'claude-opus-5-5',effort:null,schedule:{kind:'manual'},
  limits:{kind:'claude',policy:'bounded',human:{maxBudgetUsd:4,maxTurns:60,maxTimeMs:900000},automatic:{maxBudgetUsd:1,maxTurns:20,maxTimeMs:180000},maxBudgetPerDay:12}});

test('a live role starts idle at Board start, is reused by the next run, and starts no turn by itself',async()=>{
  const t=setup(true,{warm:true});
  try{
    t.roles.start();
    await t.until(()=>t.rows().some(r=>r.kind==='spawn'));
    await new Promise(r=>setTimeout(r,100));
    assert.equal(t.rows().filter(r=>r.kind==='user').length,0,'no first input');
    assert.equal(t.roles.snapshot('coach').runs.length,0);
    const pid=t.host.pid('coach');assert.ok(pid);
    t.event('a','MARK-A');await t.roles.pump('coach');
    assert.equal(t.rows().filter(r=>r.kind==='spawn').length,1,'the run uses the warm process');
    assert.equal(t.rows().find(r=>r.kind==='user')?.pid,pid);
    assert.equal(t.roles.snapshot('coach').runs[0].status,'completed');
  }finally{await t.cleanup();}
});

test('a live process that exits is started again idle with the same native id',async()=>{
  const t=setup(true,{warm:true});
  try{
    t.event('a','MARK-A');await t.roles.pump('coach');
    const first=t.host.pid('coach')!;process.kill(first,'SIGKILL');
    await t.until(()=>Boolean(t.host.pid('coach'))&&t.host.pid('coach')!==first);
    await t.until(()=>t.rows().filter(r=>r.kind==='spawn').length===2);
    const spawns=t.rows().filter(r=>r.kind==='spawn');assert.equal(spawns.length,2);
    const id=t.roles.snapshot('coach').nativeId;assert.equal(spawns[1].args![spawns[1].args!.indexOf('--resume')+1],id);
    assert.equal(t.rows().filter(r=>r.kind==='user').length,1,'nothing is sent to the new process');
    assert.equal(await t.roles.warmLive('coach'),false,'one process per role');
  }finally{await t.cleanup();}
});

test('no warm process when the day budget is spent, the role is disabled, or the role is manual',async()=>{
  const spent=setup(true,{warm:true,settings:boundedCoach()});
  try{
    spent.roles.recordPeerTurn('coach',{nativeId:spent.roles.snapshot('coach').nativeId,text:'Synthetic spend',cost:12});
    assert.equal(await spent.roles.warmLive('coach'),false);assert.equal(spent.host.pid('coach'),null);
  }finally{await spent.cleanup();}
  const disabled=setup(true,{warm:true,settings:boundedCoach(false)});
  try{assert.equal(await disabled.roles.warmLive('coach'),false);assert.equal(disabled.host.pid('coach'),null);}finally{await disabled.cleanup();}
  const manual=setup(true,{warm:true,settings:boundedCoach()});
  try{
    assert.equal(await manual.roles.warmLive('coach'),true);
    await manual.roles.setMode('coach',{mode:'manual',requestId:randomUUID()});
    assert.equal(manual.host.pid('coach'),null,'manual mode stops the idle process');
    await new Promise(r=>setTimeout(r,50));
    assert.equal(await manual.roles.warmLive('coach'),false);assert.equal(manual.host.pid('coach'),null);
    assert.equal(manual.rows().filter(r=>r.kind==='spawn').length,1);
  }finally{await manual.cleanup();}
});

test('a peer-first conversation is resumed, never started again, when its process restarts',async()=>{
  const t=setup(true,{warm:true});
  try{
    assert.equal(await t.roles.warmLive('coach'),true);
    await t.until(()=>t.rows().some(r=>r.kind==='spawn'));await new Promise(r=>setTimeout(r,150));
    const first=t.host.pid('coach')!,id=t.roles.snapshot('coach').nativeId;
    assert.ok(t.rows()[0].args!.includes('--session-id'));
    process.kill(first,'SIGUSR2');await t.until(()=>t.roles.snapshot('coach').runs.some(r=>r.turnKind==='peer'));
    process.kill(first,'SIGKILL');
    await t.until(()=>t.rows().filter(r=>r.kind==='spawn').length===2);
    const args=t.rows().filter(r=>r.kind==='spawn')[1].args!;
    assert.equal(args[args.indexOf('--resume')+1],id);assert.ok(!args.includes('--session-id'));
  }finally{await t.cleanup();}
});
