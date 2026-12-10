import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { z } from 'zod';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader, type ReaderModelInput } from '../server/personal-reader';
import { ReaderMessageV2Schema, readerPartsProblem } from '../server/reader-source';
import { readerPrompt } from '../server/reader-native';
import { readerExportHeld, readerExportProblems, readerExportSummary, readerProblemReason } from '../server/personal-reader-jobs';
import type { FilteredReaderBatch, ReaderJobReceipt } from '../shared/personal-agents';

// 17 Nov, incident 8cc83625: 30 batches stayed deferred at every pass (READER_MESSAGE_UNSUPPORTED) because one
// message was over 24,000 characters. The exporter now sends such a message in ordered parts. Generic text only.
const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
type Rec = { author: 'owner' | 'assistant'; text: string };
const paragraphs = (chars: number, topic: string) => {
  let text = '', n = 0;
  while (text.length < chars) text += `${n ? '\n\n' : ''}Paragraph ${++n} on ${topic}. ` + 'A build step reads its inputs, writes one layer and records a digest. '.repeat(13);
  return text.slice(0, chars);
};

/** The pinned Reader replaced by a fake that keeps pending batches in its own SQLite state, as the real one does. */
const EXPORTER = `import contextlib, hashlib, importlib.util, json, pathlib, sqlite3, sys, types
root = pathlib.Path(sys.argv[1]); batches = json.loads((root / 'input.json').read_text())
source = root / 'source'; source.mkdir(exist_ok=True); data = root / 'data'
spec = importlib.util.spec_from_file_location('exporter', 'scripts/reader-export-batches.py'); adapter = importlib.util.module_from_spec(spec); spec.loader.exec_module(adapter)
adapter._policy.work_reader = lambda module: module.Reader
adapter.subprocess.run = lambda args, **kw: types.SimpleNamespace(stdout=adapter.PIN if 'rev-parse' in args else '')
SESSION = '${SESSION}'
class Reader:
    def __init__(self, state_path, **kw):
        fresh = not state_path.exists()
        state_path.parent.mkdir(parents=True, exist_ok=True); self.db = sqlite3.connect(state_path); self.db.row_factory = sqlite3.Row; self._agora_policy_complete = True
        if not fresh:
            return
        self.db.executescript("CREATE TABLE batches(id INTEGER,agent TEXT,session_id TEXT,status TEXT);CREATE TABLE batch_records(batch_id INTEGER,position INTEGER,timestamp TEXT,role TEXT,author TEXT,text TEXT,source_path TEXT,line_number INTEGER);CREATE TABLE files(path TEXT,byte_offset INTEGER,prefix_hash TEXT);")
        native = source / 'native.jsonl'; lines = []; line = 0
        for batch_id, records in enumerate(batches, 1):
            self.db.execute('INSERT INTO batches VALUES(?,?,?,?)', (batch_id, 'claude', SESSION, 'pending'))
            for position, record in enumerate(records):
                line += 1; role = 'user' if record['author'] == 'owner' else 'assistant'; at = '2026-11-16T10:%02d:00Z' % (line % 60)
                lines.append(json.dumps({'uuid': '00000000-0000-4000-8000-%012d' % line, 'timestamp': at, 'message': {'role': role, 'content': record['text']}}) + '\\n')
                self.db.execute('INSERT INTO batch_records VALUES(?,?,?,?,?,?,?,?)', (batch_id, position, at, role, record['author'], record['text'], str(native), line))
        payload = ''.join(lines).encode(); native.write_bytes(payload)
        self.db.execute('INSERT INTO files VALUES(?,?,?)', (str(native), len(payload), hashlib.sha256(payload).hexdigest())); self.db.commit()
    def __enter__(self): return self
    def __exit__(self, *args): self.db.close()
    def state_lock(self): return contextlib.nullcontext()
    def _transaction(self): return contextlib.nullcontext()
    def _read_private_ids(self): return []
    def _recheck_pending_privacy(self, **kw): pass
    def read_work_pass(self): return types.SimpleNamespace(files=1, queued_records=0, errors=0), False
    def work_policy(self): return {'schema': 'master-board.reader-work-policy/1', 'revision': 'work-sessions/2', 'generatedAt': '2026-11-17T02:00:00Z', 'sessions': [{'provider': 'claude', 'sessionId': SESSION, 'state': 'allowed', 'reason': None}]}
    def exclusion_counts(self): return {'agora': 0, 'managed_role': 0}
    def _open(self, path): return open(path, 'rb')
    def _batch_exportable(self, n): return True
    def acknowledge_batch(self, n):
        self.db.execute("UPDATE batches SET status='done' WHERE id=?", (n,)); self.db.execute('DELETE FROM batch_records WHERE batch_id=?', (n,)); self.db.commit()
    def file_states(self): return []
sys.modules['conversation_reader'] = types.SimpleNamespace(Reader=Reader, ReadError=OSError, _envelope=lambda r: (r['timestamp'], r['message']['role'], r['message']['content'], r['uuid']))
sys.argv = ['exporter', '--source', str(source), '--data', str(data), '--since', '2026-11-01T00:00:00Z']
assert adapter.main() == 0
with contextlib.closing(sqlite3.connect(data / 'source.sqlite3')) as db:
    print(json.dumps({'pending': [r[0] for r in db.execute("SELECT id FROM batches WHERE status='pending' ORDER BY id")]}), file=sys.stderr)
`;

