import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const helper=fileURLToPath(new URL('../scripts/native-desktop.py',import.meta.url));
const id='11111111-1111-4111-8111-111111111111';

test('desktop navigation gets a real PTY for the fixed command and preserves CLI refusal',()=>{
  const folder=mkdtempSync(join(tmpdir(),'board-desktop-'));
  try{
    writeFileSync(join(folder,'claude'),`#!/usr/bin/env python3
import sys
assert sys.stdin.isatty() and sys.stdout.isatty() and sys.stderr.isatty()
assert sys.argv[1:] == ['--desktop', '--resume', '${id}']
print('Opening session ${id} in Claude Desktop', flush=True)
`,{mode:0o700});
    const env={...process.env,PATH:folder+':'+process.env.PATH};
    assert.match(execFileSync('python3',['-B',helper,id],{env,encoding:'utf8',timeout:5000}),/Opening session .* in Claude Desktop/);
    writeFileSync(join(folder,'claude'),`#!/usr/bin/env python3
import sys
print('Session is owned elsewhere', flush=True)
sys.exit(5)
`,{mode:0o700});
    const refused=spawnSync('python3',['-B',helper,id],{env,encoding:'utf8',timeout:5000});
    assert.equal(refused.status,5);assert.match(refused.stdout,/owned elsewhere/);
    assert.equal(spawnSync('python3',['-B',helper,'--continue'],{env,encoding:'utf8'}).status,2);
  }finally{rmSync(folder,{recursive:true,force:true});}
});
