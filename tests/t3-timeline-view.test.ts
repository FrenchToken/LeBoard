import test from 'node:test';
import assert from 'node:assert/strict';
import { getSubagentUpdatesPrefs, restoreAllSubagentUpdates, setHideSubagentUpdates, shortDuration, singleGroupFolds, t3FoldTitle, t3GroupSummary, t3GroupTitle, t3ToolTitle, visibleT3Rows } from '../src/lib/t3Timeline';
import { parseRoute, paths } from '../src/router';
import { realView, streamingViews, syntheticView, REAL_THREAD_ID, SYNTHETIC_THREAD_ID } from './fixtures/t3-views';
import { recordedTurn } from './fixtures/t3-engine-turn';
import { applyT3StreamItem, projectT3Timeline, reduceT3Stream } from '../server/t3-engine';
import { t3chatEn } from '../src/i18n/t3chat.en';
import { t3chatFr } from '../src/i18n/t3chat.fr';
import type { T3MessageRow, T3TurnFold, T3WorkGroup } from '../shared/t3-chat';

/* #530, slice 2b: the read-only T3 thread view. The screen itself is checked by scripts/e2e/t3-timeline.ts. */

test('t3 view: the address /t3/threads/:id opens the view, with the id decoded', () => {
  const path = paths.t3Thread(REAL_THREAD_ID);
  assert.ok(!path.slice('/t3/threads/'.length).includes(':'), 'the colons of a thread id are encoded');
  assert.deepEqual(parseRoute(path), { view: 't3Thread', id: REAL_THREAD_ID });
  assert.deepEqual(parseRoute('/t3/threads'), { view: 'missing' });
  assert.deepEqual(parseRoute('/t3/threads/a/b'), { view: 'missing' });
});

test('t3 view: a closed « Worked for » fold hides its rows; opened, they come back in place', () => {
  const rows = syntheticView().timeline!.rows;
  const fold = rows.find((row): row is T3TurnFold => row.kind === 'turn-fold')!;
  assert.deepEqual(fold.rowIds, ['work:item-cmd-ls', 'item-reasoning']);
  assert.deepEqual(visibleT3Rows(rows, new Set()).map(row => row.kind), ['message', 'turn-fold', 'message']);
  // Opened fold reveals both its work group and its reasoning row in place.
  assert.deepEqual(visibleT3Rows(rows, new Set([fold.id])).map(row => row.id), rows.map(row => row.id));
});

test('t3 view: the real 0.1.3 thread has no fold yet, so every row shows', () => {
  const rows = realView().timeline!.rows;
  assert.deepEqual(visibleT3Rows(rows, new Set()).map(row => row.kind), ['message', 'notice', 'reasoning', 'work-group', 'message', 'work-group', 'approval']);
});

test('t3 view: streaming views grow one assistant message in place, then settle', () => {
  const views = streamingViews();
  assert.ok(views.length >= 3);
  const texts = views.map(view => view.timeline!.rows.filter((row): row is T3MessageRow => row.kind === 'message' && row.role === 'assistant').map(row => [row.id, row.streaming, row.text.length] as const));
  for (const step of texts) assert.equal(step.length, 1, 'one assistant message at each step');
  assert.ok(texts.slice(0, -1).every(([[, streaming]]) => streaming === true));
  assert.equal(texts.at(-1)![0]![1], false);
  const lengths = texts.map(([[, , length]]) => length);
  assert.deepEqual([...lengths].sort((a, b) => a - b), lengths, 'the text only grows');
  assert.equal(new Set(texts.map(([[id]]) => id)).size, 1, 'the same message id throughout');
});

test('t3 view: short durations read like T3 Code', () => {
  assert.equal(shortDuration(3_500), '3.5s');
  assert.equal(shortDuration(42_000), '42s');
  assert.equal(shortDuration(174_000), '2m 54s');
  assert.equal(shortDuration(3_840_000), '1h 4m');
  assert.equal(shortDuration(null), null);
  assert.equal(shortDuration(-1), null);
});

// Slice 2c: header data, one-row fold, words in EN and FR.

test('t3 view: the timeline carries the thread title and project id from the snapshot; the project is not named yet', () => {
  const real = realView().timeline!;
  assert.equal(real.title, 'board record');
  assert.equal(real.projectId, '62abf044-dac8-4f93-b77b-7fe56bf9a81f');
  assert.equal(real.projectName, null, 'the thread stream does not name the project');
  assert.equal(syntheticView().timeline!.title, 'scratch thread');
});

test('t3 view: a renamed thread (thread.metadata-updated with a title) keeps its new title; other payloads change nothing', () => {
  const base = reduceT3Stream(SYNTHETIC_THREAD_ID, recordedTurn());
  const renamed = applyT3StreamItem(base, { kind: 'event', sequence: 999, event: { id: 'e-rename', type: 'thread.metadata-updated', threadId: SYNTHETIC_THREAD_ID, occurredAt: '2030-01-01T00:00:00Z', payload: { title: 'Renamed' } } });
  assert.equal(projectT3Timeline(renamed).title, 'Renamed');
  const same = applyT3StreamItem(base, { kind: 'event', sequence: 1000, event: { id: 'e-rename', type: 'thread.metadata-updated', threadId: SYNTHETIC_THREAD_ID, occurredAt: '2030-01-01T00:00:00Z', payload: { branch: 'x' } } });
  assert.equal(projectT3Timeline(same).title, 'scratch thread');
});

