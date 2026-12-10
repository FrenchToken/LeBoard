/** Explicit operator repair after a human picks an existing Desktop conversation.
 * Usage: node --import tsx scripts/bind-role-session.ts <coach|tutor> <local_desktop_uuid> <expected_native_uuid> [--apply]
 * First previews the exact provider mapping. --apply requires the old role to be released (manual and idle).
 */
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, renameSync, writeFileSync, realpathSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { NativeApps } from '../server/native-apps';
import { bindExistingRoleConversation } from '../server/personal-agent-binding';
import { AttentionStore } from '../server/attention';
import type { AgentSession } from '../shared/contracts';

const [role,desktopId,expectedNativeId,apply]=process.argv.slice(2);
if(!['coach','tutor','editor'].includes(role)||!/^local_[a-f0-9-]{36}$/.test(desktopId??'')||!/^[a-f0-9-]{36}$/.test(expectedNativeId??'')||(apply&&apply!=='--apply'))throw Error('Usage: bind-role-session.ts coach|tutor|editor local_UUID expected_UUID [--apply]');
const home=homedir(),dataDir=process.env.MASTER_BOARD_DATA_DIR??join(home,'Library/Application Support/Master Board/data');
const db=new DatabaseSync(join(dataDir,'board.sqlite'));db.exec('PRAGMA busy_timeout=5000');
try{
  const matches=(await new NativeApps(home).claude()).filter(r=>r.desktopId===desktopId&&r.local&&!r.archived);
  if(matches.length!==1)throw Error('DESKTOP_ID_NOT_UNIQUE');
  const target=matches[0],row=db.prepare('SELECT * FROM personal_agents WHERE role=?').get(role) as {native_id:string;payload:string};
  if(!row||row.native_id!==expectedNativeId)throw Error('ROLE_ID_CHANGED');
  const agent=JSON.parse(row.payload);
  if(!target.directory||realpathSync(target.directory)!==realpathSync(agent.directory))throw Error('ROLE_DIRECTORY_MISMATCH');
  if(!target.priorNativeIds?.includes(expectedNativeId)&&target.nativeId!==expectedNativeId)throw Error('DESKTOP_CONTINUATION_NOT_PROVEN');
  const root=join(home,'.claude/projects',target.directory.replace(/[^a-zA-Z0-9]/g,'-'));
  if(!existsSync(join(root,target.nativeId+'.jsonl')))throw Error('TARGET_HISTORY_MISSING');
  const plan={role,desktopId,previousNativeId:expectedNativeId,nativeId:target.nativeId,mode:'manual',history:'selected native conversation only',copyTranscript:false};
  if(!apply){console.log(JSON.stringify({...plan,apply:false}));}
  else{
    if(agent.mode!=='manual')throw Error('RELEASE_BOARD_OWNER_FIRST');
    const requestId=randomUUID(),backupDir=join(dataDir,'backups','role-binding-'+requestId);mkdirSync(backupDir,{recursive:true,mode:0o700});
    const sessions=db.prepare('SELECT * FROM personal_agent_sessions WHERE role=?').all(role) as {native_id:string}[];
    const oldIds=sessions.map(s=>'claude:'+s.native_id),oldPreferences=oldIds.flatMap(id=>db.prepare('SELECT * FROM agent_preferences WHERE id=?').all(id));
    const identityPath=join(agent.directory,'.session-id');
    writeFileSync(join(backupDir,'before.json'),JSON.stringify({plan,role:row,sessions,preferences:oldPreferences,sessionIdFile:existsSync(identityPath)?readFileSync(identityPath,'utf8'):null},null,2)+'\n',{mode:0o600});
    const result=bindExistingRoleConversation(db,{requestId,role,expectedNativeId,nativeId:target.nativeId,desktopId});
    const tmp=identityPath+'.'+requestId;writeFileSync(tmp,target.nativeId+'\n',{mode:0o600,flag:'wx'});renameSync(tmp,identityPath);
    const attention=new AttentionStore(db);
    for(const s of sessions)if(s.native_id!==target.nativeId)attention.archive({id:'claude:'+s.native_id,nativeId:s.native_id,provider:'claude'} as AgentSession,true);
    writeFileSync(join(backupDir,'result.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
    console.log(JSON.stringify({...plan,apply:true,backupDir,archived:sessions.filter(s=>s.native_id!==target.nativeId).length}));
  }
}finally{db.close();}
