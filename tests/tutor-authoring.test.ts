import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { tutorGit } from '../server/tutor-git';
import { claudeTaskCommand } from '../server/personal-agent-native';
import { BoardStore } from '../server/store';
import { AttentionStore } from '../server/attention';
import { WorkflowSettingsRegistry } from '../server/workflow-settings';
import { workflowDefaults } from '../server/workflow-defaults';
import { PersonalAgentRuntime, type PersonalTurnInput } from '../server/personal-agent-runtime';

function repository(){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'tutor-authoring-')));
  const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  git('init');git('config','user.name','Synthetic Tutor');git('config','user.email','tutor@example.invalid');
  mkdirSync(join(root,'tutor/journal'),{recursive:true});mkdirSync(join(root,'courses'));mkdirSync(join(root,'knowledge'));
  writeFileSync(join(root,'tutor/journal/day.md'),'Initial journal\n');writeFileSync(join(root,'unrelated.md'),'Initial unrelated work\n');
  git('add','--','tutor/journal/day.md','unrelated.md');git('commit','-m','Synthetic base');
  return {root,git,close:()=>rmSync(root,{recursive:true,force:true})};
}

test('Tutor Git commits only named role files and preserves another staged change',()=>{
  const f=repository();try{
    writeFileSync(join(f.root,'unrelated.md'),'Another agent staged this\n');f.git('add','--','unrelated.md');
    const other=f.git('ls-files','--stage','unrelated.md');
    writeFileSync(join(f.root,'tutor/journal/day.md'),'A finished page and its revision\n');
    tutorGit(f.root,['add','--','tutor/journal/day.md']);
    const result=tutorGit(f.root,['commit','-m','tutor: record page','-m','Why: native qualification. Undo: revert this commit.','--','tutor/journal/day.md']);
    assert.match(result.commit!,/^[a-f0-9]{40}$/);
    assert.equal(f.git('show','--format=','--name-only','HEAD').trim(),'tutor/journal/day.md');
    assert.equal(f.git('ls-files','--stage','unrelated.md'),other);
    assert.equal(f.git('diff','--cached','--name-only').trim(),'unrelated.md');
  }finally{f.close();}
});

test('Tutor Git rejects broad flags, pathspecs, other repositories, answer files and symlink escapes',()=>{
  const f=repository();try{
    const head=f.git('rev-parse','HEAD');
    for(const args of [
      ['add','-A','--','tutor/journal/day.md'],['add','--','-A'],['add','--','.'],['add','--','../outside'],
      ['add','--','tutor/journal/*.md'],['add','--',':(top)unrelated.md'],['add','--','knowledge/answer.json'],
      ['commit','-a','-m','no','--','tutor/journal/day.md'],['commit','-m','no','--amend','--','tutor/journal/day.md'],
      ['commit','-am','no','--','tutor/journal/day.md'],['commit','-m','no'],['commit','-m','no','--','unrelated.md'],
      ['-C','/outside','add','--','tutor/journal/day.md'],
    ])assert.throws(()=>tutorGit(f.root,args),/TUTOR_GIT_/);
    symlinkSync(join(f.root,'unrelated.md'),join(f.root,'tutor/journal/link.md'));
    assert.throws(()=>tutorGit(f.root,['add','--','tutor/journal/link.md']),/TUTOR_GIT_PATH_ALIAS/);
    assert.throws(()=>tutorGit(join(f.root,'tutor'),['add','--','journal/day.md']),/TUTOR_GIT_ROOT_MISMATCH/);
    assert.equal(f.git('rev-parse','HEAD'),head);assert.equal(f.git('diff','--cached','--name-only'),'');
  }finally{f.close();}
});

