import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,rm } from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {claudePresence,mergeClaudePresence,codexDescriptors,type LocalPresence} from '../server/presence';
import {NativeSessions} from '../server/native-sessions';

const id='11111111-1111-4111-8111-111111111111';
test('a desktop process supplies the registry surface without merging divergent conversation identities',()=>{
 const other='22222222-2222-4222-8222-222222222222',at='2026-10-27T10:00:00Z';
 const rows=mergeClaudePresence([{sessionId:id,kind:'interactive',cwd:'/work/selected',name:'Selected conversation',pid:42,status:'idle'}],
  [{pid:42,sessionId:other,surface:'desktop',uncertain:false}],at);
 assert.equal(rows.length,2);
 assert.equal(rows[0].id,id);assert.equal(rows[0].presence.surface,'desktop');assert.equal(rows[0].signal,'idle');assert.equal(rows[0].cwd,'/work/selected');
 assert.equal(rows[1].id,other);assert.equal(rows[1].presence.surface,'desktop');assert.equal(rows[1].signal,null);assert.equal(rows[1].cwd,null);
});
test('desktop surface follows the exact PID even without an argv ID, never another process or an unknown surface',()=>{
 const registry=[{sessionId:id,kind:'interactive',pid:42}],at='2026-10-27T10:00:00Z';
 const rows=mergeClaudePresence(registry,[{pid:42,sessionId:null,surface:'desktop',uncertain:true}],at);
 assert.equal(rows.length,1);assert.equal(rows[0].presence.surface,'desktop');
 assert.equal(mergeClaudePresence(registry,[{pid:43,sessionId:null,surface:'desktop',uncertain:true}],at)[0].presence.surface,'terminal');
 assert.equal(mergeClaudePresence(registry,[{pid:42,sessionId:null,surface:'unknown',uncertain:true}],at)[0].presence.surface,'terminal');
});
test('Codex presence requires an open descriptor owned by an observed Codex process, not a stale lock pathname',()=>{
 const text=`p42\nccodex\nfcwd\nn/work/elsewhere\nf12\nn/tmp/regie-home/u/.codex/thread-writer-locks/${id}.lock\np43\nf12\nn/tmp/regie-home/u/.codex/thread-writer-locks/22222222-2222-4222-8222-222222222222.lock\n`;
 const rows=codexDescriptors(text,'/tmp/regie-home/u',new Set([42]));assert.equal(rows.length,1);assert.equal(rows[0].id,id);assert.equal(rows[0].cwd,'/work/elsewhere');assert.equal(rows[0].pid,42);
 assert.equal(codexDescriptors(text,'/tmp/regie-home/other',new Set([42])).length,0);
});
test('global presence survives an unrelated cwd and the local history cap, without scanning its contents',async()=>{
 const home=await mkdtemp(join(tmpdir(),'board-presence-'));
 const rows=claudePresence([{sessionId:id,kind:'interactive',cwd:'/outside',pid:42,status:'idle',startedAt:1000}],'2026-10-13T10:00:00Z');
 const presence={read:async()=>({records:rows,sources:[{provider:'claude',available:true,checkedAt:'2026-10-13T10:00:00Z',error:null}]})} as unknown as LocalPresence;
 try{
  const path=join(home,'.claude/projects/outside');await mkdir(path,{recursive:true});
  await writeFile(join(path,id+'.jsonl'),JSON.stringify({type:'user',cwd:'/outside',sessionId:id,message:{content:'Only visible on explicit detail'}})+'\n');
  const source=new NativeSessions({home,dataDir:home,port:1,demo:false,config:{sessionRoots:[]}},presence);
  const list=await source.list();assert.equal(list.length,1);assert.equal(list[0].nativeId,id);assert.equal(list[0].historyAccess,'on-demand');assert.equal(list[0].presence?.pid,42);assert.ok(!list[0].title.includes('Only visible'));
  const detail=await source.detail('claude:'+id);assert.equal(detail?.messages[0].text,'Only visible on explicit detail');
 }finally{await rm(home,{recursive:true,force:true})}
});
