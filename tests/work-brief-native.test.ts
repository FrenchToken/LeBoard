import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { workModel } from '../server/work-brief-native';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';

/** The Codex reader of these fixtures; the default is Claude Haiku since 15/11. */
const LUNA={provider:'codex',model:'gpt-6-luna',effort:'medium'} as const;
test('Haiku preserves UTF-8 split across stdout chunks in its result and completed cache',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'work-haiku-utf8-'));
  const value={summary:'résumé'},id='22222222-2222-4222-8222-222222222222';
  const envelope=Buffer.from(JSON.stringify({session_id:id,modelUsage:{'claude-haiku-5-5':{outputTokens:2}},structured_output:value}));
  const split=envelope.indexOf(Buffer.from('é'))+1;
  let calls=0;
  const spawn=t.mock.method(childProcess,'spawn',()=>{
    calls++;
    const stdout=new PassThrough(),stderr=new PassThrough();
    const child=Object.assign(new EventEmitter(),{stdout,stderr,stdin:new Writable({
      write(_chunk,_encoding,done){done();},
      final(done){
        // A flowing PassThrough emits these two buffers as separate data events, without timing assumptions.
        stdout.write(envelope.subarray(0,split));
        stdout.end(envelope.subarray(split));
        stderr.end();done();
      },
    })});
    stdout.on('end',()=>child.emit('close',0));
    return child;
  });
  syncBuiltinESMExports();
  try{
    const schema=z.object({summary:z.string()}).strict(),selected={provider:'claude' as const,model:'claude-haiku-5-5' as const,effort:'medium' as const};
    const result=await workModel(dir,'Synthetic UTF-8 input',schema,()=>{},undefined,selected);
    const cached=JSON.parse(await readFile(join(dir,'completed.json'),'utf8'));
    assert.deepEqual({result,persisted:cached.value},{result:value,persisted:value});
    assert.deepEqual(await workModel(dir,'Synthetic UTF-8 input',schema,()=>{},undefined,selected),value);
    assert.equal(calls,1);
  }finally{spawn.mock.restore();syncBuiltinESMExports();await rm(dir,{recursive:true,force:true});}
});

test('a completed fragment resumes without a new model call, while a changed input cannot reuse it',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'work-native-cache-')),bin=join(dir,'bin'),calls=join(dir,'calls');
  const oldPath=process.env.PATH;
  try{
    await mkdir(bin);
    await writeFile(join(bin,'codex'),`#!${process.execPath}\nconst fs=require('node:fs');process.stdin.resume();process.stdin.on('end',()=>{fs.appendFileSync(${JSON.stringify(calls)},'called\\n');fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1],JSON.stringify({ready:true}));console.log(JSON.stringify({type:'thread.started',thread_id:'11111111-1111-4111-8111-111111111111'}));});\n`,{mode:0o700});
    process.env.PATH=bin;
    const schema=z.object({ready:z.boolean()}).strict(),seen:string[]=[];
    assert.deepEqual(await workModel(join(dir,'run'),'input',schema,id=>seen.push(id),undefined,LUNA),{ready:true});
    process.env.PATH=join(dir,'unavailable');
    assert.deepEqual(await workModel(join(dir,'run'),'input',schema,id=>seen.push(id),undefined,LUNA),{ready:true});
    assert.equal((await readFile(calls,'utf8')).trim(),'called');assert.equal(seen.length,2);assert.equal(seen[0],seen[1]);
    await assert.rejects(workModel(join(dir,'run'),'changed input',schema,()=>{},undefined,LUNA),/WORK_MODEL_UNAVAILABLE/);
  }finally{process.env.PATH=oldPath;await rm(dir,{recursive:true,force:true});}
});

