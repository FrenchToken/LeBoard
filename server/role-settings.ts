import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** A role keeps its permission rules in <role>/settings.json. Board turns and Board chats pass that file;
 * a session opened by hand in the folder (Claude Desktop, terminal) reads only .claude/settings.json.
 * Link it to the role file so every way in gets the same rules. An existing file or link is never replaced. */
export function linkRoleSettings(directory:string):'linked'|'kept'|'no-role-file'{
  const exists=(path:string)=>{try{lstatSync(path);return true;}catch{return false;}};
  if(!exists(join(directory,'settings.json')))return 'no-role-file';
  const link=join(directory,'.claude','settings.json');
  if(exists(link))return 'kept';
  mkdirSync(join(directory,'.claude'),{recursive:true});
  symlinkSync('../settings.json',link);
  return 'linked';
}

/** #357, 17 Nov 2026: a Board turn exposes only the built-in tools that the role's allow list names, and skills load
 * through the Skill tool. So the role file needs a "Skill" rule. */
export const ROLE_SKILL_MIGRATION='2026-11-17-role-skill-tool';
export type RoleSkillMigration='added'|'present'|'denied'|'done'|'no-role-file'|'unreadable';
const isSkillRule=(rule:unknown)=>typeof rule==='string'&&/^Skill(?:\(|$)/.test(rule);

/** Once per role, at Board start: add "Skill" to the allow list of <role>/settings.json.
 * The run is recorded with the other settings migrations, so a rule that Owner removes later stays removed.
 * An explicit "Skill" deny rule wins. A missing file, a link or a file the Board cannot parse is not changed and not recorded. */
export function allowRoleSkills(db:DatabaseSync,role:string,directory:string,now:()=>Date=()=>new Date()):RoleSkillMigration{
  db.exec('CREATE TABLE IF NOT EXISTS workflow_settings_migrations(id TEXT PRIMARY KEY,at TEXT NOT NULL)');
  const id=`${ROLE_SKILL_MIGRATION}:${role}`;
  if(db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(id))return 'done';
  const path=join(directory,'settings.json');
  let info;try{info=lstatSync(path);}catch{return 'no-role-file';}
  if(!info.isFile()||info.size>2*1024*1024)return 'unreadable';
  let text:string,settings:any;
  try{text=readFileSync(path,'utf8');settings=JSON.parse(text);}catch{return 'unreadable';}
  const allow=settings?.permissions?.allow,deny=settings?.permissions?.deny??[];
  if(typeof settings!=='object'||Array.isArray(settings)||!Array.isArray(allow)||allow.some((rule:unknown)=>typeof rule!=='string')||!Array.isArray(deny))return 'unreadable';
  let outcome:RoleSkillMigration='added';
  if(allow.some(isSkillRule))outcome='present';
  else if(deny.includes('Skill'))outcome='denied';
  else{
    // Keep the file's own layout: same indentation, same final newline. Only one rule is added.
    const indent=text.match(/^([ \t]+)"/m)?.[1];
    const next=JSON.stringify({...settings,permissions:{...settings.permissions,allow:[...allow,'Skill']}},null,indent)+(text.endsWith('\n')?'\n':'');
    const temp=`${path}.${randomUUID()}.tmp`;
    writeFileSync(temp,next,{flag:'wx'});chmodSync(temp,info.mode&0o777);renameSync(temp,path);
  }
  db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(id,now().toISOString());
  return outcome;
}
