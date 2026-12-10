import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { activateRuntime, prepareRuntime, probeRuntime } from '../scripts/service-install.mjs';
import serviceFiles from '../scripts/service-files.json';

const repo = resolve(import.meta.dirname, '..');
function fixture(t: test.TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'service-install-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const runtime = join(base, 'app'), prepared = join(base, 'prepared'), plist = join(base, 'service.plist');
  mkdirSync(runtime); mkdirSync(prepared);
  writeFileSync(join(runtime, 'version'), 'working'); writeFileSync(join(prepared, 'version'), 'replacement');
  writeFileSync(plist, 'working service');
  // #418: the job guard is required; these tests are about the swap and its rollback, so it lets the install through.
  return { base, runtime, prepared, plist, guard: async () => ({ release: () => {} }) };
}

test('failed replacement health restores the previous app and service, then checks its health', async t => {
  const f = fixture(t), events: string[] = [];
  let attempts = 0;
  await assert.rejects(activateRuntime({ ...f, contents: 'replacement service',
    stop: async () => { events.push('stop'); },
    start: async () => { events.push(readFileSync(f.plist, 'utf8')); },
    health: async () => {
      events.push(readFileSync(join(f.runtime, 'version'), 'utf8'));
      if (++attempts === 1) throw Error('health unavailable');
    },
  }), /previous installation restored: health unavailable/);
  assert.deepEqual(events, ['stop', 'replacement service', 'replacement', 'stop', 'working service', 'working']);
  assert.equal(readFileSync(join(f.runtime, 'version'), 'utf8'), 'working');
  assert.equal(readFileSync(f.plist, 'utf8'), 'working service');
  assert.equal(existsSync(f.prepared), false);
});

for (const failure of ['startup', 'health']) {
  test(`failed replacement ${failure} restarts and checks a legacy checkout service without an app folder`, async t => {
    const f = fixture(t), checked: string[] = [];
    rmSync(f.runtime, { recursive: true });
    writeFileSync(f.plist, 'legacy');
    let running: string | null = 'legacy';
    await assert.rejects(activateRuntime({ ...f, contents: 'replacement',
      stop: async () => { running = null; },
      start: async () => {
        const service = readFileSync(f.plist, 'utf8');
        if (service === 'replacement' && failure === 'startup') throw Error('startup unavailable');
        running = service;
      },
      health: async () => {
        checked.push(running!);
        if (running === 'replacement') throw Error('health unavailable');
        assert.equal(running, 'legacy');
      },
    }), new RegExp(`previous installation restored: ${failure} unavailable`));
    assert.equal(running, 'legacy');
    assert.deepEqual(checked, failure === 'startup' ? ['legacy'] : ['replacement', 'legacy']);
    assert.equal(readFileSync(f.plist, 'utf8'), 'legacy');
    assert.equal(existsSync(f.runtime), false);
    assert.equal(existsSync(f.prepared), false);
  });
}

test('bootstrap failure rolls back and a successful replacement retains its backup until health', async t => {
  const f = fixture(t); let starts = 0;
  await assert.rejects(activateRuntime({ ...f, contents: 'replacement service', stop: async () => {},
    start: async () => { if (++starts === 1) throw Error('bootstrap failed'); }, health: async () => {},
  }), /previous installation restored/);
  assert.equal(starts, 2); assert.equal(readFileSync(join(f.runtime, 'version'), 'utf8'), 'working');
  mkdirSync(f.prepared); writeFileSync(join(f.prepared, 'version'), 'replacement');
  await activateRuntime({ ...f, contents: 'replacement service', stop: async () => {}, start: async () => {},
    health: async () => {
      assert.equal(readFileSync(join(`${f.prepared}-previous`, 'version'), 'utf8'), 'working');
      assert.equal(readFileSync(join(f.runtime, 'version'), 'utf8'), 'replacement');
    },
  });
  assert.equal(existsSync(`${f.prepared}-previous`), false);
});

test('a failed first install removes the replacement without inventing a previous app', async t => {
  const f = fixture(t); rmSync(f.runtime, { recursive: true }); rmSync(f.plist);
  await assert.rejects(activateRuntime({ ...f, contents: 'replacement', stop: async () => {},
    start: async () => { throw Error('failed'); }, health: async () => {},
  }), /Install failed/);
  assert.equal(existsSync(f.runtime), false); assert.equal(existsSync(f.plist), false);
});

