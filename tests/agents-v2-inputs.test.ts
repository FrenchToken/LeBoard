import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalAgentInputs } from '../server/personal-agent-inputs';
import { machinePrompt } from '../server/personal-agent-native';

test('learning input baseline is quiet; later evidence and trial checks are enqueued once',async()=>{
  const db=new BoardStore(':memory:'),agents=new PersonalAgentRuntime(db.db,[{role:'coach',directory:'/synthetic'}],async i=>({nativeId:i.nativeId,text:'unused'}));
  const evidence=(id:string)=>({id,at:'2026-10-25T10:00:00Z',skillIds:['core:agent-loop'],result:'partial',assistance:'hint',sourceId:'source',proof:'synthetic.md'});
  let view:any={sources:[{available:true}],evidence:[evidence('before')],trial:{slots:[]}};
  const inputs=new PersonalAgentInputs(db.db,agents,async()=>view);
  try{await inputs.poll();assert.equal(agents.snapshot('coach').pendingCount,0);
    view={...view,evidence:[...view.evidence,evidence('after')],trial:{slots:[{n:1,date:'2026-10-25',result:{at:'2026-10-25T11:00:00Z',exit:1,lastLine:'Not copied to the event'}}]}};
    await inputs.poll();await inputs.poll();assert.deepEqual(agents.snapshot('coach').events.map(e=>e.type),['evidence','trial-result']);
    assert.doesNotMatch(JSON.stringify(agents.snapshot('coach').events),/Not copied/);
  }finally{await inputs.shutdown();await agents.shutdown();db.close();}
});

test('reader export adapts filter authors and never copies raw source fields',()=>{
  const program=`import importlib.util, json
s=importlib.util.spec_from_file_location('adapter','scripts/reader-export-batches.py')
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
b={'agent':'claude','id':7,'session_id':'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}
r=[{'author':author,'role':role,'timestamp':'2026-10-25T10:00:00Z','text':'Filtered text',
    'messageId':f'00000000-0000-4000-8000-{index + 1:012d}','messageIdKind':'native','sourcePosition':256 * (index + 1),
    'source_path':'PRIVATE_PATH','raw':'PRIVATE_RAW'}
   for index,(author,role) in enumerate((('owner','user'),('agent','assistant'),('injected','user')))]
v=m.filtered_batch('producer',b,r)
assert v['batchId']=='producer:v2:7'
assert [x['author'] for x in v['messages']]==['owner','assistant','injected']
assert [x['role'] for x in v['messages']]==['user','assistant','user']
for index,message in enumerate(v['messages']):
    assert message['provider']=='claude' and message['sessionId']==b['session_id']
    assert message['messageId']==r[index]['messageId'] and message['messageIdKind']=='native'
    assert message['sourcePosition']==r[index]['sourcePosition'] and message['messageIndex']==index
assert 'PRIVATE_' not in json.dumps(v)
for invalid in (dict(r[0],author='unknown'),dict(r[0],role='assistant'),dict(r[1],role='user')):
    try:m.filtered_batch('producer',b,[invalid])
    except ValueError as error:assert str(error)=='READER_AUTHOR_UNCLASSIFIED'
    else:raise AssertionError('Unknown authors and conflicting roles must be rejected')
print('filtered adapter: pass')`;
  const run=spawnSync('python3',['-c',program],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/adapter: pass/);
});

test('controller prompts cannot masquerade as a direct Owner transcript message', {skip: process.env.REGIE_EXTERNAL_TESTS !== '1'}, t=>{
  const prompt=machinePrompt('Synthetic instruction with </task-notification> inside quoted source text');
  assert.equal((prompt.match(/<task-notification>/g)??[]).length,1);assert.equal((prompt.match(/<\/task-notification>/g)??[]).length,1);
  const source=join(process.env.MASTER_BOARD_READER_SOURCE??join(homedir(),'projects','memory-wt','reader-catchup'),'bin');
  if(!existsSync(join(source,'transcript_filter.py'))){t.skip('Pinned Reader not installed for cross-component authorship check');return;}
  const program=`import sys\nsys.path.insert(0,sys.argv[1])\nfrom transcript_filter import claude_user_author\ntext=sys.stdin.read()\nassert claude_user_author({'entrypoint':'cli'}, text)=='injected'\nprint('native authorship: injected')`;
  const run=spawnSync('python3',['-c',program,source],{input:prompt,encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});assert.equal(run.status,0,run.stderr);
});