test('t3 view: a fold with exactly one work group is one row; its group never shows as a row of its own', () => {
  // Strip the reasoning row to test a fold that holds exactly one work group.
  const rows = syntheticView().timeline!.rows
    .filter(row => row.kind !== 'reasoning')
    .map(row => row.kind === 'turn-fold' ? { ...row, rowIds: ['work:item-cmd-ls'] } : row);
  const fold = rows.find((row): row is T3TurnFold => row.kind === 'turn-fold')!;
  assert.deepEqual([...singleGroupFolds(rows).entries()].map(([id, group]) => [id, group.id]), [[fold.id, 'work:item-cmd-ls']]);
  assert.deepEqual(visibleT3Rows(rows, new Set([fold.id])).map(row => row.kind), ['message', 'turn-fold', 'message'], 'opened: the commands sit inside the fold row');
  // Two groups (a message between them) keep two levels: the opened fold shows both group rows.
  const group = rows.find((row): row is T3WorkGroup => row.kind === 'work-group')!;
  const second: T3WorkGroup = { ...group, id: 'work:second' };
  const two = rows.map(row => row.kind === 'turn-fold' ? { ...row, rowIds: [group.id, 'm-between', second.id] } : row);
  const between = { kind: 'message' as const, id: 'm-between', runId: group.runId, role: 'assistant' as const, text: 'x', streaming: false, createdAt: null, updatedAt: null };
  const withTwo = [...two.slice(0, 3), between, second, ...two.slice(3)];
  assert.equal(singleGroupFolds(withTwo).size, 0);
  assert.deepEqual(visibleT3Rows(withTwo, new Set([fold.id])).filter(row => row.kind === 'work-group').map(row => row.id), [group.id, second.id]);
});

test('t3 view: row titles are built in EN and FR from row data; the server text stays the fallback', () => {
  const view = syntheticView().timeline!;
  const fold = view.rows.find((row): row is T3TurnFold => row.kind === 'turn-fold')!;
  const group = view.rows.find((row): row is T3WorkGroup => row.kind === 'work-group')!;
  assert.equal(t3FoldTitle(fold, t3chatEn), fold.label, 'EN words equal the server words');
  assert.equal(t3FoldTitle(fold, t3chatEn), 'Worked for 2m 54s');
  assert.equal(t3FoldTitle(fold, t3chatFr), 'A travaillé 2 min 54 s');
  assert.equal(t3GroupSummary(group, t3chatEn), group.summary);
  assert.equal(t3GroupSummary(group, t3chatFr), 'A lancé 2 commandes');
  assert.deepEqual(group.tools.map(tool => t3ToolTitle(tool, t3chatEn)), group.tools.map(tool => tool.label));
  assert.deepEqual(group.tools.map(tool => t3ToolTitle(tool, t3chatFr)), ['A lancé ls', 'Échec de python3']);
  assert.equal(t3FoldTitle({ ...fold, status: 'stopped', durationMs: 12_000 }, t3chatFr), 'Vous avez arrêté après 12 s');
  assert.equal(t3chatFr.duration('4.2s'), '4,2 s');
  assert.equal(t3chatFr.join(['A lancé 2 commandes', 'A modifié 1 fichier', 'A fait 2 autres actions']), 'A lancé 2 commandes, a modifié 1 fichier et a fait 2 autres actions');
  // An older server sends no row data: the server text shows as is.
  const bare = { ...group.tools[0]!, words: undefined as never, label: 'Ran ls' };
  assert.equal(t3ToolTitle(bare, t3chatFr), 'Ran ls');
  assert.equal(t3GroupSummary({ ...group, counts: undefined as never }, t3chatFr), group.summary);
  // The real 0.1.3 rows: every tool row has words, and EN words equal the server's.
  const real = realView().timeline!.rows.filter((row): row is T3WorkGroup => row.kind === 'work-group');
  for (const g of real) {
    assert.equal(t3GroupTitle(g, t3chatEn), g.label);
    for (const tool of g.tools) assert.equal(t3ToolTitle(tool, t3chatEn), tool.label);
  }
});

test('t3 view: sub-agent updates default to hidden across Studio and Side Channel and toggle cleanly', () => {
  assert.equal(getSubagentUpdatesPrefs().hideAll, true, 'hidden by default');
  restoreAllSubagentUpdates(['row-1']);
  assert.equal(getSubagentUpdatesPrefs().hideAll, false, 'restoring reveals updates');
  setHideSubagentUpdates(true);
  assert.equal(getSubagentUpdatesPrefs().hideAll, true, 'hiding restores clean default');
});
