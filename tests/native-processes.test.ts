import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('the concurrent Claude metadata observer is never classified as an unknown conversation writer',()=>{
  const helper=fileURLToPath(new URL('../scripts/native-processes.py',import.meta.url));
  const script=`import runpy,sys,json
read=runpy.run_path(sys.argv[1])['reads_metadata_only']
cases=[['claude','agents','--json'],['/bin/claude','--version'],['claude','--resume','11111111-1111-4111-8111-111111111111'],['claude'],['claude','-p','agents --json']]
print(json.dumps([read(args) for args in cases]))`;
  assert.deepEqual(JSON.parse(execFileSync('python3',['-B','-c',script,helper],{encoding:'utf8'})),[true,true,false,false,false]);
});
