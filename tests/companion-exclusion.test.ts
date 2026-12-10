import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {collectWork} from '../server/work-brief-source';

test('work recall excludes managed assistant identities without hiding an independent chat in the same folder',async()=>{
  const home=await mkdtemp(join(tmpdir(),'board-assistant-exclusion-'));
  const managed='11111111-1111-4111-8111-111111111111',independent='22222222-2222-4222-8222-222222222222';
  try{
    const dir=join(home,'.codex/sessions/2026/10/20');await mkdir(dir,{recursive:true});await mkdir(join(home,'.claude/projects'),{recursive:true});
    for(const [id,text] of [[managed,'A helper explanation.'],[independent,'An independent native task.']]){
      const rows=[{type:'session_meta',payload:{id,cwd:'/example/shared-folder',source:'cli'}},
        {type:'response_item',timestamp:'2026-10-20T10:00:00Z',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}}];
      await writeFile(join(dir,`rollout-2026-10-20T10-00-00-${id}.jsonl`),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
    }
    const packet=await collectWork(home,'2026-10-21',new Set([`codex:${managed}`]));
    assert.deepEqual(packet.sources.map(s=>s.session.nativeId),[independent]);
    assert.equal(packet.coverage.excludedInternal,1);
  }finally{await rm(home,{recursive:true,force:true});}
});
