import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { allowRoleSkills, linkRoleSettings, ROLE_SKILL_MIGRATION } from '../server/role-settings';
import { roleBuiltinTools } from '../server/personal-agent-native';

test('a role folder gets its .claude settings linked to the role file, and an existing file is kept',async()=>{
  const root=await mkdtemp(join(tmpdir(),'role-settings-'));
  try{
    const coach=join(root,'coach'),tutor=join(root,'tutor'),reader=join(root,'reader');
    await mkdir(coach);await writeFile(join(coach,'settings.json'),'{"permissions":{"allow":["Bash"]}}');
    assert.equal(linkRoleSettings(coach),'linked');
    assert.equal(await readlink(join(coach,'.claude','settings.json')),'../settings.json');
    assert.equal(await readFile(join(coach,'.claude','settings.json'),'utf8'),'{"permissions":{"allow":["Bash"]}}');
    assert.equal(linkRoleSettings(coach),'kept');
    await mkdir(join(tutor,'.claude'),{recursive:true});await writeFile(join(tutor,'settings.json'),'{}');await writeFile(join(tutor,'.claude','settings.json'),'{"own":true}');
    assert.equal(linkRoleSettings(tutor),'kept');
    assert.equal(await readFile(join(tutor,'.claude','settings.json'),'utf8'),'{"own":true}');
    await mkdir(reader);
    assert.equal(linkRoleSettings(reader),'no-role-file');
  }finally{await rm(root,{recursive:true,force:true});}
});

// #357: Board turns expose only the built-ins a role file allows, so a role needs a Skill rule to load skills.
test('the Skill migration adds one rule to a role file, once, with its layout and mode kept',async()=>{
  const root=await mkdtemp(join(tmpdir(),'role-skills-migration-')),db=new DatabaseSync(':memory:');
  try{
    const coach=join(root,'coach'),path=join(coach,'settings.json');await mkdir(coach);
    const settings={disableAllHooks:true,permissions:{defaultMode:'dontAsk',allow:['Read','Bash(git status:*)'],deny:[]}};
    await writeFile(path,JSON.stringify(settings,null,2)+'\n');await chmod(path,0o640);linkRoleSettings(coach);
    assert.equal(allowRoleSkills(db,'coach',coach,()=>new Date('2026-11-17T20:00:00.000Z')),'added');
    const after=JSON.stringify({...settings,permissions:{...settings.permissions,allow:['Read','Bash(git status:*)','Skill']}},null,2)+'\n';
    assert.equal(await readFile(path,'utf8'),after);
    assert.equal((await stat(path)).mode&0o777,0o640);
    assert.equal(await readFile(join(coach,'.claude','settings.json'),'utf8'),after,'the hand-session link still reads the role file');
    assert.deepEqual(await roleBuiltinTools(path),['Read','Bash','Skill']);
    assert.deepEqual(db.prepare('SELECT id,at FROM workflow_settings_migrations').all().map(r=>({...r})),[{id:ROLE_SKILL_MIGRATION+':coach',at:'2026-11-17T20:00:00.000Z'}]);
    // A rule removed by hand stays removed.
    await writeFile(path,JSON.stringify(settings,null,2)+'\n');
    assert.equal(allowRoleSkills(db,'coach',coach),'done');
    assert.equal(await readFile(path,'utf8'),JSON.stringify(settings,null,2)+'\n');
  }finally{db.close();await rm(root,{recursive:true,force:true});}
});

test('the Skill migration keeps an existing rule, an explicit deny and every file it cannot read safely',async()=>{
  const root=await mkdtemp(join(tmpdir(),'role-skills-kept-')),db=new DatabaseSync(':memory:');
  const recorded=()=>db.prepare('SELECT id FROM workflow_settings_migrations ORDER BY id').all().map((r:any)=>r.id.split(':')[1]);
  try{
    const role=async(name:string,body:string|null)=>{const dir=join(root,name);await mkdir(dir);if(body!==null)await writeFile(join(dir,'settings.json'),body);return dir;};
    const present=await role('present','{"permissions":{"allow":["Read","Skill(synthetic-skill)"]}}');
    assert.equal(allowRoleSkills(db,'present',present),'present');
    assert.equal(await readFile(join(present,'settings.json'),'utf8'),'{"permissions":{"allow":["Read","Skill(synthetic-skill)"]}}');
    const denied=await role('denied','{"permissions":{"allow":["Read"],"deny":["Skill"]}}');
    assert.equal(allowRoleSkills(db,'denied',denied),'denied');
    assert.equal(await readFile(join(denied,'settings.json'),'utf8'),'{"permissions":{"allow":["Read"],"deny":["Skill"]}}');
    const compact=await role('compact','{"permissions":{"allow":["Read"]}}');
    assert.equal(allowRoleSkills(db,'compact',compact),'added');
    assert.equal(await readFile(join(compact,'settings.json'),'utf8'),'{"permissions":{"allow":["Read","Skill"]}}');
    const broken=await role('broken','{"permissions":');
    assert.equal(allowRoleSkills(db,'broken',broken),'unreadable');
    assert.equal(await readFile(join(broken,'settings.json'),'utf8'),'{"permissions":');
    const shapeless=await role('shapeless','{"permissions":{"allow":"Read"}}');
    assert.equal(allowRoleSkills(db,'shapeless',shapeless),'unreadable');
    const linked=await role('linked',null);await symlink(join(compact,'settings.json'),join(linked,'settings.json'));
    assert.equal(allowRoleSkills(db,'linked',linked),'unreadable');
    const later=await role('later',null);
    assert.equal(allowRoleSkills(db,'later',later),'no-role-file');
    assert.deepEqual(recorded(),['compact','denied','present'],'a file the Board did not handle is tried again at the next start');
    await writeFile(join(later,'settings.json'),'{"permissions":{"allow":[]}}');
    assert.equal(allowRoleSkills(db,'later',later),'added');
    assert.equal(await readFile(join(later,'settings.json'),'utf8'),'{"permissions":{"allow":["Skill"]}}');
  }finally{db.close();await rm(root,{recursive:true,force:true});}
});

test('the Coach and Tutor templates allow the Skill tool',async()=>{
  for(const role of ['coach','tutor'])assert.ok((await roleBuiltinTools(join('templates','learning',role,'settings.json'))).includes('Skill'),role);
});
