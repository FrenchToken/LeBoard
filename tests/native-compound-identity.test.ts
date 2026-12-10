import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {confirmCaller} from '../server/native-inputs';
import {NativeSessions} from '../server/native-sessions';
import type {LocalPresence} from '../server/presence';

test('resumed Codex identity comes from its index and header, including compound filenames',async()=>{
  const home=await mkdtemp(join(tmpdir(),'board-compound-'));
  const id='8fbfb002-aedb-461f-8adc-89567140ce3b',suffix='ab7bd257-b136-4ae6-a54d-a0094596421b';
  let db:DatabaseSync|undefined;
  try{
    const dir=join(home,'.codex/sessions/2026/10/20');await mkdir(dir,{recursive:true});
    const path=join(dir,`rollout-2026-10-20T10-00-00-${id}_${suffix}.jsonl`);
    const body=(header:string,item:string)=>[
      {type:'session_meta',payload:{id:header,cwd:join(home,'project'),source:'vscode'}},
      {type:'response_item',payload:{type:'custom_tool_call',id:item,name:'exec',input:'synthetic owned invocation'}},
      {type:'response_item',payload:{type:'message',role:'assistant',channel:'final',content:[{type:'output_text',text:'Visible answer'}]}},
    ].map(r=>JSON.stringify(r)).join('\n')+'\n';
    await writeFile(path,body(id,'ctc_compound'));
    db=new DatabaseSync(join(home,'.codex/state_1.sqlite'));
    db.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT,title TEXT,source TEXT,updated_at INTEGER)');
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?)').run(id,path,'Resumed native chat','','vscode',1);
    assert.equal((await confirmCaller(home,{provider:'codex',parentSessionId:id,toolUseId:'ctc_compound'})).sessionId,`codex:${id}`);
    const presence={read:async()=>({records:[],sources:[]})} as unknown as LocalPresence;
    const native=new NativeSessions({home,dataDir:home,port:1,demo:false,config:{sessionRoots:[]}},presence);
    const detail=await native.detail(`codex:${id}`);
    assert.equal(detail?.session.nativeId,id);assert.equal(detail?.messages[1]?.text??detail?.messages[0]?.text,'Visible answer');
    await writeFile(path,body(suffix,'ctc_wrong_header'));
    await assert.rejects(confirmCaller(home,{provider:'codex',parentSessionId:id,toolUseId:'ctc_wrong_header'}),/UNCONFIRMED_CALLER/);
    const outside=join(home,'outside.jsonl');await writeFile(outside,body(id,'ctc_outside'));
    db.prepare('UPDATE threads SET rollout_path=? WHERE id=?').run(outside,id);
    await assert.rejects(confirmCaller(home,{provider:'codex',parentSessionId:id,toolUseId:'ctc_outside'}),/UNCONFIRMED_CALLER/);
  }finally{db?.close();await rm(home,{recursive:true,force:true});}
});