function fixture(batches: Rec[][]) {
  const root = mkdtempSync(join(tmpdir(), 'reader-long-'));
  writeFileSync(join(root, 'input.json'), JSON.stringify(batches));
  const pass = () => {
    const run = spawnSync('python3', ['-c', EXPORTER, root], { encoding: 'utf8', maxBuffer: 64_000_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    assert.equal(run.status, 0, run.stderr);
    const pending = JSON.parse(run.stderr.trim().split('\n').at(-1)!).pending as number[];
    return { summary: readerExportSummary(run.stdout, run.status), pending };
  };
  // Sorted as PersonalReaderJobs reads them.
  const exports = () => readdirSync(join(root, 'data/exports/v2')).filter(f => /^[a-f0-9-]+-\d+\.json$/.test(f)).sort()
    .map(file => ({ file, batch: JSON.parse(readFileSync(join(root, 'data/exports/v2', file), 'utf8')).batch as FilteredReaderBatch }));
  return { root, pass, exports, close: () => rmSync(root, { recursive: true, force: true }) };
}

function board() {
  const root = mkdtempSync(join(tmpdir(), 'reader-long-board-')), db = new BoardStore(':memory:');
  const agents = new PersonalAgentRuntime(db.db, [{ role: 'tutor', directory: root }], async () => { throw Error('No real model call'); }, { enabled: false });
  const calls: ReaderModelInput[] = [];
  const reader = new PersonalReader(db.db, agents, async input => { calls.push(input); return { observations: [] }; });
  return { db, agents, reader, calls, close: async () => { await reader.shutdown(); await agents.shutdown(); db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('17 Nov: a batch deferred for a 60,000-character message is read at the next pass, in 3 ordered parts that join to the exact text', async () => {
  const long = paragraphs(60_000, 'image layers'), f = fixture([[{ author: 'owner', text: 'Explain the build cache.' }, { author: 'assistant', text: long }]]), b = board();
  try {
    // The state a pass before the fix left: the exporter deferred the batch, so the pinned Reader still holds it as pending.
    assert.ok(long.length > 24_000, 'the old exporter deferred this batch with READER_MESSAGE_UNSUPPORTED');
    const { summary, pending } = f.pass();
    assert.equal(summary.status, 'complete'); assert.equal(summary.deferredBatches, 0); assert.deepEqual(pending, [], 'read and acknowledged, with no manual step');
    const [only, ...rest] = f.exports(); assert.equal(rest.length, 0, 'the parts fit in one batch, so they stay in it');
    const messages = z.array(ReaderMessageV2Schema).parse(only.batch.messages);
    const parts = messages.filter(m => m.part);
    assert.deepEqual(parts.map(m => m.part), [{ index: 1, count: 3 }, { index: 2, count: 3 }, { index: 3, count: 3 }]);
    assert.equal(parts.map(m => m.text).join(''), long, 'every character, in order');
    assert.ok(parts.every(m => m.text.length <= 24_000 && m.messageId === parts[0].messageId && m.messageIndex === 1));
    assert.ok(parts.slice(0, -1).every(m => m.text.endsWith('\n\n')), 'each cut is at a paragraph boundary');
    // The Board registers it and the Reader gets every part, in order, with its label.
    b.reader.register(only.batch); assert.equal((await b.reader.consume(only.batch.batchId)).state, 'delivered');
    assert.equal(b.calls[0].batch.messages.filter(m => m.part).map(m => m.text).join(''), long);
    const prompt = readerPrompt(b.calls[0]);
    const labels = ['[message 1, part 1 of 3]', '[message 1, part 2 of 3]', '[message 1, part 3 of 3]'].map(label => prompt.indexOf(label));
    assert.ok(labels.every((at, i) => at > 0 && (i === 0 || at > labels[i - 1])), 'each part is labelled, in order');
    // A second pass finds nothing left to export.
    assert.equal(f.pass().summary.exportedBatches, 0);
  } finally { f.close(); await b.close(); }
});

test('a 250,000-character message is deferred with READER_MESSAGE_TOO_LONG and a plain reason; the rest of its batch is read', async () => {
  const f = fixture([[{ author: 'owner', text: 'First question about caching.' }, { author: 'assistant', text: 'y'.repeat(250_000) }, { author: 'owner', text: 'Second question about layers.' }]]), b = board();
  try {
    const { summary, pending } = f.pass();
    assert.deepEqual(summary.deferredCauses, [{ code: 'READER_MESSAGE_TOO_LONG', count: 1 }]);
    assert.deepEqual(pending, [1], 'the batch stays deferred in the pinned Reader');
    const [only, ...rest] = f.exports(); assert.equal(rest.length, 0);
    assert.deepEqual(only.batch.messages.map(m => [m.messageIndex, m.text]), [[0, 'First question about caching.'], [2, 'Second question about layers.']]);
    b.reader.register(only.batch); assert.equal((await b.reader.consume(only.batch.batchId)).state, 'delivered');
    // Held by design, like a privacy hold: it does not make the pass partial, and the reason says what happened.
    assert.equal(summary.status, 'complete'); assert.equal(readerExportProblems(summary), false);
    assert.deepEqual(readerExportHeld(summary), { deferredBatches: 0, unclassifiedSources: 0, tooLongBatches: 1 });
    const receipt: ReaderJobReceipt = { id: '2026-11-18', trigger: 'night', status: 'complete', startedAt: '2026-11-18T02:00:00Z', exported: summary };
    assert.equal(readerProblemReason(receipt), '1 batch keeps a message over 200,000 characters: the rest is read, that message is not (READER_MESSAGE_TOO_LONG).');
    // The next pass rewrites the same export without conflict and sends nothing new.
    const next = f.pass(); assert.equal(next.summary.exportedBatches, 0); assert.deepEqual(next.summary.deferredCauses, [{ code: 'READER_MESSAGE_TOO_LONG', count: 1 }]);
    assert.equal(b.reader.register(f.exports()[0].batch).state, 'delivered');
  } finally { f.close(); await b.close(); }
});

test('parts that do not fit in one batch go in order into consecutive batches; a message that fits keeps its parts together', async () => {
  const huge = paragraphs(190_000, 'cache keys'), a = paragraphs(100_000, 'base images'), c = paragraphs(100_000, 'build stages');
  const f = fixture([[{ author: 'owner', text: 'Start.' }, { author: 'assistant', text: huge }, { author: 'owner', text: 'End.' }], [{ author: 'assistant', text: a }, { author: 'assistant', text: c }]]), b = board();
  try {
    const { summary, pending } = f.pass();
    assert.equal(summary.status, 'complete'); assert.deepEqual(pending, []);
    const files = f.exports();
    const first = files.filter(e => e.batch.batchId.includes(':v2:1:')), second = files.filter(e => e.batch.batchId.includes(':v2:2:'));
    // The 190,000-character message can never fit in one batch: it starts in the first batch and goes on in the next.
    assert.deepEqual(first.map(e => e.batch.batchId.split(':').at(-1)), ['1-of-2', '2-of-2']);
    assert.deepEqual(second.map(e => e.batch.batchId.split(':').at(-1)), ['1-of-2', '2-of-2']);
    // Across consecutive batches, the parts of the 190,000-character message stay in order and join to the exact text.
    const all = first.flatMap(e => e.batch.messages);
    assert.equal(all.filter(m => m.messageIndex === 1).map(m => m.text).join(''), huge);
    assert.deepEqual(all.filter(m => m.messageIndex === 1).map(m => m.part!.index), Array.from({ length: all.filter(m => m.messageIndex === 1).length }, (_, i) => i + 1));
    assert.deepEqual([all[0].text, all.at(-1)!.text], ['Start.', 'End.']);
    // Each 100,000-character message fits in one batch, so its parts are not spread over two.
    for (const e of second) assert.equal(new Set(e.batch.messages.map(m => m.messageIndex)).size, 1);
    assert.equal(second[0].batch.messages.map(m => m.text).join(''), a); assert.equal(second[1].batch.messages.map(m => m.text).join(''), c);
    for (const e of files) {
      assert.ok(JSON.stringify(e.batch).length <= 180_000);
      b.reader.register(e.batch); assert.equal((await b.reader.consume(e.batch.batchId)).state, 'delivered');
    }
    assert.equal(b.calls.length, 4);
  } finally { f.close(); await b.close(); }
});

test('a part ends at a paragraph break, else a line break, else at the limit, and counts characters as JavaScript does', () => {
  const program = `import importlib.util, json
spec = importlib.util.spec_from_file_location('exporter', 'scripts/reader-export-batches.py'); e = importlib.util.module_from_spec(spec); spec.loader.exec_module(e)
cases = {'lines': ('Line of a build log.\\n' * 2000), 'none': 'a' * 50000, 'astral': '\\U0001F642' * 13000,
         'early-paragraph': 'b' * 1000 + '\\n\\n' + ('c' * 99 + '\\n') * 300}
print(json.dumps({name: e.message_parts(text) for name, text in cases.items()}))`;
  const run = spawnSync('python3', ['-c', program], { encoding: 'utf8', maxBuffer: 16_000_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(run.status, 0, run.stderr);
  const parts = JSON.parse(run.stdout) as Record<string, string[]>;
  assert.equal(parts.lines.join(''), 'Line of a build log.\n'.repeat(2000)); assert.ok(parts.lines.slice(0, -1).every(p => p.endsWith('\n')));
  assert.deepEqual(parts.none.map(p => p.length), [24_000, 24_000, 2_000]);
  assert.equal(parts.astral.join(''), '\u{1F642}'.repeat(13_000)); assert.ok(parts.astral.every(p => p.length <= 24_000 && !/^[\uDC00-\uDFFF]/.test(p)), 'no part over the limit, no character cut in two');
  assert.ok(parts['early-paragraph'][0].endsWith('c\n') && parts['early-paragraph'][0].length > 12_000, 'a paragraph break in the first half is not used');
});

test('the Board accepts ordered parts only, and a long message from Owner reaches the calendar whole', async () => {
  const at = '2026-11-16T10:00:00Z', base = { provider: 'claude' as const, sessionId: SESSION, messageId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', messageIdKind: 'native' as const, sourcePosition: 0, at, messageIndex: 0, author: 'owner' as const, role: 'user' as const };
  const part = (index: number, count: number, text: string) => ({ ...base, part: { index, count }, text });
  const other = { ...base, messageId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', messageIndex: 1, text: 'Short note.' };
  assert.equal(readerPartsProblem([part(1, 2, 'a'), part(2, 2, 'b'), other]), null);
  assert.equal(readerPartsProblem([part(2, 3, 'b'), part(3, 3, 'c'), other]), null, 'a batch may start with the next part of a message');
  assert.equal(readerPartsProblem([other, part(1, 3, 'a'), part(2, 3, 'b')]), null, 'and end before its last part');
  for (const invalid of [[part(2, 2, 'b'), part(1, 2, 'a')], [part(1, 3, 'a'), part(3, 3, 'c')], [part(1, 2, 'a'), other, part(2, 2, 'b')], [{ ...base, text: 'whole' }, part(1, 2, 'a'), part(2, 2, 'b')]])
    assert.equal(readerPartsProblem(invalid), 'READER_MESSAGE_PARTS_INVALID');
  assert.equal(readerPartsProblem([other, other]), 'READER_DUPLICATE_SOURCE');
  const b = board();
  try {
    assert.throws(() => b.reader.register({ batchId: 'gap', messages: [part(1, 3, 'a'), part(3, 3, 'c')] }), /READER_MESSAGE_PARTS_INVALID/);
    // The appointment is in the second part. The calendar gets the whole message once, and the citation names the message.
    const first = 'Notes on the release plan.\n\n' + 'x'.repeat(20_000) + '\n\n', second = 'Demo on Thursday at 14:00.';
    const proposed: { text: string; part?: unknown }[] = [];
    let pending: unknown[] = [];
    const reader = new PersonalReader(b.db.db, b.agents, async input => {
      pending = input.calendarPending ?? [];
      const cited = input.batch.messages.find(m => m.part?.index === 2)!, { author: _a, role: _r, text: _t, ...source } = cited;
      return { observations: [{ id: 'one', nature: 'explanation', text: 'Synthetic observation.', sources: [{ ...source, label: '[message 0, part 2 of 2]' }] }],
        calendar: [{ source, events: [{ kind: 'create', quote: second, item: { title: 'Demo', start: '2026-11-19', end: null, allDay: true, due: null, type: 'pro', link: null }, reminders: [] }] }] };
    });
    reader.setCalendar({ has: () => false, propose: async message => { proposed.push(message); } });
    reader.register({ batchId: 'whole', messages: [part(1, 2, first), part(2, 2, second)] });
    const receipt = await reader.consume('whole');
    assert.equal(receipt.state, 'delivered'); assert.equal(pending.length, 1);
    assert.equal(proposed.length, 1); assert.equal(proposed[0].text, first + second); assert.equal(proposed[0].part, undefined);
    assert.deepEqual(Object.keys(receipt.observations![0].sources[0]).sort(), ['at', 'messageId', 'messageIdKind', 'messageIndex', 'provider', 'sessionId', 'sourcePosition']);
    await reader.shutdown();
  } finally { await b.close(); }
});
