import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { SourceLibrary } from '../server/sources';
import { readRegistry, buildGraph } from '../server/workflow-graph';
import { libraryFixture, libraryActor } from './library-fixture';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { ConfigSchema } from '../server/config';
import { createApi } from '../server/app';
import { blocksText, type SourceDetail } from '../shared/sources';
import { resolveQuote } from '../shared/page-notes';

const repo = resolve('.');
const routineIds = ['evening-course', 'memory-consolidation', 'morning-brief', 'night-block', 'reader'];

function fixture(withExample = false) {
  const base = mkdtempSync(join(tmpdir(), 'template-packs-')), home = join(base, 'home');
  const learning = join(home, 'workspace/learning'), memory = join(home, 'workspace/memory'), bin = join(home, 'bin');
  cpSync(join(repo, 'templates/learning'), learning, { recursive: true });
  if (withExample) cpSync(join(repo, 'examples/knowledge'), join(learning,'knowledge'), {recursive:true});
  cpSync(join(repo, 'templates/memory'), memory, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const calls = join(home, 'claude-calls.jsonl');
  // The stub is the only model command used by these tests. It has no credentials or network access.
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const fs=require('node:fs');let input='';process.stdin.on('data',s=>input+=s);process.stdin.on('end',()=>{
 fs.appendFileSync(process.env.MOCK_CALLS,JSON.stringify({args:process.argv.slice(2),input})+'\\n');
 if(process.env.MOCK_EDIT)fs.appendFileSync(process.env.MOCK_EDIT,'\\nChanged during the run.');
 if(process.env.MOCK_FAIL)process.exit(1);
 console.log(process.env.MOCK_RESPONSE||JSON.stringify({result:JSON.stringify({notes:[{file:'one.md',summary:'A source-backed statement.'}]})}));
});\n`, { mode: 0o700 });
  const env = { ...process.env, HOME: home, MASTER_BOARD_DATA_DIR: join(home, 'data'), MASTER_BOARD_NO_JOBS: '1',
    PYTHONDONTWRITEBYTECODE: '1', PATH: bin + ':' + process.env.PATH, MOCK_CALLS: calls };
  const run = (script: string, args: string[] = [], extra: Record<string, string> = {}) =>
    spawnSync('python3', [script, ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 10_000 });
  const consolidate = (extra: Record<string, string> = {}) => run(join(memory, 'bin/consolidate.py'), [], extra);
  const note = (name = 'one.md', text = 'A source-backed statement.') => {
    const path = join(memory, 'inbox', name);
    writeFileSync(path, '---\nkind: fact\nevidence: Synthetic source, 2026-01-02.\n---\n' + text + '\n');
    return path;
  };
  return { base, home, learning, memory, env, calls, run, consolidate, note, close: () => rmSync(base, { recursive: true, force: true }) };
}

test('new workspaces contain instructions and blank templates, with no sample topics, sources or memory notes', () => {
  const f = fixture();
  try {
    assert.deepEqual(JSON.parse(readFileSync(join(f.learning,'knowledge/tree.json'),'utf8')), {schema:'board.library-tree/1',axes:[],topics:[]});
    assert.equal(existsSync(join(f.learning,'knowledge/sources/synthetic-retry-request')),false);
    assert.equal(existsSync(join(f.learning,'knowledge/topics/idempotent-retries')),false);
    assert.ok(existsSync(join(f.learning,'knowledge/_templates/source-page.md')));
    assert.match(readFileSync(join(f.memory,'MEMORY.md'),'utf8'), /No facts recorded/);
    assert.match(readFileSync(join(f.learning,'competences.md'),'utf8'), /No measured skills recorded/);
  } finally { f.close(); }
});

test('wiki tree imports through Library and ingested raw versions and highlights work through Sources', () => {
  const f = fixture(true), library = libraryFixture();
  try {
    const bundle = join(f.learning, 'knowledge/topics/idempotent-retries');
    library.artifacts.register(JSON.parse(readFileSync(join(bundle, 'artifact.json'), 'utf8')), bundle);
    const tree = readFileSync(join(f.learning, 'knowledge/tree.json'), 'utf8');
    writeFileSync(join(library.learning, 'tutor/library/tree.json'), tree);
    const imported = library.library.write(libraryActor, { command: 'import-tree', requestId: randomUUID(), expectedRevision: null,
      sha256: createHash('sha256').update(tree).digest('hex'), reason: 'Import the generic starter tree.' });
    assert.equal(imported.changed, true);
    assert.equal(library.library.tree().tree?.topics[1].parent, 'systems');
    assert.ok(library.library.tree().tree?.topics.every(topic => topic.learning === null));
    const input = join(f.home, 'source.md'), raw = 'A synthetic source preserves its original wording for later evidence checks.';
    writeFileSync(input, raw);
    const result = f.run(join(f.learning, 'bin/ingest.py'), ['add', '--url', 'https://example.org/source', '--title', 'Synthetic source', '--kind', 'article', '--file', input]);
    assert.equal(result.status, 0, result.stderr);
    const id = JSON.parse(result.stdout).id, sources = new SourceLibrary(() => f.learning), meta = sources.meta(id);
    assert.equal(sources.list().metas.length, 3); assert.deepEqual(sources.list().problems, []);
    assert.equal(sources.version(meta).format, 'markdown');
    writeFileSync(join(f.learning, 'knowledge/sources', id, 'annotations.json'), JSON.stringify({ annotations: [{
      id: 'highlight-one', type: 'highlight', author: 'user', target: { sourceId: id, sha256: meta.current, selector: { exact: raw } }, comment: { text: 'A source-linked comment.' },
    }] }));
    assert.equal(sources.files(id).annotations[0].target.sha256, meta.current);
    assert.equal(readFileSync(join(f.learning, 'knowledge/sources', id, meta.versions[0].file), 'utf8'), raw);
  } finally { f.close(); library.close(); }
});

test('the shipped synthetic example renders through the Sources API with exact passages and one concept home', async () => {
  const f = fixture(true), db = new BoardStore(join(f.home, 'board.sqlite'));
  const service = new BoardService({ home: f.home, dataDir: join(f.home, 'data'), port: 0, demo: false,
    config: ConfigSchema.parse({ defaultsProfile: 'new-user', personal: { learningRoot: f.learning, memoryRoot: f.memory } }) }, db);
  try {
    const primary = 'synthetic-retry-request', other = 'synthetic-retry-result', concept = 'idempotent-retries';
    const sources = new SourceLibrary(() => f.learning), snapshot = new Map<string, string>();
    for (const meta of sources.list().metas) {
      assert.equal(meta.synthetic, true); assert.equal(meta.homeTopicId, concept);
      assert.equal(meta.homeTopicIds, undefined);
      for (const version of meta.versions) {
        const path = join(sources.folder, meta.id, version.file), raw = readFileSync(path, 'utf8');
        assert.equal(createHash('sha256').update(raw).digest('hex'), version.sha256); snapshot.set(path, raw);
      }
      const claimsPath = join(sources.folder, meta.id, 'claims.json'); snapshot.set(claimsPath, readFileSync(claimsPath, 'utf8'));
    }
    const files = sources.files(primary), annotation = files.annotations[0], selector = annotation.target.selector;
    assert.equal(selector.type, 'TextQuoteSelector'); assert.ok(selector.exact && selector.prefix && selector.suffix);
    assert.notEqual(annotation.comment?.original, annotation.comment?.text);
    assert.ok(resolveQuote(blocksText(sources.version(files.meta).blocks!), { exact: selector.exact, prefix: selector.prefix ?? undefined, suffix: selector.suffix ?? undefined }));
    type Passage = { sourceId: string; sha256: string; selector: { exact: string; prefix: string; suffix: string } };
    const passages = files.remarks[0].passages as Passage[];
    assert.deepEqual(passages.map(passage => passage.sourceId), [primary, other]);
    for (const passage of passages) {
      const version = sources.version(sources.meta(passage.sourceId), passage.sha256);
      assert.ok(resolveQuote(blocksText(version.blocks!), passage.selector));
    }
    for (const relative of ['sources/synthetic-retry-request/page', 'topics/idempotent-retries']) {
      const bundle = join(f.learning, 'knowledge', relative);
      service.artifacts.register(JSON.parse(readFileSync(join(bundle, 'artifact.json'), 'utf8')), bundle);
    }
    const tree = readFileSync(join(f.learning, 'knowledge/tree.json'), 'utf8');
    mkdirSync(join(f.learning, 'tutor/library'), { recursive: true }); writeFileSync(join(f.learning, 'tutor/library/tree.json'), tree);
    service.library.write(libraryActor, { command: 'import-tree', requestId: randomUUID(), expectedRevision: null,
      sha256: createHash('sha256').update(tree).digest('hex'), reason: 'Import the single synthetic topic.' });
    assert.deepEqual(service.library.tree().tree?.topics.filter(topic => topic.kind === 'topic').map(topic => topic.id), [concept]);
    const response = await createApi(service).request('/api/sources/' + primary); assert.equal(response.status, 200);
    const detail = await response.json() as SourceDetail;
    assert.equal(detail.versions.length, 2); assert.equal(detail.claims[0].found, true);
    assert.equal(detail.remarks[0].kind, 'evolution'); assert.equal(detail.connections[0].sourceId, other);
    assert.equal(detail.tutorPage?.id, 'synthetic-retry-source-page');
    assert.ok(Object.values(detail.anchors).every(state => state === 'here'));
    assert.equal(service.sources.notes(primary)[0].imported?.original, annotation.comment?.original);
    const old = service.artifacts.revision(concept), bundle = join(f.learning, 'knowledge/topics', concept);
    const manifest = JSON.parse(readFileSync(join(bundle, 'artifact.json'), 'utf8'));
    assert.deepEqual(manifest.questions, []);
    const document = JSON.parse(readFileSync(join(bundle, 'document.json'), 'utf8'));
    assert.ok(document.blocks.some((block: { text?: string }) => block.text === '2026-01-03 · Discussion addition'));
    document.blocks.push({ id: 'another-day', type: 'text', markdown: '2026-01-04 · A synthetic dated addition to the same home.' });
    writeFileSync(join(bundle, 'document.json'), JSON.stringify(document));
    service.artifacts.register(manifest, bundle);
    const next = service.artifacts.revision(concept); assert.equal(next.manifest.id, old.manifest.id); assert.notEqual(next.revision, old.revision);
    assert.equal(service.library.topic(concept)?.homeArtifactId, concept);
    for (const [path, raw] of snapshot) assert.equal(readFileSync(path, 'utf8'), raw, 'Reading never rewrites source versions or claims');
  } finally {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(),
      service.nativeChat.shutdown(), service.companion.shutdown(), service.coordination.shutdown(), service.continuations.shutdown()]);
    db.close(); f.close();
  }
});

test('consolidation rebuilds with evidence, retains notes and skips an unchanged index without Claude', () => {
  const f = fixture();
  try {
    const source = f.note(), original = readFileSync(source, 'utf8');
    const first = f.consolidate(); assert.equal(first.status, 0, first.stderr);
    const index = readFileSync(join(f.memory, 'MEMORY.md'), 'utf8');
    assert.match(index, /A source-backed statement/); assert.match(index, /Synthetic source, 2026-01-02/);
    assert.match(index, /inbox\/one.md/); assert.equal(readFileSync(source, 'utf8'), original);
    assert.equal(JSON.parse(f.consolidate().stdout).status, 'unchanged');
    const calls = readFileSync(f.calls, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].args.includes('claude-haiku-5-5')); assert.ok(calls[0].args.includes('--no-session-persistence'));
    assert.equal(calls[0].args[calls[0].args.indexOf('--tools') + 1], '');
    assert.equal(existsSync(join(f.memory, '.git')), false);
    rmSync(source); assert.equal(JSON.parse(f.consolidate().stdout).notes, 0);
    assert.match(readFileSync(join(f.memory, 'MEMORY.md'), 'utf8'), /No facts recorded/);
    assert.equal(readFileSync(f.calls, 'utf8').trim().split('\n').length, 1);
  } finally { f.close(); }
});

test('failed or incomplete model output and concurrent note edits preserve the previous memory index', () => {
  const f = fixture();
  try {
    const path = f.note(), before = readFileSync(join(f.memory, 'MEMORY.md'), 'utf8');
    const failures: Record<string, string>[] = [{ MOCK_FAIL: '1' }, { MOCK_RESPONSE: JSON.stringify({ result: '{"notes":[]}' }) },
      { MOCK_RESPONSE: JSON.stringify({ is_error: true, result: 'failure' }) }, { MOCK_EDIT: path }];
    for (const extra of failures) {
      const run = f.consolidate(extra); assert.equal(run.status, 1);
      assert.equal(readFileSync(join(f.memory, 'MEMORY.md'), 'utf8'), before);
      assert.equal(existsSync(path), true); assert.equal(existsSync(join(f.memory, '.state/consolidate.json')), false);
    }
  } finally { f.close(); }
});

test('invalid notes, oversized batches, and escaping paths never reach Claude or replace an index', () => {
  for (const shape of ['header', 'large', 'note-link', 'state-link', 'index-link', 'inbox-link', 'inbox-missing']) {
    const f = fixture();
    try {
      const before = readFileSync(join(f.memory, 'MEMORY.md'), 'utf8'), outside = join(f.home, 'outside');
      mkdirSync(outside);
      if (shape === 'header') writeFileSync(join(f.memory, 'inbox/bad.md'), 'No evidence header.');
      if (shape === 'large') f.note('one.md', 'x'.repeat(65_000));
      if (shape === 'note-link') { writeFileSync(join(outside, 'note.md'), 'Outside note.'); symlinkSync(join(outside, 'note.md'), join(f.memory, 'inbox/one.md')); }
      if (shape === 'state-link') symlinkSync(outside, join(f.memory, '.state'));
      if (shape === 'index-link') { writeFileSync(join(outside, 'index.md'), before); rmSync(join(f.memory, 'MEMORY.md')); symlinkSync(join(outside, 'index.md'), join(f.memory, 'MEMORY.md')); }
      if (shape === 'inbox-link' || shape === 'inbox-missing') { rmSync(join(f.memory, 'inbox'), { recursive: true }); if (shape === 'inbox-link') symlinkSync(outside, join(f.memory, 'inbox')); }
      assert.equal(f.consolidate().status, 1, shape); assert.equal(existsSync(f.calls), false, shape);
      assert.equal(readFileSync(join(f.memory, 'MEMORY.md'), 'utf8'), before, shape);
    } finally { f.close(); }
  }
});

test('five off-by-default routines fit the workflow registry and run only on explicit Claude requests', async () => {
  const f = fixture();
  try {
    const registry = await readRegistry(join(f.learning, 'workflows')); assert.deepEqual(registry.errors, []);
    assert.ok(routineIds.every(id => registry.workflows.some(workflow => workflow.id === id)));
    for (const id of routineIds) {
      const template = JSON.parse(readFileSync(join(f.learning, 'workflows', id + '.json'), 'utf8'));
      assert.equal(template.enabled, false); assert.equal(template.execution.provider, 'claude');
      assert.equal(template.schedule.timezone, 'system');
      assert.ok(!JSON.stringify(template).includes('codex'));
    }
    assert.equal(existsSync(f.calls), false);
    const runner = join(f.learning, 'bin/run-routine.py');
    assert.notEqual(f.run(runner, ['morning-brief']).status, 0);
    assert.equal(JSON.parse(f.run(runner, ['morning-brief', '--run-once']).stdout).status, 'no-input');
    const packets = join(f.learning, 'workflows/inbox/morning-brief'); mkdirSync(packets, { recursive: true });
    writeFileSync(join(packets, 'selected.md'), 'A selected synthetic publication.');
    const ran = f.run(runner, ['morning-brief', '--run-once'], { MOCK_RESPONSE: JSON.stringify({ result: '# Morning report\nA source-linked result.' }) });
    assert.equal(ran.status, 0, ran.stderr); assert.match(readFileSync(JSON.parse(ran.stdout).report, 'utf8'), /Morning report/);
    const call = JSON.parse(readFileSync(f.calls, 'utf8').trim()); assert.match(call.input, /selected.md/);
    assert.equal(call.args[call.args.indexOf('--model') + 1], 'claude-haiku-5-5');
    const graph = await buildGraph({ home: f.home, registryDir: join(f.learning, 'workflows'), launchctl: async () => '' });
    assert.deepEqual(graph.registryErrors, []);
    assert.ok(graph.workflows.filter(workflow => routineIds.includes(workflow.id)).every(workflow => workflow.status === 'not-built'));
    assert.ok([...routineIds, 'coach', 'tutor'].every(id => graph.workflows.find(workflow => workflow.id === id)?.enabled === false));
    f.note(); const memoryRun = f.run(runner, ['memory-consolidation', '--run-once']);
    assert.equal(memoryRun.status, 0, memoryRun.stderr); assert.match(readFileSync(join(f.memory, 'MEMORY.md'), 'utf8'), /A source-backed statement/);
  } finally { f.close(); }
});

test('shipped review and missing optional watch skills yield readable details without fabricated instructions', async () => {
  const f = fixture(), dataDir = join(f.home, 'data'), db = new BoardStore(join(f.home, 'board.sqlite'));
  const service = new BoardService({ home: f.home, dataDir, port: 0, demo: false,
    config: ConfigSchema.parse({ defaultsProfile: 'new-user', personal: { learningRoot: f.learning, memoryRoot: f.memory } }) }, db);
  try {
    const shipped = await service.workflows.detail('teaching-review');
    assert.equal(shipped.prompt.available, true); assert.deepEqual(shipped.prompt.parts.map(part => part.id), ['method']);
    assert.match(shipped.prompt.parts[0].markdown, /Improve the teaching system from conversations/);
    const missing = await service.workflows.detail('watch');
    assert.equal(missing.prompt.available, false); assert.deepEqual(missing.prompt.parts, []);
    assert.ok(missing.warnings.length > 0); assert.equal(missing.lastRun, null);
    const automation = join(f.home, '.codex/automations/learning-revue-p-dagogique');
    mkdirSync(automation, { recursive: true });
    writeFileSync(join(automation, 'automation.toml'), 'id="learning-revue-p-dagogique"\nstatus="PAUSED"\nprompt="A saved review prompt."\n');
    writeFileSync(join(f.learning, 'bin/veille-local.sh'), '#!/bin/sh\nprompt="Read the optional method."\n# .claude/skills/veille/SKILL.md\n');
    const review = await service.workflows.detail('teaching-review'), watch = await service.workflows.detail('watch');
    assert.equal(review.prompt.available, true); assert.deepEqual(review.prompt.parts.map(part => part.id), ['automation', 'method']);
    assert.equal(watch.prompt.available, true); assert.deepEqual(watch.prompt.parts.map(part => part.id), ['watch-prompt']);
    assert.ok(!JSON.stringify([review, watch]).includes('watch-method'));
    assert.equal(service.workflowSettings.get('reader').settings.enabled, false);
    assert.equal(service.workflowSettings.get('coach').settings.enabled, false);
    assert.equal(service.workflowSettings.get('tutor').settings.enabled, false);
    assert.equal(existsSync(f.calls), false);
  } finally {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(),
      service.nativeChat.shutdown(), service.companion.shutdown(), service.coordination.shutdown(), service.continuations.shutdown()]);
    db.close(); f.close();
  }
});

test('an overlapping memory consolidation is rejected before model execution', () => {
  const f = fixture();
  try {
    f.note(); mkdirSync(join(f.memory, '.state'));
    const holder = join(f.home, 'hold.py');
    writeFileSync(holder, `import fcntl, subprocess, sys\nfrom pathlib import Path\nroot=Path(sys.argv[1])\nwith (root/'.state/consolidate.lock').open('a') as lock:\n fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)\n result=subprocess.run([sys.executable,str(root/'bin/consolidate.py')],capture_output=True,text=True)\n assert result.returncode==1\n`);
    const before = readFileSync(join(f.memory, 'MEMORY.md'), 'utf8');
    const result = f.run(holder, [f.memory]); assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(f.calls), false); assert.equal(readFileSync(join(f.memory, 'MEMORY.md'), 'utf8'), before);
  } finally { f.close(); }
});
