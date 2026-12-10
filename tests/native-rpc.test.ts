import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {NativeRpc} from '../server/native-rpc';
import {codexApprovalDecisions} from '../server/native-chat-drivers';

test('a native cancellation removes its pending question and never sends a late answer',async()=>{
  const root=mkdtempSync(join(tmpdir(),'board-rpc-')),binary=join(root,'peer');
  writeFileSync(binary,`#!/usr/bin/env node
const readline=require('node:readline');let replies=0;
const send=e=>process.stdout.write(JSON.stringify(e)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const e=JSON.parse(line);
if(e.method==='initialize')send({id:e.id,result:{}});
if(e.method==='initialized'){send({id:42,method:'item/tool/requestUserInput',params:{threadId:'fixture'}});setTimeout(()=>send({method:'serverRequest/resolved',params:{threadId:'fixture',requestId:42}}),30);}
if(e.id===42&&!e.method)replies++;
if(e.method==='check')send({id:e.id,result:{replies}});
}).on('close',()=>process.exit(0));
`,{mode:0o700});
  let aborted=false;
  const rpc=new NativeRpc(root,()=>{},async(_method,_params,signal)=>{
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true}));
    return {answers:{}};
  },binary);
  try{
    await rpc.initialize();
    for(let i=0;i<100&&!aborted;i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(aborted,true);
    assert.equal((await rpc.request('check',{})).replies,0);
  }finally{await rpc.close();rmSync(root,{recursive:true,force:true});}
});

test('native approval options cannot silently become persistent grants',()=>{
  assert.deepEqual(codexApprovalDecisions(undefined),['allow','deny','cancel']);
  assert.deepEqual(codexApprovalDecisions(['acceptForSession','decline','cancel']),['deny','cancel']);
  assert.deepEqual(codexApprovalDecisions(['decline']),['deny']);
  assert.deepEqual(codexApprovalDecisions([]),[]);
});
