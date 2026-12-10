import { writeReaderPolicy } from './reader-policy-fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { CalendarService } from '../server/calendar';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader, ReaderBatchSchema } from '../server/personal-reader';
import { calendarHash } from '../server/calendar-validation';
import { ReaderMessageV2Schema } from '../server/reader-source';
import { PersonalReaderJobs } from '../server/personal-reader-jobs';
import type { ReaderJobReceipt } from '../shared/personal-agents';

const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', at = '2026-10-26T08:00:00Z', text = 'Demo jeudi à 14 h.';
const source = { provider: 'claude' as const, sessionId, messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', messageIdKind: 'native' as const, sourcePosition: 0, at, messageIndex: 0 };
const item = { title: 'Demo', start: '2026-10-29', end: null, allDay: true, due: null, type: 'pro' as const, link: null };
const event = { kind: 'create' as const, quote: text, item, reminders: [] };
const message = { ...source, author: 'owner' as const, role: 'user' as const, text };

test('v2 source validation rejects invented hashes, incomplete identities and role/authorship mismatches', () => {
  assert.ok(ReaderMessageV2Schema.safeParse(message).success);
  assert.equal(ReaderMessageV2Schema.safeParse({ ...message, role: 'assistant' }).success, false);
  assert.equal(ReaderMessageV2Schema.safeParse({ ...message, messageId: undefined }).success, false);
  assert.equal(ReaderMessageV2Schema.safeParse({ ...message, provider: 'codex', messageIdKind: 'source-position-hash', messageId: 'invented' }).success, false);
  assert.ok(ReaderBatchSchema.safeParse({ batchId: 'old', messages: [{ provider: 'claude', sessionId, messageIndex: 0, at, author: 'owner', text }] }).success);
});

test('the Python exporter retains native IDs and the exact Codex byte-offset hash across batch boundaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'reader-v2-export-'));
  const program = `import contextlib,hashlib,importlib.util,json,pathlib,sqlite3,sys,types
root=pathlib.Path(sys.argv[1])
spec=importlib.util.spec_from_file_location('exporter','scripts/reader-export-batches.py'); e=importlib.util.module_from_spec(spec); spec.loader.exec_module(e)
provider='codex'; session='${sessionId}'; timestamp='${at}'
header=(json.dumps({'type':'session_meta','title':'é🙂'},ensure_ascii=False)+'\\n').encode()
raw={'type':'response_item','timestamp':timestamp,'payload':{'type':'message','role':'user','content':[{'type':'input_text','text':'${text}'}]}}
body=(json.dumps(raw,ensure_ascii=False)+'\\n').encode(); path=root/'source.jsonl'; path.write_bytes(header+body)
db=sqlite3.connect(':memory:'); db.row_factory=sqlite3.Row; db.execute('CREATE TABLE files(path,byte_offset,prefix_hash)'); db.execute('INSERT INTO files VALUES(?,?,?)',(str(path),len(header+body),hashlib.sha256(header+body).hexdigest()))
reader=types.SimpleNamespace(db=db,_open=lambda p:open(p,'rb'))
record={'timestamp':timestamp,'role':'user','author':'owner','text':'${text}','source_path':str(path),'line_number':2}
envelope=lambda r:(r['timestamp'],r['payload']['role'],r['payload']['content'],r['payload'].get('id'))
batch={'agent':provider,'session_id':session,'id':1}; records=e._identity.enrich_records(reader,batch,[record],envelope)
a=e.filtered_batch('producer',batch,records); b=e.filtered_batch('producer',{**batch,'id':2},records)
assert a['messages'][0]['messageId']==b['messages'][0]['messageId']
assert a['messages'][0]['messageIndex']==b['messages'][0]['messageIndex']==0
assert a['messages'][0]['sourcePosition']==len(header)
changed=body.replace('Demo'.encode(),'Fake'.encode()); path.write_bytes(header+changed)
try: e._identity.enrich_records(reader,batch,[record],envelope); raise AssertionError('must reject changed source')
except ValueError as error: assert str(error)=='READER_NATIVE_SOURCE_CHANGED'
native=e._identity.coordinates('claude',session,timestamp,'native-uuid',len(header)); assert native['messageId']=='native-uuid'
print(json.dumps({'message':a['messages'][0],'position':len(header)}))
`;
  try {
    const run = spawnSync('python3', ['-c', program, root], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    assert.equal(run.status, 0, run.stderr);
    const data = JSON.parse(run.stdout);
    assert.equal(data.message.messageId, `sha256:${calendarHash(['codex', sessionId, at, data.position])}`);
    assert.equal(data.message.role, 'user'); assert.equal(data.message.author, 'owner');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the Reader shares extraction IDs with the coordinator, records empty results, and never proposes from assistant or injected messages', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reader-v2-')), db = new BoardStore(':memory:');
  const agents = new PersonalAgentRuntime(db.db, [{ role: 'tutor', directory: root }], async () => { throw Error('disabled'); }, { enabled: false });
  const calendar = new CalendarService({ home: root, dataDir: root, port: 1234, demo: false, config: { sessionRoots: [] } }, db.db,
    { learning: async () => { throw Error('unused'); }, routines: async () => [], setTodayAction: async () => {} });
  let calls = 0;
  const reader = new PersonalReader(db.db, agents, async input => {
    calls++;
    const pending = input.calendarPending ?? [];
    assert.ok(!pending.some(s => s.messageId === 'assistant-id' || s.messageId === 'injected-id'));
    return { observations: [], calendar: pending.map(s => {
      const msg = input.batch.messages.find(m => m.messageId === s.messageId)!;
      const { author, role, text: _, ...source } = msg;
      return { source, events: msg.messageId === message.messageId ? [event] : [] };
    }) };
  });
  reader.setCalendar({ has: source => Boolean(calendar.extractions.find(source)), propose: async (m, events) => {
    calendar.extractions.extract({ ...m, conversationId: `claude:${sessionId}`, author: 'user', contentHash: calendarHash(m.text) }, m.text, events, 'reader');
  } });
  try {
    reader.register({ batchId: 'batch-one', messages: [message, { ...message, messageId: 'assistant-id', author: 'assistant', role: 'assistant' },
      { ...message, messageId: 'injected-id', author: 'injected', role: 'user' }, { ...message, messageId: 'empty-id', text: 'No appointment mentioned.' }] });
    await reader.consume('batch-one'); assert.equal(calendar.store.items().length, 1);
    assert.equal(calendar.extractions.find({ ...source, messageId: 'empty-id' })?.entries.length, 0);
    const identity = { ...source, conversationId: `claude:${sessionId}`, author: 'user' as const, contentHash: calendarHash(text) };
    assert.equal(calendar.extractions.extract(identity, text, [{ ...event, item: { ...item, title: 'Different interpretation' } }], 'coordinator').replayed, true);
    reader.register({ batchId: 'batch-two', messages: [{ ...message, messageIndex: 99 }] });
    await reader.consume('batch-two'); assert.equal(calendar.store.items().length, 1); assert.equal(calls, 2);
    const rejected = new PersonalReader(db.db, agents, async () => ({ observations: [], calendar: [{ source: { ...source, messageId: 'assistant-id' }, events: [event] }] }));
    rejected.setCalendar({ has: () => false, propose: async () => { throw Error('must not reach mutation'); } });
    rejected.register({ batchId: 'bad-role', messages: [{ ...message, messageId: 'assistant-id', author: 'assistant', role: 'assistant' }] });
    await assert.rejects(rejected.consume('bad-role'), /READER_INVALID_PROVENANCE/); await rejected.shutdown();
    const disabled = new PersonalReader(db.db, agents, async () => { throw Error('reader must stay disabled'); }, { allowExecution: false });
    disabled.register({ batchId: 'disabled', messages: [message] }); await assert.rejects(disabled.consume('disabled'), /READER_DISABLED/); await disabled.shutdown();
  } finally { await reader.shutdown(); await agents.shutdown(); await calendar.shutdown(); db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('v2 duplicate message IDs are rejected even at different batch indices', () => {
  const db = new BoardStore(':memory:'), agents = new PersonalAgentRuntime(db.db, [{ role: 'tutor', directory: '/synthetic' }], async () => { throw Error('disabled'); }, { enabled: false });
  const reader = new PersonalReader(db.db, agents, async () => { throw Error('must not run'); }, { allowExecution: false });
  try { assert.throws(() => reader.register({ batchId: randomUUID(), messages: [message, { ...message, messageIndex: 1 }] }), /READER_DUPLICATE_SOURCE/); }
  finally { db.close(); }
});

test('v2 observation citations use native identity and retain source-owned coordinates instead of model-supplied positions', async () => {
  const db = new BoardStore(':memory:'), agents = new PersonalAgentRuntime(db.db, [{ role: 'tutor', directory: '/synthetic' }], async () => { throw Error('disabled'); }, { enabled: false });
  const reader = new PersonalReader(db.db, agents, async () => ({ observations: [{ id: 'observation', nature: 'follow-up', text: 'Synthetic follow-up.',
    sources: [{ ...source, messageIndex: 99, sourcePosition: 999, at: '2026-10-26T09:00:00Z' }] }] }));
  try {
    reader.register({ batchId: 'canonical-source', messages: [message] });
    const receipt = await reader.consume('canonical-source');
    assert.deepEqual(receipt.observations?.[0].sources[0], source);
  } finally { await reader.shutdown(); await agents.shutdown(); db.close(); }
});

test('the private job loader consumes v2 packets and rejects native identity fields in legacy packets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reader-v2-loader-')), data = join(root, 'reader'), db = new BoardStore(':memory:');
  const agents = new PersonalAgentRuntime(db.db, [{ role: 'tutor', directory: root }], async () => { throw Error('disabled'); }, { enabled: false });
  let calls = 0;
  const reader = new PersonalReader(db.db, agents, async input => { calls++; assert.equal(input.batch.messages[0].messageId, source.messageId); return { observations: [] }; });
  const jobs = new PersonalReaderJobs(db.db, reader, { enabled: false, sourceRoot: join(root, 'unused'), dataDirectory: data, since: at });
  const workPolicy=writeReaderPolicy(data,[{provider:source.provider,sessionId:source.sessionId,state:'allowed',reason:null}]);
  Object.defineProperty(jobs, 'export', { value: async () => ({ schema: 'master-board.reader-export/1', status: 'complete', workPolicy, exportedBatches: 0, exportedMessages: 0, deferredBatches: 0, sourceErrors: 0 }) });
  const path = join(data, 'exports/v2', `${sessionId}-1.json`), packet = { schema: 'master-board.reader-batch/2', filterRevision: '76b8f4e542aedc66126c2a6c315605669297eec8', batch: { batchId: 'v2-loader', messages: [message] } };
  mkdirSync(join(data, 'exports/v2'), { recursive: true }); writeFileSync(path, JSON.stringify(packet));
  try {
    const accepted = await jobs.run('2026-10-26', 'manual') as ReaderJobReceipt;
    assert.equal(accepted.status, 'complete'); assert.equal(calls, 1); assert.equal(reader.receipt('v2-loader').state, 'delivered');
    writeFileSync(path, JSON.stringify({ ...packet, schema: 'master-board.reader-batch/1' }));
    const refused = await jobs.run('2026-10-27', 'manual') as ReaderJobReceipt;
    assert.equal(refused.status, 'partial'); assert.equal(refused.batchErrors?.[0].error, 'READER_FILTER_UNCONFIRMED'); assert.equal(calls, 1);
  } finally { await jobs.shutdown(); await agents.shutdown(); db.close(); rmSync(root, { recursive: true, force: true }); }
});
