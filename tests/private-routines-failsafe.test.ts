import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { buildGraph } from '../server/workflow-graph';
import { loadPrivateRoutineRules, privateRoutineListMissing, privateRoutinesPath, readerBatchVisible, safeWorkflowText } from '../server/workflow-safe';
import { PRIVATE_RELATION_TEXT, relationText } from '../server/relations-privacy';
import { serverPrivate } from '../server/client-errors';

// #435: the owner's Board without its private routine list shows public routines only, with one notice. Synthetic data.
test('a personal config with a private project and no private-routines.json: no personal routine is shown, and the notice is present', async () => {
  const root = mkdtempSync(join(tmpdir(), 'routine-failsafe-'));
  const put = (rel: string, text: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  const automation = (id: string) => `id="${id}"\nname="${id} name"\nstatus="ACTIVE"\nrrule="FREQ=DAILY;BYHOUR=7;BYMINUTE=5"\nprompt="PROMPT_SENTINEL"\n`;
  const data = join(root, 'data');
  mkdirSync(data);
  put('.codex/automations/morning-work-recall/automation.toml', automation('morning-work-recall'));
  put('.codex/automations/quokka-garden-sync/automation.toml', automation('quokka-garden-sync'));
  put('Library/LaunchAgents/com.sample.zephyr-notes.plist', '<plist><dict><key>Label</key><string>com.sample.zephyr-notes</string><key>StartInterval</key><integer>3600</integer></dict></plist>');
  put('projects/learning/workflows/zephyr.json', JSON.stringify({ id: 'zephyr', title: 'Zephyr notes', purpose: 'p', steps: [{ id: 's', title: 'S', actor: 'script:x', trigger: 't', reads: [], writes: ['Zephyr log'] }] }));
  const deps = { home: root, registryDir: join(root, 'projects/learning/workflows'), launchctl: async () => '', now: () => new Date('2026-01-05T10:00:00Z') };
  const store = new BoardStore(join(data, 'board.sqlite'));
  try {
    const runtime = { home: root, dataDir: data, port: 1, demo: false, config: { sessionRoots: [], personal: { agentsEnabled: false, reader: { enabled: false } }, projects: [{ id: 'sample-private', private: true }] } };
    new BoardService(runtime as never, store);
    assert.equal(privateRoutineListMissing(), true, 'the owner\'s Board with no list fails safe');
    let graph = await buildGraph(deps);
    const text = JSON.stringify(graph);
    for (const personal of ['quokka', 'zephyr', 'Zephyr']) assert.ok(!text.includes(personal), personal);
    assert.ok(graph.workflows.length > 0 && text.includes('morning-work-recall'), 'a Board routine stays visible');
    assert.equal(graph.notice, 'Private routine list missing');
    assert.ok(graph.coverage.some(line => line.startsWith('Private routine list missing')));
    const { AttentionLine } = await import('../src/components/WorkflowList');
    const html = renderToStaticMarkup(createElement(AttentionLine, { graph: { ...graph, workflows: [], steps: [] } }));
    assert.match(html, /data-testid="workflow-notice"[^>]*><span[^>]*>Private routine list missing\./);

    // The fail-safe covers every view that uses the routine rule, not only the graph.
    assert.equal(readerBatchVisible('batch-1', '{"text":"A neutral note."}'), false, 'Reader batches');
    assert.equal(safeWorkflowText('A neutral routine step.').redacted, true, 'routine sources and steps');
    assert.equal(relationText('A neutral relation'), PRIVATE_RELATION_TEXT, 'relations');
    assert.equal(serverPrivate('A neutral client error'), true, 'client error redaction');
    // An invalid file fails safe too; a valid one (even empty) lifts the notice and shows every routine again.
    writeFileSync(privateRoutinesPath(data), '{"words": "not a list"}');
    loadPrivateRoutineRules(data, true);
    assert.equal(privateRoutineListMissing(), true);
    writeFileSync(privateRoutinesPath(data), JSON.stringify({ words: [], graphShown: [], graphHidden: [] }));
    loadPrivateRoutineRules(data, true);
    assert.equal(privateRoutineListMissing(), false);
    graph = await buildGraph(deps);
    assert.ok(JSON.stringify(graph).includes('quokka-garden-sync'));
    assert.equal(graph.notice, null);
    assert.equal(relationText('A neutral relation'), 'A neutral relation', 'with the list, neutral text shows again');
    // A Board that declares no private project shows everything, without a notice.
    rmSync(privateRoutinesPath(data));
    loadPrivateRoutineRules(data, false);
    assert.equal(privateRoutineListMissing(), false);
  } finally { store.close(); loadPrivateRoutineRules(data, false); rmSync(root, { recursive: true, force: true }); }
});