test('a rollback failure keeps the previous app for recovery and reports both failures', async t => {
  const f = fixture(t); let stops = 0;
  await assert.rejects(activateRuntime({ ...f, contents: 'replacement',
    stop: async () => { if (++stops === 2) throw Error('cannot unload'); },
    start: async () => {}, health: async () => { throw Error('not healthy'); },
  }), /not healthy.*Rollback failed: cannot unload/);
  assert.equal(readFileSync(join(`${f.prepared}-previous`, 'version'), 'utf8'), 'working');
});

test('prepare uses the lock and discards stale checkout dependencies; lock mismatches fail before any swap', t => {
  const f = fixture(t), source = join(f.base, 'source'); mkdirSync(source);
  for (const item of serviceFiles) {
    const path = join(source, item); mkdirSync(dirname(path), { recursive: true });
    if (item.includes('.') || item === 'tests/mail-helpers.ts') writeFileSync(path, 'synthetic');
    else mkdirSync(path);
  }
  const pkg = { name: 'synthetic-install', version: '1.0.0' };
  writeFileSync(join(source, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(source, 'package-lock.json'), JSON.stringify({ ...pkg, lockfileVersion: 3, packages: { '': pkg } }));
  writeFileSync(join(source, 'node_modules/stale-package'), 'must not ship');
  // npm writes only inside this synthetic home and the prepared directory.
  const before = { HOME: process.env.HOME, npm_config_cache: process.env.npm_config_cache, npm_config_offline: process.env.npm_config_offline };
  process.env.HOME = f.base; process.env.npm_config_cache = join(f.base, '.npm'); process.env.npm_config_offline = 'true';
  try {
    const prepared = prepareRuntime(source, f.base);
    assert.equal(existsSync(join(prepared, 'node_modules/stale-package')), false);
    assert.equal(readFileSync(join(prepared, 'package-lock.json'), 'utf8'), readFileSync(join(source, 'package-lock.json'), 'utf8'));
    rmSync(prepared, { recursive: true });
    writeFileSync(join(source, 'package.json'), JSON.stringify({ ...pkg, dependencies: { 'synthetic-missing-package': '1.0.0' } }));
    assert.throws(() => prepareRuntime(source, f.base), /Prepared dependencies failed/);
    assert.equal(readFileSync(join(f.runtime, 'version'), 'utf8'), 'working');
    assert.equal(readdirSync(f.base).filter(name => name.startsWith('app-install-')).length, 0);
  } finally {
    for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test('startup probes reject a missing file or package before touching the working installation', async t => {
  const f = fixture(t), server = join(f.prepared, 'server'); mkdirSync(server);
  symlinkSync(join(repo, 'node_modules'), join(f.prepared, 'node_modules'), 'dir');
  for (const module of ['./missing-file.ts', 'synthetic-uninstalled-package']) {
    writeFileSync(join(server, 'index.ts'), `import ${JSON.stringify(module)};`);
    await assert.rejects(probeRuntime(f.prepared), /Prepared app failed its startup check/);
    assert.equal(readFileSync(join(f.runtime, 'version'), 'utf8'), 'working');
    assert.equal(readFileSync(f.plist, 'utf8'), 'working service');
  }
});

test('startup probe uses a free port and isolated home/data with jobs disabled', async t => {
  const f = fixture(t); mkdirSync(join(f.prepared, 'server'));
  symlinkSync(join(repo, 'node_modules'), join(f.prepared, 'node_modules'), 'dir');
  writeFileSync(join(f.prepared, 'server/index.ts'), `
    import { createServer } from 'node:http';
    import { writeFileSync } from 'node:fs';
    writeFileSync('probe.json', JSON.stringify(process.env));
    const server = createServer((req,res) => {res.setHeader('Content-Type','application/json');res.end('{"ok":true}');});
    server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port));
    process.on('SIGTERM',()=>server.close());
  `);
  await probeRuntime(f.prepared);
  const env = JSON.parse(readFileSync(join(f.prepared, 'probe.json'), 'utf8'));
  assert.equal(env.PORT, '0'); assert.equal(env.MASTER_BOARD_NO_JOBS, '1'); assert.equal(env.MASTER_BOARD_DEMO, '0');
  assert.notEqual(env.HOME, process.env.HOME); assert.equal(env.MASTER_BOARD_DATA_DIR, join(env.HOME, 'data'));
  assert.equal(existsSync(env.HOME), false);
});