test('Coach and Tutor pass the role file directly without generated deny rules or isolated settings sources',()=>{
  const f=repository();
  try{
    for(const role of ['coach','tutor']){
      const directory=join(f.root,role);mkdirSync(directory,{recursive:true});
      const path=join(directory,'settings.json');
      const raw=JSON.stringify({permissions:{defaultMode:'dontAsk',allow:['Read','Bash'],deny:[]}});
      writeFileSync(path,raw);
      const command=claudeTaskCommand({directory,nativeId:randomUUID(),model:'claude-opus-5-5',prompt:'synthetic',signal:new AbortController().signal,noTools:false,settingsPath:path,maxTimeMs:180000,maxTurns:20,maxBudgetUsd:4});
      assert.equal(command[command.indexOf('--settings')+1],path);
      assert.equal(command.includes('--setting-sources'),false);
      assert.equal(command.includes('--disallowedTools'),false);
      assert.equal(readFileSync(path,'utf8'),raw);
    }
  }finally{f.close();}
});

test('Tutor $4 migration is journaled once; a running $1 turn finishes before the new cap and retains the $70 daily ceiling',async()=>{
  const f=repository(),db=new BoardStore(':memory:'),roles=[{role:'coach' as const,directory:join(f.root,'coach')},{role:'tutor' as const,directory:join(f.root,'tutor')}];
  const seeds=workflowDefaults(db.db,{home:f.root,dataDir:f.root,port:47831,demo:false,config:{sessionRoots:[],personal:{agentsEnabled:true}}},roles),attention=new AttentionStore(db.db);
  assert.equal(seeds.tutor.limits.kind,'claude');if(seeds.tutor.limits.kind!=='claude')throw Error('claude');
  assert.equal(seeds.tutor.limits.automatic.maxBudgetUsd,4);assert.equal(seeds.tutor.limits.maxBudgetPerDay,null);assert.equal(seeds.tutor.limits.policy,'native');
  // The role as it stood before 1/11, when it had Board caps.
  seeds.tutor.limits.automatic.maxBudgetUsd=1;seeds.tutor.limits.maxBudgetPerDay=70;seeds.tutor.limits.policy='bounded';
  let registry=new WorkflowSettingsRegistry(db.db,seeds,attention),release!:()=>void,entered!:()=>void;
  const started=new Promise<void>(r=>entered=r),wait=new Promise<void>(r=>release=r),calls:PersonalTurnInput[]=[];
  const runtime=new PersonalAgentRuntime(db.db,roles,async turn=>{calls.push(turn);if(calls.length===1){entered();await wait;}return {nativeId:turn.nativeId,text:'Page finished',cost:calls.length===1?0.2:3.5};},{enabled:true,autoPump:false,settings:r=>registry.get(r)});
  const event=(n:number)=>({type:'agent-message' as const,source:'synthetic',key:String(n),payload:{text:'Finish one page'}});
  try{
    runtime.enqueue('tutor',event(1));const first=runtime.pump('tutor');await started;
    db.db.prepare("DELETE FROM workflow_settings_migrations WHERE id='2026-10-26-tutor-authoring-four-dollars'").run();registry=new WorkflowSettingsRegistry(db.db,seeds,attention);
    const after=registry.get('tutor');assert.equal(after.version,2);assert.equal(after.settings.limits.kind,'claude');if(after.settings.limits.kind!=='claude')throw Error('claude');
    assert.equal(after.settings.limits.automatic.maxBudgetUsd,4);assert.equal(after.settings.limits.maxBudgetPerDay,70);
    assert.equal(calls[0].maxBudgetUsd,1);assert.equal(calls[0].signal.aborted,false);release();await first;
    runtime.enqueue('tutor',event(2));await runtime.pump('tutor');assert.equal(calls[1].maxBudgetUsd,4);assert.equal(runtime.snapshot('tutor').lastRun?.status,'completed');
    const previous=calls[1].nativeId;runtime.enqueue('tutor',event(3));await runtime.pump('tutor');assert.equal(calls[2].nativeId,previous);assert.equal(calls[2].resume,true);
    const reset=new WorkflowSettingsRegistry(db.db,seeds,attention);assert.equal(reset.get('tutor').version,2);
    reset.rollback('tutor',{requestId:randomUUID(),expectedVersion:2,targetVersion:1,reason:'Synthetic rollback'},{kind:'human',id:'synthetic'});
    assert.equal(new WorkflowSettingsRegistry(db.db,seeds,attention).get('tutor').version,3);assert.deepEqual(reset.get('tutor').settings,seeds.tutor);
  }finally{release?.();await runtime.shutdown();db.close();f.close();}
});
