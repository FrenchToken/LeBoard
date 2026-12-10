import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { CollectionsStore } from '../server/collections.ts';
import { COLLECTION_PRESETS, renderCollectionPrompt } from '../shared/collections.ts';
import { parseRoute, paths } from '../src/router.tsx';

function withTempStore(fn: (store: CollectionsStore) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'mb-collections-test-'));
  const db = new DatabaseSync(join(dir, 'board.sqlite'));
  try {
    const store = new CollectionsStore(db);
    fn(store);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Native Flexible CRM / Collections (Base Class)', () => {
  it('creates collections from presets with typed columns, stages, and agent actions', () => {
    withTempStore((store) => {
      const col = store.create({
        title: 'Startup Benchmarks',
        preset: 'startups',
        defaultView: 'table',
        description: 'Synthetic benchmark list',
      });
      store.upsertRecords(col.id, [
        {
          title: 'Acme Robotics',
          stage: 'Shortlist',
          fields: { city: 'Paris', domain: 'Robotics', salary: '110k EUR', url: 'https://example.com/acme' },
        },
        {
          title: 'Helios Systems',
          stage: 'Applied',
          done: true,
          fields: { city: 'Zurich', domain: 'Systems', salary: '140k CHF' },
        },
      ]);

      assert.equal(col.preset, 'startups');
      assert.equal(col.slug, 'startup-benchmarks');
      assert.equal(col.columns.length, COLLECTION_PRESETS.startups.columns.length);
      assert.ok(col.actions.length >= 1);

      const list = store.list();
      assert.equal(list.length, 1);
      assert.equal(list[0]!.recordCount, 2);
      assert.equal(list[0]!.doneCount, 1);
    });
  });

  it('supports dynamic schema evolution (add, update, remove columns)', () => {
    withTempStore((store) => {
      const col = store.create({ title: 'Partner Pipeline', preset: 'crm', defaultView: 'table' });
      const initialCount = col.columns.length;

      const withCol = store.addColumn(col.id, {
        id: 'equity_band',
        name: 'Equity',
        type: 'text',
        visibleInTable: true,
      });
      assert.ok(withCol);
      assert.equal(withCol.columns.length, initialCount + 1);

      const updatedCol = store.updateColumn(col.id, 'equity_band', {
        name: 'Equity Band',
        type: 'select',
        options: ['0.5–1%', '1–2%', '2%+'],
      });
      assert.ok(updatedCol);
      const eq = updatedCol.columns.find((c) => c.id === 'equity_band');
      assert.equal(eq?.name, 'Equity Band');
      assert.deepEqual(eq?.options, ['0.5–1%', '1–2%', '2%+']);

      const removed = store.removeColumn(col.id, 'equity_band');
      assert.ok(removed);
      assert.equal(removed.columns.length, initialCount);
    });
  });

  it('bulk upserts rows by title without clobbering existing fields or user done state, and appends activity logs', () => {
    withTempStore((store) => {
      const col = store.create({ title: 'Outreach CRM', preset: 'crm', defaultView: 'table' });

      const first = store.upsertRecords(col.id, [
        {
          title: 'Demo Contact A',
          stage: 'New',
          fields: { org: 'Northstar Labs', channel: 'Email', custom_score: 92 },
          notes: 'Met at conference.',
        },
      ]);
      assert.ok(first);
      assert.equal(first.length, 1);

      const recId = first[0]!.id;
      const marked = store.updateRecord(col.id, recId, {
        done: true,
        stage: 'Contacted',
        activity: { kind: 'message', text: 'Sent intro note', actor: 'user' },
      });
      assert.ok(marked);
      assert.equal(marked.done, true);
      assert.equal(marked.stage, 'Contacted');
      assert.equal(marked.activities.length, 1);

      // Re-upserting by title merges new fields while preserving done + notes + activities
      const merged = store.upsertRecords(col.id, [
        {
          title: 'Demo Contact A',
          fields: { next_step: 'Follow up Friday' },
        },
      ]);
      assert.ok(merged);
      assert.equal(merged.length, 1);

      const refreshed = store.getDetail(col.slug);
      assert.ok(refreshed);
      assert.equal(refreshed.records.length, 1);
      assert.equal(refreshed.records[0]!.done, true);
      assert.equal(refreshed.records[0]!.notes, 'Met at conference.');
      assert.equal(refreshed.records[0]!.fields.org, 'Northstar Labs');
      assert.equal(refreshed.records[0]!.fields.next_step, 'Follow up Friday');
      assert.equal(refreshed.records[0]!.fields.custom_score, 92);
      assert.equal(refreshed.records[0]!.activities.length, 1);
    });
  });

  it('renders structured agent prompt templates cleanly from record context', () => {
    withTempStore((store) => {
      const col = store.create({ title: 'Benchmarks', preset: 'crm', defaultView: 'table' });
      store.upsertRecords(col.id, [
        { title: 'Alpha Corp', stage: 'Qualified', fields: { org: 'Alpha' }, notes: 'Warm lead' },
      ]);
      const detail = store.getDetail(col.id);
      assert.ok(detail);
      const rendered = renderCollectionPrompt(
        'Draft message for {{title}} ({{org}}) [{{stage}}]: {{notes}}',
        detail.records[0]!,
      );
      assert.equal(rendered, 'Draft message for Alpha Corp (Alpha) [Qualified]: Warm lead');
    });
  });

  it('parses /collections, /collections/:id, /crm, and /crm/:id routes cleanly', () => {
    assert.deepEqual(parseRoute('/collections'), { view: 'collections', id: null });
    assert.deepEqual(parseRoute('/collections/my-crm'), { view: 'collections', id: 'my-crm' });
    assert.deepEqual(parseRoute('/crm'), { view: 'collections', id: null });
    assert.deepEqual(parseRoute('/crm/startups-list'), { view: 'collections', id: 'startups-list' });
    assert.equal(paths.collections(), '/collections');
    assert.equal(paths.collections('my-crm'), '/collections/my-crm');
  });
});