test('Haiku subscription reader caches validated output and never escalates a quota refusal',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'work-haiku-')),bin=join(dir,'bin'),calls=join(dir,'calls'),control=join(dir,'envelope.json');
  const oldPath=process.env.PATH;
  try{
    await mkdir(bin);
    const id='22222222-2222-4222-8222-222222222222';
    await writeFile(control,JSON.stringify({session_id:id,modelUsage:{'claude-haiku-5-5':{outputTokens:2}},structured_output:{ready:true}}));
    await writeFile(join(bin,'claude'),`#!${process.execPath}\nconst fs=require('node:fs');process.stdin.resume();process.stdin.on('end',()=>{fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({args:process.argv.slice(2),keys:['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','OPENAI_API_KEY','CODEX_API_KEY'].filter(k=>process.env[k])})+'\\n');process.stdout.write(fs.readFileSync(${JSON.stringify(control)}));});\n`,{mode:0o700});
    process.env.PATH=bin;
    const schema=z.object({ready:z.boolean()}).strict(),selected={provider:'claude' as const,model:'claude-haiku-5-5' as const,effort:'medium' as const},seen:string[]=[];
    for(let i=0;i<2;i++)assert.deepEqual(await workModel(join(dir,'run'),'same input',schema,id=>seen.push(id),undefined,selected),{ready:true});
    assert.deepEqual(seen,[id,id]);
    let rows=(await readFile(calls,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
    assert.equal(rows.length,1);assert.deepEqual(rows[0].keys,[]);
    const args=rows[0].args;assert.equal(args[args.indexOf('--model')+1],'claude-haiku-5-5');assert.equal(args[args.indexOf('--tools')+1],'');
    assert.ok(args.includes('--restricted'));assert.ok(args.includes('--strict-mcp-config'));assert.ok(args.includes('--json-schema'));
    const receipt=JSON.parse(await readFile(join(dir,'run/completed.json'),'utf8'));assert.deepEqual(receipt.selection,selected);
    await writeFile(control,JSON.stringify({is_error:true,result:"You've hit your weekly limit"}));
    await assert.rejects(workModel(join(dir,'run'),'changed input',schema,()=>{},undefined,selected),/CLAUDE_PLAN_LIMIT_REACHED/);
    rows=(await readFile(calls,'utf8')).trim().split('\n').map(s=>JSON.parse(s));assert.equal(rows.length,2);
    assert.deepEqual(JSON.parse(await readFile(join(dir,'run/completed.json'),'utf8')),receipt);
    await writeFile(control,JSON.stringify({modelUsage:{'claude-opus-5-5':{outputTokens:200}},structured_output:{ready:true}}));
    await assert.rejects(workModel(join(dir,'run'),'changed input',schema,()=>{},undefined,selected),/WORK_MODEL_MISMATCH/);
  }finally{process.env.PATH=oldPath;await rm(dir,{recursive:true,force:true});}
});

test('a semantically rejected cache is not reused and a rejected fresh response never becomes completed',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'work-semantic-cache-')),bin=join(dir,'bin'),calls=join(dir,'calls'),control=join(dir,'value.json');
  const oldPath=process.env.PATH;
  try{
    await mkdir(bin);await writeFile(control,'{"ready":false}');
    await writeFile(join(bin,'codex'),`#!${process.execPath}\nconst fs=require('node:fs');process.stdin.resume();process.stdin.on('end',()=>{fs.appendFileSync(${JSON.stringify(calls)},'called\\n');fs.copyFileSync(${JSON.stringify(control)},process.argv[process.argv.indexOf('--output-last-message')+1]);console.log(JSON.stringify({type:'thread.started',thread_id:'11111111-1111-4111-8111-111111111111'}));});\n`,{mode:0o700});
    process.env.PATH=bin;
    const run=join(dir,'run'),schema=z.object({ready:z.boolean()}).strict();
    await workModel(run,'same input',schema,()=>{},undefined,LUNA); // Legacy cache checked only JSON shape.
    const validate=(value:{ready:boolean})=>{if(!value.ready)throw Error('WORK_READER_COVERAGE');};
    await writeFile(control,'{"ready":true}');
    assert.deepEqual(await workModel(run,'same input',schema,()=>{},validate,LUNA),{ready:true});
    await workModel(run,'same input',schema,()=>{},validate,LUNA);
    assert.equal((await readFile(calls,'utf8')).trim().split('\n').length,2);
    const saved=await readFile(join(run,'completed.json'),'utf8');
    await writeFile(control,'{"ready":false}');
    await assert.rejects(workModel(run,'different input',schema,()=>{},validate,LUNA),/WORK_READER_COVERAGE/);
    assert.equal(await readFile(join(run,'completed.json'),'utf8'),saved);
  }finally{process.env.PATH=oldPath;await rm(dir,{recursive:true,force:true});}
});
