import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { claudeDesktopLink } from '../server/terminal-host';

test('Claude transport helpers do not block unrelated roles; interactive and resume engines remain observed',()=>{
 const code=`import importlib.util,json
s=importlib.util.spec_from_file_location('native','scripts/native-processes.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
rows=[['claude','agents','--json'],['claude','daemon','run','--origin','transient'],['claude','attach','094ac400'],['claude'],['claude','--resume','11111111-1111-4111-8111-111111111111'],['claude','--print','agents'],['claude','attach','some-unqualified-value'],['claude','--session-id','11111111-1111-4111-8111-111111111111','attach']]
print(json.dumps([m.transport_only(a) for a in rows]))`;
 assert.deepEqual(JSON.parse(execFileSync('python3',['-c',code],{encoding:'utf8'})),[true,true,true,false,false,false,false,false]);
});

test('Claude app links distinguish an exact Desktop entry from an unowned CLI import',()=>{
 const native='11111111-1111-4111-8111-111111111111',desktop='local_22222222-2222-4222-8222-222222222222';
 assert.equal(claudeDesktopLink(native,desktop),'claude://code/continue?session='+desktop);
 assert.equal(claudeDesktopLink(native,null),'claude://resume?session='+native);
 assert.throws(()=>claudeDesktopLink(native,'local_ok&prompt=bad'),/NATIVE_DESKTOP_ID_INVALID/);
 assert.throws(()=>claudeDesktopLink('invalid',null),/NATIVE_ID_MISSING/);
});

test('a --fork-session process does not own the session it resumes, in both --resume forms',()=>{
 const A='4e1808f7-e4c4-4ef7-bf3b-34da02e0838f',B='eb946e1a-1111-4111-8111-111111111111';
 const code=`import importlib.util,json
s=importlib.util.spec_from_file_location('native','scripts/native-processes.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
rows=[['claude','--resume','${A}'],['claude','--resume=${A}'],['claude','-r','${A}'],
 ['claude','--resume','${A}','--fork-session'],['claude','--output-format','stream-json','--resume=${A}','--fork-session','--resume-session-at=a6b354dd-0000-4000-8000-000000000000'],
 ['claude','--resume=${A}','--fork-session','--session-id','${B}'],['claude','--fork-session','--resume','${A}','--session-id=${B}']]
print(json.dumps([m.owned_ids(a) for a in rows]))`;
 assert.deepEqual(JSON.parse(execFileSync('python3',['-c',code],{encoding:'utf8'})),[
  [[A],false],[[A],false],[[A],false],
  [[],true],[[],true],
  [[B],true],[[B],true]]);
});

// On 1-2/11 a background Claude resumed by file path was unnamed, and it stopped every chat and every wake for 12 hours.
test('a background process names its thread even by file path; its hosts own no thread',()=>{
 const id='094ac400-b5a0-46ca-a9e8-87fce805e7a9';
 const code=`import importlib.util,json
s=importlib.util.spec_from_file_location('native','scripts/native-processes.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
path='/tmp/regie-home/x/.claude/projects/-Users-x-a/${id}.jsonl'
print(json.dumps({'path':m.owned_ids(['claude','--resume',path,'--name','Atlas'])[0],'equals':m.owned_ids(['claude','--resume='+path])[0],'plain':m.owned_ids(['claude','--resume','${id}'])[0],'name':m.owned_ids(['claude','--resume','Atlas telemetry'])[0],
 'hosts':[m.transport_only(a) for a in (['claude','--bg-pty-host','/tmp/x.sock','77','24','--','claude','--resume',path],['claude','bg-spare','--bg-spare','/tmp/x.sock'],['claude','--resume',path])]}))`;
 assert.deepEqual(JSON.parse(execFileSync('python3',['-c',code],{encoding:'utf8'})),{path:[id],equals:[id],plain:[id],name:[],hosts:[true,true,false]});
});
