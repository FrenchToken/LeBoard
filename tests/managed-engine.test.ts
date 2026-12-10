import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, readFileSync, statSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { externalEngine } from '../scripts/managed-engine.mjs';

test('a bundled engine is the default even when the T3 desktop installation is on PATH', () => {
  assert.equal(externalEngine({PATH:'/example/.t3/bin'}), false);
  assert.equal(externalEngine({T3_BASE_URL:'http://127.0.0.1:48000'}), true);
});

test('one engine per data directory; automatic pairing and clean stop', async t => {
  const temp=mkdtempSync(join(tmpdir(),'board-engine-test-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const pkg=join(temp,'node_modules','t3'), data=join(temp,'data');
  mkdirSync(join(pkg,'bin'),{recursive:true});mkdirSync(join(temp,'scripts'));
  writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'t3',version:'0.1.13'}));
  writeFileSync(join(temp,'package.json'),JSON.stringify({dependencies:{t3:'0.1.13'}}));
  cpSync(join(import.meta.dirname,'../scripts/managed-engine.mjs'),join(temp,'scripts/managed-engine.mjs'));
  writeFileSync(join(pkg,'bin/t3.mjs'), `
    import {createServer} from 'node:http';
    const args=process.argv.slice(2);
    if(args[0]==='--version') console.log('t3 v0.1.13');
    else if(args[0]==='auth') console.log('example-only');
    else if(args[0]==='serve') {
      createServer((req,res)=>{
        const authenticated=req.headers.authorization==='Bearer example-only';
        res.setHeader('content-type','application/json');
        res.end(JSON.stringify({authenticated,scopes:[],permissions:authenticated?['orchestration:read','orchestration:operate','diagnostics:read','providers:manage']:[]}));
      }).listen(Number(args[args.indexOf('--port')+1]),'127.0.0.1');
    }
  `);
  const manager=await import(pathToFileURL(join(temp,'scripts/managed-engine.mjs')).href);
  const first=await manager.startManagedEngine(data);
  try {
    assert.equal(statSync(first.tokenFile).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(first.tokenFile,'utf8'))['master-board-t3-chat'],'example-only');
    assert.equal(manager.engineStatus(data).origin, first.origin);
    await assert.rejects(manager.startManagedEngine(data), /Another Board/);
    assert.equal((await fetch(first.origin+'/api/auth/session')).status,200);
  } finally { await first.stop(); }
  assert.equal(existsSync(join(data,'chat-engine','running.json')),false);
  await assert.rejects(fetch(first.origin+'/api/auth/session'));
});
