import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,appendFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {githubRepository,branchTicketHints,latestPromptTickets,codexWorkInventory} from '../server/codex-work-inventory';
import {demoSnapshot} from '../server/demo';
const nativeId='11111111-1111-4111-8111-111111111111',id='codex:'+nativeId;
const tickets=[1,2,27].map(number=>({...demoSnapshot().tickets[0],id:'github:'+number,repository:'org/repo',number}));
const meta={type:'session_meta',payload:{id:nativeId}},line=(row:unknown)=>JSON.stringify(row)+'\n';
const message=(role:string,text:string,at='2026-10-27T10:00:00Z')=>({type:'response_item',timestamp:at,payload:{type:'message',role,content:[{type:role==='user'?'input_text':'output_text',text}]}});

test('repository identity excludes credentials and non-GitHub hosts; branch hints exclude date-only branches',()=>{
 assert.equal(githubRepository('https://user:PRIVATE_TOKEN@github.com/org/repo.git'),'org/repo');
 assert.equal(githubRepository('git@github.com:org/repo.git'),'org/repo');assert.equal(githubRepository('ssh://git@github.com/org/repo.git'),'org/repo');
 assert.equal(githubRepository('https://github.com.attacker.test/org/repo'),null);
 assert.deepEqual(branchTicketHints('codex/1-finish','org/repo',tickets).map(t=>t.id),['github:1']);
 assert.deepEqual(branchTicketHints('release/2026-10-27','org/repo',tickets),[]);
 assert.deepEqual(branchTicketHints('codex/1-finish','other/repo',tickets),[]);
});
test('only the latest task prompt supplies references; instructions, assistant text and older task references are excluded',async()=>{
 const home=await mkdtemp(join(tmpdir(),'inventory-prompt-')),path=join(home,'rollout.jsonl');
 try{
  await writeFile(path,line(meta)+line(message('user','Work on org/repo#1.'))+line(message('assistant','Maybe org/repo#2.'))+line(message('user','# AGENTS.md instructions\nAlways discuss org/repo#2.')));
  assert.equal((await latestPromptTickets(path,nativeId,tickets)).links[0].ticketId,'github:1');
  await appendFile(path,line(message('user','Continue.','2026-10-27T10:01:00Z')));assert.deepEqual((await latestPromptTickets(path,nativeId,tickets)).links,[]);
  await appendFile(path,line(message('user','Now review org/repo#2.','2026-10-27T10:02:00Z')));const latest=await latestPromptTickets(path,nativeId,tickets);assert.equal(latest.links[0].ticketId,'github:2');assert.equal(latest.line,6);
  assert.equal((await latestPromptTickets(path,nativeId,tickets,30)).complete,false);
  await assert.rejects(latestPromptTickets(path,'other',tickets),/identity/);
  await writeFile(path,'');assert.equal((await latestPromptTickets(path,nativeId,tickets)).complete,false);
 }finally{await rm(home,{recursive:true,force:true});}
});
test('inventory reports contradictory branch and prompt candidates and never turns a closed session into live work',async()=>{
 const home=await mkdtemp(join(tmpdir(),'inventory-evidence-')),path=join(home,'rollout.jsonl');
 try{
  await writeFile(path,line(meta)+line(message('user','Review org/repo#2.')));
  const session={...demoSnapshot().sessions[0],id,nativeId,provider:'codex' as const,directory:home,presence:{status:'open' as const,pid:42,startedAt:'2026-10-27T08:00:00Z',surface:'terminal' as const,source:'writer lock',observedAt:'2026-10-27T10:00:00Z'}};
  const rows=await codexWorkInventory([session,{...session,id:'closed',presence:{...session.presence,status:'unconfirmed'}}],tickets,'org/repo',[],async()=>({path}),async()=>({root:home,repository:'org/repo',branch:'review/1-fix'}));
  assert.equal(rows.length,1);assert.equal(rows[0].resolution,'ambiguous');assert.deepEqual(rows[0].candidates.map(t=>t.ticketId),['github:1','github:2']);
  assert.equal(rows[0].candidates[0].evidence[0].kind,'worktree-branch');assert.equal(rows[0].candidates[1].evidence[0].kind,'latest-user-prompt');assert.equal(rows[0].activity,null);
  assert.deepEqual(await codexWorkInventory([session],tickets,'org/repo',[],async()=>({path}),async()=>({root:home,repository:'other/repo',branch:'review/1-fix'})),[]);
  await appendFile(path,line(message('user','Now work on org/repo#999.','2026-10-27T10:01:00Z')));
  const missing=await codexWorkInventory([session],tickets,'org/repo',[],async()=>({path}),async()=>({root:home,repository:'org/repo',branch:'review/1-fix'}));
  assert.equal(missing[0].resolution,'unresolved');assert.equal(missing[0].prompt.unresolved[0].reference,'org/repo#999');
 }finally{await rm(home,{recursive:true,force:true});}
});
test('a native child accepts its addressed coordinator prompt but not peer messages or encrypted content',async()=>{
 const home=await mkdtemp(join(tmpdir(),'inventory-child-')),path=join(home,'rollout.jsonl');
 try{
  const childMeta={...meta,payload:{...meta.payload,agent_path:'/root/reviewer'}};
  const received=(author:string,recipient:string,text:string)=>({type:'response_item',timestamp:'2026-10-27T10:00:00Z',payload:{type:'agent_message',author,recipient,content:[{type:'input_text',text},{type:'encrypted_content',encrypted_content:'PRIVATE org/repo#2'}]}});
  await writeFile(path,line(childMeta)+line(received('/root','/root/reviewer','Review org/repo#1.'))+line(received('/root/peer','/root/reviewer','Maybe org/repo#2.')));
  const prompt=await latestPromptTickets(path,nativeId,tickets);assert.equal(prompt.origin,'coordinator');assert.equal(prompt.agentPath,'/root/reviewer');assert.equal(prompt.links[0].ticketId,'github:1');assert.equal(prompt.links.length,1);
  assert.doesNotMatch(JSON.stringify(prompt),/PRIVATE/);
 }finally{await rm(home,{recursive:true,force:true});}
});
